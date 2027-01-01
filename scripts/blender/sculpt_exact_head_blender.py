#!/usr/bin/env python3
"""
Option-A High-Density Progressive Laplacian Head Conformer for HD Character Creator 2.

Upgraded for the Phase 2.5 Step 1 `base_head.glb` topology:
  - 3,843 post-export skin verts (3,656 welded), 7,174 tris across 5 UV islands:
      Island 0 (5,600 tris): front face
      Island 1 (  492 tris): neck column (detached strictly inside Blender during sculpting!)
      Islands 2 & 3 (445 tris each): back cranium + ears
      Island 4 (  192 tris): inward lip-tuck quads (2 rings: r2 <-> mid <-> r1)
  - 420 eye verts + 104 teeth verts -> 4,367 total head morph vertices
  - Clean open boundary loops: [30 collar, 32 eye_r1_l, 32 eye_r1_r, 48 mouth_r1]

Supports BOTH open-mouth spherical-eye targets (e.g. `Undertaker-highpoly.glb`) AND
closed-mouth flat-eye-card targets (e.g. `jeff-hardy-highpoly.glb`) with:
  - SPD 3D biharmonic TPS (`phi(r) = -r`, 0 TPS flips)
  - Automatic visible eyelid/mouth rim extraction stripping deep socket tunnels
  - Topological mouth_r2 upper/lower branch split (no corner M-pinch)
  - Ordered 1-to-1 ring pairing across eye and mouth tuck walls
  - Fast pure-NumPy Jacobi-preconditioned sparse CG `(D - A)` Laplacian conforming
  - Strictly 0 flipped triangles (relaxed toward smooth 0-flip `V_tps`)
  - 0.0000 mm UV-seam split and 0.00000 mm bilateral X-symmetry
  - 0.000000 mm locked neck collar against `base_body.glb`
  - True Option-A neck detach + Laplacian neck re-weld
  - Watertight smooth round bald cranium
  - Full head-to-body proportion measurements saved alongside exact vertex-delta analysis JSON.

Run via headless Blender:
  /opt/blender/blender -b --factory-startup --python scripts/blender/sculpt_exact_head_blender.py -- \
      --character undertaker \
      --label "Undertaker (Exact High-Poly Fit)" \
      --target public/assets/characters/models/Undertaker-highpoly.glb \
      --render-dir /tmp/taker_sculpt
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from collections import deque
from pathlib import Path

import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"

sys.path.insert(0, str(REPO / "scripts/blender"))
import fit_exact_head_morph as base_fit


# ---------------------------------------------------------------------------
# Numeric & Graph Helpers
# ---------------------------------------------------------------------------

def smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def build_adj(n: int, tris: np.ndarray) -> list[list[int]]:
    sets = [set() for _ in range(n)]
    for a, b, c in tris:
        ia, ib, ic = int(a), int(b), int(c)
        sets[ia].update((ib, ic))
        sets[ib].update((ia, ic))
        sets[ic].update((ia, ib))
    return [sorted(s) for s in sets]


def make_lap_solver(n: int, adj: list[list[int]]):
    """Build a fast Jacobi-preconditioned CG solver for `(alpha * (D - A) + diag(W) + 1e-6) X = rhs`."""
    deg = np.array([len(nbs) for nbs in adj], dtype=np.float64)
    er = np.array([i for i, nbs in enumerate(adj) for _ in nbs], dtype=np.int32)
    ec = np.array([j for nbs in adj for j in nbs], dtype=np.int32)

    def solve(
        alpha: float,
        W: np.ndarray,
        rhs: np.ndarray,
        x0: np.ndarray | None = None,
        tol: float = 1e-7,
        maxiter: int = 500,
    ) -> np.ndarray:
        diag = alpha * deg + W + 1e-6
        inv_d = 1.0 / diag
        X = (rhs * inv_d[:, None]) if x0 is None else x0.copy()

        def matvec(V: np.ndarray) -> np.ndarray:
            out = deg[:, None] * V
            np.add.at(out, er, -V[ec])
            return alpha * out + (W + 1e-6)[:, None] * V

        R = rhs - matvec(X)
        Z = R * inv_d[:, None]
        P = Z.copy()
        rz = np.sum(R * Z, axis=0)
        b_norm = np.maximum(np.linalg.norm(rhs, axis=0), 1e-12)
        for _ in range(maxiter):
            AP = matvec(P)
            pAp = np.maximum(np.sum(P * AP, axis=0), 1e-30)
            a = rz / pAp
            X += P * a[None, :]
            R -= AP * a[None, :]
            if float(np.max(np.linalg.norm(R, axis=0) / b_norm)) < tol:
                return X
            Z = R * inv_d[:, None]
            rz_new = np.sum(R * Z, axis=0)
            P = Z + P * (rz_new / np.maximum(rz, 1e-30))[None, :]
            rz = rz_new
        return X

    return solve


def order_loop(verts: list[int], adj: list[list[int]]) -> list[int]:
    """Walk a degree-2 closed vertex loop in sequential topological order."""
    s = set(verts)
    ladj = {v: [nb for nb in adj[v] if nb in s] for v in verts}
    cur = min(verts)
    prev = -1
    out: list[int] = []
    while len(out) < len(verts):
        out.append(cur)
        nxts = [nb for nb in ladj[cur] if nb != prev]
        if not nxts:
            break
        prev = cur
        cur = nxts[0]
    return out


def align_ring(ref_ord: list[int], ring_ord: list[int], pos: np.ndarray) -> list[int]:
    """Cyclically align and orient `ring_ord` to `ref_ord` minimizing total Euclidean distance."""
    best_cost = float("inf")
    best = ring_ord
    for rev in (False, True):
        cand = ring_ord[::-1] if rev else ring_ord
        for shift in range(len(cand)):
            rot = cand[shift:] + cand[:shift]
            cost = sum(float(np.linalg.norm(pos[a] - pos[b])) for a, b in zip(ref_ord, rot))
            if cost < best_cost:
                best_cost = cost
                best = rot
    return best


# ---------------------------------------------------------------------------
# Topological Segmentation of Upgraded `base_head.glb` (Option A)
# ---------------------------------------------------------------------------

def identify_raw_uv_islands(num_tris: int, raw_idx: np.ndarray) -> np.ndarray:
    """Walk face-connected components on un-welded glTF triangles (UV seams split them cleanly)."""
    edge_to_tris: dict[tuple[int, int], list[int]] = {}
    for ti, (a, b, c) in enumerate(raw_idx):
        ia, ib, ic = int(a), int(b), int(c)
        for u, v in ((ia, ib), (ib, ic), (ic, ia)):
            k = (min(u, v), max(u, v))
            edge_to_tris.setdefault(k, []).append(ti)

    tri_adj: list[set[int]] = [set() for _ in range(num_tris)]
    for tlist in edge_to_tris.values():
        if len(tlist) >= 2:
            for t0 in tlist:
                for t1 in tlist:
                    if t0 != t1:
                        tri_adj[t0].add(t1)

    vis = np.zeros(num_tris, dtype=bool)
    comps = []
    for ti in range(num_tris):
        if vis[ti]:
            continue
        comp = []
        q = deque([ti])
        vis[ti] = True
        while q:
            cur = q.popleft()
            comp.append(cur)
            for nb in tri_adj[cur]:
                if not vis[nb]:
                    vis[nb] = True
                    q.append(nb)
        comps.append(comp)
    comps.sort(key=len, reverse=True)
    sizes = [len(c) for c in comps]
    if sizes != [5600, 492, 445, 445, 192]:
        raise RuntimeError(f"Unexpected upgraded base_head.glb UV island sizes: {sizes}")
    face_island = np.full(num_tris, -1, dtype=np.int32)
    for iid, comp in enumerate(comps):
        for ti in comp:
            face_island[ti] = iid
    return face_island


def extract_eye_wall_rings(
    r1_loop: np.ndarray,
    ho_w: np.ndarray,
    adj_ho: list[list[int]],
    full_to_ho: dict[int, int],
    ho_to_full: list[int],
    i0_set: set[int],
):
    """
    Trace eye_r1 (32 boundary verts) -> eye_mid (32 mid-wall verts) -> eye_r2 (32 visible eyelid rim verts)
    and return exact ordered 1-to-1 (r2_ho, mid_ho, r1_ho) column triples.
    """
    r1_ho = [full_to_ho[int(v)] for v in r1_loop]
    r1_set = set(r1_ho)

    mid_set = {
        nb for v in r1_ho for nb in adj_ho[v] if nb not in r1_set and ho_to_full[nb] in i0_set
    }
    r2_set = {
        nb
        for mv in mid_set
        for nb in adj_ho[mv]
        if nb not in r1_set and nb not in mid_set and ho_to_full[nb] in i0_set
    }

    r2_ord = order_loop(sorted(r2_set), adj_ho)
    mid_ord = align_ring(r2_ord, order_loop(sorted(mid_set), adj_ho), ho_w)
    r1_ord = align_ring(mid_ord, order_loop(sorted(r1_set), adj_ho), ho_w)
    return r1_ord, mid_ord, r2_ord, list(zip(r2_ord, mid_ord, r1_ord))


def extract_mouth_rings(
    r1_loop: np.ndarray,
    ho_w: np.ndarray,
    face_island: np.ndarray,
    bh_widx: np.ndarray,
    full_to_ho: dict[int, int],
    adj_ho: list[list[int]],
):
    """
    Extract exact ordered mouth lip-tuck rings across Island 4 (192 tris, 2 quad rings) AND
    topologically split `mouth_r2` into upper and lower lip branches using outer Island-0 neighbor Y.
    """
    i0_verts = {int(v) for t, isl in enumerate(face_island) if isl == 0 for v in bh_widx[t]}
    i4_verts = {int(v) for t, isl in enumerate(face_island) if isl == 4 for v in bh_widx[t]}
    r1_full = {int(v) for v in r1_loop}
    r2_full = i0_verts & i4_verts
    mid_full = i4_verts - r1_full - r2_full

    r1_ho = {full_to_ho[v] for v in r1_full}
    r2_ho = {full_to_ho[v] for v in r2_full}
    mid_ho = {full_to_ho[v] for v in mid_full}

    r2_ord = order_loop(sorted(r2_ho), adj_ho)
    mid_ord = align_ring(r2_ord, order_loop(sorted(mid_ho), adj_ho), ho_w)
    r1_ord = align_ring(mid_ord, order_loop(sorted(r1_ho), adj_ho), ho_w)

    # Walk the two paths along mouth_r2 between left (+X) and right (-X) corners
    r2_adj = {v: [nb for nb in adj_ho[v] if nb in r2_ho] for v in r2_ho}
    m_in_set = r1_ho | mid_ho
    v_left = max(r2_ho, key=lambda v: float(ho_w[v, 0]))
    v_right = min(r2_ho, key=lambda v: float(ho_w[v, 0]))
    branches = []
    for first_nb in r2_adj[v_left]:
        path = [v_left, first_nb]
        while path[-1] != v_right and len(path) < len(r2_ho) + 2:
            nxts = [nb for nb in r2_adj[path[-1]] if nb != path[-2]]
            if not nxts:
                break
            path.append(nxts[0])
        outer_ys = [
            float(ho_w[nb, 1])
            for v in path[1:-1]
            for nb in adj_ho[v]
            if nb not in r2_ho and nb not in m_in_set
        ]
        branches.append((float(np.mean(outer_ys)), set(path)))
    branches.sort(key=lambda item: item[0])
    mouth_r2_lower = branches[0][1]
    mouth_r2_upper = branches[1][1]

    return r1_ord, mid_ord, r2_ord, list(zip(r2_ord, mid_ord, r1_ord)), mouth_r2_upper, mouth_r2_lower


# ---------------------------------------------------------------------------
# Target Aperture Rim Finder & Watertight BVH Shell Builder
# ---------------------------------------------------------------------------

def find_visible_rim(
    tw: np.ndarray,
    twi: np.ndarray,
    loop_v: np.ndarray,
    nrm_z_thresh: float,
    eye_front_z: float | None = None,
) -> tuple[np.ndarray, set[int], int]:
    """Walk outward from an open target socket loop until hitting the visible aperture rim."""
    tadj = build_adj(len(tw), twi)
    tnrm = base_fit.compute_vertex_normals(tw, twi)
    seen = {int(v) for v in loop_v}
    cur = set(seen)
    tunnel: set[int] = set()
    for hop in range(6):
        ring_list = sorted(cur)
        if float(tnrm[ring_list, 2].mean()) >= nrm_z_thresh or (
            eye_front_z is not None and float(tw[ring_list, 2].mean()) >= eye_front_z - 0.005
        ):
            return np.array(ring_list, dtype=np.int32), tunnel, hop
        nxt = {nb for v in cur for nb in tadj[v] if nb not in seen}
        if not nxt:
            break
        tunnel |= cur
        seen |= nxt
        cur = nxt
    return np.array(sorted(cur), dtype=np.int32), tunnel, 6


def build_target_bvh_shells(
    th_al: np.ndarray,
    th_widx: np.ndarray,
    tgt_extra: dict,
    brow_y: float,
    rim_l: np.ndarray | None,
    rim_r: np.ndarray | None,
    m_rim: np.ndarray | None,
    tunnel_excl: set[int],
):
    """
    Build:
      - `bvh_clean`: interior target triangles excluding open top scalp cut and socket tunnels (for error eval)
      - `bvh_shell`: `bvh_clean` plus recessed center-fan caps across visible eye/mouth rims (for conforming)
    """
    loops = base_fit.find_boundary_loops(th_al, th_widx)
    eye_l = tgt_extra.get("eye_loop_l")
    eye_r = tgt_extra.get("eye_loop_r")
    mouth_lp = tgt_extra.get("mouth_loop")
    top_cut = {
        int(v)
        for lp in loops
        if lp is not eye_l and lp is not eye_r and lp is not mouth_lp
        for v in lp
        if th_al[int(v), 1] > brow_y + 0.035
    }
    excl_t = top_cut | tunnel_excl
    shell_tris = [
        (int(a), int(b), int(c))
        for a, b, c in th_widx
        if int(a) not in excl_t and int(b) not in excl_t and int(c) not in excl_t
    ]
    pts_shell = list(th_al)
    tris_shell = list(shell_tris)
    for lp_arr, z_rec in [(rim_l, -0.0012), (rim_r, -0.0012), (m_rim, -0.0004)]:
        if lp_arr is None or len(lp_arr) < 3:
            continue
        lp_pts = th_al[lp_arr]
        c2 = lp_pts[:, :2].mean(axis=0)
        sx = max(float(np.abs(lp_pts[:, 0] - c2[0]).max()), 1e-4)
        sy = max(float(np.abs(lp_pts[:, 1] - c2[1]).max()), 1e-4)
        ord_v = [
            int(lp_arr[k])
            for k in np.argsort(np.arctan2((lp_pts[:, 1] - c2[1]) / sy, (lp_pts[:, 0] - c2[0]) / sx))
        ]
        ci = len(pts_shell)
        pts_shell.append(lp_pts.mean(axis=0) + np.array([0.0, 0.0, z_rec]))
        for k in range(len(ord_v)):
            tris_shell.append((ord_v[k], ord_v[(k + 1) % len(ord_v)], ci))

    bvh_shell = BVHTree.FromPolygons([Vector(v) for v in pts_shell], tris_shell)
    bvh_clean = BVHTree.FromPolygons([Vector(v) for v in th_al], shell_tris)
    clean_vidx = sorted({v for tri in shell_tris for v in tri})
    return bvh_shell, bvh_clean, th_al[clean_vidx]


# ---------------------------------------------------------------------------
# Crease-Safe Zero-Flipped-Triangle Relaxation Toward Smooth Reference
# ---------------------------------------------------------------------------

def ensure_zero_flipped_tris(
    base_pos: np.ndarray,
    ref_pos: np.ndarray,
    moved_pos: np.ndarray,
    tris: np.ndarray,
    collar_mask: np.ndarray,
    mirror_map: np.ndarray | None = None,
    label: str = "mesh",
) -> np.ndarray:
    """
    Guarantee strictly 0 flipped triangles relative to `base_pos` by relaxing only incident vertices
    toward the guaranteed 0-flip smooth reference `ref_pos`:
      - Steps 0..39: neighbor-averaged displacement blend `* 0.94`
      - Step 40+: reset to initial position and apply direct local `* 0.85` damping toward `ref_pos`.
    """
    out = moved_pos.copy()
    n_flip, dots = base_fit.count_flipped_tris(base_pos, out, tris)
    if n_flip == 0:
        return out

    adj = build_adj(len(base_pos), tris)
    init_moved = out.copy()
    print(f"  Relaxing {n_flip} flipped triangles on {label}...")
    for step in range(200):
        n_flip, dots = base_fit.count_flipped_tris(base_pos, out, tris)
        if n_flip == 0:
            print(f"  -> {label}: 0 flipped triangles after {step} step(s)")
            return out
        if step == 40:
            out = init_moved.copy()
            n_flip, dots = base_fit.count_flipped_tris(base_pos, out, tris)
        bad_tris = np.nonzero(dots < 0.0)[0]
        bad_verts = {int(v) for t in bad_tris for v in tris[t] if not collar_mask[int(v)]}
        dV = out - ref_pos
        dV_new = dV.copy()
        if step < 40:
            for v in bad_verts:
                nb = adj[v]
                if nb:
                    dV_new[v] = (0.45 * dV[v] + 0.55 * dV[nb].mean(axis=0)) * 0.94
        else:
            for v in bad_verts:
                dV_new[v] = dV[v] * 0.85
        out = ref_pos + dV_new
        if mirror_map is not None:
            out = base_fit.symmetrize_positions(out, mirror_map)
        out[collar_mask] = base_pos[collar_mask]

    n_flip, _ = base_fit.count_flipped_tris(base_pos, out, tris)
    if n_flip != 0:
        raise RuntimeError(f"{label}: {n_flip} flipped triangles remained after relaxation!")
    return out


# ---------------------------------------------------------------------------
# Main Option-A Progressive Laplacian Sculpt Pipeline
# ---------------------------------------------------------------------------

def region_deltas(bh_raw, base_lm, skin_deltas):
    regions = base_fit.classify_head_regions(bh_raw, base_lm)
    region_stats = {}
    for rname, rmask in regions.items():
        if int(rmask.sum()) == 0:
            continue
        d = skin_deltas[rmask] * 1000.0
        mags = np.linalg.norm(d, axis=1)
        x_sign = np.where(bh_raw[rmask, 0] >= 0, 1.0, -1.0)
        dx_out = d[:, 0] * x_sign
        region_stats[rname] = {
            "vertexCount": int(rmask.sum()),
            "meanDeltaMm": [round(float(v), 2) for v in d.mean(axis=0)],
            "meanWidthExpandMm": round(float(dx_out.mean()), 2),
            "maxAbsMm": [round(float(v), 2) for v in np.abs(d).max(axis=0)],
            "rmsMm": round(float(np.sqrt((mags ** 2).mean())), 2),
            "p95MagMm": round(float(np.percentile(mags, 95)), 2),
        }
    return region_stats


def sculpt_head_in_blender(target_glb: Path, character_id: str, label: str, *, write=True, target_meshes=None):
    t0 = time.time()

    manifest = json.loads((UNIFIED / "manifest.json").read_text())
    collar_h_raw = set(manifest["neckCollar"]["headVertexIndices"])

    base_meshes, _ = base_fit.load_glb_meshes(UNIFIED / "base_head.glb")
    bh_raw, bh_idx = base_meshes["UnifiedHead"]
    be_raw, be_idx = base_meshes["UnifiedEyes"]
    bt_raw, bt_idx = base_meshes["UnifiedTeeth"]
    n_skin = len(bh_raw)

    # 1. Exact UV-island segmentation on upgraded base_head.glb BEFORE welding
    face_island = identify_raw_uv_islands(len(bh_idx), bh_idx)
    # Use tol=5 (0.01 mm) matching Blender's remove_doubles(dist=1e-5) so tight mouth corners never collapse!
    bh_w, bh_widx, bh_r2w = base_fit.weld_vertices(bh_raw, bh_idx, tol=5)
    collar_h_w = {int(bh_r2w[i]) for i in collar_h_raw}
    mirror_map_full = base_fit.build_mirror_map(bh_w)
    is_collar_full = np.array([i in collar_h_w for i in range(len(bh_w))], dtype=bool)
    collar_y_max = float(bh_w[list(collar_h_w), 1].max())

    i0_verts = {int(v) for t, isl in enumerate(face_island) if isl == 0 for v in bh_widx[t]}
    neck_verts = {int(v) for t, isl in enumerate(face_island) if isl == 1 for v in bh_widx[t]}
    head_verts = {int(v) for t, isl in enumerate(face_island) if isl in (0, 2, 3, 4) for v in bh_widx[t]}
    neck_seam_full = neck_verts & head_verts

    # Compact Head-Only mesh (Option A: detach Island 1 neck completely during conforming!)
    ho_to_full = sorted(head_verts)
    full_to_ho = {fv: hi for hi, fv in enumerate(ho_to_full)}
    ho_w = bh_w[ho_to_full].copy()
    ho_tris_full = bh_widx[np.isin(face_island, [0, 2, 3, 4])]
    ho_widx = np.vectorize(full_to_ho.get)(ho_tris_full).astype(np.int32)
    ho_mirror_map = base_fit.build_mirror_map(ho_w)
    ho_adj = build_adj(len(ho_w), ho_widx)
    solve_ho = make_lap_solver(len(ho_w), ho_adj)

    # Compact Neck-Only mesh for Option-A Laplacian re-weld
    nk_to_full = sorted(neck_verts)
    full_to_nk = {fv: ni for ni, fv in enumerate(nk_to_full)}
    nk_w = bh_w[nk_to_full].copy()
    nk_widx = np.vectorize(full_to_nk.get)(bh_widx[face_island == 1]).astype(np.int32)
    solve_nk = make_lap_solver(len(nk_w), build_adj(len(nk_w), nk_widx))

    print(
        f"Option-A base_head split: skin_raw={n_skin} welded={len(bh_w)} "
        f"head_only=(v={len(ho_w)}, t={len(ho_widx)}) neck_seam={len(neck_seam_full)} collar={len(collar_h_w)}"
    )

    # Extract exact open loops on welded base_head.glb: [30 collar, 32 eyeL, 32 eyeR, 48 mouth]
    base_loops = base_fit.find_boundary_loops(bh_w, bh_widx)
    base_loop_sizes = sorted(len(lp) for lp in base_loops)
    assert base_loop_sizes == [30, 32, 32, 48], f"Unexpected base_head boundary loops: {base_loop_sizes}"

    eye_r1_l_raw = next(lp for lp in base_loops if len(lp) == 32 and float(bh_w[lp, 0].mean()) > 0.0)
    eye_r1_r_raw = next(lp for lp in base_loops if len(lp) == 32 and float(bh_w[lp, 0].mean()) < 0.0)
    mouth_r1_raw = next(lp for lp in base_loops if len(lp) == 48)

    eye_r1_l, eye_mid_l, eye_r2_l, eye_triples_l = extract_eye_wall_rings(
        eye_r1_l_raw, ho_w, ho_adj, full_to_ho, ho_to_full, i0_verts
    )
    eye_r1_r, eye_mid_r, eye_r2_r, eye_triples_r = extract_eye_wall_rings(
        eye_r1_r_raw, ho_w, ho_adj, full_to_ho, ho_to_full, i0_verts
    )
    mouth_r1, mouth_mid, mouth_r2, mouth_triples, mouth_r2_upper, mouth_r2_lower = extract_mouth_rings(
        mouth_r1_raw, ho_w, face_island, bh_widx, full_to_ho, ho_adj
    )
    print(
        f"Base open-loop rings: eyeL=(r1:{len(eye_r1_l)}, mid:{len(eye_mid_l)}, r2:{len(eye_r2_l)}) "
        f"eyeR=(r1:{len(eye_r1_r)}, mid:{len(eye_mid_r)}, r2:{len(eye_r2_r)}) "
        f"mouth=(r1:{len(mouth_r1)}, mid:{len(mouth_mid)}, r2:{len(mouth_r2)}, upper:{len(mouth_r2_upper)}, lower:{len(mouth_r2_lower)})"
    )

    # Extract base landmarks on HEAD-ONLY mesh so chin_bot isn't polluted by the neck
    base_lm, _ = base_fit.extract_landmarks(ho_w, ho_widx, be_raw, bt_raw, is_target=False)
    ep_b = ho_w[eye_r2_l]
    base_lm["eye_in_l"] = ep_b[np.argmin(ep_b[:, 0])].copy()
    base_lm["eye_out_l"] = ep_b[np.argmax(ep_b[:, 0])].copy()
    base_lm["eye_top_l"] = ep_b[np.argmax(ep_b[:, 1])].copy()
    base_lm["eye_bot_l"] = ep_b[np.argmin(ep_b[:, 1])].copy()
    for k in ("eye_in_l", "eye_out_l", "eye_top_l", "eye_bot_l"):
        r = base_lm[k].copy()
        r[0] *= -1.0
        base_lm[k[:-2] + "_r"] = r

    # 2. Load target GLB cleanly, auto-center X, and measure ground-truth proportions
    tgt_meshes = target_meshes if target_meshes is not None else base_fit.load_glb_meshes(target_glb)[0]
    face_k, eye_k, teeth_k = base_fit.pick_target_meshes(tgt_meshes)
    th_raw, th_idx = tgt_meshes[face_k]
    te_raw, te_idx = tgt_meshes[eye_k]
    tt_raw, tt_idx = tgt_meshes[teeth_k]
    print(f"Picked target meshes: face={face_k}, eyes={eye_k}, teeth={teeth_k}")

    th_w, th_widx, _ = base_fit.weld_vertices(th_raw, th_idx)
    tgt_lm_pre, tgt_extra_pre = base_fit.extract_landmarks(th_w, th_widx, te_raw, tt_raw, is_target=True)
    target_props = base_fit.measure_target_proportions(tgt_meshes, face_k, tgt_lm_pre, tgt_extra_pre)

    # Auto-center off-center target X (e.g. Jeff Hardy's -0.8 mm)
    if tgt_extra_pre["eye_loop_l"] is not None and tgt_extra_pre["eye_loop_r"] is not None:
        x_bias = 0.5 * (
            float(th_w[tgt_extra_pre["eye_loop_l"], 0].mean())
            + float(th_w[tgt_extra_pre["eye_loop_r"], 0].mean())
        )
    else:
        x_bias = 0.0
    th_w = th_w - np.array([x_bias, 0.0, 0.0])
    te_raw = te_raw - np.array([x_bias, 0.0, 0.0])
    tt_raw = tt_raw - np.array([x_bias, 0.0, 0.0])

    tgt_lm_raw, tgt_extra = base_fit.extract_landmarks(th_w, th_widx, te_raw, tt_raw, is_target=True)
    has_open_mouth = tgt_extra["mouth_loop"] is not None

    # Find true visible eyelid/mouth rims by walking out of deep target socket tunnels
    rim_l, tun_l, hop_el = (None, set(), -1)
    rim_r, tun_r, hop_er = (None, set(), -1)
    if tgt_extra["eye_loop_l"] is not None and tgt_extra["eye_loop_r"] is not None:
        eye_front_z = float(te_raw[:, 2].max())
        rim_l, tun_l, hop_el = find_visible_rim(th_w, th_widx, tgt_extra["eye_loop_l"], 0.35, eye_front_z=eye_front_z)
        rim_r, tun_r, hop_er = find_visible_rim(th_w, th_widx, tgt_extra["eye_loop_r"], 0.35, eye_front_z=eye_front_z)
        ep_t = th_w[rim_l]
        tgt_lm_raw["eye_in_l"] = ep_t[np.argmin(ep_t[:, 0])].copy()
        tgt_lm_raw["eye_out_l"] = ep_t[np.argmax(ep_t[:, 0])].copy()
        tgt_lm_raw["eye_top_l"] = ep_t[np.argmax(ep_t[:, 1])].copy()
        tgt_lm_raw["eye_bot_l"] = ep_t[np.argmin(ep_t[:, 1])].copy()
        for k in ("eye_in_l", "eye_out_l", "eye_top_l", "eye_bot_l"):
            r = tgt_lm_raw[k].copy()
            r[0] *= -1.0
            tgt_lm_raw[k[:-2] + "_r"] = r

    m_rim, m_tun, hop_m = (None, set(), -1)
    if has_open_mouth:
        m_rim, m_tun, hop_m = find_visible_rim(th_w, th_widx, tgt_extra["mouth_loop"], 0.20)
        mp_t = th_w[m_rim]
        tgt_lm_raw["mouth_center"] = np.array([0.0, float(mp_t[:, 1].mean()), float(mp_t[:, 2].max())])
        mc_x = 0.5 * (abs(float(mp_t[:, 0].max())) + abs(float(mp_t[:, 0].min())))
        mc_pts = mp_t[np.abs(mp_t[:, 0]) > mc_x * 0.85]
        tgt_lm_raw["mouth_corner_l"] = np.array([mc_x, float(mc_pts[:, 1].mean()), float(mc_pts[:, 2].mean())])
        tgt_lm_raw["mouth_corner_r"] = tgt_lm_raw["mouth_corner_l"] * np.array([-1.0, 1.0, 1.0])

    print(
        f"Target x_bias={x_bias*1000:+.2f}mm | mouth={'OPEN(hop '+str(hop_m)+', rim '+str(len(m_rim))+')' if has_open_mouth else 'CLOSED'} "
        f"| eye_rim_hops=(L:{hop_el}, R:{hop_er})"
    )
    print(f"Target proportions: {target_props}")

    # Modest 1:1 rigid alignment (preserves true head scale without overshooting collar height!)
    base_anchor = 0.65 * (base_lm["eye_center_l"] * np.array([0, 1, 1])) + 0.35 * base_lm["mouth_center"]
    tgt_anchor = 0.65 * (tgt_lm_raw["eye_center_l"] * np.array([0, 1, 1])) + 0.35 * tgt_lm_raw["mouth_center"]
    shift = base_anchor - tgt_anchor + np.array([0.0, 0.008, 0.0])
    shift[0] = 0.0
    chin_tip_after = float(tgt_lm_raw["chin_tip"][1] + shift[1])
    if chin_tip_after < float(base_lm["chin_tip"][1]) + 0.002:
        shift[1] += min(0.015, float(base_lm["chin_tip"][1]) + 0.002 - chin_tip_after)

    th_al = th_w + shift
    te_al = te_raw + shift
    tt_al = tt_raw + shift
    tgt_lm = {k: v + shift for k, v in tgt_lm_raw.items()}
    brow_y = float(tgt_lm["glabella"][1])
    print(f"1:1 Rigid alignment shift (m): {np.round(shift, 4).tolist()}")

    # For closed-mouth targets, strip internal mouth-pocket vertices and trace the outer lip-slit curve
    closed_mouth_pocket: set[int] = set()
    slit_x = np.array([], dtype=np.float64)
    slit_y = np.array([], dtype=np.float64)
    slit_z = np.array([], dtype=np.float64)
    if not has_open_mouth:
        tnrm_al = base_fit.compute_vertex_normals(th_al, th_widx)
        ty_al = float(tt_al[:, 1].mean())
        tz_min_al = float(tt_al[:, 2].min()) - 0.010
        in_mouth_box = (
            (np.abs(th_al[:, 0]) < 0.036)
            & (np.abs(th_al[:, 1] - ty_al) < 0.016)
            & (th_al[:, 2] > tz_min_al)
        )
        pocket = np.zeros(len(th_al), dtype=bool)
        for vi in np.nonzero(in_mouth_box)[0]:
            xi = float(th_al[vi, 0])
            col = th_al[in_mouth_box & (np.abs(th_al[:, 0] - xi) < 0.005)]
            if len(col) and float(th_al[vi, 2]) < float(col[:, 2].max()) - 0.012 and float(tnrm_al[vi, 2]) < 0.05:
                pocket[vi] = True
        closed_mouth_pocket = {int(v) for v in np.nonzero(pocket)[0]}
        outer_m = in_mouth_box & (~pocket)
        mc_x = abs(float(tgt_lm["mouth_corner_l"][0]))
        sx_list, sy_list, sz_list = [], [], []
        for xc in np.linspace(0.0, mc_x, 9):
            band = th_al[outer_m & (np.abs(np.abs(th_al[:, 0]) - xc) < 0.004) & (np.abs(th_al[:, 1] - ty_al) < 0.012)]
            if len(band) == 0:
                continue
            crease_band = band[np.abs(band[:, 1] - ty_al) < 0.006]
            pt = crease_band[np.argmin(crease_band[:, 2])] if len(crease_band) else band[np.argmin(np.abs(band[:, 1] - ty_al))]
            sx_list.append(float(xc))
            sy_list.append(float(pt[1]))
            sz_list.append(float(pt[2]))
        if sx_list:
            slit_x = np.array(sx_list, dtype=np.float64)
            sy_arr = np.array(sy_list, dtype=np.float64)
            sz_arr = np.array(sz_list, dtype=np.float64)
            sy_arr = np.clip(sy_arr, sy_arr[0] - 0.0018, sy_arr[0] + 0.0010)
            if len(sy_arr) >= 3:
                sy_sm = sy_arr.copy()
                sz_sm = sz_arr.copy()
                sy_sm[1:-1] = 0.25 * sy_arr[:-2] + 0.5 * sy_arr[1:-1] + 0.25 * sy_arr[2:]
                sz_sm[1:-1] = 0.25 * sz_arr[:-2] + 0.5 * sz_arr[1:-1] + 0.25 * sz_arr[2:]
                slit_y, slit_z = sy_sm, sz_sm
            else:
                slit_y, slit_z = sy_arr, sz_arr
        print(f"Closed-mouth pocket stripped: {len(closed_mouth_pocket)} verts | lip-slit samples: {len(slit_x)}")

    # Build clean BVH shells (excluding top scalp cut, deep socket tunnels, and closed mouth pocket)
    bvh_shell, bvh_clean, th_clean = build_target_bvh_shells(
        th_al, th_widx, tgt_extra, brow_y, rim_l, rim_r, m_rim, tun_l | tun_r | m_tun | closed_mouth_pocket
    )
    tgt_z_min = float(th_clean[:, 2].min())
    tgt_y_min = float(th_clean[:, 1].min())
    tgt_skull_top = max(float(th_al[:, 1].max()), float(tgt_lm["forehead_mid"][1]) + 0.048)

    # 3a. Smooth zero-flip SPD TPS coarse warp on detached Head-Only mesh
    lm_keys = [
        k for k in base_lm.keys() if not k.startswith(("eye_cornea", "jaw_corner", "midjaw", "chin_bot", "ear_"))
    ]
    src_pts = [base_lm[k] for k in lm_keys]
    dst_pts = [tgt_lm[k] for k in lm_keys]

    head_w_scale = float(tgt_lm["temple_l"][0] / max(base_lm["temple_l"][0], 1e-4))
    head_h_shift = float(tgt_skull_top - ho_w[:, 1].max())
    for p_back in [
        np.array([0.0, 1.742, -0.020]),
        np.array([0.0, 1.715, -0.075]),
        np.array([0.0, 1.640, -0.108]),
        np.array([0.072, 1.685, -0.045]),
        np.array([-0.072, 1.685, -0.045]),
    ]:
        src_pts.append(p_back)
        dst_pts.append(
            np.array(
                [
                    p_back[0] * head_w_scale,
                    p_back[1] + head_h_shift * 1.0,
                    p_back[2] * max(0.95, min(1.12, head_w_scale)),
                ]
            )
        )

    V_tps = base_fit.symmetrize_positions(
        base_fit.tps_rbf_warp(np.array(src_pts), np.array(dst_pts), ho_w, reg=5e-3),
        ho_mirror_map,
    )
    fl_tps0, _ = base_fit.count_flipped_tris(ho_w, V_tps, ho_widx)
    if fl_tps0 > 0:
        V_tps = ensure_zero_flipped_tris(
            ho_w, ho_w, V_tps, ho_widx, np.zeros(len(ho_w), dtype=bool), ho_mirror_map, label=f"{character_id}_tps"
        )

    # Topological feature masks & smooth surface weight map
    eye_wall_mask = np.zeros(len(ho_w), dtype=bool)
    eye_r2_mask = np.zeros(len(ho_w), dtype=bool)
    for lst in (eye_r1_l, eye_mid_l, eye_r1_r, eye_mid_r):
        eye_wall_mask[lst] = True
    for lst in (eye_r2_l, eye_r2_r):
        eye_r2_mask[lst] = True

    mouth_in_mask = np.zeros(len(ho_w), dtype=bool)
    mouth_r2_mask = np.zeros(len(ho_w), dtype=bool)
    mouth_in_mask[mouth_r1 + mouth_mid] = True
    mouth_r2_mask[mouth_r2] = True

    is_ear = (np.abs(ho_w[:, 0]) > 0.072) & (ho_w[:, 1] > 1.582) & (ho_w[:, 1] < 1.665) & (ho_w[:, 2] < 0.025)
    eye_r3 = {nb for v in (eye_r2_l + eye_r2_r) for nb in ho_adj[v] if not eye_wall_mask[nb] and not eye_r2_mask[nb]}
    mouth_r3 = {nb for v in mouth_r2 for nb in ho_adj[v] if not mouth_in_mask[nb] and not mouth_r2_mask[nb]}

    # Pre-compute exact angular eyelid & topological mouth rim targets
    eye_r2_target: dict[int, np.ndarray] = {}
    if rim_l is not None and rim_r is not None:
        tgt_el = th_al[rim_l]
        tgt_er = th_al[rim_r]
        bl_pts = ho_w[eye_r2_l]
        bl_c = bl_pts[:, :2].mean(axis=0)
        bl_sx = max(float(np.abs(bl_pts[:, 0] - bl_c[0]).max()), 1e-4)
        bl_sy = max(float(np.abs(bl_pts[:, 1] - bl_c[1]).max()), 1e-4)
        tl_c = tgt_el[:, :2].mean(axis=0)
        tr_c = tgt_er[:, :2].mean(axis=0)
        for rv in eye_r2_l:
            th = math.atan2((ho_w[rv, 1] - bl_c[1]) / bl_sy, (ho_w[rv, 0] - bl_c[0]) / bl_sx)
            eye_r2_target[rv] = base_fit.sample_angular_loop(tgt_el, tl_c, th)
        for rv in eye_r2_r:
            th = math.atan2((ho_w[rv, 1] - bl_c[1]) / bl_sy, (ho_w[rv, 0] + bl_c[0]) / bl_sx)
            eye_r2_target[rv] = base_fit.sample_angular_loop(tgt_er, tr_c, th)

    mouth_r2_target: dict[int, np.ndarray] = {}
    if has_open_mouth and m_rim is not None:
        tgt_mp = th_al[m_rim]
        b_m_xmax = max(float(np.abs(ho_w[mouth_r2, 0]).max()), 1e-4)
        for rv in mouth_r2:
            xn = float(np.clip(ho_w[rv, 0] / b_m_xmax, -1.0, 1.0))
            pt_u = base_fit.sample_mouth_branch(tgt_mp, True, xn)
            pt_l = base_fit.sample_mouth_branch(tgt_mp, False, xn)
            mid_p = 0.5 * (pt_u + pt_l)
            is_u = rv in mouth_r2_upper and rv not in mouth_r2_lower
            is_l = rv in mouth_r2_lower and rv not in mouth_r2_upper
            dy = 0.0
            mouth_r2_target[rv] = np.array([mid_p[0], mid_p[1] + dy, mid_p[2] + 0.0004], dtype=np.float64)
    elif len(slit_x) > 0:
        mc_x = abs(float(tgt_lm["mouth_corner_l"][0]))
        b_m_xmax = max(float(np.abs(ho_w[mouth_r2, 0]).max()), 1e-4)
        for rv in mouth_r2:
            xn = float(np.clip(ho_w[rv, 0] / b_m_xmax, -1.0, 1.0))
            qx = abs(xn) * mc_x
            my = float(np.interp(qx, slit_x, slit_y))
            mz = float(np.interp(qx, slit_x, slit_z))
            is_u = rv in mouth_r2_upper and rv not in mouth_r2_lower
            is_l = rv in mouth_r2_lower and rv not in mouth_r2_upper
            dy = 0.0
            mouth_r2_target[rv] = np.array([math.copysign(qx, xn), my + dy, mz + 0.0003], dtype=np.float64)

    use_mouth_pin = bool(mouth_r2_target)
    w_front = smoothstep(tgt_z_min + 0.022, tgt_z_min + 0.055, V_tps[:, 2])
    scalp_y = brow_y + 0.056 - np.clip((0.065 - V_tps[:, 2]) * 0.42, 0.0, 0.048)
    w_top = 1.0 - smoothstep(scalp_y - 0.028, scalp_y, V_tps[:, 1])
    w_bot = smoothstep(tgt_y_min + 0.006, tgt_y_min + 0.024, V_tps[:, 1])
    w_subjaw = 1.0 - (
        1.0 - smoothstep(float(tgt_lm["chin_tip"][2]) - 0.070, float(tgt_lm["chin_tip"][2]) - 0.030, V_tps[:, 2])
    ) * (1.0 - smoothstep(float(tgt_lm["chin_tip"][1]) - 0.005, float(tgt_lm["chin_tip"][1]) + 0.035, V_tps[:, 1]))
    surf_mask = w_front * w_top * w_bot * w_subjaw
    excl = eye_wall_mask | eye_r2_mask | mouth_in_mask | is_ear
    if use_mouth_pin:
        excl |= mouth_r2_mask
    surf_mask[excl] = 0.0
    surf_mask[list(eye_r3)] *= 0.25
    if use_mouth_pin:
        surf_mask[list(mouth_r3)] *= 0.45
    cranium_free = (V_tps[:, 1] > brow_y + 0.042) | (V_tps[:, 2] < tgt_z_min + 0.032) | is_ear

    # 3b. 4-Stage Progressive Sparse-CG Graph-Laplacian `(D - A)` Conforming (delta from V_tps)
    V_cur = V_tps.copy()
    fl_hist = [base_fit.count_flipped_tris(ho_w, V_cur, ho_widx)[0]]
    active_ids = np.nonzero(surf_mask > 0.02)[0]
    free_cr = cranium_free & (surf_mask < 0.05)

    for alpha, w_s, max_d in [(6.0, 1.5, 0.030), (2.5, 5.0, 0.022), (1.0, 14.0, 0.015), (0.4, 30.0, 0.010)]:
        P_t = V_cur.copy()
        W_t = np.zeros(len(ho_w), dtype=np.float64)
        for i in active_ids:
            loc, _, _, dist = bvh_shell.find_nearest(Vector(V_cur[i]))
            if loc is None or dist > max_d:
                continue
            P_t[i] = np.array([loc.x, loc.y, loc.z], dtype=np.float64)
            W_t[i] = surf_mask[i] * w_s

        P_t[free_cr] = V_tps[free_cr]
        W_t[free_cr] = 1.0

        for rv, pt in eye_r2_target.items():
            P_t[rv] = pt
            W_t[rv] = 80.0
        for triples in (eye_triples_l, eye_triples_r):
            for r2v, mv, r1v in triples:
                P_t[mv] = P_t[r2v] + (V_tps[mv] - V_tps[r2v])
                P_t[r1v] = P_t[r2v] + (V_tps[r1v] - V_tps[r2v])
                W_t[mv] = 80.0
                W_t[r1v] = 80.0

        if use_mouth_pin:
            for rv, pt in mouth_r2_target.items():
                P_t[rv] = pt
                W_t[rv] = 28.0
        else:
            for rv in mouth_r2:
                loc, _, _, dist = bvh_shell.find_nearest(Vector(V_cur[rv]))
                if loc is not None and dist <= max_d:
                    P_t[rv] = np.array([loc.x, loc.y, loc.z], dtype=np.float64)
                    W_t[rv] = 14.0
        for r2v, mv, r1v in mouth_triples:
            P_t[mv] = P_t[r2v] + (V_tps[mv] - V_tps[r2v])
            P_t[r1v] = P_t[r2v] + (V_tps[r1v] - V_tps[r2v])
            W_t[mv] = 28.0
            W_t[r1v] = 28.0

        delta = solve_ho(alpha, W_t, W_t[:, None] * (P_t - V_tps), x0=(V_cur - V_tps))
        V_cur = base_fit.symmetrize_positions(V_tps + delta, ho_mirror_map)
        fl_hist.append(base_fit.count_flipped_tris(ho_w, V_cur, ho_widx)[0])

    print(f"Progressive Laplacian flip history (TPS -> stage 4): {fl_hist}")
    V_cur = ensure_zero_flipped_tris(
        ho_w, V_tps, V_cur, ho_widx, np.zeros(len(ho_w), dtype=bool), ho_mirror_map, label=f"{character_id}_head"
    )

    # 4. Option A — Laplacian Neck Re-Weld (Island 1) + Guaranteed-Smooth Reference
    def reweld_neck(head_pos: np.ndarray) -> np.ndarray:
        P_nk = nk_w.copy()
        W_nk = np.zeros(len(nk_w), dtype=np.float64)
        for ni, fv in enumerate(nk_to_full):
            if fv in collar_h_w:
                P_nk[ni] = bh_w[fv]
                W_nk[ni] = 2000.0
            elif fv in neck_seam_full:
                P_nk[ni] = head_pos[full_to_ho[fv]]
                W_nk[ni] = 2000.0
        V_nk = nk_w + solve_nk(2.0, W_nk, W_nk[:, None] * (P_nk - nk_w))
        out = bh_w.copy()
        for ni, fv in enumerate(nk_to_full):
            out[fv] = V_nk[ni]
        for hi, fv in enumerate(ho_to_full):
            out[fv] = head_pos[hi]
        out = base_fit.symmetrize_positions(out, mirror_map_full)
        out[is_collar_full] = bh_w[is_collar_full]
        return out

    V_ref_full = reweld_neck(V_tps)
    V_full = reweld_neck(V_cur)
    V_full = ensure_zero_flipped_tris(
        bh_w, V_ref_full, V_full, bh_widx, is_collar_full, mirror_map_full, label=character_id
    )
    n_flip_welded, _ = base_fit.count_flipped_tris(bh_w, V_full, bh_widx)

    # Evaluate front-face surface accuracy over active conformed front face against bvh_clean
    front_ho = np.nonzero(surf_mask > 0.5)[0]
    errs = []
    for hi in front_ho:
        loc, _, _, dist = bvh_clean.find_nearest(Vector(V_full[ho_to_full[int(hi)]]))
        if loc is not None:
            errs.append(dist * 1000.0)
    errs = np.array(errs)
    print(
        f"\n[OPTION-A SCULPT QUALITY: {character_id}] {time.time()-t0:.2f}s | flipped_tris={n_flip_welded} | "
        f"front_face verts={len(errs)} | mean={errs.mean():.3f}mm median={np.median(errs):.3f}mm "
        f"p95={np.percentile(errs,95):.3f}mm max={errs.max():.3f}mm"
    )

    # Unweld to exact 3,843 post-export skin vertex order (0.0000 mm UV-seam split!)
    bh_fitted = V_full[bh_r2w]
    collar_raw_mask = np.array([i in collar_h_raw for i in range(n_skin)], dtype=bool)
    bh_fitted[collar_raw_mask] = bh_raw[collar_raw_mask]

    # Post-export glTF triangle flipped-tri check (relax any rare diagonal flip toward V_ref_full!)
    bh_fitted = ensure_zero_flipped_tris(
        bh_raw, V_ref_full[bh_r2w], bh_fitted, bh_idx, collar_raw_mask, mirror_map=None, label=f"{character_id}_post"
    )
    skin_deltas = bh_fitted - bh_raw
    skin_deltas[collar_raw_mask] = 0.0
    n_flip_final, _ = base_fit.count_flipped_tris(bh_raw, bh_raw + skin_deltas, bh_idx)
    assert n_flip_final == 0

    # 5. Exact Eyes placement matched to base_head.glb eyeball-to-eyelid seating
    b_el = be_raw[be_raw[:, 0] > 0]
    b_er = be_raw[be_raw[:, 0] < 0]
    b_eye_l_c = b_el.mean(axis=0)
    b_eye_r_c = b_er.mean(axis=0)
    b_eye_w = float(b_el[:, 0].max() - b_el[:, 0].min())
    b_eye_r = 0.5 * float(b_el[:, 2].max() - b_el[:, 2].min())

    eye_r2_l_full = [ho_to_full[v] for v in eye_r2_l]
    eye_r2_r_full = [ho_to_full[v] for v in eye_r2_r]
    sc_el = V_full[eye_r2_l_full]
    sc_er = V_full[eye_r2_r_full]
    tgt_eye_w = float(2.0 * tgt_extra["eye_r"])
    eye_scale = float(np.clip(tgt_eye_w / max(b_eye_w, 1e-4), 0.85, 1.15))
    scaled_r = b_eye_r * eye_scale

    ey_l_cx = 0.5 * (abs(float(sc_el[:, 0].mean())) + abs(float(sc_er[:, 0].mean())))
    ey_l_cy = 0.5 * (float(sc_el[:, 1].mean()) + float(sc_er[:, 1].mean()))
    ey_r2_z_mean = 0.5 * (float(sc_el[:, 2].mean()) + float(sc_er[:, 2].mean()))
    ey_r2_z_max = 0.5 * (float(sc_el[:, 2].max()) + float(sc_er[:, 2].max()))
    ey_front_z = min(ey_r2_z_mean + 0.0023, ey_r2_z_max - 0.0010)
    t_eye_center_l = np.array([ey_l_cx, ey_l_cy, ey_front_z - scaled_r])
    t_eye_center_r = np.array([-ey_l_cx, ey_l_cy, ey_front_z - scaled_r])

    be_fitted = be_raw.copy()
    l_mask = be_raw[:, 0] > 0
    be_fitted[l_mask] = (be_raw[l_mask] - b_eye_l_c) * eye_scale + t_eye_center_l
    be_fitted[~l_mask] = (be_raw[~l_mask] - b_eye_r_c) * eye_scale + t_eye_center_r
    eye_deltas = be_fitted - be_raw

    # Exact Teeth placement: 30 mm behind sculpted mouth_r2 front Z
    mouth_r2_full = [ho_to_full[v] for v in mouth_r2]
    sc_mouth_c = V_full[mouth_r2_full].mean(axis=0)
    sc_mouth_front_z = float(V_full[mouth_r2_full, 2].max())
    bt_c = bt_raw.mean(axis=0)
    teeth_target_c = np.array([0.0, float(sc_mouth_c[1]), sc_mouth_front_z - 0.030])
    bt_fitted = bt_raw + (teeth_target_c - bt_c)
    teeth_deltas = bt_fitted - bt_raw

    all_deltas = np.vstack([skin_deltas, eye_deltas, teeth_deltas])
    head_bone_delta = np.array([0.0, (ey_l_cy - float(base_lm["eye_center_l"][1])) * 0.5, 0.0])

    # Export exact runtime head morph JSON (4,367 vertices)
    morph_out = UNIFIED / f"morphs/head/{character_id}_exact.json"
    morph_doc = {
        "id": f"{character_id}_exact",
        "target": "head",
        "vertexCount": int(len(all_deltas)),
        "female": False,
        "deltas": [round(float(x), 6) for x in all_deltas.reshape(-1)],
        "boneHeadDeltas": {
            "neck_01": [0.0, 0.0, 0.0],
            "Head": [round(float(v), 6) for v in head_bone_delta],
        },
    }
    if write:
        morph_out.write_text(json.dumps(morph_doc))
        print(f"Saved Option-A exact head morph: {morph_out} ({len(all_deltas)} verts)")

    # Export per-region vertex-delta calibration analysis JSON
    region_stats = region_deltas(bh_raw, base_lm, skin_deltas)
    lm_report = {}
    for k in sorted(base_lm.keys()):
        if k.endswith("_r"):
            continue
        d = (tgt_lm[k] - base_lm[k]) * 1000.0
        lm_report[k] = {
            "baseMm": [round(float(v * 1000), 2) for v in base_lm[k]],
            "targetMm": [round(float(v * 1000), 2) for v in tgt_lm[k]],
            "deltaMm": [round(float(v), 2) for v in d],
        }

    fitted_chin_bot = float(bh_fitted[(np.abs(bh_fitted[:, 0]) < 0.020) & (bh_fitted[:, 2] > 0.04), 1].min())
    fitted_crown = float(bh_fitted[:, 1].max())
    analysis_dir = REPO / "scripts/blender/exact_head_fits"
    analysis_dir.mkdir(parents=True, exist_ok=True)
    analysis_path = analysis_dir / f"{character_id}_head_delta_analysis.json"
    analysis_doc = {
        "character": character_id,
        "label": label,
        "method": "option_a_neck_detach_spd_tps_progressive_sparse_cg_laplacian_and_reweld",
        "targetGlb": str(target_glb.relative_to(REPO)),
        "targetMouthType": "open" if has_open_mouth else "closed",
        "baseGlb": "public/assets/characters/creator2/unified/base_head.glb",
        "baseSkinVertices": n_skin,
        "morphFile": f"public/assets/characters/creator2/unified/morphs/head/{character_id}_exact.json",
        "alignmentShiftMeters": [round(float(v), 6) for v in shift],
        "targetXBiasMeters": round(float(x_bias), 6),
        "fitQuality": {
            "flippedTriangles": n_flip_final,
            "frontFaceVerticesEvaluated": int(len(errs)),
            "meanSurfaceErrorMm": round(float(errs.mean()), 3),
            "medianSurfaceErrorMm": round(float(np.median(errs)), 3),
            "p95SurfaceErrorMm": round(float(np.percentile(errs, 95)), 3),
            "maxSurfaceErrorMm": round(float(errs.max()), 3),
        },
        "headToBodyProportions": {
            "target": target_props,
            "fittedHeadHeightMm": round((fitted_crown - fitted_chin_bot) * 1000.0, 1),
            "fittedNeckGapAboveCollarMm": round((fitted_chin_bot - collar_y_max) * 1000.0, 1),
        },
        "landmarkDeltasMm": lm_report,
        "regionVertexStatsMm": region_stats,
        "eyeTransform": {
            "scale": round(eye_scale, 4),
            "leftCenterDeltaMm": [round(float(v * 1000), 2) for v in (t_eye_center_l - b_eye_l_c)],
        },
        "teethDeltaMm": [round(float(v * 1000), 2) for v in (teeth_target_c - bt_c)],
    }
    if write:
        analysis_path.write_text(json.dumps(analysis_doc, indent=2))
        print(f"Saved calibration analysis: {analysis_path}")

    return {
        # The full-body solve reuses the detached facial fit in memory. Never
        # publish an intermediate, stationary collar over a moving one.
        "surface": bvh_clean,
        "facial_vertices": np.array(ho_to_full)[front_ho],
        "neck_vertices": np.array(sorted(neck_verts - neck_seam_full)),
        "eye_columns": np.array(ho_to_full)[eye_triples_l + eye_triples_r],
        "eye_targets": np.array([eye_r2_target[v] for v, _, _ in eye_triples_l + eye_triples_r])
            if eye_r2_target else None,
        "mouth_columns": np.array(ho_to_full)[mouth_triples],
        "skin_map": bh_r2w,
        "landmarks": base_lm,
        "shift": shift,
        "bh_raw": bh_raw,
        "bh_fitted": bh_fitted,
        "bh_idx": bh_idx,
        "be_raw": be_raw,
        "be_fitted": be_fitted,
        "be_idx": be_idx,
        "bt_raw": bt_raw,
        "bt_fitted": bt_fitted,
        "bt_idx": bt_idx,
        "th_al": th_al,
        "th_widx": th_widx,
        "te_al": te_al,
        "te_idx": te_idx,
        "tt_al": tt_al,
        "tt_idx": tt_idx,
        "analysis": analysis_doc,
    }


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--character", default="undertaker")
    ap.add_argument("--label", default="Undertaker (Exact High-Poly Fit)")
    ap.add_argument("--target", default="public/assets/characters/models/Undertaker-highpoly.glb")
    ap.add_argument("--render-dir", default="")
    args = ap.parse_args(argv)

    fit_res = sculpt_head_in_blender(REPO / args.target, args.character, args.label)
    if args.render_dir:
        base_fit.render_comparison(fit_res, Path(args.render_dir), prefix=args.character)
    print("BLENDER_SCULPT_DONE")


if __name__ == "__main__":
    main()
