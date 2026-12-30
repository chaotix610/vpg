#!/usr/bin/env python3
"""
Polish the back of the head and neck textures for Unified Base Male and
Unified Base Female in 3D surface space.

What this fixes:
  1. Eliminates the flat pale plastic-looking back of the skull and neck on
     `base_head_skin.png` and `base_head_skin_female.png`.
  2. Erases muddy diagonal projection streaks along the sides/back of the neck
     and behind the ears while preserving 100% of the front face & outer ears.
  3. Synthesizes seamless 3D-space anatomical shading (cranial dome wrap,
     sub-occipital hollow, cervical nuchal furrow + splenius/trap columns,
     subtle sternocleidomastoid & behind-ear mastoid shadow, and fine 3D skin
     micro-grain) so every UV seam across the skull and neck has ~0 RGB step.
  4. Locks the 360-degree head<->body neck collar transition pixel-for-pixel
     to `base_body_skin.png` / `base_body_skin_female.png`.
  5. Cleans dark 1px UV-gutter border artifacts on `base_body_skin*.png`
     (base, soft, ripped) via clean outward skin texel dilation.
"""

from __future__ import annotations

import json
import math
import struct
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
TEX = UNIFIED / "textures"


# ---------------------------------------------------------------------------
# glTF & morph readers
# ---------------------------------------------------------------------------

def read_largest_prim(glb_path: Path):
    raw = glb_path.read_bytes()
    jlen = struct.unpack_from("<I", raw, 12)[0]
    g = json.loads(raw[20 : 20 + jlen])
    boff = 20 + jlen + 8

    def acc(i: int) -> np.ndarray:
        a = g["accessors"][i]
        bv = g["bufferViews"][a["bufferView"]]
        off = boff + bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        dt = {
            5120: np.int8,
            5121: np.uint8,
            5122: np.int16,
            5123: np.uint16,
            5125: np.uint32,
            5126: np.float32,
        }[a["componentType"]]
        tn = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
        arr = np.frombuffer(raw, dtype=dt, count=a["count"] * tn, offset=off).copy()
        return arr.reshape(a["count"], tn) if tn > 1 else arr

    pr = max(
        (p for m in g["meshes"] for p in m["primitives"]),
        key=lambda p: g["accessors"][p["attributes"]["POSITION"]]["count"],
    )
    pos = acc(pr["attributes"]["POSITION"]).astype(np.float64)
    uv = acc(pr["attributes"]["TEXCOORD_0"]).astype(np.float64)
    idx = acc(pr["indices"]).astype(np.int32).reshape(-1, 3)
    return pos, uv, idx


def apply_morph_json(pos: np.ndarray, morph_path: Path) -> np.ndarray:
    data = json.loads(morph_path.read_text())
    out = pos.copy()
    if "deltas" in data:
        deltas = np.asarray(data["deltas"], dtype=np.float64).reshape(-1, 3)
        n = min(len(out), len(deltas))
        out[:n] += deltas[:n]
    elif "positions" in data:
        pts = np.asarray(data["positions"], dtype=np.float64).reshape(-1, 3)
        n = min(len(out), len(pts))
        out[:n] = pts[:n]
    return out


