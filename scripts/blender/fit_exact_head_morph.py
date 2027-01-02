#!/usr/bin/env python3
"""
Reusable Landmark-Guided Biharmonic Non-Rigid Surface Registration for HD Character Creator 2.

Conforms `UnifiedHead` (1,573 skin verts + 420 eye verts + 104 teeth verts) onto any
target high-poly character head GLB (starting with `Undertaker-highpoly.glb`) so that
in Clay and Wireframe views the face shape matches the target ground-truth geometry
as closely as `UnifiedHead`'s topology allows, while preserving:
  - 100% watertight round bald cranium (biharmonic extrapolation over open target scalps)
  - 0.0000 mm welded neck collar against `base_body.glb`
  - 0.0000 mm UV-seam consistency across all 110 UV-split vertex pairs
  - 0 flipped triangles and exact left-right facial symmetry
  - Exact per-vertex delta vector (2,097 vertices) + anatomical region calibration dataset
    for deriving data-driven CAW facial sliders across multiple characters.

Run via headless Blender:
  /opt/blender/blender -b --factory-startup --python scripts/blender/fit_exact_head_morph.py -- \
      --character undertaker \
      --target public/assets/characters/models/Undertaker-highpoly.glb \
      --render-dir /tmp/taker_fit
"""

from __future__ import annotations

import argparse
import json
import math
import re
import struct
import sys
from collections import Counter, defaultdict
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"


# ---------------------------------------------------------------------------
# glTF 2.0 binary reader (world-space positions in glTF Y-up metres)
# ---------------------------------------------------------------------------

def load_glb_meshes(path: Path):
    return read_glb_meshes(path.read_bytes())


def read_glb_meshes(raw: bytes):
    """Read a GLB in memory, including one decoded from a roster bundle."""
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
        tn = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
        arr = np.frombuffer(raw, dtype=dt, count=a["count"] * tn, offset=off).copy()
        return arr.reshape(a["count"], tn) if tn > 1 else arr

    nodes = g.get("nodes", [])
    parents = {}
    for pi, n in enumerate(nodes):
        for ci in n.get("children", []):
            parents[ci] = pi

    def lmat(n):
        if "matrix" in n:
            return np.array(n["matrix"], dtype=np.float64).reshape(4, 4).T
        t = np.array(n.get("translation", [0, 0, 0]), dtype=np.float64)
        s = np.array(n.get("scale", [1, 1, 1]), dtype=np.float64)
        qx, qy, qz, qw = n.get("rotation", [0, 0, 0, 1])
        R = np.array(
            [
                [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw), 0],
                [2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw), 0],
                [2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy), 0],
                [0, 0, 0, 1],
            ],
            dtype=np.float64,
        )
        M = np.eye(4)
        M[:3, :3] = R[:3, :3] * s[None, :]
        M[:3, 3] = t
        return M

    wm = {}

    def wmat(i):
        if i not in wm:
            wm[i] = wmat(parents[i]) @ lmat(nodes[i]) if i in parents else lmat(nodes[i])
        return wm[i]

    meshes = {}
    bones = {}
    for ni, n in enumerate(nodes):
        nm = n.get("name", f"node_{ni}")
        M = wmat(ni)
        if "mesh" not in n:
            bones[nm] = M[:3, 3].copy()
            continue
        mesh = g["meshes"][n["mesh"]]
        for pi, pr in enumerate(mesh["primitives"]):
            p = acc(pr["attributes"]["POSITION"]).astype(np.float64)
            pw = (np.hstack([p, np.ones((len(p), 1))]) @ M.T)[:, :3]
            idx = acc(pr["indices"]).astype(np.int32).reshape(-1, 3)
            key = nm if pi == 0 else f"{nm}_{pi}"
            meshes[key] = (pw, idx)
    return meshes, bones


# ---------------------------------------------------------------------------
# Topology & geometry helpers
# ---------------------------------------------------------------------------

def weld_vertices(pos: np.ndarray, idx: np.ndarray, tol: int = 4):
    uniq = {}
    raw_to_w = np.zeros(len(pos), dtype=np.int32)
    for i, p in enumerate(pos):
        k = (round(float(p[0]), tol), round(float(p[1]), tol), round(float(p[2]), tol))
        if k not in uniq:
            uniq[k] = len(uniq)
        raw_to_w[i] = uniq[k]
    n_w = len(uniq)
    w_pos = np.zeros((n_w, 3), dtype=np.float64)
    w_cnt = np.zeros(n_w, dtype=np.int32)
    for i, u in enumerate(raw_to_w):
        w_pos[u] += pos[i]
        w_cnt[u] += 1
    w_pos /= w_cnt[:, None]
    w_idx = raw_to_w[idx]
    return w_pos, w_idx, raw_to_w


