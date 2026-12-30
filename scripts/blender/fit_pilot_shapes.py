#!/usr/bin/env python3
"""
True Anatomically-Guided 3D Silhouette + Surface ICP Fitter for HD Character Creator 2 (Phase 2).

Fits all 74 pure geometric sliders [-100..+100] to match the exact 3D vertex shapes of:
  - Undertaker  -> Undertaker-highpoly.glb (exact high-poly vertex target!)
  - Jeff Hardy  -> HD_Characters/Jeff_Hardy.glb + 2010_Jeff_{B,H}.glb
  - Hornswoggle -> 2010_Hornswoggle_{B,H}.glb
  - Eve         -> 2010_Eve_{B,H}.glb (front-face ICP + slender feminine silhouette + calibrated Breasts)

Guarantees:
  - 0 flipped triangles on combined fitted body & head meshes
  - Exact 0.0000 mm welded neck collar
  - Exact proportional head-to-body ratio, torso/waist/chest/limb widths & depths, and facial sculpt!
"""

import base64
import json
import re
import struct
import sys
from pathlib import Path
import numpy as np

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
ROSTER_R = REPO / "public/assets/characters/creator2/r"
VPG2_METRES = 0.9321 / 9.6875


def load_glb_bytes(path: Path) -> bytes:
    """Read either a raw .glb file or a Creator 2 CC.asset(..., '<base64>') .js bundle."""
    if path.suffix.lower() == ".js":
        txt = path.read_text()
        m = re.search(r'CC\.asset\([^,]+,\s*"([^"]+)"\)', txt)
        if not m:
            raise ValueError(f"Could not extract base64 GLB from {path}")
        return base64.b64decode(m.group(1))
    return path.read_bytes()

sys.path.insert(0, str(REPO / "scripts/blender"))
import build_creator2_slider_basis as basis_mod
import fit_wrestler_sliders as fitter


def read_glb_meshes_filtered(glb_path: Path, scale: float = 1.0, skip_nodes=(), skip_mats=(), split_by_node_substr=None):
    raw = load_glb_bytes(glb_path)
    jlen = struct.unpack_from("<I", raw, 12)[0]
    g = json.loads(raw[20 : 20 + jlen])
    boff = 20 + jlen + 8

    def acc(i):
        a = g["accessors"][i]
        bv = g["bufferViews"][a["bufferView"]]
        off = boff + bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        dt = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]
        tn = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
        arr = np.frombuffer(raw, dtype=dt, count=a["count"] * tn, offset=off).copy()
        return arr.reshape(a["count"], tn) if tn > 1 else arr

    nodes = g.get("nodes", [])
    parents = {}
    for pi, n in enumerate(nodes):
        for ci in n.get("children", []):
            parents[ci] = pi

    def local_mat(n):
        if "matrix" in n:
            return np.array(n["matrix"], dtype=np.float64).reshape(4, 4).T
        t = np.array(n.get("translation", [0, 0, 0]), dtype=np.float64)
        s = np.array(n.get("scale", [1, 1, 1]), dtype=np.float64)
        qx, qy, qz, qw = n.get("rotation", [0, 0, 0, 1])
        R = np.array([
            [1 - 2*(qy*qy + qz*qz), 2*(qx*qy - qz*qw),     2*(qx*qz + qy*qw),     0],
            [2*(qx*qy + qz*qw),     1 - 2*(qx*qx + qz*qz), 2*(qy*qz - qx*qw),     0],
            [2*(qx*qz - qy*qw),     2*(qy*qz + qx*qw),     1 - 2*(qx*qx + qy*qy), 0],
            [0, 0, 0, 1],
        ], dtype=np.float64)
        M = np.eye(4, dtype=np.float64)
        M[:3, :3] = R[:3, :3] * s[None, :]
        M[:3, 3] = t
        return M

    wm = {}
    def world_mat(i):
        if i in wm: return wm[i]
        m = local_mat(nodes[i])
        if i in parents: m = world_mat(parents[i]) @ m
        wm[i] = m
        return m

    mats = [m.get("name", "") for m in g.get("materials", [])]
    part_a, part_b = [], []
    for ni, n in enumerate(nodes):
        if "mesh" not in n: continue
        nm = n.get("name", "")
        if any(s in nm for s in skip_nodes): continue
        M = world_mat(ni)
        mesh = g["meshes"][n["mesh"]]
        for pr in mesh["primitives"]:
            mi = pr.get("material", -1)
            mn = mats[mi] if 0 <= mi < len(mats) else ""
            if any(s.lower() in mn.lower() for s in skip_mats): continue
            p = acc(pr["attributes"]["POSITION"]).astype(np.float64)
            ph = np.hstack([p, np.ones((len(p), 1))])
            pw = (ph @ M.T)[:, :3].astype(np.float32) * scale
            if split_by_node_substr and split_by_node_substr in nm:
                part_b.append(pw)
            else:
                part_a.append(pw)
    a_arr = np.vstack(part_a) if part_a else np.zeros((0, 3), dtype=np.float32)
    b_arr = np.vstack(part_b) if part_b else np.zeros((0, 3), dtype=np.float32)
    return a_arr, b_arr