def compute_welded_normals(pos: np.ndarray, idx: np.ndarray) -> np.ndarray:
    """Area-weighted smooth vertex normals welded across UV-split duplicate positions."""
    v0 = pos[idx[:, 0]]
    v1 = pos[idx[:, 1]]
    v2 = pos[idx[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)

    nrm = np.zeros_like(pos)
    np.add.at(nrm, idx[:, 0], fn)
    np.add.at(nrm, idx[:, 1], fn)
    np.add.at(nrm, idx[:, 2], fn)

    groups: dict[tuple[float, float, float], list[int]] = defaultdict(list)
    for i, p in enumerate(pos):
        groups[(round(float(p[0]), 4), round(float(p[1]), 4), round(float(p[2]), 4))].append(i)
    for vs in groups.values():
        if len(vs) > 1:
            s = nrm[vs].sum(axis=0)
            nrm[vs] = s

    lens = np.linalg.norm(nrm, axis=1, keepdims=True)
    return nrm / np.maximum(lens, 1e-12)


# ---------------------------------------------------------------------------
# Exact UV -> 3D rasterizer & image helpers
# ---------------------------------------------------------------------------

def rasterize_uv_3d(pos: np.ndarray, nrm: np.ndarray, uv: np.ndarray, idx: np.ndarray, size: int = 512):
    """Rasterize 3D position and welded smooth normal into a (size, size) UV map."""
    pos_map = np.zeros((size, size, 3), dtype=np.float64)
    nrm_map = np.zeros((size, size, 3), dtype=np.float64)
    cov = np.zeros((size, size), dtype=bool)

    u_px = uv[:, 0] * (size - 1)
    v_px = uv[:, 1] * (size - 1)

    for a, b, c in idx:
        x0, y0 = u_px[a], v_px[a]
        x1, y1 = u_px[b], v_px[b]
        x2, y2 = u_px[c], v_px[c]

        xmin = max(0, int(math.floor(min(x0, x1, x2))))
        xmax = min(size - 1, int(math.ceil(max(x0, x1, x2))))
        ymin = max(0, int(math.floor(min(y0, y1, y2))))
        ymax = min(size - 1, int(math.ceil(max(y0, y1, y2))))
        if xmax < xmin or ymax < ymin:
            continue

        denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(denom) < 1e-9:
            continue

        xs = np.arange(xmin, xmax + 1, dtype=np.float64)[None, :]
        ys = np.arange(ymin, ymax + 1, dtype=np.float64)[:, None]

        w0 = ((y1 - y2) * (xs - x2) + (x2 - x1) * (ys - y2)) / denom
        w1 = ((y2 - y0) * (xs - x2) + (x0 - x2) * (ys - y2)) / denom
        w2 = 1.0 - w0 - w1

        eps = -1e-4
        inside = (w0 >= eps) & (w1 >= eps) & (w2 >= eps)
        if not np.any(inside):
            continue

        yy, xx = np.nonzero(inside)
        gy = yy + ymin
        gx = xx + xmin
        b0 = w0[yy, xx][:, None]
        b1 = w1[yy, xx][:, None]
        b2 = w2[yy, xx][:, None]

        pos_map[gy, gx] = b0 * pos[a] + b1 * pos[b] + b2 * pos[c]
        nn = b0 * nrm[a] + b1 * nrm[b] + b2 * nrm[c]
        nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-12)
        nrm_map[gy, gx] = nn
        cov[gy, gx] = True

    return pos_map, nrm_map, cov


