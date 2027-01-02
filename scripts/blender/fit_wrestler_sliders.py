#!/usr/bin/env python3
"""
Automated GLB -> 75-Slider Metrics Fitter for HD Character Creator 2 (Phase 1.5 / Phase 2).

Given any existing roster wrestler GLB (e.g., Triple H, Jeff Hardy, Undertaker, Eve),
this script aligns it to VPG Rig 2.0 and solves the optimal bounded [-100 .. +100] values for
all 74 geometric sliders (`body_sliders.json/.bin` + `head_sliders.json/.bin`) using alternating
nearest-surface correspondence + regularized bounded least squares (active-set projection).

Usage:
  python3 scripts/blender/fit_wrestler_sliders.py \
      --glb public/assets/characters/models/hhh.glb \
      --id triple_h --sex male \
      --out /tmp/fit_triple_h.json
"""

import argparse
import json
import math
import struct
import sys
from pathlib import Path
import numpy as np

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"


def read_glb_all_vertices(glb_path: Path):
    """Read all mesh vertices in world glTF Y-up metres from a GLB (separating head vs body by node name/height)."""
    raw = glb_path.read_bytes()
    jlen = struct.unpack_from("<I", raw, 12)[0]
    gltf = json.loads(raw[20 : 20 + jlen])
    boff = 20 + jlen + 8

    def read_acc(acc_idx: int):
        acc = gltf["accessors"][acc_idx]
        bv = gltf["bufferViews"][acc["bufferView"]]
        off = boff + bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        comp_map = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
        type_n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[acc["type"]]
        arr = np.frombuffer(raw, dtype=comp_map[acc["componentType"]], count=acc["count"] * type_n, offset=off).copy()
        return arr.reshape(acc["count"], type_n) if type_n > 1 else arr

    nodes = gltf.get("nodes", [])
    parents = {}
    for pi, n in enumerate(nodes):
        for ci in n.get("children", []):
            parents[ci] = pi

    def node_local_mat(n):
        if "matrix" in n:
            return np.array(n["matrix"], dtype=np.float64).reshape(4, 4).T
        t = np.array(n.get("translation", [0.0, 0.0, 0.0]), dtype=np.float64)
        s = np.array(n.get("scale", [1.0, 1.0, 1.0]), dtype=np.float64)
        qx, qy, qz, qw = n.get("rotation", [0.0, 0.0, 0.0, 1.0])
        R = np.array([
            [1 - 2*(qy*qy + qz*qz), 2*(qx*qy - qz*qw),     2*(qx*qz + qy*qw),     0],
            [2*(qx*qy + qz*qw),     1 - 2*(qx*qx + qz*qz), 2*(qy*qz - qx*qw),     0],
            [2*(qx*qz - qy*qw),     2*(qy*qz + qx*qw),     1 - 2*(qx*qx + qy*qy), 0],
            [0,                     0,                     0,                     1],
        ], dtype=np.float64)
        M = np.eye(4, dtype=np.float64)
        M[:3, :3] = R[:3, :3] * s[None, :]
        M[:3, 3] = t
        return M

    wm = {}
    def world_mat(i):
        if i in wm: return wm[i]
        m = node_local_mat(nodes[i])
        if i in parents: m = world_mat(parents[i]) @ m
        wm[i] = m
        return m

    body_pts, head_pts = [], []
    for ni, n in enumerate(nodes):
        if "mesh" not in n: continue
        nm = (n.get("name") or "").lower()
        # Skip non-body hair/props/teeth/eyes/helper primitives
        if any(skip in nm for skip in ("hair", "hat", "icosphere", "cube", "eye", "tooth", "teeth", "lash", "brow", "prop")):
            continue
        M = world_mat(ni)
        mesh = gltf["meshes"][n["mesh"]]
        for prim in mesh["primitives"]:
            p = read_acc(prim["attributes"]["POSITION"]).astype(np.float64)
            ph = np.hstack([p, np.ones((len(p), 1))])
            pw = (ph @ M.T)[:, :3].astype(np.float32)
            if "head" in nm or "face" in nm or "neck" in nm:
                head_pts.append(pw)
            else:
                body_pts.append(pw)

    all_b = np.vstack(body_pts) if body_pts else np.zeros((0, 3), dtype=np.float32)
    all_h = np.vstack(head_pts) if head_pts else np.zeros((0, 3), dtype=np.float32)
    # Ground target wrestler feet to Y = 0
    all_pts = np.vstack([p for p in (all_b, all_h) if len(p)])
    min_y = float(all_pts[:, 1].min())
    if len(all_b): all_b[:, 1] -= min_y
    if len(all_h): all_h[:, 1] -= min_y
    # If GLB is a single combined mesh (no separate head node), split cleanly at 82% height
    if len(all_h) == 0 and len(all_b) > 0:
        max_y = float(all_b[:, 1].max())
        all_h = all_b[all_b[:, 1] >= max_y * 0.80].copy()
        all_b = all_b[all_b[:, 1] <= max_y * 0.84].copy()
    return all_b, all_h