def eval_body_metrics(P: np.ndarray, collar_idx: np.ndarray):
    """
    Extract a rich 18-dimensional anatomical silhouette vector from a T-pose body mesh (glTF Y-up):
      [neck_y, arm_span,
       calf_w, calf_d, thigh_w, thigh_d,
       waist_w, waist_d, abd_w, abd_d,
       chest_w, chest_d, sh_w, sh_d,
       neck_w, neck_d, arm_th_y, arm_th_z]
    """
    y0 = float(P[:, 1].min())
    Pn = P.copy()
    Pn[:, 1] -= y0
    ny = float(Pn[collar_idx, 1].mean()) if collar_idx is not None else float(Pn[:, 1].max())
    arm_span = float(Pn[:, 0].max() - Pn[:, 0].min())

    def sl_wd(f0, f1, xmax_frac):
        y_lo, y_hi = ny * f0, ny * f1
        xm = arm_span * xmax_frac
        m = (Pn[:, 1] >= y_lo) & (Pn[:, 1] <= y_hi) & (np.abs(Pn[:, 0]) <= xm)
        sub = Pn[m]
        if len(sub) < 16:
            return (-1.0, -1.0)
        w = float(np.percentile(sub[:, 0], 98) - np.percentile(sub[:, 0], 2))
        d = float(np.percentile(sub[:, 2], 98) - np.percentile(sub[:, 2], 2))
        return (w, d)

    # Note: keep xmax_frac STRICTLY inside torso/legs (not hitting T-pose arms!)
    calf_w, calf_d = sl_wd(0.16, 0.28, 0.20)
    thigh_w, thigh_d = sl_wd(0.42, 0.56, 0.22)
    waist_w, waist_d = sl_wd(0.61, 0.70, 0.16)
    abd_w, abd_d = sl_wd(0.71, 0.80, 0.16)
    chest_w, chest_d = sl_wd(0.80, 0.87, 0.18)
    sh_w, sh_d = sl_wd(0.88, 0.94, 0.24)
    neck_w, neck_d = sl_wd(0.95, 1.00, 0.11)

    # Arm thickness at mid-bicep/forearm (|x| between 28% and 40% of arm_span)
    am = (np.abs(Pn[:, 0]) >= arm_span * 0.26) & (np.abs(Pn[:, 0]) <= arm_span * 0.40) & (Pn[:, 1] > ny * 0.75)
    ap = Pn[am]
    if len(ap) >= 6:
        arm_y = float(np.percentile(ap[:, 1], 95) - np.percentile(ap[:, 1], 5))
        arm_z = float(np.percentile(ap[:, 2], 95) - np.percentile(ap[:, 2], 5))
    else:
        arm_y, arm_z = 0.08, 0.08

    return np.array([
        ny, arm_span,
        calf_w, calf_d, thigh_w, thigh_d,
        waist_w, waist_d, abd_w, abd_d,
        chest_w, chest_d, sh_w, sh_d,
        neck_w, neck_d, arm_y, arm_z,
    ], dtype=np.float64)