def dilate_rgb(rgb: np.ndarray, valid: np.ndarray, iters: int = 20) -> np.ndarray:
    """Clean outward 8-neighbor dilation of valid RGB pixels into invalid gutter pixels."""
    out = rgb.copy()
    mask = valid.copy()
    for _ in range(iters):
        if np.all(mask):
            break
        acc = np.zeros_like(out)
        cnt = np.zeros(mask.shape, dtype=np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                ys_src = slice(max(0, -dy), out.shape[0] - max(0, dy))
                xs_src = slice(max(0, -dx), out.shape[1] - max(0, dx))
                ys_dst = slice(max(0, dy), out.shape[0] - max(0, -dy))
                xs_dst = slice(max(0, dx), out.shape[1] - max(0, -dx))
                m = mask[ys_src, xs_src]
                acc[ys_dst, xs_dst] += out[ys_src, xs_src] * m[..., None]
                cnt[ys_dst, xs_dst] += m
        fill = (~mask) & (cnt > 0)
        if not np.any(fill):
            break
        out[fill] = acc[fill] / cnt[fill, None]
        mask[fill] = True
    return out


def erode_mask(mask: np.ndarray, iters: int = 1) -> np.ndarray:
    m = mask.copy()
    for _ in range(iters):
        p = np.pad(m, 1, mode="constant", constant_values=False)
        m = (
            p[1:-1, 1:-1]
            & p[:-2, 1:-1]
            & p[2:, 1:-1]
            & p[1:-1, :-2]
            & p[1:-1, 2:]
            & p[:-2, :-2]
            & p[:-2, 2:]
            & p[2:, :-2]
            & p[2:, 2:]
        )
    return m


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def gauss(x: np.ndarray, mu: float | np.ndarray, sigma: float) -> np.ndarray:
    d = (x - mu) / sigma
    return np.exp(-0.5 * d * d)


def value_noise_3d(pts: np.ndarray, freq: float, seed: int = 0) -> np.ndarray:
    """Seamless deterministic 3D trilinear value noise in [-1, 1]."""
    p = pts * freq + np.array([13.7 + seed * 7.3, 29.1 + seed * 3.1, 47.3 + seed * 11.9])
    i0 = np.floor(p).astype(np.int64)
    f = p - i0
    u = f * f * (3.0 - 2.0 * f)

    def h(ix, iy, iz):
        n = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 1274126177) & 0xFFFFFFFF
        n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
        n = (n ^ (n >> 16)) & 0xFFFFFFFF
        return (n.astype(np.float64) / 4294967295.0) * 2.0 - 1.0

    c000 = h(i0[..., 0], i0[..., 1], i0[..., 2])
    c100 = h(i0[..., 0] + 1, i0[..., 1], i0[..., 2])
    c010 = h(i0[..., 0], i0[..., 1] + 1, i0[..., 2])
    c110 = h(i0[..., 0] + 1, i0[..., 1] + 1, i0[..., 2])
    c001 = h(i0[..., 0], i0[..., 1], i0[..., 2] + 1)
    c101 = h(i0[..., 0] + 1, i0[..., 1], i0[..., 2] + 1)
    c011 = h(i0[..., 0], i0[..., 1] + 1, i0[..., 2] + 1)
    c111 = h(i0[..., 0] + 1, i0[..., 1] + 1, i0[..., 2] + 1)

    c00 = c000 * (1 - u[..., 0]) + c100 * u[..., 0]
    c10 = c010 * (1 - u[..., 0]) + c110 * u[..., 0]
    c01 = c001 * (1 - u[..., 0]) + c101 * u[..., 0]
    c11 = c011 * (1 - u[..., 0]) + c111 * u[..., 0]
    c0 = c00 * (1 - u[..., 1]) + c10 * u[..., 1]
    c1 = c01 * (1 - u[..., 1]) + c11 * u[..., 1]
    return c0 * (1 - u[..., 2]) + c1 * u[..., 2]


# ---------------------------------------------------------------------------
# Body gutter cleanup & 360-degree collar sampler
# ---------------------------------------------------------------------------

def clean_body_gutters(tex_path: Path, body_cov: np.ndarray):
    """Remove dark 1px UV-island border lines without altering interior body shading."""
    img = np.array(Image.open(tex_path).convert("RGB"), dtype=np.float32)
    # Interior pixels are valid unless they are pure dark outline artifact pixels on the boundary
    interior = erode_mask(body_cov, 1)
    luma = 0.299 * img[..., 0] + 0.587 * img[..., 1] + 0.114 * img[..., 2]
    # Dark black outline pixels sit at luma < 45 outside the strictly interior area
    valid = interior | (body_cov & (luma > 55.0))
    # Also catch any isolated dark 1px border speck right on the rim of body_cov
    cleaned = dilate_rgb(img, valid, iters=20)
    # Keep strictly interior pixels untouched so we never alter hands/abs/nipples/traps!
    out = np.where(valid[..., None], img, cleaned)
    Image.fromarray(np.clip(np.round(out), 0, 255).astype(np.uint8), "RGB").save(str(tex_path))
    return out


