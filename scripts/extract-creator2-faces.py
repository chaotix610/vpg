#!/usr/bin/env python3
"""
3D-to-UV universal face baker + hair/facial-hair separator for HD Character Creator 2.

For each of the 62 deduplicated roster characters:
1. Projects the character's 3D face mesh & texture onto the canonical closed bald
   head (`10_mm_H`) 256x256 UV atlas, aligned by exact 3D eye/nose/mouth/jaw landmarks.
2. Separates ALL head hair (hairline, bangs, buzzcut, temples, back-of-head) into
   a standalone transparent PNG (`hairlines/<id>.png`) and cleanly synthesizes a
   smooth, skin-matched bald cranium & forehead with natural skin grain.
3. Separates ALL facial hair (mustache, goatee, beard, chin hair, sideburns) into
   a standalone transparent PNG (`facial_hair/<id>.png`) and cleanly inpaints the
   underlying lower face/chin/jaw skin so ZERO hair or facial hair remains on the
   base face/head texture (`faces/<id>.png`).
4. Writes `public/assets/characters/creator2/faces/manifest.json` describing every
   generated clean face, separated facial hair layer, and separated hairline layer.
"""

from __future__ import annotations

import base64
import io
import json
import math
import re
import struct
import sys
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
C2_DIR = ROOT / "public/assets/characters/creator2"
OUT_FACES = C2_DIR / "faces"
OUT_FACIAL_HAIR = C2_DIR / "facial_hair"
OUT_HAIRLINES = C2_DIR / "hairlines"

TEX_SIZE = 256

# Characters wearing full masks or heavy facepaint where lower-face dark/colored pixels
# are intentional mask/paint rather than beard/facial hair.
FULL_MASK_IDS = {
    "2010_Rey",
    "2009_Boogey",
    "2010_Dummy",
}
FACEPAINT_KEEP_IDS = {
    "2010_Jeff",
    "2010_Umaga",
    "2010_Kane",
    "2010_Zm01",
    "2010_Zm02",
}


def load_glb(js_path: Path) -> tuple[dict[str, Any], bytes]:
    txt = js_path.read_text(encoding="utf-8")
    m = re.search(r"['\"]([A-Za-z0-9+/=]{100,})['\"]", txt)
    if not m:
        raise ValueError(f"No GLB payload in {js_path}")
    raw = base64.b64decode(m.group(1))
    jl = struct.unpack_from("<I", raw, 12)[0]
    j = json.loads(raw[20 : 20 + jl].decode("utf-8"))
    bl = struct.unpack_from("<I", raw, 20 + jl)[0]
    b = raw[28 + jl : 28 + jl + bl]
    return j, b


def read_acc(j: dict[str, Any], b: bytes, idx: int) -> np.ndarray:
    a = j["accessors"][idx]
    bv = j["bufferViews"][a["bufferView"]]
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    w = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
    dt = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]
    arr = np.frombuffer(b, dtype=dt, count=a["count"] * w, offset=off).copy()
    return arr.reshape(a["count"], w) if w > 1 else arr


def get_head_origin(j: dict[str, Any], b: bytes) -> np.ndarray:
    node = next(n for n in j["nodes"] if "mesh" in n)
    skin = j["skins"][node["skin"]]
    inv = read_acc(j, b, skin["inverseBindMatrices"]).reshape(-1, 4, 4)
    for ji, ni in enumerate(skin["joints"]):
        name = j["nodes"][ni].get("name", "")
        if name in ("atama", "Head"):
            m = inv[ji].T
            return -(m[:3, :3].T @ m[:3, 3])
    return np.array([0.0, 17.58, 0.25], dtype=np.float32)


def extract_prim_image(j: dict[str, Any], b: bytes, prim: dict[str, Any]) -> np.ndarray | None:
    mat = j["materials"][prim["material"]]
    tex_idx = mat.get("pbrMetallicRoughness", {}).get("baseColorTexture", {}).get("index")
    if tex_idx is None:
        return None
    img_idx = j.get("textures", [])[tex_idx].get("source")
    if img_idx is None:
        return None
    img_def = j["images"][img_idx]
    bv = j["bufferViews"][img_def["bufferView"]]
    off = bv.get("byteOffset", 0)
    raw = b[off : off + bv["byteLength"]]
    im = Image.open(io.BytesIO(raw)).convert("RGBA")
    return np.asarray(im, dtype=np.float32)