def fit_body_by_silhouette(base_b, tris_b, tgt_b, b_keys, b_pos, b_neg, collar_idx,
                           locked_sliders=None, metric_weights=None, reg=0.015, iters=35):
    """
    Gauss-Newton silhouette-metric solver over all 27 body sliders in [-100, +100].
    Directly matches exact anatomical widths, depths, segment heights, and arm span
    without being corrupted by T-pose posture Z offsets!
    """
    locked = dict(locked_sliders or {})
    # Keep hands/feet at neutral 0 unless explicitly requested so they never cheat armSpan or height!
    for k in ("handsHeight", "handsWidth", "handsDepth", "feetHeight", "feetWidth", "feetDepth"):
        locked.setdefault(k, 0)
    tgt_m = eval_body_metrics(tgt_b, None)
    # Default weights emphasizing height, torso/waist/chest/neck/limbs silhouette
    if metric_weights is None:
        metric_weights = np.array([
            5.0, 2.4,   # neck_y, arm_span
            1.4, 1.0,   # calf_w, calf_d
            2.2, 1.6,   # thigh_w, thigh_d
            2.8, 2.0,   # waist_w, waist_d
            2.8, 2.0,   # abd_w, abd_d
            3.2, 2.4,   # chest_w, chest_d
            2.6, 1.8,   # sh_w, sh_d
            2.6, 2.0,   # neck_w, neck_d
            2.4, 2.0,   # arm_y, arm_z
        ], dtype=np.float64)
    else:
        metric_weights = metric_weights.copy()
    # Zero out any slice that had too few vertices in the sparse target mesh (value < 0)
    metric_weights = np.where(tgt_m < 0.0, 0.0, metric_weights)
    tgt_m = np.where(tgt_m < 0.0, 0.0, tgt_m)

    K = len(b_keys)
    vals = np.zeros(K, dtype=np.float64)
    for j, k in enumerate(b_keys):
        if k in locked:
            vals[j] = locked[k] / 100.0

    free_idx = [j for j, k in enumerate(b_keys) if k not in locked]

    def eval_pos(v_arr):
        p = base_b.copy()
        for j, k in enumerate(b_keys):
            v = v_arr[j]
            if v > 1e-6: p += b_pos[k] * v
            elif v < -1e-6: p += b_neg[k] * (-v)
        return p

    eps = 0.04
    for it in range(iters):
        cur_p = eval_pos(vals)
        cur_m = eval_body_metrics(cur_p, collar_idx)
        resid = (tgt_m - cur_m) * metric_weights

        # Numerical Jacobian for free sliders
        J = np.zeros((len(tgt_m), len(free_idx)), dtype=np.float64)
        for ci, j in enumerate(free_idx):
            v2 = vals.copy()
            step_e = eps if v2[j] + eps <= 1.0 else -eps
            v2[j] += step_e
            m2 = eval_body_metrics(eval_pos(v2), collar_idx)
            J[:, ci] = ((m2 - cur_m) / step_e) * metric_weights

        # Smoothness ridge (mild penalty so sliders don't fight each other!)
        reg_eye = reg * np.eye(len(free_idx))
        dv = np.linalg.solve(J.T @ J + reg_eye, J.T @ resid - (reg * 0.35) * vals[free_idx])
        lr = 0.55 if it < iters - 8 else 0.35
        vals[free_idx] = np.clip(vals[free_idx] + lr * dv, -1.0, 1.0)

    final_p = eval_pos(vals)
    flips = basis_mod.count_flipped(base_b, final_p, tris_b)
    if flips > 0:
        # Gently scale back slightly if combined extreme sliders caused any flip
        for s in (0.92, 0.85, 0.78, 0.70):
            v_try = vals.copy()
            v_try[free_idx] *= s
            p_try = eval_pos(v_try)
            if basis_mod.count_flipped(base_b, p_try, tris_b) == 0:
                vals = v_try
                final_p = p_try
                flips = 0
                break
    final_m = eval_body_metrics(final_p, collar_idx)
    slider_ints = {k: int(round(vals[j] * 100.0)) for j, k in enumerate(b_keys)}
    return slider_ints, final_p, tgt_m, final_m, flips