def sample_collar_profile(
    body_rgb: np.ndarray,
    body_pos: np.ndarray,
    body_uv: np.ndarray,
    collar_b_idx: np.ndarray,
    head_pos: np.ndarray,
    collar_h_idx: np.ndarray,
):
    """
    Build a smooth, 360-degree periodic RGB and Y-height profile along the neck collar
    by sampling the cleaned body texture at every collar vertex.
    """
    H, W, _ = body_rgb.shape
    cp = body_pos[collar_b_idx]
    center_xz = cp[:, [0, 2]].mean(axis=0)

    angles = np.arctan2(cp[:, 0] - center_xz[0], cp[:, 2] - center_xz[1])
    ys = head_pos[collar_h_idx, 1]

    cols = np.zeros((len(collar_b_idx), 3), dtype=np.float64)
    for k, bi in enumerate(collar_b_idx):
        u, v = body_uv[bi]
        # Bilinear sample on body texture
        fx = np.clip(u * (W - 1), 0, W - 1.001)
        fy = np.clip(v * (H - 1), 0, H - 1.001)
        x0, y0 = int(fx), int(fy)
        tx, ty = fx - x0, fy - y0
        c = (
            body_rgb[y0, x0] * (1 - tx) * (1 - ty)
            + body_rgb[y0, x0 + 1] * tx * (1 - ty)
            + body_rgb[y0 + 1, x0] * (1 - tx) * ty
            + body_rgb[y0 + 1, x0 + 1] * tx * ty
        )
        cols[k] = c

    def eval_profile(theta: np.ndarray, sigma_rad: float = 0.24):
        # Angular distance wrapped to [-pi, pi]
        diff = np.angle(np.exp(1j * (theta[..., None] - angles[None, ...])))
        w = np.exp(-0.5 * (diff / sigma_rad) ** 2)
        w /= np.maximum(w.sum(axis=-1, keepdims=True), 1e-12)
        col_out = np.tensordot(w, cols, axes=([-1], [0]))
        y_out = np.tensordot(w, ys, axes=([-1], [0]))
        return col_out, y_out

    return center_xz, eval_profile


# ---------------------------------------------------------------------------
# Head & neck 3D shading polish
# ---------------------------------------------------------------------------

def warm_shade(base_rgb: np.ndarray, delta: np.ndarray) -> np.ndarray:
    """
    Apply realistic human-skin lighting/shading delta (in roughly [-0.25, +0.20]):
    - Shadows shift subtly warmer/rosier (less green/blue drop than linear grey)
      to mimic subsurface scattering like SvR skin textures.
    - Highlights lift cleanly without washing out into chalky white.
    """
    neg = np.minimum(delta, 0.0)
    pos = np.maximum(delta, 0.0)
    # Channel multipliers for warm SSS shadows vs clean highlights
    # R drops least in shadow; G & B drop slightly more -> rich warm skin shadow
    scale = np.stack(
        [
            1.0 + neg * 0.92 + pos * 0.95,
            1.0 + neg * 1.12 + pos * 1.02,
            1.0 + neg * 1.16 + pos * 1.00,
        ],
        axis=-1,
    )
    return base_rgb * scale