def load_slider_basis(json_path: Path, is_female: bool):
    meta = json.loads(json_path.read_text())
    raw = (UNIFIED / meta["binFile"]).read_bytes()
    N = meta["vertexCount"]
    sc = meta["scale"]
    keys = list(meta["sliders"].keys())
    pos_basis = {}
    neg_basis = {}
    for k, e in meta["sliders"].items():
        poff = e.get("femalePosOffset", e["posOffset"]) if is_female else e["posOffset"]
        noff = e.get("femaleNegOffset", e.get("negOffset")) if is_female else e.get("negOffset")
        dp = np.frombuffer(raw, dtype="<i2", count=N * 3, offset=poff).astype(np.float32).reshape(N, 3) * sc
        dn = (np.frombuffer(raw, dtype="<i2", count=N * 3, offset=noff).astype(np.float32).reshape(N, 3) * sc
              if noff is not None else -dp)
        pos_basis[k] = dp
        neg_basis[k] = dn
    return keys, pos_basis, neg_basis, meta


def nearest_points_chunked(src: np.ndarray, dst: np.ndarray, chunk: int = 512) -> np.ndarray:
    """Fast pure-NumPy nearest-point lookup (no scipy required)."""
    out = np.empty_like(src)
    dst_sq = np.sum(dst * dst, axis=1)[None, :]  # (1, M)
    for i in range(0, len(src), chunk):
        s = src[i : i + chunk]
        d2 = np.sum(s * s, axis=1, keepdims=True) + dst_sq - 2.0 * (s @ dst.T)
        idx = np.argmin(d2, axis=1)
        out[i : i + chunk] = dst[idx]
    return out