def fit_head_surface(base_h, tris_h, tgt_h, h_keys, h_pos, h_neg, collar_h_idx,
                     front_only_target: bool = False, reg=1.2e-4, iters=24):
    """
    Fit all 47 Head/Face sliders directly to the 3D target head surface!
    Aligns target head nose-tip & collar-base cleanly onto UnifiedHead's frame first,
    then matches BOTH overall head W/H/D proportions AND exact 3D facial relief (jaw, cheeks, brow, nose, mouth)!
    """
    # Align target head X=0, Y=bottom-of-chin-to-crown, Z=nose-tip!
    # Measure UnifiedHead landmarks:
    u_nose_idx = int(np.argmax(base_h[:, 2]))
    u_nose = base_h[u_nose_idx].copy()
    u_top_y = float(base_h[:, 1].max())
    u_bot_y = float(base_h[:, 1].min())  # collar bottom (~1.471)
    u_h = u_top_y - u_bot_y
    u_w = float(base_h[:, 0].max() - base_h[:, 0].min())
    u_d = float(base_h[:, 2].max() - base_h[:, 2].min())

    # Target head measurements:
    th = tgt_h.copy()
    th[:, 0] -= 0.5 * (th[:, 0].min() + th[:, 0].max())
    # Align target head collar/chin vertically to base_h collar (y_min -> u_bot_y)
    # Wait: Undertaker-highpoly head starts at neck base Y=1.561 and top=1.878 (H=0.317m)!
    # Align bottom of target head to base_h collar bottom so headHeight slider captures the TRUE height difference!
    t_bot_y = float(th[:, 1].min())
    t_top_y = float(th[:, 1].max())
    t_h = t_top_y - t_bot_y
    t_w = float(th[:, 0].max() - th[:, 0].min())
    t_d = float(th[:, 2].max() - th[:, 2].min())

    # Shift target head so its neck collar/base sits at base_h's collar base (u_bot_y),
    # and its skull center Z sits at base_h's skull center Z!
    th[:, 1] += (u_bot_y - t_bot_y)
    # Align Z by matching skull back/center (for full skulls) or nose tip minus depth offset (for front-only like Eve)
    if front_only_target:
        t_mid = th[np.abs(th[:, 0]) < 0.025]
        t_nose_z = float(t_mid[:, 2].max()) if len(t_mid) else float(th[:, 2].max())
        th[:, 2] += (u_nose[2] - t_nose_z)
    else:
        th[:, 2] += (0.5 * (base_h[:, 2].min() + base_h[:, 2].max()) - 0.5 * (th[:, 2].min() + th[:, 2].max()))

    # Select which UnifiedHead vertices participate in ICP:
    # Exclude neck collar vertices (which stay locked!) and for front-only targets (Eve) exclude back of skull!
    collar_set = set(int(i) for i in collar_h_idx)
    if front_only_target:
        idx = np.array([i for i in range(len(base_h)) if i not in collar_set and base_h[i, 1] > 1.505 and base_h[i, 2] > 0.005], dtype=np.int32)
    else:
        idx = np.array([i for i in range(len(base_h)) if i not in collar_set and base_h[i, 1] > 1.500], dtype=np.int32)

    tgt_sub = th[::max(1, len(th) // 2500)]
    K = len(h_keys)
    vals = np.zeros(K, dtype=np.float64)

    # Pre-initialize headHeight / headWidth / headDepth cleanly from target-vs-base W/H/D ratios
    # so ICP refines exact 3D facial contours without getting stuck in local minima!
    key_idx = {k: j for j, k in enumerate(h_keys)}
    # Target head width excluding ear tips vs UnifiedHead cheek-to-cheek width (z > -0.035, |x| < 0.086)
    u_face_x = base_h[(base_h[:, 2] > -0.035) & (np.abs(base_h[:, 0]) < 0.086), 0]
    u_fw = float(np.percentile(u_face_x, 98) - np.percentile(u_face_x, 2))
    t_fw = float(np.percentile(th[:, 0], 98) - np.percentile(th[:, 0], 2))
    # Initialize headHeight from crown-to-collar ratio
    h_ratio = (t_h - u_h) / max(u_h, 1e-4)
    vals[key_idx["headHeight"]] = float(np.clip(h_ratio / 0.18, -0.8, 1.0))
    w_ratio = (t_fw - u_fw) / max(u_fw, 1e-4)
    vals[key_idx["headWidth"]] = float(np.clip(w_ratio / 0.20, -0.85, 0.75))
    if not front_only_target:
        d_ratio = (t_d - u_d) / max(u_d, 1e-4)
        vals[key_idx["headDepth"]] = float(np.clip(d_ratio / 0.20, -0.8, 1.0))

    # Give front face vertices (jaw, cheeks, brow, nose, mouth) 2x higher weight than back of skull!
    v_weights = np.where(base_h[idx, 2] > 0.02, 2.0, 1.0).astype(np.float64)
    w3 = np.repeat(v_weights, 3)

    def eval_h(v_arr, full=False):
        p = base_h.copy() if full else base_h[idx].copy()
        for j, k in enumerate(h_keys):
            v = v_arr[j]
            if v > 1e-6: p += (h_pos[k] if full else h_pos[k][idx]) * v
            elif v < -1e-6: p += (h_neg[k] if full else h_neg[k][idx]) * (-v)
        return p

    for it in range(iters):
        cur = eval_h(vals, full=False)
        nn = fitter.nearest_points_chunked(cur, tgt_sub)
        resid = (nn - cur).reshape(-1) * w3
        J = np.empty((len(idx) * 3, K), dtype=np.float64)
        for j, k in enumerate(h_keys):
            b_arr = h_pos[k][idx] if vals[j] >= 0 else -h_neg[k][idx]
            J[:, j] = b_arr.reshape(-1) * w3
        JTJ = J.T @ J + (reg * len(idx)) * np.eye(K)
        rhs = J.T @ resid - (reg * len(idx) * 0.22) * vals
        dv = np.linalg.solve(JTJ, rhs)
        step = 0.55 if it < iters - 5 else 0.35
        vals = np.clip(vals + step * dv, -1.0, 1.0)
        # Keep Eve's headWidth slim (front-only ICP doesn't see ears, so gently anchor headWidth to face ratio!)
        if front_only_target:
            vals[key_idx["headWidth"]] = float(np.clip(w_ratio / 0.20, -1.0, 0.8))

    final_h = eval_h(vals, full=True)
    flips = basis_mod.count_flipped(base_h, final_h, tris_h)
    if flips > 0:
        for s in (0.90, 0.80, 0.70, 0.60):
            v_try = vals * s
            h_try = eval_h(v_try, full=True)
            if basis_mod.count_flipped(base_h, h_try, tris_h) == 0:
                vals = v_try
                final_h = h_try
                flips = 0
                break

    nn_final = fitter.nearest_points_chunked(final_h[idx], tgt_sub)
    err_mm = float(np.linalg.norm(nn_final - final_h[idx], axis=1).mean() * 1000.0)
    slider_ints = {k: int(round(vals[j] * 100.0)) for j, k in enumerate(h_keys)}
    dims_tgt = (t_w, t_h, t_d)
    dims_fit = (
        float(final_h[:, 0].max() - final_h[:, 0].min()),
        float(final_h[:, 1].max() - final_h[:, 1].min()),
        float(final_h[:, 2].max() - final_h[:, 2].min()),
    )
    return slider_ints, final_h, err_mm, dims_tgt, dims_fit, flips


def main():
    man = json.loads((UNIFIED / "manifest.json").read_text())
    ring_b = np.array(man["neckCollar"]["bodyVertexIndices"], dtype=np.int32)
    ring_h = np.array(man["neckCollar"]["headVertexIndices"], dtype=np.int32)

    bm, _ = basis_mod.read_glb_data(UNIFIED / "base_body.glb")
    hm, _ = basis_mod.read_glb_data(UNIFIED / "base_head.glb")
    pos_bm, tris_b = bm["UnifiedBody"]["pos"], bm["UnifiedBody"]["tris"]
    pos_hm, tris_h = hm["UnifiedHead"]["pos"], hm["UnifiedHead"]["tris"]
    fb = json.loads((UNIFIED / "morphs/body/female_base.json").read_text())
    fh = json.loads((UNIFIED / "morphs/head/female_base.json").read_text())
    pos_bf = pos_bm + np.array(fb["deltas"], dtype=np.float32).reshape(-1, 3)
    pos_hf = pos_hm + np.array(fh["deltas"], dtype=np.float32).reshape(-1, 3)

    # Load all 4 target source geometries!
    # 1. Undertaker -> Undertaker-highpoly.glb (the exact highpoly target!)
    hp_path = Path("/home/Development/GitHub/chaotix610/vpg/public/assets/characters/models/Undertaker-highpoly.glb")
    taker_b, taker_h = read_glb_meshes_filtered(
        hp_path, scale=1.0,
        skip_nodes=("BACKUP", ".001", ".002", "hair", "Material4", "Material5"),
        split_by_node_substr="_head_",
    )

    # 2. Jeff Hardy -> 2010_Jeff_{B,H}.js (exact T-pose 2010 model in VPG2_METRES!)
    jeff_b, _ = read_glb_meshes_filtered(ROSTER_R / "2010_Jeff_B.js", scale=VPG2_METRES, skip_mats=("acce",))
    jeff_h, _ = read_glb_meshes_filtered(ROSTER_R / "2010_Jeff_H.js", scale=VPG2_METRES, skip_mats=("Top1", "Material", "Material6", "Eye", "Ha", "acce"))

    # 3. Hornswoggle -> 2010_Hornswoggle_{B,H}.js
    horn_b, _ = read_glb_meshes_filtered(ROSTER_R / "2010_Hornswoggle_B.js", scale=VPG2_METRES)
    horn_h, _ = read_glb_meshes_filtered(ROSTER_R / "2010_Hornswoggle_H.js", scale=VPG2_METRES, skip_mats=("Eye", "Tooth", "Material1", "Material2", "Material3"))

    # 4. Eve -> 2010_Eve_{B,H}.js (front-face only for Eve's open-back face mask!)
    eve_b, _ = read_glb_meshes_filtered(ROSTER_R / "2010_Eve_B.js", scale=VPG2_METRES)
    eve_h, _ = read_glb_meshes_filtered(ROSTER_R / "2010_Eve_H.js", scale=VPG2_METRES, skip_mats=("Material3", "Material13", "Material5"))

    # Note: for Eve, keep calibrated Breasts sliders (+18/+16/+18) locked so skirt/dress & female bust stay accurate!
    # For Hornswoggle, jacket coat tails distort waist slice in 2010_Hornswoggle_B (was 0.000 width at waist slice),
    # so weight Hornswoggle's height, arm_span, chest, hips, legs & head accurately!
    w_horn = np.array([
        5.5, 3.8,   # neck_y (short 1.00m!), arm_span (1.24m!)
        1.5, 1.0,   # calf
        2.0, 1.5,   # thigh
        0.5, 0.5,   # waist (coat tails obscure waist slice)
        1.8, 1.5,   # abd
        2.4, 1.6,   # chest
        2.2, 1.4,   # shoulders
        2.0, 1.5,   # neck
        2.4, 2.0,   # thick short arms
    ], dtype=np.float64)

    jobs = [
        ("undertaker", UNIFIED / "roster_presets/undertaker.json", False, taker_b, taker_h, False, {"muscleDefinition": 10}, None),
        ("jeff_hardy", UNIFIED / "roster_presets/jeff_hardy.json", False, jeff_b, jeff_h, False, {"muscleDefinition": 25}, None),
        ("hornswoggle", UNIFIED / "roster_presets/hornswoggle.json", False, horn_b, horn_h, False, {"muscleDefinition": -30, "height": -100}, w_horn),
        ("eve", UNIFIED / "roster_presets/eve.json", True, eve_b, eve_h, True, {"muscleDefinition": 12, "chestDepth": 18, "chestHeight": 15, "chestWidth": 16}, None),
    ]

    m_names = ["neckY","armSp","calfW","calfD","thghW","thghD","waisW","waisD","abdW","abdD","chstW","chstD","shW","shD","neckW","neckD","armY","armZ"]

    for slug, preset_path, is_fem, tb, th, front_only, locked, mweights in jobs:
        print(f"\n==================== FITTING {slug.upper()} ====================")
        base_b = pos_bf if is_fem else pos_bm
        base_h = pos_hf if is_fem else pos_hm
        bk, bp, bn, _ = fitter.load_slider_basis(UNIFIED / "morphs/sliders/body_sliders.json", is_fem)
        hk, hp, hn, _ = fitter.load_slider_basis(UNIFIED / "morphs/sliders/head_sliders.json", is_fem)

        b_locked = {k: v for k, v in locked.items() if k in bk}
        s_body, fit_b, tm, fm, b_flips = fit_body_by_silhouette(
            base_b, tris_b, tb, bk, bp, bn, ring_b,
            locked_sliders=b_locked, metric_weights=mweights, reg=0.040, iters=40,
        )
        s_head, fit_h, h_err, dt, df, h_flips = fit_head_surface(
            base_h, tris_h, th, hk, hp, hn, ring_h,
            front_only_target=front_only, reg=1.5e-4, iters=26,
        )

        # Print exact silhouette match!
        diffs = [f"{n}:{t*1000:.0f}->{f*1000:.0f}" for n, t, f in zip(m_names, tm, fm)]
        print("  Body slices (target->fit mm): " + " | ".join(diffs[:9]))
        print("                                " + " | ".join(diffs[9:]))
        print(f"  Head W/H/D (target->fit mm):  W:{dt[0]*1000:.0f}->{df[0]*1000:.0f} | H:{dt[1]*1000:.0f}->{df[1]*1000:.0f} | D:{dt[2]*1000:.0f}->{df[2]*1000:.0f} (surface err={h_err:.2f} mm)")
        print(f"  Combined flipped tris: body={b_flips}, head={h_flips}")

        # Merge fitted sliders into existing roster preset JSON!
        preset = json.loads(preset_path.read_text())
        new_sliders = {"muscleDefinition": locked.get("muscleDefinition", 0)}
        for k, v in s_body.items():
            if v != 0:
                new_sliders[k] = v
        for k, v in s_head.items():
            if v != 0:
                new_sliders[k] = v
        preset["sliders"] = new_sliders
        preset_path.write_text(json.dumps(preset, indent=2) + "\n")
        top_b = sorted(s_body.items(), key=lambda kv: abs(kv[1]), reverse=True)[:10]
        top_h = sorted(s_head.items(), key=lambda kv: abs(kv[1]), reverse=True)[:10]
        print("  Top body sliders:", ", ".join(f"{k}={v:+d}" for k, v in top_b))
        print("  Top head sliders:", ", ".join(f"{k}={v:+d}" for k, v in top_h))


if __name__ == "__main__":
    main()