def polish_head_texture(
    sex: str,
    head_tex_path: Path,
    body_rgb: np.ndarray,
    head_pos: np.ndarray,
    head_uv: np.ndarray,
    head_idx: np.ndarray,
    body_pos: np.ndarray,
    body_uv: np.ndarray,
    collar_b_idx: np.ndarray,
    collar_h_idx: np.ndarray,
):
    is_female = sex == "female"
    orig = np.array(Image.open(head_tex_path).convert("RGB"), dtype=np.float64)
    H, W, _ = orig.shape

    head_nrm = compute_welded_normals(head_pos, head_idx)
    pos_map, nrm_map, cov = rasterize_uv_3d(head_pos, head_nrm, head_uv, head_idx, size=W)

    center_xz, eval_collar = sample_collar_profile(
        body_rgb, body_pos, body_uv, collar_b_idx, head_pos, collar_h_idx
    )

    x = pos_map[..., 0]
    y = pos_map[..., 1]
    z = pos_map[..., 2]
    ax = np.abs(x)
    nx = nrm_map[..., 0]
    ny = nrm_map[..., 1]
    nz = nrm_map[..., 2]

    # Measure key skin tones from the untouched front face & temples
    fh_mask = cov & (ax < 0.042) & (y > 1.668) & (y < 1.705) & (z > 0.055)
    cheek_mask = cov & (ax > 0.048) & (ax < 0.070) & (y > 1.590) & (y < 1.645) & (z > 0.015) & (z < 0.050)
    forehead_rgb = np.median(orig[fh_mask], axis=0)
    cheek_rgb = np.median(orig[cheek_mask], axis=0)

    # Collar angle & exact body collar RGB + Y-height at every pixel's azimuth
    theta = np.arctan2(x - center_xz[0], z - center_xz[1])
    collar_rgb_raw, collar_y = eval_collar(theta, sigma_rad=0.22)
    # Mild left-right symmetry on collar tint (70% raw, 30% mirrored) to remove micro-asymmetry while keeping exact match
    collar_rgb_sym, _ = eval_collar(-theta, sigma_rad=0.22)
    collar_rgb = 0.85 * collar_rgb_raw + 0.15 * collar_rgb_sym

    # Also evaluate average back-collar color to anchor the skull base tone naturally to the upper back
    back_collar_rgb = eval_collar(np.array([math.pi]), sigma_rad=0.35)[0][0]
    side_collar_rgb = 0.5 * (
        eval_collar(np.array([math.pi / 2]), sigma_rad=0.35)[0][0]
        + eval_collar(np.array([-math.pi / 2]), sigma_rad=0.35)[0][0]
    )

    # Height above the neck collar at this azimuth
    h_above_collar = y - collar_y

    # ------------------------------------------------------------------
    # 1. Build clean 3D polish mask:
    #    - 0.0 on the front face (eyes/nose/mouth/cheeks/front forehead) & outer ears
    #    - 1.0 on the back of skull, top/crown behind forehead, sides behind ears,
    #      entire back & sides of neck, and lower front throat approaching collar
    # ------------------------------------------------------------------
    # Back & top of skull behind face plane (smooth feather from z = 0.048 -> 0.008)
    back_skull_w = 1.0 - smoothstep(-0.005, 0.045, z)
    # Upper crown / top of forehead (blends cleanly above y = 1.695)
    crown_w = smoothstep(1.692, 1.722, y) * (1.0 - smoothstep(0.045, 0.088, z))
    # Back and sides of neck (below jaw/ear level: y < 1.595)
    neck_side_back_w = (1.0 - smoothstep(1.560, 1.598, y)) * (1.0 - smoothstep(0.008, 0.048, z))
    # Front throat near collar (blends lower throat smoothly into body collar without touching chin)
    throat_collar_w = (1.0 - smoothstep(0.004, 0.042, h_above_collar))
    # Also clean the muddy area right under/behind the ear lobe & posterior jaw corner
    behind_jaw_w = (
        (1.0 - smoothstep(1.562, 1.608, y))
        * smoothstep(0.026, 0.052, ax)
        * (1.0 - smoothstep(0.020, 0.052, z))
    )

    polish_w = np.maximum.reduce([back_skull_w, crown_w, neck_side_back_w, throat_collar_w, behind_jaw_w])

    # Protect the sculpted outer/front ear texture (keep ear detail crisp!)
    # Ears live at |x| in [0.068, 0.090], y in [1.592, 1.658], z in [-0.032, 0.004]
    ear_front_protect = (
        smoothstep(0.068, 0.075, ax)
        * smoothstep(1.590, 1.600, y)
        * (1.0 - smoothstep(1.650, 1.662, y))
        * smoothstep(-0.030, -0.020, z)
        * (1.0 - smoothstep(0.000, 0.012, z))
        * smoothstep(-0.25, 0.15, nz)  # only protect front/outer ear surface, NOT the back of the ear!
    )
    polish_w = polish_w * (1.0 - 0.92 * ear_front_protect)
    # Lock collar boundary strictly to 1.0 so collar seam is always seamless
    collar_lock = 1.0 - smoothstep(0.002, 0.016, h_above_collar)
    polish_w = np.maximum(polish_w, collar_lock)
    polish_w = np.clip(polish_w, 0.0, 1.0)

    # ------------------------------------------------------------------
    # 2. Synthesize base skin color in 3D (smoothly bridging collar <-> skull <-> face)
    # ------------------------------------------------------------------
    # Skull neutral midtone anchored to the real upper-back & forehead warmth (NOT washed-out pale!)
    if is_female:
        skull_mid = 0.52 * back_collar_rgb + 0.36 * forehead_rgb + 0.12 * cheek_rgb
    else:
        skull_mid = 0.58 * back_collar_rgb + 0.30 * forehead_rgb + 0.12 * cheek_rgb

    # Vertical blend from exact body collar up to skull neutral tone
    # Collar stays 100% locked at h=0, smoothly reaching skull_mid by h=0.065m
    t_vert = smoothstep(0.006, 0.072, h_above_collar)
    base_col = collar_rgb * (1.0 - t_vert[..., None]) + skull_mid[None, None, :] * t_vert[..., None]

    # Subtle front-to-back continuity: as z approaches forehead/temple (+z), lean slightly toward forehead/cheek
    t_fwd_top = smoothstep(-0.01, 0.06, z) * smoothstep(1.65, 1.72, y)
    base_col = base_col * (1.0 - 0.35 * t_fwd_top[..., None]) + forehead_rgb[None, None, :] * (0.35 * t_fwd_top[..., None])

    # ------------------------------------------------------------------
    # 3. Synthesize 3D anatomical shading (fades strictly to 0 at collar boundary!)
    # ------------------------------------------------------------------
    # Attenuate all synthetic shading to 0 right at the collar so collar RGB matches body exactly
    collar_fade = smoothstep(0.002, 0.022, h_above_collar)
    # Strength multiplier: slightly more sculpted on Male, softer/smoother on Female
    sculpt = 0.62 if is_female else 1.0

    # (a) Cranial dome / studio-wrap shading (makes the bald skull look truly round in 3D)
    skull_region = smoothstep(1.562, 1.615, y)
    # Overhead key lift on top crown (ny > 0.30), gentle wrap darkening around sides & lower occiput
    crown_lift = (0.075 if not is_female else 0.058) * smoothstep(0.22, 0.92, ny) * skull_region
    lower_occiput_wrap = -(0.115 if not is_female else 0.085) * smoothstep(-0.02, -0.78, ny) * skull_region
    # Gentle lateral/rear spherical falloff so silhouette edges have depth like the front face & upper back
    rear_wrap = -(0.045 if not is_female else 0.032) * smoothstep(-0.18, -0.95, nz) * (1.0 - smoothstep(0.50, 0.92, ny)) * skull_region
    side_wrap = -(0.072 if not is_female else 0.052) * smoothstep(0.38, 0.95, np.abs(nx)) * (1.0 - smoothstep(0.60, 0.92, ny)) * skull_region

    # (b) Sub-occipital hollow (natural tuck right where the back of the skull meets the nape)
    occip_y = 1.576 if not is_female else 1.582
    sub_occipital = (
        -0.098
        * sculpt
        * gauss(y, occip_y, 0.022)
        * smoothstep(-0.025, -0.065, z)
        * (1.0 - smoothstep(0.045, 0.075, ax))
    )

    # (c) Back-of-neck cervical nuchal furrow + flanking splenius/trapezius columns
    neck_back_env = (
        smoothstep(1.495, 1.522, y)
        * (1.0 - smoothstep(1.580, 1.610, y))
        * smoothstep(-0.028, -0.068, z)
    )
    nuchal_furrow = -0.092 * sculpt * gauss(x, 0.0, 0.0135) * neck_back_env
    # Flanking muscle columns (splenius capitis / upper trapezius insertion)
    trap_columns = 0.046 * sculpt * gauss(ax, 0.028, 0.014) * neck_back_env

    # (d) Side-of-neck anatomy: behind-ear mastoid shadow, subtle SCM ridge & posterior hollow
    # Mastoid / behind-ear shadow tucked cleanly behind both ears
    behind_ear = (
        -0.088
        * sculpt
        * gauss(y, 1.602, 0.024)
        * gauss(z, -0.032, 0.016)
        * smoothstep(0.046, 0.068, ax)
    )
    # Sternocleidomastoid diagonal line: from mastoid (y=1.59, z=-0.022) down-forward toward sternum (y=1.49, z=+0.018)
    t_scm = np.clip((y - 1.495) / 0.095, 0.0, 1.0)
    z_scm = 0.016 * (1.0 - t_scm) - 0.024 * t_scm
    scm_env = (
        smoothstep(1.500, 1.520, y)
        * (1.0 - smoothstep(1.575, 1.600, y))
        * smoothstep(0.032, 0.052, ax)
        * (1.0 - smoothstep(0.072, 0.088, ax))
    )
    scm_ridge = 0.036 * sculpt * gauss(z, z_scm, 0.011) * scm_env
    scm_hollow = -0.054 * sculpt * gauss(z, z_scm - 0.022, 0.014) * scm_env

    # (e) Clean under-jaw / submandibular shadow on the sides of the neck (replaces muddy streaks)
    under_jaw = (
        -0.055
        * sculpt
        * gauss(y, 1.556, 0.014)
        * smoothstep(0.022, 0.050, ax)
        * smoothstep(-0.020, 0.018, z)
        * (1.0 - smoothstep(0.038, 0.060, z))
    )

    # (f) Subtle front-throat clavicle hollow near collar
    front_throat = (
        -0.030
        * sculpt
        * gauss(y, 1.505, 0.018)
        * gauss(x, 0.0, 0.022)
        * smoothstep(0.005, 0.035, z)
    )

    # (g) Seamless 3D skin micro-grain & subtle tonal mottle (eliminates flat plastic look)
    n_fine = value_noise_3d(pos_map, freq=340.0, seed=11 if not is_female else 23)
    n_med = value_noise_3d(pos_map, freq=95.0, seed=37 if not is_female else 53)
    n_warm = value_noise_3d(pos_map, freq=65.0, seed=71 if not is_female else 89)
    grain_amp = 0.012 if is_female else 0.016
    grain_delta = (n_fine * 0.55 + n_med * 0.45) * grain_amp

    total_delta = (
        crown_lift
        + lower_occiput_wrap
        + rear_wrap
        + side_wrap
        + sub_occipital
        + nuchal_furrow
        + trap_columns
        + behind_ear
        + scm_ridge
        + scm_hollow
        + under_jaw
        + front_throat
        + grain_delta
    ) * collar_fade

    synth_rgb = warm_shade(base_col, total_delta)
    # Very subtle warm/rosy undertone variation in 3D so skin feels organic
    undertone = (n_warm * (0.008 if is_female else 0.011) * collar_fade)[..., None]
    synth_rgb = synth_rgb * (1.0 + undertone * np.array([1.2, -0.35, -0.65])[None, None, :])

    # ------------------------------------------------------------------
    # 4. Blend polished 3D region seamlessly with untouched front face
    # ------------------------------------------------------------------
    # Slight feather smoothing of polish_w in UV space inside coverage to avoid any stairstep
    pw_img = Image.fromarray(np.clip(polish_w * 255.0, 0, 255).astype(np.uint8), "L")
    pw_smooth = np.array(pw_img.filter(ImageFilter.GaussianBlur(radius=1.5)), dtype=np.float64) / 255.0
    # Re-enforce strict collar lock after blur
    pw_final = np.maximum(pw_smooth, collar_lock)
    # Re-enforce ear front protection after blur
    pw_final = np.clip(pw_final * (1.0 - 0.85 * ear_front_protect), 0.0, 1.0)
    pw_final = np.maximum(pw_final, collar_lock)

    blended = orig * (1.0 - pw_final[..., None]) + synth_rgb * pw_final[..., None]
    # Clean outward dilation into unused UV background (eliminates mipmap seam bleeding)
    final_rgb = dilate_rgb(blended.astype(np.float32), cov, iters=24)

    Image.fromarray(np.clip(np.round(final_rgb), 0, 255).astype(np.uint8), "RGB").save(str(head_tex_path))
    return final_rgb, head_pos, head_uv, collar_b_idx, collar_h_idx