def solve_sliders_icp(base_pos: np.ndarray, target_pts: np.ndarray, keys, pos_basis, neg_basis,
                      iters: int = 12, reg: float = 1e-4, subsample: int = 1200):
    """
    Alternating ICP + regularized bounded least squares over [-100, +100] sliders.
    Returns (slider_dict_int, final_pos, mean_mm_error).
    """
    # Uniformly subsample vertices for fast fitting (deterministic stride)
    stride = max(1, len(base_pos) // subsample)
    idx = np.arange(0, len(base_pos), stride)
    if len(target_pts) > 4000:
        t_stride = max(1, len(target_pts) // 4000)
        tgt = target_pts[::t_stride]
    else:
        tgt = target_pts

    vals = np.zeros(len(keys), dtype=np.float64)  # in [-1.0, +1.0]
    K = len(keys)

    def eval_pos(v_arr, full=False):
        p = base_pos.copy() if full else base_pos[idx].copy()
        for j, k in enumerate(keys):
            v = v_arr[j]
            if v > 1e-6:
                p += (pos_basis[k] if full else pos_basis[k][idx]) * v
            elif v < -1e-6:
                p += (neg_basis[k] if full else neg_basis[k][idx]) * (-v)
        return p

    for it in range(iters):
        cur = eval_pos(vals, full=False)
        # Re-ground vertically so height/legs fit cleanly
        cur_y_shift = float(cur[:, 1].min())
        cur_g = cur.copy()
        if abs(cur_y_shift) > 1e-5 and float(base_pos[:, 1].min()) < 0.05:
            cur_g[:, 1] -= cur_y_shift
        nn = nearest_points_chunked(cur_g, tgt)
        resid = (nn - cur_g).reshape(-1)  # (3*M,)

        # Build Jacobian J (3*M, K) using active sign direction for each slider
        J = np.empty((len(idx) * 3, K), dtype=np.float64)
        for j, k in enumerate(keys):
            # Directional derivative at current vals[j]
            b_arr = pos_basis[k][idx] if vals[j] >= 0 else -neg_basis[k][idx]
            J[:, j] = b_arr.reshape(-1)

        # Solve damped ridge step: (J^T J + reg*I) dv = J^T resid - reg*vals
        JTJ = J.T @ J + (reg * len(idx)) * np.eye(K)
        rhs = J.T @ resid - (reg * len(idx) * 0.25) * vals
        dv = np.linalg.solve(JTJ, rhs)
        # Damped update & clamp strictly to [-1.0, +1.0]
        step = 0.65 if it < iters - 3 else 0.45
        vals = np.clip(vals + step * dv, -1.0, 1.0)

    final_pos = eval_pos(vals, full=True)
    if float(base_pos[:, 1].min()) < 0.05:
        final_pos[:, 1] -= float(final_pos[:, 1].min())
    nn_full = nearest_points_chunked(final_pos[::2], tgt)
    err_mm = float(np.linalg.norm(nn_full - final_pos[::2], axis=1).mean() * 1000.0)
    slider_ints = {k: int(round(float(vals[j]) * 100.0)) for j, k in enumerate(keys)}
    return slider_ints, final_pos, err_mm


def fit_registered_wrestler(model, problem, docs, key):
    """Fit corresponding welded head/body targets against the shipping slider basis.

    The old nearest-point fitter below is for unregistered GLBs. Roster meshes
    already registered by fit_calibration_roster can use exact correspondence,
    joint depth registration, eyelid constraints and quantized fold checks.
    """
    from calibrate_creator2_sliders import sliders, measure, solve_registered
    target = []
    for part, doc in zip((model.body, model.head), docs, strict=True):
        if doc["target"] != part.part:
            raise ValueError(f"Expected {part.part}")
        delta = np.asarray(doc["deltas"]).reshape(-1, 3)[:len(part.base)]
        target.append(part.base + 1000 * delta)
    solution = solve_registered(model, problem, np.vstack(target), key, int(docs[0]["female"]))
    metrics = measure(model, solution)
    if metrics["flips"]:
        raise ValueError("Folded slider reconstruction")
    return sliders(model, solution), metrics, solution[2] / 1000


def fit_wrestler(glb_path: Path, wrestler_id: str, sex: str, out_path: Path):
    is_female = (sex == "female")
    # Load unified base vertices
    sys.path.insert(0, str(REPO / "scripts/blender"))
    import build_creator2_slider_basis as basis_mod

    body_meshes, _ = basis_mod.read_glb_data(UNIFIED / "base_body.glb")
    head_meshes, _ = basis_mod.read_glb_data(UNIFIED / "base_head.glb")
    base_b = body_meshes["UnifiedBody"]["pos"].copy()
    base_h = head_meshes["UnifiedHead"]["pos"].copy()
    if is_female:
        fb = json.loads((UNIFIED / "morphs/body/female_base.json").read_text())
        fh = json.loads((UNIFIED / "morphs/head/female_base.json").read_text())
        base_b += np.array(fb["deltas"], dtype=np.float32).reshape(-1, 3)
        base_h += np.array(fh["deltas"], dtype=np.float32).reshape(-1, 3)

    b_keys, b_pos, b_neg, b_meta = load_slider_basis(UNIFIED / "morphs/sliders/body_sliders.json", is_female)
    h_keys, h_pos, h_neg, h_meta = load_slider_basis(UNIFIED / "morphs/sliders/head_sliders.json", is_female)

    tgt_b, tgt_h = read_glb_all_vertices(glb_path)
    # Center target (X, Z) pelvis/head onto UnifiedBody's (X, Z) frame so global mesh origin offsets don't bias depth sliders!
    def xz_center(pts):
        return np.array([0.5 * (pts[:, 0].min() + pts[:, 0].max()), 0.5 * (pts[:, 2].min() + pts[:, 2].max())], dtype=np.float32)

    b_xz_shift = xz_center(base_b) - xz_center(tgt_b)
    tgt_b[:, 0] += b_xz_shift[0]; tgt_b[:, 2] += b_xz_shift[1]
    if len(tgt_h):
        h_xz_shift = xz_center(base_h) - xz_center(tgt_h)
        tgt_h[:, 0] += h_xz_shift[0]; tgt_h[:, 2] += h_xz_shift[1]
    print(f"Loaded target {glb_path.name}: body_pts={len(tgt_b)} (Y:[{tgt_b[:,1].min():.3f},{tgt_b[:,1].max():.3f}]), head_pts={len(tgt_h)}")

    # 1. Fit 27 geometric Body sliders
    body_sliders, fit_b, b_err = solve_sliders_icp(base_b, tgt_b, b_keys, b_pos, b_neg, iters=14, reg=1.5e-4)
    print(f"Body fit mean surface error: {b_err:.2f} mm")

    # 2. Align head to target head Y/Z centroid before fitting 47 Head/Face sliders!
    base_h_aligned = base_h.copy()
    if len(tgt_h):
        # Match target head top/center height so head sliders fit proportions rather than global neck offset
        dy_h = float(tgt_h[:, 1].mean() - base_h[:, 1].mean())
        base_h_aligned[:, 1] += dy_h

    # Also align target head centroid if slight global neck height diff
    head_sliders, fit_h, h_err = solve_sliders_icp(base_h_aligned, tgt_h, h_keys, h_pos, h_neg, iters=12, reg=2.5e-4, subsample=1573)
    print(f"Head fit mean surface error: {h_err:.2f} mm")

    all_sliders = {"muscleDefinition": 0}
    all_sliders.update(body_sliders)
    all_sliders.update(head_sliders)

    preset = {
        "id": wrestler_id,
        "sex": sex,
        "sourceGlb": str(glb_path.relative_to(REPO)) if glb_path.is_relative_to(REPO) else str(glb_path),
        "fitErrorMm": {"body": round(b_err, 2), "head": round(h_err, 2)},
        "sliders": all_sliders,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(preset, indent=2) + "\n")
    print(f"Wrote pure-slider preset to {out_path}")
    # Print top 12 largest non-zero sliders
    top = sorted(all_sliders.items(), key=lambda kv: abs(kv[1]), reverse=True)[:12]
    print("Top fitted sliders:", ", ".join(f"{k}={v:+d}" for k, v in top))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--glb", required=True)
    ap.add_argument("--id", required=True)
    ap.add_argument("--sex", choices=["male", "female"], default="male")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    fit_wrestler(Path(args.glb).resolve(), args.id, args.sex, Path(args.out).resolve())