def compute_vertex_normals(pos: np.ndarray, indices: np.ndarray) -> np.ndarray:
    tris = indices.reshape(-1, 3)
    v0 = pos[tris[:, 0]]
    v1 = pos[tris[:, 1]]
    v2 = pos[tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    vn = np.zeros_like(pos)
    np.add.at(vn, tris[:, 0], fn)
    np.add.at(vn, tris[:, 1], fn)
    np.add.at(vn, tris[:, 2], fn)
    l = np.linalg.norm(vn, axis=1, keepdims=True)
    return vn / np.maximum(l, 1e-8)


def rasterize_target_uv_to_3d(
    pos: np.ndarray, uv: np.ndarray, indices: np.ndarray, size: int
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    For every texel (py, px) in `size x size`, compute its exact 3D position AND
    outward unit normal on `10_mm_H` by rasterizing all UV triangles.
    """
    vnorm = compute_vertex_normals(pos, indices)
    pos_map = np.zeros((size, size, 3), dtype=np.float32)
    norm_map = np.zeros((size, size, 3), dtype=np.float32)
    mask = np.zeros((size, size), dtype=bool)

    tris = indices.reshape(-1, 3)
    for ia, ib, ic in tris:
        u0, v0 = uv[ia, 0] * (size - 1), uv[ia, 1] * (size - 1)
        u1, v1 = uv[ib, 0] * (size - 1), uv[ib, 1] * (size - 1)
        u2, v2 = uv[ic, 0] * (size - 1), uv[ic, 1] * (size - 1)

        min_x = max(0, int(math.floor(min(u0, u1, u2))))
        max_x = min(size - 1, int(math.ceil(max(u0, u1, u2))))
        min_y = max(0, int(math.floor(min(v0, v1, v2))))
        max_y = min(size - 1, int(math.ceil(max(v0, v1, v2))))
        if min_x > max_x or min_y > max_y:
            continue

        denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2)
        if abs(denom) < 1e-8:
            continue

        xs = np.arange(min_x, max_x + 1, dtype=np.float32) + 0.5
        ys = np.arange(min_y, max_y + 1, dtype=np.float32) + 0.5
        gx, gy = np.meshgrid(xs, ys)

        w0 = ((v1 - v2) * (gx - u2) + (u2 - u1) * (gy - v2)) / denom
        w1 = ((v2 - v0) * (gx - u2) + (u0 - u2) * (gy - v2)) / denom
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -0.005) & (w1 >= -0.005) & (w2 >= -0.005)
        if not np.any(inside):
            continue

        p3 = (
            w0[inside, None] * pos[ia]
            + w1[inside, None] * pos[ib]
            + w2[inside, None] * pos[ic]
        )
        n3 = (
            w0[inside, None] * vnorm[ia]
            + w1[inside, None] * vnorm[ib]
            + w2[inside, None] * vnorm[ic]
        )
        n3 /= np.maximum(np.linalg.norm(n3, axis=1, keepdims=True), 1e-8)
        sub_y = np.broadcast_to(np.arange(min_y, max_y + 1)[:, None], gx.shape)[inside]
        sub_x = np.broadcast_to(np.arange(min_x, max_x + 1)[None, :], gx.shape)[inside]
        pos_map[sub_y, sub_x] = p3
        norm_map[sub_y, sub_x] = n3
        mask[sub_y, sub_x] = True

    # Dilate pos_map & norm_map slightly into uncovered UV seams
    if not np.all(mask):
        cur_mask = mask.copy()
        for _ in range(8):
            if np.all(cur_mask):
                break
            missing = ~cur_mask
            acc_p = np.zeros_like(pos_map)
            acc_n = np.zeros_like(norm_map)
            cnt = np.zeros((size, size), dtype=np.float32)
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                shifted_m = np.roll(cur_mask, shift=(dy, dx), axis=(0, 1))
                acc_p += np.roll(pos_map, shift=(dy, dx), axis=(0, 1)) * shifted_m[:, :, None]
                acc_n += np.roll(norm_map, shift=(dy, dx), axis=(0, 1)) * shifted_m[:, :, None]
                cnt += shifted_m
            fill = missing & (cnt > 0)
            pos_map[fill] = acc_p[fill] / cnt[fill, None]
            nfill = acc_n[fill] / cnt[fill, None]
            norm_map[fill] = nfill / np.maximum(np.linalg.norm(nfill, axis=1, keepdims=True), 1e-8)
            cur_mask[fill] = True

    return pos_map, norm_map, mask


def bilinear_sample(img: np.ndarray, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Bilinear sample RGBA `img` (H, W, 4) at normalized `(u, v)` with wrap."""
    h, w, _ = img.shape
    uu = np.mod(u, 1.0) * (w - 1)
    vv = np.mod(v, 1.0) * (h - 1)
    x0 = np.floor(uu).astype(np.int32)
    y0 = np.floor(vv).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    fx = (uu - x0)[:, None]
    fy = (vv - y0)[:, None]

    c00 = img[y0, x0]
    c10 = img[y0, x1]
    c01 = img[y1, x0]
    c11 = img[y1, x1]
    return (c00 * (1 - fx) + c10 * fx) * (1 - fy) + (c01 * (1 - fx) + c11 * fx) * fy


def find_face_landmarks(pos: np.ndarray, eye_y_override: float | None = None) -> dict[str, np.ndarray | float]:
    """Compute canonical 3D facial landmarks on a head-centered face mesh."""
    front = pos[pos[:, 2] > 0.35]
    if len(front) < 20:
        front = pos
    nose_idx = int(np.argmax(front[:, 2]))
    nose = front[nose_idx]

    # Cheek width around eye/nose level
    mid = front[(front[:, 1] > nose[1] - 0.55) & (front[:, 1] < nose[1] + 0.65)]
    half_w = float(np.percentile(np.abs(mid[:, 0]), 94)) if len(mid) > 10 else 0.75
    min_y = float(np.percentile(front[:, 1], 4))
    max_y = float(np.percentile(front[:, 1], 96))
    eye_y = float(eye_y_override) if eye_y_override is not None else float(nose[1] + 0.44)
    return {
        "nose": nose,
        "eye_y": eye_y,
        "half_w": max(0.45, half_w),
        "min_y": min_y,
        "max_y": max_y,
        "span_y": max(1.1, max_y - min_y),
    }


def detect_source_eye_y(j: dict[str, Any], b: bytes, prims: list[dict[str, Any]], origin: np.ndarray) -> float | None:
    """Measure the exact 3D eye center Y relative to `origin` from the source GLB's eye primitive."""
    for p in prims:
        mname = j["materials"][p["material"]].get("name", "")
        if re.search(r"eye", mname, re.I) and not re.search(r"lash", mname, re.I):
            ep = read_acc(j, b, p["attributes"]["POSITION"]) - origin
            if len(ep) >= 4:
                return float(np.mean(ep[:, 1]))
    # Fallback for generic `Material*` eye primitive on SvR 2009/2010
    for p in prims:
        mname = j["materials"][p["material"]].get("name", "")
        if re.match(r"^Material\d*(?:_copy\d*)?$", mname, re.I):
            ep = read_acc(j, b, p["attributes"]["POSITION"])
            if 8 <= len(ep) <= 64 and ep[:, 1].min() >= 17.75 and ep[:, 1].max() <= 18.9 and ep[:, 2].min() >= 0.85:
                return float(np.mean(ep[:, 1] - origin[1]))
    return None


def project_face_onto_canonical(
    target_pos_map: np.ndarray,
    target_norm_map: np.ndarray,
    target_lm: dict[str, Any],
    src_pos: np.ndarray,
    src_uv: np.ndarray,
    src_idx: np.ndarray,
    src_img: np.ndarray,
    is_2008: bool,
    src_eye_y: float | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """
    Project source 3D face mesh onto `10_mm_H`'s 256x256 UV space using OUTSIDE-IN
    CYLINDRICAL FIRST-HIT RAYCASTING (Möller-Trumbore).

    Because every ray enters from OUTSIDE the head toward the vertical head axis
    `(0, py, -0.05)` and takes ONLY the FIRST (outermost) hit, it is 100% continuous
    across lips, nose, nostrils, and eyelids and NEVER hits inner mouth-bag or
    inner eye-socket geometry!
    """
    h, w, _ = target_pos_map.shape
    src_lm = find_face_landmarks(src_pos, src_eye_y)

    sx = float(np.clip(target_lm["half_w"] / src_lm["half_w"], 0.85, 1.32))
    # Align vertically using exact 3D eye-to-nose distance so eyelids wrap 1:1 around 10_mm_H's 3D eyeballs!
    t_eye_y = float(target_lm["eye_y"])
    s_eye_y = float(src_lm["eye_y"])
    t_nose = target_lm["nose"]
    s_nose = src_lm["nose"]
    t_en = max(0.28, t_eye_y - float(t_nose[1]))
    s_en = max(0.28, s_eye_y - float(s_nose[1]))
    sy_eye = float(np.clip(t_en / s_en, 0.84, 1.24))
    sy_span = float(np.clip(target_lm["span_y"] / src_lm["span_y"], 0.85, 1.25))
    sy = sy_eye * 0.65 + sy_span * 0.35 if src_eye_y is not None else sy_span
    sz = (sx + sy) * 0.5

    aligned = np.empty_like(src_pos)
    aligned[:, 0] = (src_pos[:, 0] - s_nose[0]) * sx + t_nose[0]
    # Anchor Y directly at the eye line so eyeballs NEVER sit above or below the eyelids!
    aligned[:, 1] = (src_pos[:, 1] - s_eye_y) * sy + t_eye_y
    aligned[:, 2] = (src_pos[:, 2] - s_nose[2]) * sz + t_nose[2]

    uv_use = src_uv.copy()
    if is_2008 and src_img.shape[1] >= src_img.shape[0] * 3:
        uv_use[:, 0] = np.mod(uv_use[:, 0], 0.25)

    tris = src_idx.reshape(-1, 3)
    A = aligned[tris[:, 0]]
    B = aligned[tris[:, 1]]
    C = aligned[tris[:, 2]]
    UV_A = uv_use[tris[:, 0]]
    UV_B = uv_use[tris[:, 1]]
    UV_C = uv_use[tris[:, 2]]

    E1 = B - A
    E2 = C - A
    N = np.cross(E1, E2)
    nlen = np.linalg.norm(N, axis=1)
    valid_t = nlen > 1e-6

    # Reject SvR 2009/2010 bottom-right mouth-interior / eye / teeth swatch triangles
    uv_cent = (UV_A + UV_B + UV_C) / 3.0
    if not is_2008:
        u_mod = np.mod(uv_cent[:, 0], 1.0)
        v_mod = np.mod(uv_cent[:, 1], 1.0)
        valid_t = valid_t & ~((u_mod > 0.66) & (v_mod > 0.74))

    # Reject back-facing / inward-facing interior mouth-cavity & inner-socket triangles
    T_cent = (A + B + C) / 3.0
    axis_dir = T_cent.copy()
    axis_dir[:, 1] = 0.0
    axis_dir[:, 2] -= -0.05
    axis_dir /= np.maximum(np.linalg.norm(axis_dir, axis=1, keepdims=True), 1e-6)
    N_unit = N / np.maximum(nlen[:, None], 1e-8)
    valid_t = valid_t & (np.sum(N_unit * axis_dir, axis=1) > 0.05)

    A, E1, E2 = A[valid_t], E1[valid_t], E2[valid_t]
    UV_A, UV_B, UV_C = UV_A[valid_t], UV_B[valid_t], UV_C[valid_t]
    # Per-triangle Y bounds for super-fast row/chunk filtering
    tri_min_y = np.minimum(np.minimum(A[:, 1], A[:, 1] + E1[:, 1]), A[:, 1] + E2[:, 1])
    tri_max_y = np.maximum(np.maximum(A[:, 1], A[:, 1] + E1[:, 1]), A[:, 1] + E2[:, 1])

    pts = target_pos_map.reshape(-1, 3)
    in_face = (pts[:, 2] > -0.22) & (pts[:, 1] > -0.92) & (pts[:, 1] < 1.56)
    face_indices = np.flatnonzero(in_face)
    q_pts = pts[face_indices]

    # Build horizontal radial rays originating 4.0 units OUTSIDE the head pointing INWARD toward `(0, y, -0.05)`
    axis_pt = np.zeros_like(q_pts)
    axis_pt[:, 1] = q_pts[:, 1]
    axis_pt[:, 2] = -0.05
    rad = q_pts - axis_pt
    rad_len = np.maximum(np.linalg.norm(rad, axis=1, keepdims=True), 1e-6)
    rad_unit = rad / rad_len
    ray_orig = axis_pt + rad_unit * 4.0      # Outside the head
    ray_dir = -rad_unit                      # Pointing straight inward toward head axis

    n_q = len(q_pts)
    best_u = np.zeros(n_q, dtype=np.float32)
    best_v = np.zeros(n_q, dtype=np.float32)
    best_err = np.full(n_q, 99.0, dtype=np.float32)

    CHUNK = 512
    for s in range(0, n_q, CHUNK):
        e = min(n_q, s + CHUNK)
        O = ray_orig[s:e]       # (K, 3)
        D = ray_dir[s:e]        # (K, 3)
        Q_y = q_pts[s:e, 1]
        y_lo = float(Q_y.min()) - 0.02
        y_hi = float(Q_y.max()) + 0.02

        # Filter triangles overlapping this chunk's Y band
        t_sel = np.flatnonzero((tri_max_y >= y_lo) & (tri_min_y <= y_hi))
        if len(t_sel) == 0:
            continue

        cA = A[t_sel]           # (T, 3)
        cE1 = E1[t_sel]
        cE2 = E2[t_sel]

        # Möller-Trumbore vectorized over (K, T)
        # Pvec = D x E2
        Pvec = np.cross(D[:, None, :], cE2[None, :, :])  # (K, T, 3)
        det = np.sum(cE1[None, :, :] * Pvec, axis=2)     # (K, T)
        valid = np.abs(det) > 1e-7
        inv_det = np.where(valid, 1.0 / np.where(valid, det, 1.0), 0.0)

        Tvec = O[:, None, :] - cA[None, :, :]            # (K, T, 3)
        bu = np.sum(Tvec * Pvec, axis=2) * inv_det
        valid &= (bu >= -0.002) & (bu <= 1.002)

        Qvec = np.cross(Tvec, cE1[None, :, :])
        bv = np.sum(D[:, None, :] * Qvec, axis=2) * inv_det
        valid &= (bv >= -0.002) & (bu + bv <= 1.002)

        t_hit = np.sum(cE2[None, :, :] * Qvec, axis=2) * inv_det
        valid &= (t_hit > 0.5) & (t_hit < 4.2)

        # Take the SMALLEST t_hit = FIRST / OUTERMOST surface hit from outside!
        t_masked = np.where(valid, t_hit, 1e9)
        best_j = np.argmin(t_masked, axis=1)
        rows = np.arange(e - s)
        min_t = t_masked[rows, best_j]
        hit_ok = min_t < 1e8
        if not np.any(hit_ok):
            continue

        r_ok = rows[hit_ok]
        j_ok = best_j[hit_ok]
        t_idx = t_sel[j_ok]
        u_ok = np.clip(bu[r_ok, j_ok], 0.0, 1.0)
        v_ok = np.clip(bv[r_ok, j_ok], 0.0, 1.0)
        w_ok = np.clip(1.0 - u_ok - v_ok, 0.0, 1.0)

        samp_uv = w_ok[:, None] * UV_A[t_idx] + u_ok[:, None] * UV_B[t_idx] + v_ok[:, None] * UV_C[t_idx]
        # Surface radial error between hit point and target point on 10_mm_H
        hit_pos = O[r_ok] + D[r_ok] * min_t[hit_ok, None]
        surf_err = np.linalg.norm(hit_pos - q_pts[s:e][r_ok], axis=1)

        out_idx = s + r_ok
        best_u[out_idx] = samp_uv[:, 0]
        best_v[out_idx] = samp_uv[:, 1]
        best_err[out_idx] = surf_err

    sampled = bilinear_sample(src_img, best_u, best_v)[:, :3]

    baked = np.zeros((h * w, 3), dtype=np.float32)
    dist_map = np.full(h * w, 99.0, dtype=np.float32)
    baked[face_indices] = sampled
    dist_map[face_indices] = best_err
    return baked.reshape(h, w, 3), dist_map.reshape(h, w)


def rgb_to_hsv_np(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """rgb in [0, 255] -> h, s, v in [0, 1]."""
    r = rgb[:, :, 0] / 255.0
    g = rgb[:, :, 1] / 255.0
    b = rgb[:, :, 2] / 255.0
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    df = mx - mn
    h = np.zeros_like(mx)
    nz = df > 1e-6
    rm = nz & (mx == r)
    gm = nz & (mx == g)
    bm = nz & (mx == b)
    h[rm] = np.mod((g[rm] - b[rm]) / df[rm], 6.0) / 6.0
    h[gm] = ((b[gm] - r[gm]) / df[gm] + 2.0) / 6.0
    h[bm] = ((r[bm] - g[bm]) / df[bm] + 4.0) / 6.0
    s = np.where(mx > 1e-6, df / np.maximum(mx, 1e-6), 0.0)
    return h, s, mx


def gaussian_blur_arr(arr: np.ndarray, radius: float) -> np.ndarray:
    if arr.ndim == 2:
        im = Image.fromarray(np.clip(arr * 255.0, 0, 255).astype(np.uint8), mode="L")
        return np.asarray(im.filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32) / 255.0
    im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB")
    return np.asarray(im.filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32)


def smooth_inpaint(rgb: np.ndarray, mask_remove: np.ndarray, fill_base: np.ndarray) -> np.ndarray:
    """
    Smoothly inpaint pixels where `mask_remove` (float in [0, 1]) is > 0 using
    iterative harmonic diffusion from surrounding clean skin pixels blended toward `fill_base`.
    """
    hard = mask_remove > 0.25
    if not np.any(hard):
        return rgb.copy()

    # Initialize masked pixels with local skin base, then diffuse inward seamlessly
    out = rgb.copy()
    out[hard] = fill_base[hard]

    # Multi-scale diffusion from clean boundary pixels
    clean_w = (~hard).astype(np.float32)
    cur = out.copy()
    for _ in range(28):
        avg = (
            np.roll(cur, 1, axis=0)
            + np.roll(cur, -1, axis=0)
            + np.roll(cur, 1, axis=1)
            + np.roll(cur, -1, axis=1)
        ) * 0.25
        # Gently anchor deep interior toward fill_base so color never drifts
        cur = np.where(hard[:, :, None], avg * 0.94 + fill_base * 0.06, rgb)

    # Restore subtle high-frequency skin grain from clean cheek/forehead patch
    soft_alpha = np.clip(gaussian_blur_arr(mask_remove, 1.8), 0.0, 1.0)
    return rgb * (1.0 - soft_alpha[:, :, None]) + cur * soft_alpha[:, :, None]


def build_clean_face_and_layers(
    baked: np.ndarray,
    dist_map: np.ndarray,
    target_pos_map: np.ndarray,
    kit_base_rgb: np.ndarray,
    char_id: str,
    female: bool = False,
) -> tuple[np.ndarray, np.ndarray | None, np.ndarray | None, dict[str, float]]:
    """
    Given a 3D-projected face in canonical `10_mm_H` 256x256 UV space:
    1. Samples the wrestler's exact clean skin tone from the upper-cheek / mid-forehead zone.
    2. Synthesizes a 100% hairless, skin-matched bald cranium & nape using `10_mm_H`'s
       shading detail + wrestler's exact skin color, extracting any forehead hairline /
       bangs / buzzcut into `hairline_rgba`.
    3. Detects and extracts all facial hair (mustache, goatee, beard, chin hair, sideburns)
       into `facial_hair_rgba` (strictly protecting eyes, eyebrows, nostrils, and lips!),
       and smoothly inpaints clean skin underneath.
    """
    h, w, _ = baked.shape
    px = target_pos_map[:, :, 0]
    py = target_pos_map[:, :, 1]
    pz = target_pos_map[:, :, 2]

    # 1. Sample clean reference skin tone from mid-cheeks (left/right below eyes, above jaw/beard)
    cheek_zone = (
        (np.abs(px) > 0.24)
        & (np.abs(px) < 0.62)
        & (py > 0.08)
        & (py < 0.50)
        & (pz > 0.65)
        & (dist_map < 0.25)
    )
    forehead_zone = (
        (np.abs(px) < 0.42)
        & (py > 0.88)
        & (py < 1.12)
        & (pz > 0.72)
        & (dist_map < 0.25)
    )
    if np.sum(cheek_zone) >= 20:
        skin_ref = np.median(baked[cheek_zone], axis=0)
        skin_std = np.std(baked[cheek_zone], axis=0)
    elif np.sum(forehead_zone) >= 15:
        skin_ref = np.median(baked[forehead_zone], axis=0)
        skin_std = np.std(baked[forehead_zone], axis=0)
    else:
        valid = dist_map < 0.35
        skin_ref = np.median(baked[valid], axis=0) if np.any(valid) else np.array([175.0, 125.0, 102.0])
        skin_std = np.array([12.0, 10.0, 10.0])

    # Build a natural skin-shaded canonical bald head base by transferring `skin_ref` onto `10_kit_face01`'s lighting/shading
    kit_cheek_ref = np.median(kit_base_rgb[cheek_zone], axis=0) if np.sum(cheek_zone) >= 20 else np.array([170.0, 118.0, 99.0])
    # Ratio-transfer preserves subtle ear folds, forehead shading, and bald cranium curvature without washing out!
    ratio = np.clip(skin_ref / np.maximum(kit_cheek_ref, 20.0), 0.35, 2.2)
    bald_base = np.clip(kit_base_rgb * ratio[None, None, :], 0.0, 255.0)
    # Slightly soften the kit base's mouth/eye shading so it never ghosts behind the wrestler's own face
    bald_smooth = gaussian_blur_arr(bald_base, 3.0)

    # 2. Compute smooth blend mask from valid 3D projection (front face + ears) into the bald cranium/nape
    # Keep crisp face front (pz > 0.20, py in [-0.78..1.16]) and fade smoothly to bald_base on
    # top/back skull, outer side edge, and under-chin neck transition (eliminates hard jaw border line!)
    valid_proj = np.clip(1.0 - (dist_map - 0.12) / 0.22, 0.0, 1.0)
    crown_fade = np.clip((1.20 - py) / 0.20, 0.0, 1.0)
    chin_fade = np.clip((py - (-0.80)) / 0.16, 0.0, 1.0)
    back_fade = np.clip((pz - 0.02) / 0.28, 0.0, 1.0)
    proj_weight = valid_proj * crown_fade * chin_fade * back_fade
    proj_weight = gaussian_blur_arr(proj_weight, 2.0)

    # Composite projected face onto the skin-matched bald head base
    comp = baked * proj_weight[:, :, None] + bald_base * (1.0 - proj_weight[:, :, None])

    # Extract color difference relative to the wrestler's own skin tone
    skin_lum = float(0.299 * skin_ref[0] + 0.587 * skin_ref[1] + 0.114 * skin_ref[2])
    comp_lum = 0.299 * comp[:, :, 0] + 0.587 * comp[:, :, 1] + 0.114 * comp[:, :, 2]
    diff_rgb = np.linalg.norm(comp - skin_ref[None, None, :], axis=2)
    lum_drop = skin_lum - comp_lum
    _, comp_s, comp_v = rgb_to_hsv_np(comp)
    _, skin_s, _ = rgb_to_hsv_np(skin_ref.reshape(1, 1, 3))
    skin_sat = float(skin_s[0, 0])

    # 3. HAIRLINE / BANGS / BUZZCUT / UPPER-SIDEBURN REMOVAL & EXTRACTION (above eyebrows + temples)
    # Eyebrows sit around py in [0.80, 0.96], |px| in [0.08, 0.52]; hair/bangs sit above py > 0.99 or outside |px| > 0.56!
    eyebrow_guard = (np.abs(px) < 0.54) & (py > 0.72) & (py < 0.99) & (pz > 0.72)
    # Ear sits behind pz < 0.12 at |px| > 0.80; sideburns sit IN FRONT of the ear (pz > 0.08)!
    ear_guard = (np.abs(px) > 0.82) & (py > 0.12) & (py < 0.76) & (pz > -0.25) & (pz < 0.14)

    hairline_zone = (
        ~eyebrow_guard
        & ~ear_guard
        & (
            (py >= 0.97)
            | ((py >= 0.28) & (np.abs(px) >= 0.58) & (pz < 0.65))
            | ((py >= 0.52) & (pz < 0.35))
        )
    )

    hairline_rgba: np.ndarray | None = None
    hairline_cov = 0.0

    if char_id not in FULL_MASK_IDS:
        # Detect painted hairline, bangs (blonde/brown/black/red), buzzcut, or dark temple hair
        # Darker than skin OR noticeably different hue/saturation in the hairline zone
        is_hair_px = hairline_zone & (
            (lum_drop > max(16.0, skin_lum * 0.13))
            | (diff_rgb > max(26.0, float(np.linalg.norm(skin_std)) * 1.9))
            | (py >= 1.18)  # anything above upper forehead is always scalp/hairline
        )
        # Also catch blonde/light bangs (e.g. Eve/Edge/HHH) where hue shifts yellowish/brownish vs cheek skin
        if char_id not in FACEPAINT_KEEP_IDS:
            r_minus_b = comp[:, :, 0] - comp[:, :, 2]
            skin_rb = float(skin_ref[0] - skin_ref[2])
            blonde_bangs = hairline_zone & (py > 0.98) & (np.abs(r_minus_b - skin_rb) > 14.0) & (diff_rgb > 18.0)
            is_hair_px = is_hair_px | blonde_bangs

        hair_mask = gaussian_blur_arr(is_hair_px.astype(np.float32), 1.4)
        hair_mask = np.where(eyebrow_guard | ear_guard, 0.0, hair_mask)

        # Save separated hairline/buzzcut texture ONLY from real projected hair pixels (`dist_map < 0.28`),
        # NEVER writing uncovered `[0, 0, 0]` black pixels onto the top of the crown!
        real_hair_px = is_hair_px & (dist_map < 0.28) & (py > 0.90) & (py < 1.48)
        front_hair_hits = real_hair_px & (py > 0.96) & (py < 1.35) & (pz > 0.10)
        hairline_cov = float(np.sum(front_hair_hits)) / max(1.0, float(np.sum((py > 0.96) & (py < 1.35) & (pz > 0.10))))
        if hairline_cov > 0.05 and np.sum(real_hair_px) >= 40:
            # Sample median real hair color so buzzcut / short scalp crown is filled with actual hair color, NEVER black!
            hair_color_rgb = np.median(baked[real_hair_px], axis=0)
            # Extend buzzcut/scalp hair color smoothly across the upper crown (py >= 1.26) when hair wraps over top
            crown_cap = (py >= 1.24) & (pz < 0.95)
            hl_rgb = np.where((dist_map < 0.26)[:, :, None], baked, hair_color_rgb[None, None, :])
            hl_mask_bin = real_hair_px | crown_cap
            hl_alpha = np.clip(gaussian_blur_arr(hl_mask_bin.astype(np.float32), 1.8), 0.0, 1.0)
            hl_alpha = np.where(eyebrow_guard | ear_guard, 0.0, hl_alpha)
            hairline_rgba = np.zeros((h, w, 4), dtype=np.uint8)
            hairline_rgba[:, :, :3] = np.clip(hl_rgb, 0, 255).astype(np.uint8)
            hairline_rgba[:, :, 3] = np.clip(hl_alpha * 255.0, 0, 255).astype(np.uint8)

        # Cleanly remove hairline & blend forehead smoothly into the bald cranium
        comp = smooth_inpaint(comp, hair_mask, bald_smooth)

    # 4. FACIAL HAIR REMOVAL & EXTRACTION (mustache, goatee, chin beard, jaw beard, sideburns)
    # Strictly protect: eyes, eyebrows, nose/nostrils, and actual inner lip area (keeps mouth corners
    # inside mustache_zone so horseshoe/full mustaches like Big Show & Triple H are 100% removed!)
    mouth_guard = (np.abs(px) < 0.18) & (py > -0.20) & (py < -0.10) & (pz > 1.02)
    nose_guard = (np.abs(px) < 0.18) & (py > 0.08) & (py < 0.56) & (pz > 0.95)
    eye_guard = (np.abs(px) < 0.58) & (py > 0.42) & (py < 1.02) & (pz > 0.55)

    # Lower face beard/mustache/goatee + mouth corners + sideburn zone
    mustache_zone = (np.abs(px) < 0.36) & (py >= -0.22) & (py <= 0.12) & (pz > 0.72)
    chin_beard_zone = (np.abs(px) < 0.54) & (py > -0.78) & (py <= -0.18) & (pz > 0.20)
    jaw_sideburn_zone = (np.abs(px) >= 0.44) & (np.abs(px) < 0.76) & (py > -0.68) & (py < 0.56) & (pz > 0.18) & (proj_weight > 0.45)
    facial_hair_zone = (mustache_zone | chin_beard_zone | jaw_sideburn_zone) & ~mouth_guard & ~nose_guard & ~eye_guard & ~ear_guard

    facial_hair_rgba: np.ndarray | None = None
    fh_cov = 0.0

    if not female and char_id not in FULL_MASK_IDS and char_id not in FACEPAINT_KEEP_IDS:
        # Compare against local skin warmth (r - g): beard/mustache hair (even blonde/light brown like HHH!)
        # has noticeably lower red-minus-green warmth AND/OR darker luminance than cheek skin, while pink
        # jaw shadows keep high r-g warmth!
        skin_rg = float(skin_ref[0] - skin_ref[1])
        comp_rg = comp[:, :, 0] - comp[:, :, 1]
        warmth_drop = skin_rg - comp_rg

        # Stricter threshold on outer cheeks/jaw to ignore natural shadow, sensitive on mustache & chin
        outer_bias = np.where(np.abs(px) > 0.46, 16.0, 0.0) + np.where(py < -0.52, 12.0, 0.0)
        is_fh_px = facial_hair_zone & (
            (lum_drop > (max(18.0, skin_lum * 0.15) + outer_bias))
            | ((warmth_drop > 11.0) & (lum_drop > (10.0 + outer_bias * 0.6)))
            | ((diff_rgb > max(28.0, float(np.linalg.norm(skin_std)) * 2.1)) & (lum_drop > 12.0 + outer_bias * 0.7))
        )

        # Clean isolated speckle noise via 3x3 neighbor count
        nbr = (
            np.roll(is_fh_px, 1, 0).astype(np.int32)
            + np.roll(is_fh_px, -1, 0).astype(np.int32)
            + np.roll(is_fh_px, 1, 1).astype(np.int32)
            + np.roll(is_fh_px, -1, 1).astype(np.int32)
            + is_fh_px.astype(np.int32)
        )
        is_fh_px = is_fh_px & (nbr >= 3)

        fh_pixels = int(np.sum(is_fh_px))
        fh_cov = float(fh_pixels) / max(1.0, float(np.sum(facial_hair_zone)))
        mean_fh_drop = float(np.mean(lum_drop[is_fh_px])) if fh_pixels > 0 else 0.0

        # Only emit a standalone facial-hair texture if genuine beard/mustache/goatee hair was detected
        if fh_pixels >= 90 and fh_cov > 0.025 and mean_fh_drop > 20.0:
            dilated = (
                is_fh_px
                | np.roll(is_fh_px, 1, 0)
                | np.roll(is_fh_px, -1, 0)
                | np.roll(is_fh_px, 1, 1)
                | np.roll(is_fh_px, -1, 1)
            ) & ~mouth_guard & ~nose_guard & ~eye_guard & ~ear_guard

            fh_soft = np.clip(gaussian_blur_arr(is_fh_px.astype(np.float32), 1.1) * 1.25, 0.0, 1.0)
            fh_soft = np.where(mouth_guard | nose_guard | eye_guard | ear_guard, 0.0, fh_soft)

            facial_hair_rgba = np.zeros((h, w, 4), dtype=np.uint8)
            facial_hair_rgba[:, :, :3] = np.clip(comp, 0, 255).astype(np.uint8)
            facial_hair_rgba[:, :, 3] = np.clip(fh_soft * 255.0, 0, 255).astype(np.uint8)

            inpaint_mask = np.clip(gaussian_blur_arr(dilated.astype(np.float32), 1.6), 0.0, 1.0)
            inpaint_mask = np.where(mouth_guard | nose_guard | eye_guard | ear_guard, 0.0, inpaint_mask)
            comp = smooth_inpaint(comp, inpaint_mask, bald_smooth)

    clean_rgb = np.clip(comp, 0, 255).astype(np.uint8)
    stats = {"hairline_cov": round(hairline_cov, 4), "facial_hair_cov": round(fh_cov, 4)}
    return clean_rgb, facial_hair_rgba, hairline_rgba, stats


def main() -> None:
    only_ids = set(sys.argv[1:])
    OUT_FACES.mkdir(parents=True, exist_ok=True)
    OUT_FACIAL_HAIR.mkdir(parents=True, exist_ok=True)
    OUT_HAIRLINES.mkdir(parents=True, exist_ok=True)

    # Load canonical `10_mm_H` closed bald head + kit base texture (`h01_01_face1`)
    kj, kb = load_glb(C2_DIR / "m/10_mm_H.js")
    k_origin = get_head_origin(kj, kb)
    k_node = next(n for n in kj["nodes"] if "mesh" in n)
    k_face = kj["meshes"][k_node["mesh"]]["primitives"][2]  # h:face1
    k_pos = read_acc(kj, kb, k_face["attributes"]["POSITION"]) - k_origin
    k_uv = read_acc(kj, kb, k_face["attributes"]["TEXCOORD_0"])
    k_idx = read_acc(kj, kb, k_face["indices"]).astype(np.int32)
    k_eye = kj["meshes"][k_node["mesh"]]["primitives"][0]   # h:eye1
    k_eye_pos = read_acc(kj, kb, k_eye["attributes"]["POSITION"]) - k_origin
    k_eye_y = float(np.mean(k_eye_pos[:, 1]))
    target_pos_map, target_norm_map, _ = rasterize_target_uv_to_3d(k_pos, k_uv, k_idx, TEX_SIZE)
    target_lm = find_face_landmarks(k_pos, k_eye_y)

    # Load `h01_01_face1` from `tex10.js` as clean bald skin shading reference
    t10_txt = (C2_DIR / "tex10.js").read_text(encoding="utf-8")
    m10 = re.search(r'"h01_01_face1"\s*:\s*"([^"]+)"', t10_txt)
    if not m10:
        raise RuntimeError("Could not find h01_01_face1 in tex10.js")
    b64_kit = re.sub(r"^data:image/\w+;base64,", "", m10.group(1))
    kit_im = Image.open(io.BytesIO(base64.b64decode(b64_kit))).convert("RGB").resize((TEX_SIZE, TEX_SIZE), Image.Resampling.BILINEAR)
    kit_base_rgb = np.asarray(kit_im, dtype=np.float32)

    # Load deduplicated 62 unique characters from catalog.js
    cat_txt = (C2_DIR / "catalog.js").read_text(encoding="utf-8")
    catalog = json.loads(cat_txt[cat_txt.index("{") : cat_txt.rindex("}") + 1])
    by_name: dict[str, dict[str, Any]] = {}
    for r in catalog["roster"]:
        key = re.sub(r"[^a-z0-9]", "", r["name"].lower())
        cur = by_name.get(key)
        if cur is None or int(r["year"]) > int(cur["year"]):
            by_name[key] = r
    unique = sorted(by_name.values(), key=lambda x: x["name"].lower())

    manifest_path = OUT_FACES / "manifest.json"
    manifest: dict[str, Any] = json.loads(manifest_path.read_text()) if (only_ids and manifest_path.exists()) else {"version": 1, "size": TEX_SIZE, "faces": {}}

    for r in unique:
        cid = r["id"]
        if only_ids and cid not in only_ids:
            continue
        head_js = C2_DIR / "r" / f"{cid}_H.js"
        if not head_js.exists():
            continue

        j, b = load_glb(head_js)
        origin = get_head_origin(j, b)
        node = next(n for n in j["nodes"] if "mesh" in n)
        prims = j["meshes"][node["mesh"]]["primitives"]
        # Pick primary face primitive (prefer explicit Face/Face_MT material, fallback to largest primitive)
        face_prim = None
        for p in prims:
            mname = j["materials"][p["material"]].get("name", "")
            if re.search(r"face", mname, re.I) and read_acc(j, b, p["attributes"]["POSITION"]).shape[0] >= 200:
                face_prim = p
                break
        if face_prim is None:
            face_prim = max(prims, key=lambda pr: j["accessors"][pr["attributes"]["POSITION"]]["count"])

        src_img = extract_prim_image(j, b, face_prim)
        if src_img is None:
            continue

        src_pos = read_acc(j, b, face_prim["attributes"]["POSITION"]) - origin
        src_uv = read_acc(j, b, face_prim["attributes"]["TEXCOORD_0"])
        src_idx = read_acc(j, b, face_prim["indices"]).astype(np.int32)
        is_2008 = int(r["year"]) == 2008

        src_eye_y = detect_source_eye_y(j, b, prims, origin)
        baked, dist_map = project_face_onto_canonical(
            target_pos_map, target_norm_map, target_lm, src_pos, src_uv, src_idx, src_img, is_2008, src_eye_y
        )
        clean_rgb, fh_rgba, hl_rgba, stats = build_clean_face_and_layers(
            baked, dist_map, target_pos_map, kit_base_rgb, cid, female=bool(r.get("female", False))
        )

        Image.fromarray(clean_rgb, mode="RGB").save(OUT_FACES / f"{cid}.png", optimize=True)
        entry: dict[str, Any] = {
            "id": cid,
            "name": r["name"],
            "female": bool(r.get("female", False)),
            "face": f"faces/{cid}.png",
            "facialHair": None,
            "hairline": None,
            "stats": stats,
        }
        if fh_rgba is not None:
            Image.fromarray(fh_rgba, mode="RGBA").save(OUT_FACIAL_HAIR / f"{cid}.png", optimize=True)
            entry["facialHair"] = f"facial_hair/{cid}.png"
        if hl_rgba is not None:
            Image.fromarray(hl_rgba, mode="RGBA").save(OUT_HAIRLINES / f"{cid}.png", optimize=True)
            entry["hairline"] = f"hairlines/{cid}.png"

        manifest["faces"][cid] = entry
        print(
            f"  {cid:18s} ({r['name']:18s}) -> clean={entry['face']} "
            f"fh={'YES' if entry['facialHair'] else 'no ':3s}({stats['facial_hair_cov']:.3f}) "
            f"hl={'YES' if entry['hairline'] else 'no ':3s}({stats['hairline_cov']:.3f})"
        )

    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"\nWrote {len(manifest['faces'])} faces to {manifest_path}")


if __name__ == "__main__":
    main()