def report_seams(label: str, head_rgb: np.ndarray, body_rgb: np.ndarray, h_pos, h_uv, b_pos, b_uv, collar_b, collar_h):
    def samp(arr, u, v):
        H, W, _ = arr.shape
        x = int(np.clip(round(float(u) * (W - 1)), 0, W - 1))
        y = int(np.clip(round(float(v) * (H - 1)), 0, H - 1))
        return arr[y, x].astype(np.float64)

    groups = defaultdict(list)
    for i, p in enumerate(h_pos):
        groups[(round(float(p[0]), 4), round(float(p[1]), 4), round(float(p[2]), 4))].append(i)
    back_seam_diffs = []
    for vs in groups.values():
        if len(vs) > 1 and h_pos[vs[0], 2] < 0.02:
            cols = [samp(head_rgb, h_uv[v, 0], h_uv[v, 1]) for v in vs]
            d = max(np.linalg.norm(cols[a] - cols[b]) for a in range(len(cols)) for b in range(a + 1, len(cols)))
            back_seam_diffs.append(d)

    c_diffs = []
    for bi, hi in zip(collar_b, collar_h):
        cb = samp(body_rgb, b_uv[bi, 0], b_uv[bi, 1])
        ch = samp(head_rgb, h_uv[hi, 0], h_uv[hi, 1])
        c_diffs.append(float(np.linalg.norm(cb - ch)))

    print(
        f"[{label}] Back/neck UV seam max={max(back_seam_diffs):.2f} mean={np.mean(back_seam_diffs):.2f} | "
        f"Collar body<->head max={max(c_diffs):.2f} mean={np.mean(c_diffs):.2f}"
    )