def compute_vertex_normals(pos: np.ndarray, idx: np.ndarray) -> np.ndarray:
    v0 = pos[idx[:, 0]]
    v1 = pos[idx[:, 1]]
    v2 = pos[idx[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    nrm = np.zeros_like(pos)
    np.add.at(nrm, idx[:, 0], fn)
    np.add.at(nrm, idx[:, 1], fn)
    np.add.at(nrm, idx[:, 2], fn)
    lens = np.linalg.norm(nrm, axis=1, keepdims=True)
    return nrm / np.maximum(lens, 1e-12)


def find_boundary_loops(pos: np.ndarray, idx: np.ndarray):
    ec = Counter()
    for a, b, c in idx:
        for u, v in ((int(a), int(b)), (int(b), int(c)), (int(c), int(a))):
            ec[(min(u, v), max(u, v))] += 1
    adj = defaultdict(list)
    for (u, v), cnt in ec.items():
        if cnt == 1:
            adj[u].append(v)
            adj[v].append(u)
    vis = set()
    loops = []
    for u in adj:
        if u in vis:
            continue
        comp = []
        st = [u]
        while st:
            cur = st.pop()
            if cur in vis:
                continue
            vis.add(cur)
            comp.append(cur)
            for nb in adj[cur]:
                if nb not in vis:
                    st.append(nb)
        loops.append(np.array(comp, dtype=np.int32))
    return loops


def build_laplacian(n: int, idx: np.ndarray) -> np.ndarray:
    adj = [set() for _ in range(n)]
    for a, b, c in idx:
        a, b, c = int(a), int(b), int(c)
        adj[a].update((b, c))
        adj[b].update((a, c))
        adj[c].update((a, b))
    L = np.zeros((n, n), dtype=np.float64)
    for i in range(n):
        d = len(adj[i])
        if d > 0:
            L[i, i] = 1.0
            inv = -1.0 / d
            for j in adj[i]:
                L[i, j] = inv
    return L


def build_mirror_map(w_pos: np.ndarray) -> np.ndarray:
    mir = w_pos.copy()
    mir[:, 0] *= -1.0
    d2 = ((mir[:, None, :] - w_pos[None, :, :]) ** 2).sum(axis=-1)
    return np.argmin(d2, axis=1).astype(np.int32)


def symmetrize_positions(w_pos: np.ndarray, mirror_idx: np.ndarray) -> np.ndarray:
    mir = w_pos[mirror_idx].copy()
    mir[:, 0] *= -1.0
    out = 0.5 * (w_pos + mir)
    mid = mirror_idx == np.arange(len(w_pos))
    out[mid, 0] = 0.0
    return out


def smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def tps_rbf_warp(src_pts: np.ndarray, dst_pts: np.ndarray, query_pts: np.ndarray, reg: float = 5e-3) -> np.ndarray:
    """3D biharmonic RBF with phi(r) = -r so (-D + reg*I) is strictly SPD on the affine-null space."""
    n = len(src_pts)
    D = np.linalg.norm(src_pts[:, None, :] - src_pts[None, :, :], axis=-1)
    P = np.hstack([np.ones((n, 1)), src_pts])
    A = np.zeros((n + 4, n + 4), dtype=np.float64)
    A[:n, :n] = -D + np.eye(n) * reg
    A[:n, n:] = P
    A[n:, :n] = P.T
    rhs = np.zeros((n + 4, 3), dtype=np.float64)
    rhs[:n] = dst_pts - src_pts
    sol = np.linalg.solve(A, rhs)
    W, coeff = sol[:n], sol[n:]
    Dq = np.linalg.norm(query_pts[:, None, :] - src_pts[None, :, :], axis=-1)
    Pq = np.hstack([np.ones((len(query_pts), 1)), query_pts])
    return query_pts + (-Dq) @ W + Pq @ coeff


def count_flipped_tris(pos_ref: np.ndarray, pos_cur: np.ndarray, idx: np.ndarray) -> tuple[int, np.ndarray]:
    n0 = np.cross(pos_ref[idx[:, 1]] - pos_ref[idx[:, 0]], pos_ref[idx[:, 2]] - pos_ref[idx[:, 0]])
    n1 = np.cross(pos_cur[idx[:, 1]] - pos_cur[idx[:, 0]], pos_cur[idx[:, 2]] - pos_cur[idx[:, 0]])
    n0 /= np.maximum(np.linalg.norm(n0, axis=1, keepdims=True), 1e-12)
    n1 /= np.maximum(np.linalg.norm(n1, axis=1, keepdims=True), 1e-12)
    dots = (n0 * n1).sum(axis=1)
    return int((dots < 0.0).sum()), dots


def sample_angular_loop(loop_pts: np.ndarray, center_xy: np.ndarray, theta: float) -> np.ndarray:
    """Interpolate a closed 3D loop (e.g. eyelid rim) cleanly by polar angle around center_xy."""
    dx = loop_pts[:, 0] - center_xy[0]
    dy = loop_pts[:, 1] - center_xy[1]
    # Normalize ellipse axes so angles distribute evenly across wide narrow eyelids
    sx = max(np.abs(dx).max(), 1e-4)
    sy = max(np.abs(dy).max(), 1e-4)
    ang = np.arctan2(dy / sy, dx / sx)
    order = np.argsort(ang)
    ang_s = ang[order]
    pts_s = loop_pts[order]
    # Wrap ends for periodic linear interpolation
    ang_w = np.concatenate([[ang_s[-1] - 2 * math.pi], ang_s, [ang_s[0] + 2 * math.pi]])
    pts_w = np.vstack([pts_s[-1:], pts_s, pts_s[:1]])
    idx = int(np.searchsorted(ang_w, theta))
    idx = max(1, min(idx, len(ang_w) - 1))
    a0, a1 = ang_w[idx - 1], ang_w[idx]
    t = (theta - a0) / max(a1 - a0, 1e-9)
    return pts_w[idx - 1] * (1.0 - t) + pts_w[idx] * t


def sample_mouth_branch(loop_pts: np.ndarray, is_upper: bool, x_norm: float) -> np.ndarray:
    """Interpolate upper or lower branch of a mouth-opening loop by normalized x in [-1, 1]."""
    ym = loop_pts[:, 1].mean()
    # Keep corners in both branches so ends meet cleanly
    xmax = max(np.abs(loop_pts[:, 0]).max(), 1e-4)
    if is_upper:
        sub = loop_pts[(loop_pts[:, 1] >= ym - 0.0005) | (np.abs(loop_pts[:, 0]) > xmax * 0.90)]
    else:
        sub = loop_pts[(loop_pts[:, 1] <= ym + 0.0005) | (np.abs(loop_pts[:, 0]) > xmax * 0.90)]
    if len(sub) < 3:
        sub = loop_pts
    xs = sub[:, 0] / xmax
    order = np.argsort(xs)
    xs_s = xs[order]
    pts_s = sub[order]
    q = float(np.clip(x_norm, xs_s[0], xs_s[-1]))
    idx = int(np.searchsorted(xs_s, q))
    idx = max(1, min(idx, len(xs_s) - 1))
    t = (q - xs_s[idx - 1]) / max(xs_s[idx] - xs_s[idx - 1], 1e-9)
    return pts_s[idx - 1] * (1.0 - t) + pts_s[idx] * t


def pick_target_meshes(tgt_meshes: dict):
    """Select face, eye, and teeth meshes from a high-poly target GLB without matching hair/body accessories."""
    def clean_keys():
        return [k for k in tgt_meshes if "backup" not in k.lower() and "hair" not in k.lower()]

    keys = clean_keys()
    face_k = next((k for k in keys if "face" in k.lower() and "body" not in k.lower()), None)
    if face_k is None:
        face_k = next((k for k in keys if "face" in k.lower()), None)

    eye_k = next(
        (k for k in keys if "body" not in k.lower() and any(s in k.lower() for s in ("material4", "eye"))),
        None,
    )
    teeth_k = next(
        (
            k for k in keys
            if "body" not in k.lower()
            and (
                any(s in k.lower() for s in ("material5", "teeth", "mouth"))
                or bool(re.search(r"(?:^|_)ha\d*$", k.lower()))
            )
        ),
        None,
    )
    if not (face_k and eye_k and teeth_k):
        raise KeyError(
            f"Could not find (face={face_k}, eyes={eye_k}, teeth={teeth_k}) in {list(tgt_meshes.keys())}"
        )
    return face_k, eye_k, teeth_k


def measure_target_proportions(tgt_meshes: dict, face_k: str, lm: dict, extra: dict) -> dict:
    """Measure ground-truth full-body and cranial proportions of a high-poly target GLB (glTF Y-up metres)."""
    all_pts = np.vstack([p for k, (p, _) in tgt_meshes.items() if "backup" not in k.lower()])
    y0 = float(all_pts[:, 1].min())
    fp = tgt_meshes[face_k][0]
    skull_top = float(fp[:, 1].max())
    for k, (p, _) in tgt_meshes.items():
        if "top1" in k.lower() and "backup" not in k.lower():
            skull_top = max(skull_top, float(p[:, 1].max()))
    chin_y = float(lm["chin_bot"][1])
    eye_y = float(lm["eye_center_l"][1])
    total_h = skull_top - y0
    head_h = skull_top - chin_y
    temple_w = float(2.0 * lm["temple_l"][0])
    cheek_w = float(2.0 * lm["cheek_l"][0])
    jaw_w = float(2.0 * lm["jaw_corner_l"][0])
    torso_k = next(
        (
            k for k in tgt_meshes
            if "backup" not in k.lower()
            and "body" in k.lower()
            and any(s in k.lower() for s in ("tanktop", "body4", "torso", "shirt", "chest", "body_body"))
        ),
        None,
    )
    if torso_k is not None:
        tp_b = tgt_meshes[torso_k][0]
        torso_w = float(tp_b[:, 0].max() - tp_b[:, 0].min())
        torso_d = float(tp_b[:, 2].max() - tp_b[:, 2].min())
    else:
        body_pts = np.vstack([p for k, (p, _) in tgt_meshes.items() if "body" in k.lower() and "backup" not in k.lower()])
        band = body_pts[(body_pts[:, 1] > chin_y - 0.50) & (body_pts[:, 1] < chin_y - 0.08) & (np.abs(body_pts[:, 0]) < 0.28)]
        torso_w = float(band[:, 0].max() - band[:, 0].min()) if len(band) else 0.44
        torso_d = float(band[:, 2].max() - band[:, 2].min()) if len(band) else 0.30
    return {
        "standingHeightM": round(total_h, 4),
        "skullTopM": round(skull_top - y0, 4),
        "eyeHeightM": round(eye_y - y0, 4),
        "chinHeightM": round(chin_y - y0, 4),
        "headHeightMm": round(head_h * 1000.0, 1),
        "headToHeightRatio": round(head_h / max(total_h, 1e-4), 4),
        "headsTall": round(total_h / max(head_h, 1e-4), 2),
        "templeWidthMm": round(temple_w * 1000.0, 1),
        "cheekWidthMm": round(cheek_w * 1000.0, 1),
        "jawWidthMm": round(jaw_w * 1000.0, 1),
        "torsoMesh": torso_k,
        "torsoWidthMm": round(torso_w * 1000.0, 1),
        "torsoDepthMm": round(torso_d * 1000.0, 1),
        "headWidthToTorsoRatio": round(temple_w / max(torso_w, 1e-4), 4),
        "eyeXMm": round(float(lm["eye_center_l"][0]) * 1000.0, 2),
        "eyeRadiusMm": round(float(extra["eye_r"]) * 1000.0, 2),
    }


# ---------------------------------------------------------------------------
# Automatic 3D Facial Landmark Extraction (Base & Target)
# ---------------------------------------------------------------------------

def extract_landmarks(face_pos: np.ndarray, face_idx: np.ndarray, eye_pos: np.ndarray, teeth_pos: np.ndarray, is_target: bool):
    def safe_pick(arr: np.ndarray, key_fn, fallback: np.ndarray) -> np.ndarray:
        if len(arr) == 0:
            return fallback.copy()
        return arr[key_fn(arr)].copy()

    # For targets, inspect open boundary loops FIRST so flat eye cards (e.g. Jeff_Hardy_head_Eye2)
    # never corrupt eye height, radius, or depth!
    loops = find_boundary_loops(face_pos, face_idx) if is_target else []
    mouth_loop = None
    eye_loop_l = None
    eye_loop_r = None
    if is_target:
        eye_cands = [
            lp for lp in loops
            if 16 <= len(lp) <= 36 and abs(float(face_pos[lp, 0].mean())) > 0.014
        ]
        # Keep the pair closest to upper front face (max Z)
        l_cands = [lp for lp in eye_cands if float(face_pos[lp, 0].mean()) > 0.0]
        r_cands = [lp for lp in eye_cands if float(face_pos[lp, 0].mean()) < 0.0]
        if l_cands:
            eye_loop_l = max(l_cands, key=lambda lp: float(face_pos[lp, 2].mean()))
        if r_cands:
            eye_loop_r = max(r_cands, key=lambda lp: float(face_pos[lp, 2].mean()))

    el = eye_pos[eye_pos[:, 0] > 0]
    er = eye_pos[eye_pos[:, 0] < 0]
    if eye_loop_l is not None and eye_loop_r is not None:
        ep_l = face_pos[eye_loop_l]
        ep_r = face_pos[eye_loop_r]
        eye_x = 0.5 * (abs(float(ep_l[:, 0].mean())) + abs(float(ep_r[:, 0].mean())))
        eye_y = 0.5 * (float(ep_l[:, 1].mean()) + float(ep_r[:, 1].mean()))
        loop_z_front = 0.5 * (float(ep_l[:, 2].max()) + float(ep_r[:, 2].max()))
        loop_w = 0.5 * (float(ep_l[:, 0].max() - ep_l[:, 0].min()) + float(ep_r[:, 0].max() - ep_r[:, 0].min()))
        eye_span_y = float(eye_pos[:, 1].max() - eye_pos[:, 1].min())
        if len(el) and len(er) and eye_span_y <= 0.035:
            eye_r = 0.25 * (float(el[:, 0].max() - el[:, 0].min()) + float(el[:, 1].max() - el[:, 1].min()))
        else:
            # Flat textured eye card (like Jeff_Hardy_head_Eye2 spanning 56.7 mm)
            eye_r = 0.55 * loop_w
        eye_z_raw = 0.5 * (float(el[:, 2].max()) + float(er[:, 2].max())) if (len(el) and len(er)) else loop_z_front
        if abs(eye_z_raw - loop_z_front) <= 0.015:
            eye_z_max = eye_z_raw
        else:
            eye_z_max = loop_z_front + 0.005
        eye_z = eye_z_max - eye_r
    else:
        eye_x = 0.5 * (abs(float(el[:, 0].mean())) + abs(float(er[:, 0].mean())))
        eye_y = 0.5 * (float(el[:, 1].mean()) + float(er[:, 1].mean()))
        eye_r = 0.25 * (float(el[:, 0].max() - el[:, 0].min()) + float(el[:, 1].max() - el[:, 1].min()))
        eye_z_max = 0.5 * (float(el[:, 2].max()) + float(er[:, 2].max()))
        eye_z = eye_z_max - eye_r

    mid = face_pos[(np.abs(face_pos[:, 0]) < 0.006) & (face_pos[:, 2] > eye_z - 0.025)]
    if len(mid) == 0:
        mid = face_pos[np.abs(face_pos[:, 0]) < 0.012]
    nose_tip = mid[np.argmax(mid[:, 2])].copy()
    nose_tip[0] = 0.0

    nas_band = mid[(mid[:, 1] >= eye_y - 0.004) & (mid[:, 1] <= eye_y + 0.014)]
    nasion = safe_pick(nas_band, lambda a: np.argmin(a[:, 2]), np.array([0.0, eye_y + 0.004, nose_tip[2] - 0.022]))
    nasion[0] = 0.0

    glab_band = mid[(mid[:, 1] >= eye_y + 0.008) & (mid[:, 1] <= eye_y + 0.032)]
    glabella = safe_pick(glab_band, lambda a: np.argmax(a[:, 2]), np.array([0.0, eye_y + 0.018, nose_tip[2] - 0.018]))
    glabella[0] = 0.0

    fh_band = mid[(mid[:, 1] >= eye_y + 0.034) & (mid[:, 1] <= eye_y + 0.056)]
    forehead_mid = safe_pick(fh_band, lambda a: np.argmax(a[:, 2]), glabella + np.array([0.0, 0.032, -0.005]))
    forehead_mid[0] = 0.0

    sub_band = mid[(mid[:, 1] >= nose_tip[1] - 0.022) & (mid[:, 1] <= nose_tip[1] - 0.004) & (mid[:, 2] >= nose_tip[2] - 0.036)]
    subnasale = safe_pick(sub_band, lambda a: np.argmin(a[:, 2]), nose_tip + np.array([0.0, -0.012, -0.018]))
    subnasale[0] = 0.0

    if is_target:
        for lp in loops:
            if lp is eye_loop_l or lp is eye_loop_r:
                continue
            pts = face_pos[lp]
            ym, xm, zm = float(pts[:, 1].mean()), float(pts[:, 0].mean()), float(pts[:, 2].mean())
            if abs(xm) < 0.012 and zm > eye_z + 0.005 and ym < nose_tip[1] - 0.01 and ym > eye_y - 0.105 and len(lp) <= 44:
                mouth_loop = lp

    if mouth_loop is not None:
        mp = face_pos[mouth_loop]
        mouth_center = np.array([0.0, float(mp[:, 1].mean()), float(mp[:, 2].max())])
        mc_x = 0.5 * (abs(float(mp[:, 0].max())) + abs(float(mp[:, 0].min())))
        mc_pts = mp[np.abs(mp[:, 0]) > mc_x * 0.85]
        mouth_corner_l = np.array([mc_x, float(mc_pts[:, 1].mean()), float(mc_pts[:, 2].mean())])
    else:
        ty = float(teeth_pos[:, 1].mean()) if len(teeth_pos) else (nose_tip[1] - 0.032)
        if is_target:
            # Closed-mouth target (e.g. jeff-hardy-highpoly.glb): strip internal closed mouth pocket
            # and locate the recessed outer lip slit crease near teeth Y.
            tz_min = float(teeth_pos[:, 2].min()) - 0.010 if len(teeth_pos) else float(nose_tip[2] - 0.055)
            t_hw = 0.5 * float(teeth_pos[:, 0].max() - teeth_pos[:, 0].min()) if len(teeth_pos) else 0.030
            target_mc_x = float(np.clip(t_hw * 0.66, 0.021, 0.025))
            in_mouth_box = (
                (np.abs(face_pos[:, 0]) < 0.036)
                & (np.abs(face_pos[:, 1] - ty) < 0.016)
                & (face_pos[:, 2] > tz_min)
            )
            nrm = compute_vertex_normals(face_pos, face_idx)
            pocket = np.zeros(len(face_pos), dtype=bool)
            for vi in np.nonzero(in_mouth_box)[0]:
                xi = float(face_pos[vi, 0])
                col = face_pos[in_mouth_box & (np.abs(face_pos[:, 0] - xi) < 0.005)]
                if len(col) and float(face_pos[vi, 2]) < float(col[:, 2].max()) - 0.012 and float(nrm[vi, 2]) < 0.05:
                    pocket[vi] = True
            outer_m = in_mouth_box & (~pocket)
            mc_band = face_pos[outer_m & (np.abs(face_pos[:, 0]) < 0.005) & (np.abs(face_pos[:, 1] - ty) < 0.006)]
            if len(mc_band):
                mouth_center = mc_band[np.argmin(mc_band[:, 2])].copy()
            else:
                fb = face_pos[outer_m & (np.abs(face_pos[:, 0]) < 0.006)]
                mouth_center = fb[np.argmin(np.abs(fb[:, 1] - ty))].copy() if len(fb) else mid[np.argmin(np.abs(mid[:, 1] - ty))].copy()
            mouth_center[0] = 0.0
            mc_cand = face_pos[
                outer_m
                & (np.abs(face_pos[:, 0] - target_mc_x) < 0.004)
                & (np.abs(face_pos[:, 1] - mouth_center[1]) < 0.008)
            ]
            if len(mc_cand):
                mouth_corner_l = mc_cand[np.argmin(mc_cand[:, 2])].copy()
            else:
                mouth_corner_l = np.array([target_mc_x, mouth_center[1], mouth_center[2] - 0.012])
            mouth_corner_l[1] = float(np.clip(mouth_corner_l[1], mouth_center[1] - 0.0018, mouth_center[1] + 0.0010))
        else:
            mouth_band = mid[(mid[:, 1] >= ty - 0.008) & (mid[:, 1] <= ty + 0.008)]
            mouth_center = np.array([0.0, ty, float(mouth_band[:, 2].max()) if len(mouth_band) else float(nose_tip[2] - 0.018)])
            target_mc_x = 0.0245
            mc_cand = face_pos[
                (face_pos[:, 0] > 0.018)
                & (face_pos[:, 0] < 0.034)
                & (np.abs(face_pos[:, 1] - mouth_center[1]) < 0.007)
                & (face_pos[:, 2] > eye_z + 0.005)
            ]
            if len(mc_cand):
                mouth_corner_l = mc_cand[np.argmin(np.abs(mc_cand[:, 0] - target_mc_x))].copy()
            else:
                mouth_corner_l = np.array([target_mc_x, mouth_center[1], mouth_center[2] - 0.012])

    chin_front = mid[(mid[:, 1] < mouth_center[1] - 0.014) & (mid[:, 1] > mouth_center[1] - 0.085)]
    chin_tip = safe_pick(chin_front, lambda a: np.argmax(a[:, 2]), mouth_center + np.array([0.0, -0.040, -0.004]))
    chin_tip[0] = 0.0
    chin_bot_cand = face_pos[
        (np.abs(face_pos[:, 0]) < 0.020)
        & (face_pos[:, 1] < mouth_center[1] - 0.022)
        & (face_pos[:, 2] > eye_z - 0.040)
    ]
    chin_bot = safe_pick(chin_bot_cand, lambda a: np.argmin(a[:, 1]), chin_tip + np.array([0.0, -0.022, -0.035]))
    chin_bot[0] = 0.0

    # Eye aperture corners & lid peaks
    if eye_loop_l is not None:
        ep = face_pos[eye_loop_l]
        eye_in_l = ep[np.argmin(ep[:, 0])].copy()
        eye_out_l = ep[np.argmax(ep[:, 0])].copy()
        eye_top_l = ep[np.argmax(ep[:, 1])].copy()
        eye_bot_l = ep[np.argmin(ep[:, 1])].copy()
    else:
        el_front = face_pos[
            (face_pos[:, 0] > 0.012)
            & (face_pos[:, 0] < 0.052)
            & (np.abs(face_pos[:, 1] - eye_y) < 0.012)
            & (face_pos[:, 2] > eye_z + 0.004)
        ]
        d_eye = np.linalg.norm(el_front - np.array([eye_x, eye_y, eye_z]), axis=1)
        rim = el_front[d_eye < 0.020]
        if len(rim) == 0:
            rim = el_front
        eye_in_l = rim[np.argmin(rim[:, 0])].copy()
        eye_out_l = rim[np.argmax(rim[:, 0])].copy()
        eye_top_l = rim[np.argmax(rim[:, 1])].copy()
        eye_bot_l = rim[np.argmin(rim[:, 1])].copy()

    brow_mid_cand = face_pos[
        (face_pos[:, 0] > eye_x - 0.010)
        & (face_pos[:, 0] < eye_x + 0.014)
        & (face_pos[:, 1] > eye_y + 0.008)
        & (face_pos[:, 1] < eye_y + 0.023)
        & (face_pos[:, 2] > eye_z - 0.005)
    ]
    brow_mid_l = safe_pick(brow_mid_cand, lambda a: np.argmax(a[:, 2]), glabella + np.array([eye_x, 0.0, -0.005]))

    brow_out_cand = face_pos[
        (face_pos[:, 0] > eye_x + 0.014)
        & (face_pos[:, 0] < eye_x + 0.040)
        & (face_pos[:, 1] > eye_y + 0.006)
        & (face_pos[:, 1] < eye_y + 0.022)
        & (face_pos[:, 2] > eye_z - 0.025)
    ]
    brow_out_l = safe_pick(brow_out_cand, lambda a: np.argmax(a[:, 2]), brow_mid_l + np.array([0.022, -0.003, -0.014]))

    ala_cand = face_pos[
        (face_pos[:, 0] > 0.009)
        & (face_pos[:, 0] < 0.030)
        & (np.abs(face_pos[:, 1] - (nose_tip[1] - 0.003)) < 0.010)
        & (face_pos[:, 2] > nose_tip[2] - 0.032)
    ]
    ala_l = safe_pick(ala_cand, lambda a: np.argmax(a[:, 0] * 0.7 + a[:, 2] * 0.3), nose_tip + np.array([0.016, -0.004, -0.016]))

    cheek_cand = face_pos[
        (face_pos[:, 0] > 0.035)
        & (face_pos[:, 1] > eye_y - 0.040)
        & (face_pos[:, 1] < eye_y - 0.004)
        & (face_pos[:, 2] > eye_z - 0.060)
        & (face_pos[:, 2] < eye_z + 0.020)
    ]
    cheek_l = safe_pick(cheek_cand, lambda a: np.argmax(a[:, 0]), np.array([0.068, eye_y - 0.022, eye_z - 0.020]))

    jaw_cand = face_pos[
        (face_pos[:, 0] > 0.032)
        & (face_pos[:, 1] > chin_bot[1] + 0.008)
        & (face_pos[:, 1] < mouth_center[1] + 0.010)
        & (face_pos[:, 2] > eye_z - 0.095)
        & (face_pos[:, 2] < eye_z - 0.005)
    ]
    jaw_corner_l = safe_pick(jaw_cand, lambda a: np.argmax(a[:, 0]), np.array([0.064, mouth_center[1] - 0.012, eye_z - 0.050]))

    midjaw_cand = face_pos[
        (face_pos[:, 0] > 0.020)
        & (face_pos[:, 0] < 0.072)
        & (face_pos[:, 1] > chin_bot[1] + 0.006)
        & (face_pos[:, 1] < mouth_center[1] - 0.006)
        & (face_pos[:, 2] > chin_tip[2] - 0.055)
        & (face_pos[:, 2] < chin_tip[2] - 0.002)
    ]
    midjaw_l = safe_pick(midjaw_cand, lambda a: np.argmax(a[:, 0] * 0.6 + a[:, 2] * 0.4), np.array([0.042, chin_bot[1] + 0.018, chin_tip[2] - 0.024]))

    temple_cand = face_pos[
        (face_pos[:, 0] > 0.045)
        & (face_pos[:, 1] > eye_y + 0.016)
        & (face_pos[:, 1] < eye_y + 0.056)
        & (face_pos[:, 2] > eye_z - 0.065)
        & (face_pos[:, 2] < eye_z + 0.010)
    ]
    temple_l = safe_pick(temple_cand, lambda a: np.argmax(a[:, 0]), np.array([0.074, eye_y + 0.032, eye_z - 0.028]))

    ear_cand = face_pos[
        (face_pos[:, 0] > 0.068)
        & (face_pos[:, 1] > eye_y - 0.055)
        & (face_pos[:, 1] < eye_y + 0.030)
        & (face_pos[:, 2] < eye_z - 0.048)
    ]
    ear_l = safe_pick(ear_cand, lambda a: np.argmax(a[:, 0]), np.array([0.085, eye_y - 0.015, eye_z - 0.080]))

    lm = {
        "forehead_mid": forehead_mid,
        "glabella": glabella,
        "nasion": nasion,
        "nose_tip": nose_tip,
        "subnasale": subnasale,
        "mouth_center": mouth_center,
        "chin_tip": chin_tip,
        "chin_bot": chin_bot,
        "eye_center_l": np.array([eye_x, eye_y, eye_z]),
        "eye_cornea_l": np.array([eye_x, eye_y, eye_z_max]),
        "eye_in_l": eye_in_l,
        "eye_out_l": eye_out_l,
        "eye_top_l": eye_top_l,
        "eye_bot_l": eye_bot_l,
        "brow_mid_l": brow_mid_l,
        "brow_out_l": brow_out_l,
        "ala_l": ala_l,
        "mouth_corner_l": mouth_corner_l,
        "cheek_l": cheek_l,
        "jaw_corner_l": jaw_corner_l,
        "midjaw_l": midjaw_l,
        "temple_l": temple_l,
        "ear_l": ear_l,
    }
    for k, v in list(lm.items()):
        if k.endswith("_l"):
            r = v.copy()
            r[0] *= -1.0
            lm[k[:-2] + "_r"] = r

    return lm, {"mouth_loop": mouth_loop, "eye_loop_l": eye_loop_l, "eye_loop_r": eye_loop_r, "eye_r": eye_r}


# ---------------------------------------------------------------------------
# Core Biharmonic Non-Rigid Head Fitter
# ---------------------------------------------------------------------------

def fit_head(target_glb: Path, character_id: str, label: str):
    manifest = json.loads((UNIFIED / "manifest.json").read_text())
    collar_h_raw = set(manifest["neckCollar"]["headVertexIndices"])

    base_meshes, _ = load_glb_meshes(UNIFIED / "base_head.glb")
    bh_raw, bh_idx = base_meshes["UnifiedHead"]
    be_raw, be_idx = base_meshes["UnifiedEyes"]
    bt_raw, bt_idx = base_meshes["UnifiedTeeth"]

    tgt_meshes, _ = load_glb_meshes(target_glb)
    def pick_mesh(substrs: tuple[str, ...]):
        for s in substrs:
            for k, v in tgt_meshes.items():
                if "BACKUP" in k or "hair" in k.lower():
                    continue
                if s.lower() in k.lower():
                    return v
        raise KeyError(f"Could not find mesh matching {substrs} in {list(tgt_meshes.keys())}")

    th_raw, th_idx = pick_mesh(("head_face", "face"))
    te_raw, te_idx = pick_mesh(("Material4", "eyes", "eye"))
    tt_raw, tt_idx = pick_mesh(("Material5", "teeth", "mouth"))

    bh_w, bh_widx, bh_r2w = weld_vertices(bh_raw, bh_idx)
    th_w, th_widx, _ = weld_vertices(th_raw, th_idx)
    collar_h_w = {int(bh_r2w[i]) for i in collar_h_raw}
    mirror_map = build_mirror_map(bh_w)

    base_lm, base_extra = extract_landmarks(bh_w, bh_widx, be_raw, bt_raw, is_target=False)
    tgt_lm_raw, tgt_extra = extract_landmarks(th_w, th_widx, te_raw, tt_raw, is_target=True)

    # Stage 1: Exact rigid translation aligning true eyeball center & mouth midpoint (preserving true head scale!)
    base_anchor = 0.65 * (base_lm["eye_center_l"] * np.array([0, 1, 1])) + 0.35 * base_lm["mouth_center"]
    tgt_anchor = 0.65 * (tgt_lm_raw["eye_center_l"] * np.array([0, 1, 1])) + 0.35 * tgt_lm_raw["mouth_center"]
    shift = base_anchor - tgt_anchor + np.array([0.0, 0.005, 0.0])
    shift[0] = 0.0

    th_al = th_w + shift
    te_al = te_raw + shift
    tt_al = tt_raw + shift
    tgt_lm = {k: v + shift for k, v in tgt_lm_raw.items()}

    print(f"Rigid alignment shift (m): {np.round(shift, 4).tolist()}")
    for k in ("glabella", "nose_tip", "mouth_center", "chin_bot", "eye_center_l", "eye_cornea_l", "jaw_corner_l", "cheek_l", "temple_l"):
        d = (tgt_lm[k] - base_lm[k]) * 1000.0
        print(f"  LM {k:14s}: base={np.round(base_lm[k],4).tolist()} -> tgt={np.round(tgt_lm[k],4).tolist()} (delta mm={np.round(d,1).tolist()})")

    # Build BVHTree of target clean interior face triangles (excluding open top scalp cut ring)
    loops = find_boundary_loops(th_al, th_widx)
    top_cut = set()
    for lp in loops:
        if len(lp) >= 42:
            top_cut.update(int(v) for v in lp)
    top_cut_ring = set(top_cut)
    for _ in range(2):  # exclude 2 rings from jagged hair cut
        nxt = set(top_cut_ring)
        for a, b, c in th_widx:
            if int(a) in top_cut_ring or int(b) in top_cut_ring or int(c) in top_cut_ring:
                nxt.update((int(a), int(b), int(c)))
        top_cut_ring = nxt

    tgt_tris_clean = [
        (int(a), int(b), int(c))
        for a, b, c in th_widx
        if int(a) not in top_cut_ring and int(b) not in top_cut_ring and int(c) not in top_cut_ring
    ]
    bvh_face = BVHTree.FromPolygons([Vector(p) for p in th_al], tgt_tris_clean)

    tgt_tri_normals = []
    for a, b, c in tgt_tris_clean:
        n = np.cross(th_al[b] - th_al[a], th_al[c] - th_al[a])
        tgt_tri_normals.append(n / max(np.linalg.norm(n), 1e-12))
    tgt_tri_normals = np.array(tgt_tri_normals, dtype=np.float64)

    # Target safe surface bounds (from clean triangles only!)
    clean_vidx = sorted({v for tri in tgt_tris_clean for v in tri})
    th_clean = th_al[clean_vidx]
    tgt_y_max = th_clean[:, 1].max()
    tgt_y_min = th_clean[:, 1].min()
    tgt_z_min = th_clean[:, 2].min()

    # Stage 2: Smooth TPS coarse warp from facial landmarks + collar locks + harmonic cranium guides
    lm_keys = [k for k in base_lm.keys() if not k.startswith("eye_cornea")]
    src_pts = [base_lm[k] for k in lm_keys]
    dst_pts = [tgt_lm[k] for k in lm_keys]

    collar_list = sorted(collar_h_w)
    for ci in collar_list[::3]:
        src_pts.append(bh_w[ci])
        dst_pts.append(bh_w[ci])

    # Smooth cranium expansion matching Undertaker's temple width & brow/forehead height
    head_w_scale = tgt_lm["temple_l"][0] / max(base_lm["temple_l"][0], 1e-4)
    head_h_shift = (tgt_lm["forehead_mid"][1] - base_lm["forehead_mid"][1]) + 0.008
    for p_back in [
        np.array([0.0, 1.742, -0.020]),
        np.array([0.0, 1.715, -0.075]),
        np.array([0.0, 1.640, -0.108]),
        np.array([0.072, 1.685, -0.045]),
        np.array([-0.072, 1.685, -0.045]),
    ]:
        src_pts.append(p_back)
        dst_pts.append(np.array([p_back[0] * head_w_scale, p_back[1] + head_h_shift, p_back[2]]))

    V = tps_rbf_warp(np.array(src_pts), np.array(dst_pts), bh_w, reg=1e-3)
    V = symmetrize_positions(V, mirror_map)

    # Identify UnifiedHead's inner eye sockets, eyelid rim ring, inner mouth cavity, and mouth slit ring
    base_nrm = compute_vertex_normals(bh_w, bh_widx)
    eye_l_c = base_lm["eye_center_l"]
    eye_r_c = base_lm["eye_center_r"]
    d_eye_l = np.linalg.norm(bh_w - eye_l_c, axis=1)
    d_eye_r = np.linalg.norm(bh_w - eye_r_c, axis=1)
    # Deep inner eye socket wall (behind cornea): ride biharmonically with eyelids
    inner_socket = ((d_eye_l < 0.0175) | (d_eye_r < 0.0175)) & (bh_w[:, 2] < eye_l_c[2] + 0.0045)
    # Tight eyelid aperture rim (the 1-ring of skin right around the eyeball opening!)
    eyelid_rim = (
        ((d_eye_l < 0.0195) | (d_eye_r < 0.0195))
        & (~inner_socket)
        & (bh_w[:, 2] >= eye_l_c[2] + 0.0045)
        & (np.abs(bh_w[:, 1] - eye_l_c[1]) < 0.0095)
        & (base_nrm[:, 2] < 0.72)
    )

    # Inner mouth cavity (strictly inside lips, leaving mouth corners free to project cleanly!)
    my_b = base_lm["mouth_center"][1]
    inner_mouth = (
        (np.abs(bh_w[:, 0]) < 0.022)
        & (bh_w[:, 1] > my_b - 0.015)
        & (bh_w[:, 1] < my_b + 0.015)
        & (bh_w[:, 2] < 0.075)
    )
    # Tight inner mouth slit fold (central slit only — corners deform smoothly without pinching!)
    lip_slit_rim = (
        (np.abs(bh_w[:, 0]) < 0.021)
        & (np.abs(bh_w[:, 1] - my_b) < 0.0022)
        & (bh_w[:, 2] >= 0.075)
        & (~inner_mouth)
        & (base_nrm[:, 2] < 0.42)
    )
    print(f"Feature rings detected: eyelid_rim={eyelid_rim.sum()} verts, lip_slit_rim={lip_slit_rim.sum()} verts")

    # Pre-compute parametric target points for eyelid rim & lip slit rim!
    tgt_eyel_pts = th_al[tgt_extra["eye_loop_l"]] if tgt_extra["eye_loop_l"] is not None else None
    tgt_eyer_pts = th_al[tgt_extra["eye_loop_r"]] if tgt_extra["eye_loop_r"] is not None else None
    tgt_mouth_pts = th_al[tgt_extra["mouth_loop"]] if tgt_extra["mouth_loop"] is not None else None

    eye_rim_targets = {}
    if tgt_eyel_pts is not None and tgt_eyer_pts is not None:
        # Base left/right rim ellipse extents
        b_l_pts = bh_w[eyelid_rim & (bh_w[:, 0] >= 0)]
        b_l_c = b_l_pts[:, :2].mean(axis=0)
        b_l_sx = max(np.abs(b_l_pts[:, 0] - b_l_c[0]).max(), 1e-4)
        b_l_sy = max(np.abs(b_l_pts[:, 1] - b_l_c[1]).max(), 1e-4)
        t_l_c = tgt_eyel_pts[:, :2].mean(axis=0)
        t_r_c = tgt_eyer_pts[:, :2].mean(axis=0)
        for i in np.nonzero(eyelid_rim)[0]:
            if bh_w[i, 0] >= 0:
                th = math.atan2((bh_w[i, 1] - b_l_c[1]) / b_l_sy, (bh_w[i, 0] - b_l_c[0]) / b_l_sx)
                eye_rim_targets[i] = sample_angular_loop(tgt_eyel_pts, t_l_c, th)
            else:
                th = math.atan2((bh_w[i, 1] - b_l_c[1]) / b_l_sy, (bh_w[i, 0] + b_l_c[0]) / b_l_sx)
                eye_rim_targets[i] = sample_angular_loop(tgt_eyer_pts, t_r_c, th)

    mouth_rim_targets = {}
    if tgt_mouth_pts is not None:
        b_m_pts = bh_w[lip_slit_rim]
        b_m_xmax = max(np.abs(b_m_pts[:, 0]).max(), 1e-4)
        b_m_ym = b_m_pts[:, 1].mean()
        for i in np.nonzero(lip_slit_rim)[0]:
            x_norm = bh_w[i, 0] / b_m_xmax
            is_upper = bh_w[i, 1] >= b_m_ym
            mouth_rim_targets[i] = sample_mouth_branch(tgt_mouth_pts, is_upper, x_norm)

    collar_y_max = bh_w[list(collar_h_w), 1].max()
    is_collar = np.array([i in collar_h_w for i in range(len(bh_w))], dtype=bool)
    is_ear = (np.abs(bh_w[:, 0]) > 0.071) & (bh_w[:, 1] > 1.585) & (bh_w[:, 1] < 1.662)

    # Biharmonic operator L^T L over the displacement field dV = V - bh_w!
    L = build_laplacian(len(bh_w), bh_widx)
    LtL = L.T @ L

    # Spatially-varying biharmonic stiffness weight per vertex:
    #   - Crisp fine detail (0.25x) on brow ridge, eyelids, nose, mouth/lips, chin, jaw
    #   - Smooth glass-like fairing (2.5x) on upper forehead, bald cranium, ears, and neck
    core_detail_mask = (
        (np.abs(bh_w[:, 0]) < 0.068)
        & (bh_w[:, 1] > 1.515)
        & (bh_w[:, 1] < 1.675)
        & (bh_w[:, 2] > 0.028)
        & (~is_ear)
        & (~inner_socket)
        & (~inner_mouth)
    )
    brow_eye_nose_mouth = (
        (np.abs(bh_w[:, 0]) < 0.056)
        & (bh_w[:, 1] > 1.545)
        & (bh_w[:, 1] < 1.670)
        & (bh_w[:, 2] > 0.055)
        & (~inner_socket)
        & (~inner_mouth)
    )
    # Smooth neck transition below the jaw so the neck never pinches above the collar
    is_neck_zone = (bh_w[:, 1] < 1.548) & (~is_collar)
    stiff_scale = np.full(len(bh_w), 2.4, dtype=np.float64)
    stiff_scale[core_detail_mask] = 0.55
    stiff_scale[brow_eye_nose_mouth] = 0.28
    stiff_scale[is_neck_zone] = 3.2
    stiff_scale[inner_socket | inner_mouth] = 4.0  # keep hidden cavities untangled!

    # Weighted biharmonic operator: L^T diag(stiff_scale) L (symmetric positive semi-definite!)
    LtSL = L.T @ (stiff_scale[:, None] * L)

    # Stage 3: Multi-resolution Spatially-Varying BIHARMONIC Non-Rigid Surface Registration!
    schedule = [
        # (iters, lam_biharm, max_dist, min_ndot, feat_weight)
        (3, 5.00, 0.045, 0.22, 3.5),
        (3, 1.80, 0.032, 0.28, 4.0),
        (3, 0.70, 0.024, 0.32, 4.8),
        (3, 0.30, 0.018, 0.35, 5.0),
        (4, 0.14, 0.015, 0.38, 4.8),
    ]

    for stage_idx, (n_it, lam, max_d, min_ndot, feat_w) in enumerate(schedule):
        for it in range(n_it):
            cur_nrm = compute_vertex_normals(V, bh_widx)

            # Silky-smooth face coverage feather well inside Undertaker_head_face's closed shell
            w_front = smoothstep(tgt_z_min + 0.024, tgt_z_min + 0.060, V[:, 2])
            brow_y = tgt_lm["glabella"][1]
            scalp_feather_y = brow_y + 0.056 - np.clip((0.065 - V[:, 2]) * 0.40, 0.0, 0.048)
            w_top = 1.0 - smoothstep(scalp_feather_y - 0.030, scalp_feather_y, V[:, 1])
            w_bot = smoothstep(collar_y_max + 0.008, collar_y_max + 0.036, V[:, 1])
            w_neck_back = 1.0 - (1.0 - smoothstep(-0.020, 0.022, V[:, 2])) * (
                1.0 - smoothstep(tgt_y_min + 0.012, tgt_y_min + 0.058, V[:, 1])
            )

            w_cov = w_front * w_top * w_bot * w_neck_back
            w_cov[inner_socket | inner_mouth | is_collar | is_ear] = 0.0

            P_tgt = V.copy()
            W = np.zeros(len(V), dtype=np.float64)

            for i in range(len(V)):
                if is_collar[i]:
                    P_tgt[i] = bh_w[i]
                    W[i] = 2000.0
                    continue
                if i in eye_rim_targets:
                    P_tgt[i] = eye_rim_targets[i]
                    W[i] = feat_w
                    continue
                if i in mouth_rim_targets:
                    P_tgt[i] = mouth_rim_targets[i]
                    W[i] = feat_w * 0.55
                    continue
                if w_cov[i] < 1e-3:
                    continue

                loc, _fn, fidx, dist = bvh_face.find_nearest(Vector(V[i]))
                if loc is None or dist > max_d:
                    continue
                tnrm = tgt_tri_normals[fidx]
                ndot = float(np.dot(cur_nrm[i], tnrm))
                if ndot < min_ndot:
                    continue

                P_tgt[i] = np.array([loc.x, loc.y, loc.z], dtype=np.float64)
                core_boost = 2.2 if brow_eye_nose_mouth[i] else (1.5 if core_detail_mask[i] else 1.0)
                W[i] = w_cov[i] * core_boost * (0.4 + 0.6 * ndot)

            # Solve spatially-varying biharmonic displacement system
            A = lam * LtSL
            A[np.diag_indices_from(A)] += W + 1e-6
            rhs = W[:, None] * (P_tgt - bh_w)
            dV = np.linalg.solve(A, rhs)
            V = symmetrize_positions(bh_w + dV, mirror_map)
            for ci in collar_h_w:
                V[ci] = bh_w[ci]

    # Gentle local neighbor relaxation in displacement space on any flipped crease triangles
    n_flip, dots = count_flipped_tris(bh_w, V, bh_widx)
    if n_flip > 0:
        bad0 = np.nonzero(dots < 0.0)[0]
        bad_centers = V[bh_widx[bad0]].mean(axis=1)
        print(f"  Untangling {n_flip} initial flipped tris (Y=[{bad_centers[:,1].min():.3f},{bad_centers[:,1].max():.3f}] Z=[{bad_centers[:,2].min():.3f},{bad_centers[:,2].max():.3f}])")
        adj = [set() for _ in range(len(bh_w))]
        for a, b, c in bh_widx:
            a, b, c = int(a), int(b), int(c)
            adj[a].update((b, c))
            adj[b].update((a, c))
            adj[c].update((a, b))
        for step in range(120):
            n_flip, dots = count_flipped_tris(bh_w, V, bh_widx)
            if n_flip == 0:
                break
            bad_tris = np.nonzero(dots < 0.05)[0]
            bad_verts = set(int(v) for t in bad_tris for v in bh_widx[t]) - collar_h_w
            dV = V - bh_w
            dV_new = dV.copy()
            for v in bad_verts:
                nb = list(adj[v])
                dV_new[v] = 0.55 * dV[v] + 0.45 * dV[nb].mean(axis=0)
            V = symmetrize_positions(bh_w + dV_new, mirror_map)
            for ci in collar_h_w:
                V[ci] = bh_w[ci]

    n_flip_final, _ = count_flipped_tris(bh_w, V, bh_widx)

    # Evaluate front-face surface accuracy (mm) against Undertaker-highpoly
    front_eval_mask = (
        (V[:, 2] > tgt_z_min + 0.055)
        & (V[:, 1] > tgt_y_min + 0.020)
        & (V[:, 1] < tgt_lm["glabella"][1] + 0.032)
        & (~inner_socket)
        & (~inner_mouth)
        & (~is_ear)
        & (np.abs(bh_w[:, 0]) < 0.070)
    )
    errs = []
    for i in np.nonzero(front_eval_mask)[0]:
        loc, _, _, dist = bvh_face.find_nearest(Vector(V[i]))
        if loc is not None:
            errs.append(dist * 1000.0)
    errs = np.array(errs)
    print(
        f"\n[FIT QUALITY] flipped_tris={n_flip_final} | front_face verts={len(errs)} | "
        f"mean={errs.mean():.2f}mm median={np.median(errs):.2f}mm p95={np.percentile(errs,95):.2f}mm max={errs.max():.2f}mm"
    )

    # Unweld back to exact 1,573 skin vertex order (0.0000 mm UV-seam split!)
    bh_fitted = V[bh_r2w]
    skin_deltas = bh_fitted - bh_raw

    # Exact Eyes placement: align FRONT CORNEA Z_max to Undertaker's front cornea Z_max!
    b_el = be_raw[be_raw[:, 0] > 0]
    b_er = be_raw[be_raw[:, 0] < 0]
    b_eye_l_c = b_el.mean(axis=0)
    b_eye_r_c = b_er.mean(axis=0)
    b_eye_r = 0.5 * (b_el[:, 2].max() - b_el[:, 2].min())

    # Match Undertaker's eye radius (~13.0mm vs base 14.1mm -> scale ~0.91)
    eye_scale = float(np.clip(tgt_extra["eye_r"] / max(b_eye_r, 1e-4), 0.86, 1.05))
    scaled_r = b_eye_r * eye_scale

    # Target cornea Z_max minus 0.6mm so eyelids wrap cleanly over visible eyeballs with zero poke-through
    t_cornea_l = tgt_lm["eye_cornea_l"]
    t_eye_center_l = np.array([t_cornea_l[0], t_cornea_l[1], t_cornea_l[2] - scaled_r - 0.0006])
    t_eye_center_r = np.array([-t_cornea_l[0], t_cornea_l[1], t_cornea_l[2] - scaled_r - 0.0006])

    be_fitted = be_raw.copy()
    l_mask = be_raw[:, 0] > 0
    be_fitted[l_mask] = (be_raw[l_mask] - b_eye_l_c) * eye_scale + t_eye_center_l
    be_fitted[~l_mask] = (be_raw[~l_mask] - b_eye_r_c) * eye_scale + t_eye_center_r
    eye_deltas = be_fitted - be_raw

    # Exact Teeth placement: cleanly tucked well behind the closed mouth slit (zero poke-through!)
    bt_c = bt_raw.mean(axis=0)
    teeth_target_c = np.array([0.0, tgt_lm["mouth_center"][1], tgt_lm["mouth_center"][2] - 0.034])
    bt_fitted = bt_raw + (teeth_target_c - bt_c)
    teeth_deltas = bt_fitted - bt_raw

    # Combine in base_head.glb's flatten order: skin (1573) -> eyes (420) -> teeth (104) = 2097!
    all_deltas = np.vstack([skin_deltas, eye_deltas, teeth_deltas])

    head_bone_delta = np.array([0.0, (tgt_lm["eye_center_l"][1] - base_lm["eye_center_l"][1]) * 0.5, 0.0])

    # Save runtime exact head morph JSON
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
    morph_out.write_text(json.dumps(morph_doc))
    print(f"Saved runtime morph: {morph_out} ({len(all_deltas)} verts)")

    # Per-region anatomical vertex-delta calibration report for future slider derivation
    regions = classify_head_regions(bh_raw, base_lm)
    region_stats = {}
    for rname, rmask in regions.items():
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

    analysis_dir = REPO / "scripts/blender/exact_head_fits"
    analysis_dir.mkdir(parents=True, exist_ok=True)
    analysis_path = analysis_dir / f"{character_id}_head_delta_analysis.json"
    analysis_doc = {
        "character": character_id,
        "label": label,
        "targetGlb": str(target_glb.relative_to(REPO)),
        "baseGlb": "public/assets/characters/creator2/unified/base_head.glb",
        "morphFile": f"public/assets/characters/creator2/unified/morphs/head/{character_id}_exact.json",
        "alignmentShiftMeters": [round(float(v), 6) for v in shift],
        "fitQuality": {
            "flippedTriangles": n_flip_final,
            "frontFaceVerticesEvaluated": int(len(errs)),
            "meanSurfaceErrorMm": round(float(errs.mean()), 3),
            "medianSurfaceErrorMm": round(float(np.median(errs)), 3),
            "p95SurfaceErrorMm": round(float(np.percentile(errs, 95)), 3),
            "maxSurfaceErrorMm": round(float(errs.max()), 3),
        },
        "landmarkDeltasMm": lm_report,
        "regionVertexStatsMm": region_stats,
        "eyeTransform": {
            "scale": round(eye_scale, 4),
            "leftCenterDeltaMm": [round(float(v * 1000), 2) for v in (t_eye_center_l - b_eye_l_c)],
        },
        "teethDeltaMm": [round(float(v * 1000), 2) for v in (teeth_target_c - bt_c)],
    }
    analysis_path.write_text(json.dumps(analysis_doc, indent=2))
    print(f"Saved calibration analysis: {analysis_path}")

    return {
        "bh_raw": bh_raw,
        "bh_fitted": bh_fitted,
        "bh_idx": bh_idx,
        "be_raw": be_raw,
        "be_fitted": be_fitted,
        "be_idx": be_idx,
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


def classify_head_regions(bh_raw: np.ndarray, lm: dict) -> dict[str, np.ndarray]:
    x, y, z = bh_raw[:, 0], bh_raw[:, 1], bh_raw[:, 2]
    ax = np.abs(x)
    ey = lm["eye_center_l"][1]
    ny = lm["nose_tip"][1]
    my = lm["mouth_center"][1]
    cy = lm["chin_bot"][1]
    return {
        "forehead": (y > ey + 0.025) & (y < ey + 0.090) & (z > 0.020),
        "brow_ridge": (ax < 0.055) & (y >= ey + 0.008) & (y <= ey + 0.028) & (z > 0.055),
        "eyes_sockets": (ax >= 0.010) & (ax <= 0.055) & (np.abs(y - ey) < 0.014) & (z > 0.045),
        "nose": (ax < 0.024) & (y >= ny - 0.015) & (y <= ey + 0.008) & (z > 0.072),
        "cheeks": (ax >= 0.026) & (ax <= 0.074) & (y >= my + 0.005) & (y <= ey - 0.008) & (z > 0.010),
        "mouth_lips": (ax < 0.036) & (np.abs(y - my) < 0.018) & (z > 0.062),
        "chin": (ax < 0.032) & (y >= cy - 0.005) & (y < my - 0.015) & (z > 0.035),
        "jawline": (ax >= 0.028) & (ax <= 0.075) & (y >= cy - 0.005) & (y < my + 0.010) & (z > -0.025) & (z <= 0.055),
        "ears": (ax > 0.072) & (y > ey - 0.050) & (y < ey + 0.025) & (z < 0.010),
        "cranium_back": (y > ey - 0.020) & (z <= -0.015),
        "neck": (y < cy + 0.020) & (z < 0.035),
    }


# ---------------------------------------------------------------------------
# Side-by-side Clay & Wireframe Comparison Renderer (Base vs Target vs Fitted)
# ---------------------------------------------------------------------------

def render_comparison(fit_res: dict, out_dir: Path, prefix: str = "undertaker"):
    out_dir.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = (
        "BLENDER_EEVEE_NEXT"
        if "BLENDER_EEVEE_NEXT" in {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items}
        else "BLENDER_EEVEE"
    )
    scene.render.resolution_x = 1200
    scene.render.resolution_y = 520
    scene.render.image_settings.file_format = "PNG"

    scene.world = bpy.data.worlds.new("W")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.08, 0.07, 0.12, 1.0)
        bg.inputs[1].default_value = 0.35

    for name, loc, rot_deg, energy, color in [
        ("Key", (1.2, -1.6, 2.2), (62, 0, 35), 220, (1.0, 0.96, 0.92)),
        ("Fill", (-1.5, -1.4, 1.6), (72, 0, -48), 95, (0.85, 0.90, 1.0)),
        ("Rim", (0.2, 1.6, 2.1), (118, 0, 172), 110, (0.85, 0.92, 1.0)),
    ]:
        ldata = bpy.data.lights.new(name, type="AREA")
        ldata.energy = energy
        ldata.color = color
        ldata.size = 1.2
        lobj = bpy.data.objects.new(name, ldata)
        scene.collection.objects.link(lobj)
        lobj.location = loc
        lobj.rotation_euler = tuple(math.radians(a) for a in rot_deg)

    def gltf_to_blender(arr: np.ndarray, x_off: float) -> list[tuple[float, float, float]]:
        return [(float(p[0] + x_off), float(-p[2]), float(p[1])) for p in arr]

    def make_obj(name: str, verts: np.ndarray, faces: np.ndarray, x_off: float):
        m = bpy.data.meshes.new(name)
        m.from_pydata(gltf_to_blender(verts, x_off), [], [tuple(int(i) for i in f) for f in faces])
        m.update()
        for p in m.polygons:
            p.use_smooth = True
        o = bpy.data.objects.new(name, m)
        scene.collection.objects.link(o)
        return o

    # 3-up comparison: Left = Base Head, Middle = Undertaker-highpoly Target, Right = Fitted UnifiedHead
    base_o = make_obj("Base", fit_res["bh_raw"], fit_res["bh_idx"], -0.24)
    base_eye_o = make_obj("BaseEye", fit_res["be_raw"], fit_res["be_idx"], -0.24)
    tgt_face_o = make_obj("TargetFace", fit_res["th_al"], fit_res["th_widx"], 0.0)
    tgt_eye_o = make_obj("TargetEye", fit_res["te_al"], fit_res["te_idx"], 0.0)
    tgt_teeth_o = make_obj("TargetTeeth", fit_res["tt_al"], fit_res["tt_idx"], 0.0)
    fit_face_o = make_obj("FittedFace", fit_res["bh_fitted"], fit_res["bh_idx"], 0.24)
    fit_eye_o = make_obj("FittedEye", fit_res["be_fitted"], fit_res["be_idx"], 0.24)
    fit_teeth_o = make_obj("FittedTeeth", fit_res["bt_fitted"], fit_res["bt_idx"], 0.24)

    all_objs = [base_o, base_eye_o, tgt_face_o, tgt_eye_o, tgt_teeth_o, fit_face_o, fit_eye_o, fit_teeth_o]

    clay_mat = bpy.data.materials.new("ClayMat")
    clay_mat.use_nodes = True
    bsdf = clay_mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (0.64, 0.50, 0.42, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.65

    wire_mat = bpy.data.materials.new("WireMat")
    wire_mat.use_nodes = True
    nodes = wire_mat.node_tree.nodes
    links = wire_mat.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    mix = nodes.new("ShaderNodeMixShader")
    wf = nodes.new("ShaderNodeWireframe")
    wf.use_pixel_size = True
    wf.inputs["Size"].default_value = 1.15
    wbsdf = nodes.new("ShaderNodeBsdfPrincipled")
    wbsdf.inputs["Base Color"].default_value = (0.58, 0.46, 0.39, 1.0)
    wbsdf.inputs["Roughness"].default_value = 0.72
    em = nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (0.12, 0.85, 1.0, 1.0)
    em.inputs["Strength"].default_value = 1.35
    links.new(wf.outputs["Fac"], mix.inputs["Fac"])
    links.new(wbsdf.outputs["BSDF"], mix.inputs[1])
    links.new(em.outputs["Emission"], mix.inputs[2])
    links.new(mix.outputs["Shader"], out.inputs["Surface"])

    cam_data = bpy.data.cameras.new("Cam")
    cam_data.lens = 95
    cam = bpy.data.objects.new("Cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam

    center = Vector((0.0, 0.0, 1.62))
    for mat_tag, mat in [("clay", clay_mat), ("wire", wire_mat)]:
        for o in all_objs:
            o.data.materials.clear()
            o.data.materials.append(mat)
        for ang_tag, az_deg, dist in [("front", 0, 1.55), ("q34", 35, 1.60)]:
            az = math.radians(az_deg)
            cam.location = center + Vector((math.sin(az) * dist, -math.cos(az) * dist, 0.01))
            cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
            scene.render.filepath = str(out_dir / f"{prefix}_{mat_tag}_{ang_tag}.png")
            bpy.ops.render.render(write_still=True)

    # 3-up side profile comparison: rotate all 3 heads 90 deg about Z so they all face RIGHT in front camera!
    for grp, x_orig in [
        ([base_o, base_eye_o], -0.24),
        ([tgt_face_o, tgt_eye_o, tgt_teeth_o], 0.0),
        ([fit_face_o, fit_eye_o, fit_teeth_o], 0.24),
    ]:
        for o in grp:
            # Move vertices to local origin, rotate 90 deg, place at x_orig
            for v in o.data.vertices:
                lx = v.co.x - x_orig
                ly = v.co.y
                # Rotate +90 deg about Z: face (-Y) -> +X (facing right!)
                v.co.x = -ly + x_orig
                v.co.y = lx
            o.data.update()

    for o in all_objs:
        o.data.materials.clear()
        o.data.materials.append(clay_mat)
    cam.location = Vector((0.0, -2.05, 1.62))
    cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = str(out_dir / f"{prefix}_clay_side_pair.png")
    bpy.ops.render.render(write_still=True)


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--character", default="undertaker")
    ap.add_argument("--label", default="Undertaker (Exact High-Poly Fit)")
    ap.add_argument("--target", default="public/assets/characters/models/Undertaker-highpoly.glb")
    ap.add_argument("--render-dir", default="")
    args = ap.parse_args(argv)

    fit_res = fit_head(REPO / args.target, args.character, args.label)
    if args.render_dir:
        render_comparison(fit_res, Path(args.render_dir), prefix=args.character)
    print("EXACT_HEAD_FIT_DONE")


if __name__ == "__main__":
    main()