def main():
    manifest = json.loads((UNIFIED / "manifest.json").read_text())
    collar_b = np.array(manifest["neckCollar"]["bodyVertexIndices"], dtype=np.int32)
    collar_h = np.array(manifest["neckCollar"]["headVertexIndices"], dtype=np.int32)

    b_pos_m, b_uv, b_idx = read_largest_prim(UNIFIED / "base_body.glb")
    h_pos_m, h_uv, h_idx = read_largest_prim(UNIFIED / "base_head.glb")

    b_pos_f = apply_morph_json(b_pos_m, UNIFIED / "morphs/body/female_base.json")
    h_pos_f = apply_morph_json(h_pos_m, UNIFIED / "morphs/head/female_base.json")

    # Rasterize body UV coverage once (shared topology/UVs)
    b_nrm_m = compute_welded_normals(b_pos_m, b_idx)
    _, _, b_cov = rasterize_uv_3d(b_pos_m, b_nrm_m, b_uv, b_idx, size=512)

    # 1. Clean 1px black UV-gutter borders on all 6 body skin textures
    male_body_rgb = clean_body_gutters(TEX / "base_body_skin.png", b_cov)
    clean_body_gutters(TEX / "base_body_skin_soft.png", b_cov)
    clean_body_gutters(TEX / "base_body_skin_ripped.png", b_cov)

    female_body_rgb = clean_body_gutters(TEX / "base_body_skin_female.png", b_cov)
    clean_body_gutters(TEX / "base_body_skin_female_soft.png", b_cov)
    clean_body_gutters(TEX / "base_body_skin_female_ripped.png", b_cov)

    # 2. Polish Male & Female head/neck textures
    male_head_rgb, *_ = polish_head_texture(
        "male",
        TEX / "base_head_skin.png",
        male_body_rgb,
        h_pos_m,
        h_uv,
        h_idx,
        b_pos_m,
        b_uv,
        collar_b,
        collar_h,
    )
    female_head_rgb, *_ = polish_head_texture(
        "female",
        TEX / "base_head_skin_female.png",
        female_body_rgb,
        h_pos_f,
        h_uv,
        h_idx,
        b_pos_f,
        b_uv,
        collar_b,
        collar_h,
    )

    report_seams("MALE", male_head_rgb, male_body_rgb, h_pos_m, h_uv, b_pos_m, b_uv, collar_b, collar_h)
    report_seams("FEMALE", female_head_rgb, female_body_rgb, h_pos_f, h_uv, b_pos_f, b_uv, collar_b, collar_h)
    print("DONE polishing unified base male & female head/neck textures.")


if __name__ == "__main__":
    main()
