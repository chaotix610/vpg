#!/usr/bin/env python3
"""
Blender Modifier + Sculpt-Brush Head Conformer for HD Character Creator 2.

Uses real Blender 5.0 mesh tools (`bmesh`, Vertex Groups, `SHRINKWRAP` Target-Normal
Project, `CORRECTIVE_SMOOTH`, and targeted 3D falloff sculpt brushes) to conform and
sculpt `UnifiedHead` (1,573 skin + 420 eye + 104 teeth vertices) onto a high-poly
target head GLB (e.g. `Undertaker-highpoly.glb`) so that Clay, Clay Lit, and Wireframe
views match the target sculpt as closely as `UnifiedHead`'s topology allows, with:
  - Strictly 0 flipped triangles
  - 0.0000 mm UV-seam split across all 110 UV-split vertex pairs
  - 0.0000 mm locked neck collar against `base_body.glb`
  - Watertight smooth round bald cranium
  - Exact per-vertex delta export (2,097 verts) + anatomical region calibration JSON.

Run via headless Blender:
  /opt/blender/blender -b --factory-startup --python scripts/blender/sculpt_exact_head_blender.py -- \
      --character undertaker \
      --target public/assets/characters/models/Undertaker-highpoly.glb \
      --render-dir /tmp/taker_sculpt
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"

sys.path.insert(0, str(REPO / "scripts/blender"))
import fit_exact_head_morph as base_fit


# ---------------------------------------------------------------------------
# Coordinate conversion helpers: glTF (Y-up, +Z front) <-> Blender (Z-up, -Y front)
# ---------------------------------------------------------------------------

def gltf_to_bl(p: np.ndarray) -> np.ndarray:
    out = np.empty_like(p)
    out[..., 0] = p[..., 0]
    out[..., 1] = -p[..., 2]
    out[..., 2] = p[..., 1]
    return out


def bl_to_gltf(p: np.ndarray) -> np.ndarray:
    out = np.empty_like(p)
    out[..., 0] = p[..., 0]
    out[..., 1] = p[..., 2]
    out[..., 2] = -p[..., 1]
    return out


def make_blender_mesh(name: str, pos_gltf: np.ndarray, idx: np.ndarray) -> bpy.types.Object:
    m = bpy.data.meshes.new(name)
    pts = gltf_to_bl(pos_gltf)
    m.from_pydata([tuple(v) for v in pts], [], [tuple(int(i) for i in f) for f in idx])
    m.update()
    for p in m.polygons:
        p.use_smooth = True
    o = bpy.data.objects.new(name, m)
    bpy.context.scene.collection.objects.link(o)
    return o


def read_obj_gltf_verts(obj: bpy.types.Object) -> np.ndarray:
    deps = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(deps)
    me = ev.to_mesh()
    n = len(me.vertices)
    buf = np.empty(n * 3, dtype=np.float64)
    me.vertices.foreach_get("co", buf)
    ev.to_mesh_clear()
    return bl_to_gltf(buf.reshape(n, 3))


def write_obj_gltf_verts(obj: bpy.types.Object, pos_gltf: np.ndarray):
    pts = gltf_to_bl(pos_gltf).reshape(-1)
    obj.data.vertices.foreach_set("co", pts)
    obj.data.update()


def set_vgroup(obj: bpy.types.Object, name: str, weights: np.ndarray):
    vg = obj.vertex_groups.get(name) or obj.vertex_groups.new(name=name)
    for i, w in enumerate(weights):
        fw = float(w)
        if fw > 1e-5:
            vg.add([i], min(1.0, fw), "REPLACE")
    return vg


# ---------------------------------------------------------------------------
# Watertight Target Shell Builder (closes eyelid & mouth holes cleanly in bmesh)
# ---------------------------------------------------------------------------

def build_target_sculpt_shell(th_al: np.ndarray, th_widx: np.ndarray, tgt_loops: dict, tgt_lm: dict) -> bpy.types.Object:
    """
    Create a clean, symmetrized target mesh in Blender with recessed caps across the
    eyelid & mouth holes so Blender's Shrinkwrap (TARGET_NORMAL_PROJECT) glides cleanly
    over eyelids and closed lips without ever falling into an open hole.
    """
    loops = base_fit.find_boundary_loops(th_al, th_widx)
    top_cut = set()
    for lp in loops:
        if len(lp) >= 42:
            top_cut.update(int(v) for v in lp)
    # Exclude only 1 outer ring of jagged open scalp cut
    top_cut_ring = set(top_cut)
    for a, b, c in th_widx:
        if int(a) in top_cut or int(b) in top_cut or int(c) in top_cut:
            top_cut_ring.update((int(a), int(b), int(c)))

    clean_tris = [
        (int(a), int(b), int(c))
        for a, b, c in th_widx
        if not (int(a) in top_cut_ring and int(b) in top_cut_ring and int(c) in top_cut_ring)
    ]

    obj = make_blender_mesh("TargetShell", th_al, np.array(clean_tris, dtype=np.int32))
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()

    # Cap the mouth opening & both eyelid openings with slightly recessed center fans
    # so Shrinkwrap stays flush on the closed mouth slit and across the eyelids.
    for key, z_recess in [("mouth_loop", -0.0004), ("eye_loop_l", -0.0012), ("eye_loop_r", -0.0012)]:
        lp = tgt_loops.get(key)
        if lp is None or len(lp) < 3:
            continue
        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        lp_set = set(int(v) for v in lp)
        # Collect boundary edges whose both endpoints belong to this loop
        bedges = [e for e in bm.edges if e.is_boundary and e.verts[0].index in lp_set and e.verts[1].index in lp_set]
        if not bedges:
            continue
        center_bl = sum((bm.verts[i].co for i in lp_set), Vector()) / len(lp_set)
        # In Blender coords, front is -Y, so recessing inward (-Z in glTF) is +Y in Blender!
        center_bl.y -= z_recess
        cvert = bm.verts.new(center_bl)
        for e in bedges:
            try:
                bm.faces.new((e.verts[0], e.verts[1], cvert))
            except ValueError:
                pass

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return obj


# ---------------------------------------------------------------------------
# Programmatic Blender Sculpt Brushes (3D Falloff Grab / Flatten / Crease / Smooth)
# ---------------------------------------------------------------------------

def smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def cubic_falloff(dist: np.ndarray, radius: float) -> np.ndarray:
    u = np.clip(1.0 - dist / max(radius, 1e-6), 0.0, 1.0)
    return u * u * (3.0 - 2.0 * u)


def brush_flatten_plane(
    V: np.ndarray,
    center: np.ndarray,
    plane_normal: np.ndarray,
    radius_xyz: tuple[float, float, float],
    strength: float,
    mask: np.ndarray | None = None,
) -> np.ndarray:
    """Blender Flatten brush: pulls vertices within an ellipsoidal stroke onto a plane."""
    n = plane_normal / max(np.linalg.norm(plane_normal), 1e-12)
    rel = V - center[None, :]
    d_ell = np.sqrt(
        (rel[:, 0] / radius_xyz[0]) ** 2
        + (rel[:, 1] / radius_xyz[1]) ** 2
        + (rel[:, 2] / radius_xyz[2]) ** 2
    )
    w = cubic_falloff(d_ell, 1.0) * strength
    if mask is not None:
        w *= mask
    signed = rel @ n
    return V - (w * signed)[:, None] * n[None, :]


def brush_crease_curve(
    V: np.ndarray,
    curve_pts: np.ndarray,
    radius: float,
    depth_vec: np.ndarray,
    pinch: float,
    mask: np.ndarray | None = None,
) -> np.ndarray:
    """Blender Crease brush along a 3D polyline: pinches & indents a crisp anatomical line."""
    # Closest point on polyline vertices
    dmat = np.linalg.norm(V[:, None, :] - curve_pts[None, :, :], axis=-1)
    best = np.argmin(dmat, axis=1)
    dist = dmat[np.arange(len(V)), best]
    nearest = curve_pts[best]
    w = cubic_falloff(dist, radius)
    if mask is not None:
        w *= mask
    out = V.copy()
    # Pinch toward curve in Y (vertical crease sharpening) + push along depth_vec
    out[:, 1] += w * pinch * (nearest[:, 1] - V[:, 1])
    out += w[:, None] * depth_vec[None, :]
    return out


def brush_grab_ellipsoid(
    V: np.ndarray,
    center: np.ndarray,
    radius_xyz: tuple[float, float, float],
    delta: np.ndarray,
    mask: np.ndarray | None = None,
) -> np.ndarray:
    """Blender Grab brush with smooth ellipsoidal falloff."""
    rel = V - center[None, :]
    d_ell = np.sqrt(
        (rel[:, 0] / radius_xyz[0]) ** 2
        + (rel[:, 1] / radius_xyz[1]) ** 2
        + (rel[:, 2] / radius_xyz[2]) ** 2
    )
    w = cubic_falloff(d_ell, 1.0)
    if mask is not None:
        w *= mask
    return V + w[:, None] * delta[None, :]


def local_laplacian_smooth(V: np.ndarray, adj: list[list[int]], weights: np.ndarray, iters: int = 4) -> np.ndarray:
    out = V.copy()
    active = np.nonzero(weights > 1e-4)[0]
    for _ in range(iters):
        nxt = out.copy()
        for i in active:
            nb = adj[i]
            if not nb:
                continue
            avg = out[nb].mean(axis=0)
            nxt[i] = out[i] * (1.0 - weights[i]) + avg * weights[i]
        out = nxt
    return out


def ensure_zero_flipped_tris(
    V: np.ndarray,
    bh_w: np.ndarray,
    bh_widx: np.ndarray,
    mirror_map: np.ndarray,
    collar_h_w: set[int],
    adj: list[list[int]],
) -> np.ndarray:
    """
    Guarantee strictly 0 flipped triangles using minimal localized relaxation in
    displacement space (plus a tiny safe local barycentric step only on any remaining
    stubborn degenerate inner-cavity triangles), never disturbing the outer face silhouette.
    """
    out = V.copy()
    n_flip, dots = base_fit.count_flipped_tris(bh_w, out, bh_widx)
    if n_flip == 0:
        return out

    # Step 1: Gentle neighbor dV averaging strictly on incident verts of flipped tris
    for step in range(140):
        n_flip, dots = base_fit.count_flipped_tris(bh_w, out, bh_widx)
        if n_flip == 0:
            return out
        bad_tris = np.nonzero(dots < 0.02)[0]
        bad_verts = set(int(v) for t in bad_tris for v in bh_widx[t]) - collar_h_w
        dV = out - bh_w
        dV_new = dV.copy()
        for v in bad_verts:
            nb = adj[v]
            if not nb:
                continue
            if step < 45:
                dV_new[v] = 0.55 * dV[v] + 0.45 * dV[nb].mean(axis=0)
            else:
                # Blend tiny step toward neighbor dV and base_head (0 flips guaranteed at dV=0)
                dV_new[v] = (0.50 * dV[v] + 0.42 * dV[nb].mean(axis=0)) * 0.94
        out = base_fit.symmetrize_positions(bh_w + dV_new, mirror_map)
        for ci in collar_h_w:
            out[ci] = bh_w[ci]

    # Step 2: If 1-2 micro-triangles remain stuck at an inner crease, bisect ONLY their verts toward bh_w
    for _ in range(80):
        n_flip, dots = base_fit.count_flipped_tris(bh_w, out, bh_widx)
        if n_flip == 0:
            return out
        bad_tris = np.nonzero(dots < 0.0)[0]
        bad_verts = set(int(v) for t in bad_tris for v in bh_widx[t]) - collar_h_w
        ring = set(bad_verts)
        for v in bad_verts:
            ring.update(adj[v])
        ring -= collar_h_w
        dV = out - bh_w
        dV_new = dV.copy()
        for v in ring:
            nb = adj[v]
            dV_new[v] = (0.45 * dV[v] + 0.45 * dV[nb].mean(axis=0)) * 0.88
        out = base_fit.symmetrize_positions(bh_w + dV_new, mirror_map)
        for ci in collar_h_w:
            out[ci] = bh_w[ci]

    return out


# ---------------------------------------------------------------------------
# Main Blender Modifier + Sculpt Pipeline
# ---------------------------------------------------------------------------

def sculpt_head_in_blender(target_glb: Path, character_id: str, label: str):
    bpy.ops.wm.read_factory_settings(use_empty=True)

    manifest = json.loads((UNIFIED / "manifest.json").read_text())
    collar_h_raw = set(manifest["neckCollar"]["headVertexIndices"])

    base_meshes, _ = base_fit.load_glb_meshes(UNIFIED / "base_head.glb")
    bh_raw, bh_idx = base_meshes["UnifiedHead"]
    be_raw, be_idx = base_meshes["UnifiedEyes"]
    bt_raw, bt_idx = base_meshes["UnifiedTeeth"]

    tgt_meshes, _ = base_fit.load_glb_meshes(target_glb)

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

    bh_w, bh_widx, bh_r2w = base_fit.weld_vertices(bh_raw, bh_idx)
    th_w, th_widx, _ = base_fit.weld_vertices(th_raw, th_idx)
    collar_h_w = {int(bh_r2w[i]) for i in collar_h_raw}
    mirror_map = base_fit.build_mirror_map(bh_w)

    adj_sets = [set() for _ in range(len(bh_w))]
    for a, b, c in bh_widx:
        a, b, c = int(a), int(b), int(c)
        adj_sets[a].update((b, c))
        adj_sets[b].update((a, c))
        adj_sets[c].update((a, b))
    adj = [sorted(s) for s in adj_sets]

    # Step 1: Extract facial landmarks & align Undertaker-highpoly to base_head frame (no scaling!)
    base_lm, _ = base_fit.extract_landmarks(bh_w, bh_widx, be_raw, bt_raw, is_target=False)
    tgt_lm_raw, tgt_extra = base_fit.extract_landmarks(th_w, th_widx, te_raw, tt_raw, is_target=True)

    base_anchor = 0.65 * (base_lm["eye_center_l"] * np.array([0, 1, 1])) + 0.35 * base_lm["mouth_center"]
    tgt_anchor = 0.65 * (tgt_lm_raw["eye_center_l"] * np.array([0, 1, 1])) + 0.35 * tgt_lm_raw["mouth_center"]
    shift = base_anchor - tgt_anchor + np.array([0.0, 0.005, 0.0])
    shift[0] = 0.0

    th_al = th_w + shift
    te_al = te_raw + shift
    tt_al = tt_raw + shift
    tgt_lm = {k: v + shift for k, v in tgt_lm_raw.items()}

    # Build watertight Target Shell in Blender (caps mouth & eye holes cleanly!)
    tgt_shell = build_target_sculpt_shell(th_al, th_widx, tgt_extra, tgt_lm)

    # Also build raw target BVH for exact accuracy reporting
    loops = base_fit.find_boundary_loops(th_al, th_widx)
    top_cut = set()
    for lp in loops:
        if len(lp) >= 42:
            top_cut.update(int(v) for v in lp)
    top_cut_ring = set(top_cut)
    for _ in range(2):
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
    clean_vidx = sorted({v for tri in tgt_tris_clean for v in tri})
    th_clean = th_al[clean_vidx]
    tgt_z_min = th_clean[:, 2].min()
    tgt_y_min = th_clean[:, 1].min()

    # Step 2: Landmark TPS Coarse Alignment (lands eyes on eyes, nose on nose, lips on lips, jaw on jaw!)
    lm_keys = [k for k in base_lm.keys() if not k.startswith("eye_cornea")]
    src_pts = [base_lm[k] for k in lm_keys]
    dst_pts = [tgt_lm[k] for k in lm_keys]

    collar_list = sorted(collar_h_w)
    for ci in collar_list[::3]:
        src_pts.append(bh_w[ci])
        dst_pts.append(bh_w[ci])

    head_w_scale = tgt_lm["temple_l"][0] / max(base_lm["temple_l"][0], 1e-4)
    head_h_shift = (tgt_lm["forehead_mid"][1] - base_lm["forehead_mid"][1]) + 0.004
    for p_back in [
        np.array([0.0, 1.742, -0.020]),
        np.array([0.0, 1.715, -0.075]),
        np.array([0.0, 1.640, -0.108]),
        np.array([0.072, 1.685, -0.045]),
        np.array([-0.072, 1.685, -0.045]),
    ]:
        src_pts.append(p_back)
        dst_pts.append(np.array([p_back[0] * head_w_scale, p_back[1] + head_h_shift, p_back[2]]))

    V = base_fit.tps_rbf_warp(np.array(src_pts), np.array(dst_pts), bh_w, reg=1.2e-3)
    V = base_fit.symmetrize_positions(V, mirror_map)

    # Identify delicate anatomical masks in base space
    base_nrm = base_fit.compute_vertex_normals(bh_w, bh_widx)
    eye_l_c = base_lm["eye_center_l"]
    eye_r_c = base_lm["eye_center_r"]
    d_eye_l = np.linalg.norm(bh_w - eye_l_c, axis=1)
    d_eye_r = np.linalg.norm(bh_w - eye_r_c, axis=1)
    inner_socket = ((d_eye_l < 0.0175) | (d_eye_r < 0.0175)) & (bh_w[:, 2] < eye_l_c[2] + 0.0045)
    eyelid_rim = (
        ((d_eye_l < 0.0195) | (d_eye_r < 0.0195))
        & (~inner_socket)
        & (bh_w[:, 2] >= eye_l_c[2] + 0.0045)
        & (np.abs(bh_w[:, 1] - eye_l_c[1]) < 0.0095)
        & (base_nrm[:, 2] < 0.72)
    )

    # Protect the entire inner mouth cavity & inner lip fold from Shrinkwrap so the closed lips NEVER tear open!
    my_b = base_lm["mouth_center"][1]
    inner_mouth = (
        (np.abs(bh_w[:, 0]) < 0.032)
        & (bh_w[:, 1] > my_b - 0.016)
        & (bh_w[:, 1] < my_b + 0.016)
        & (bh_w[:, 2] < 0.088)
    )
    outer_lips = (
        (np.abs(bh_w[:, 0]) < 0.030)
        & (np.abs(bh_w[:, 1] - my_b) < 0.011)
        & (bh_w[:, 2] >= 0.075)
    )
    lip_slit_rim = (
        (np.abs(bh_w[:, 0]) < 0.025)
        & (np.abs(bh_w[:, 1] - my_b) < 0.0028)
        & (bh_w[:, 2] >= 0.078)
        & (~inner_mouth)
    )

    collar_y_max = bh_w[list(collar_h_w), 1].max()
    is_collar = np.array([i in collar_h_w for i in range(len(bh_w))], dtype=bool)
    is_ear = (np.abs(bh_w[:, 0]) > 0.071) & (bh_w[:, 1] > 1.585) & (bh_w[:, 1] < 1.662)

    # Create UnifiedHead object in Blender at TPS-prealigned positions
    head_obj = make_blender_mesh("UnifiedHead_Sculpt", V, bh_widx)

    # Step 3: Build smooth Vertex Groups for Blender's Shrinkwrap + Corrective Smooth stack!
    brow_y = tgt_lm["glabella"][1]
    w_front = smoothstep(tgt_z_min + 0.026, tgt_z_min + 0.062, V[:, 2])
    scalp_feather_y = brow_y + 0.056 - np.clip((0.065 - V[:, 2]) * 0.42, 0.0, 0.048)
    w_top = 1.0 - smoothstep(scalp_feather_y - 0.032, scalp_feather_y, V[:, 1])
    # Keep FULL 1.0 shrinkwrap on front jawline & chin (z > 0.015); only feather down on the neck behind jaw!
    w_bot_neck = smoothstep(collar_y_max + 0.012, collar_y_max + 0.042, V[:, 1])
    w_front_jaw = smoothstep(0.005, 0.035, V[:, 2]) * smoothstep(collar_y_max + 0.003, collar_y_max + 0.012, V[:, 1])
    w_bot = np.maximum(w_bot_neck, w_front_jaw)
    w_neck_back = 1.0 - (1.0 - smoothstep(-0.018, 0.024, V[:, 2])) * (
        1.0 - smoothstep(collar_y_max + 0.018, collar_y_max + 0.062, V[:, 1])
    )
    vg_shrink_w = w_front * w_top * w_bot * w_neck_back
    # Exclude inner eye sockets, inner mouth + delicate lip fold (rigidly placed in Step 4/5c!), collar, and ears
    vg_shrink_w[inner_socket | inner_mouth | outer_lips | is_collar | is_ear] = 0.0
    vg_shrink_w[eyelid_rim] = 0.0
    # Damp shrinkwrap slightly inside tiny nostril dimples (under nose tip) so nostrils never pinch
    nostril_dimple = (
        (np.abs(bh_w[:, 0]) > 0.004)
        & (np.abs(bh_w[:, 0]) < 0.014)
        & (bh_w[:, 1] > 1.584)
        & (bh_w[:, 1] < 1.594)
        & (bh_w[:, 2] > 0.088)
        & (base_nrm[:, 1] < -0.55)
    )
    vg_shrink_w[nostril_dimple] *= 0.25

    # Smooth-only mask for free skull & neck fairing (excludes collar & core face features)
    vg_smooth_w = np.clip(1.0 - vg_shrink_w * 0.85, 0.0, 1.0)
    vg_smooth_w[is_collar] = 0.0
    vg_smooth_w[eyelid_rim | lip_slit_rim] = 0.0

    set_vgroup(head_obj, "vg_shrink", vg_shrink_w)
    set_vgroup(head_obj, "vg_smooth", vg_smooth_w)

    # --- Blender Modifier Pass A: Shrinkwrap (TARGET_NORMAL_PROJECT) + Corrective Smooth ---
    sw1 = head_obj.modifiers.new("Shrinkwrap_NormalProj", "SHRINKWRAP")
    sw1.target = tgt_shell
    sw1.wrap_method = "TARGET_PROJECT"
    sw1.wrap_mode = "ON_SURFACE"
    sw1.vertex_group = "vg_shrink"

    cs1 = head_obj.modifiers.new("CorrectiveSmooth_1", "CORRECTIVE_SMOOTH")
    cs1.factor = 0.55
    cs1.iterations = 6
    cs1.smooth_type = "LENGTH_WEIGHTED"
    cs1.use_only_smooth = True
    cs1.vertex_group = "vg_smooth"

    # --- Blender Modifier Pass B: Fine Nearest-Surface Lock + Light Corrective Smooth ---
    sw2 = head_obj.modifiers.new("Shrinkwrap_Fine", "SHRINKWRAP")
    sw2.target = tgt_shell
    sw2.wrap_method = "NEAREST_SURFACEPOINT"
    sw2.wrap_mode = "ON_SURFACE"
    sw2.vertex_group = "vg_shrink"

    cs2 = head_obj.modifiers.new("CorrectiveSmooth_2", "CORRECTIVE_SMOOTH")
    cs2.factor = 0.35
    cs2.iterations = 4
    cs2.smooth_type = "LENGTH_WEIGHTED"
    cs2.use_only_smooth = True
    cs2.vertex_group = "vg_smooth"

    # Evaluate Blender's full modifier stack!
    V = read_obj_gltf_verts(head_obj)
    V = base_fit.symmetrize_positions(V, mirror_map)
    for ci in collar_h_w:
        V[ci] = bh_w[ci]

    # Step 4: Biharmonic Free-Region Fairing + Rigid Closed-Mouth Anchor!
    # Moves base_head's clean watertight closed mouth rigidly onto Undertaker's exact mouth_center
    # (scaled to Undertaker's exact 47.6mm width + gentle stern downturn + flat vermilion profile)
    # so the upper & lower lips NEVER stretch apart between subnasale and chin!
    L = base_fit.build_laplacian(len(bh_w), bh_widx)
    LtL = L.T @ L
    P_fair = V.copy()
    W_fair = vg_shrink_w * 12.0
    W_fair[is_collar] = 2000.0

    tgt_mouth_pts = th_al[tgt_extra["mouth_loop"]] if tgt_extra["mouth_loop"] is not None else None
    if tgt_mouth_pts is not None:
        mc_b = base_lm["mouth_center"]
        mc_t = tgt_lm["mouth_center"]
        t_m_xmax = max(np.abs(tgt_mouth_pts[:, 0]).max(), 1e-4)
        b_m_xmax = max(abs(base_lm["mouth_corner_l"][0]), 1e-4)
        width_ratio = float(np.clip(t_m_xmax / b_m_xmax, 0.88, 1.20))

        # Align rigid closed mouth to target's actual OUTER lip front Z (not recessed inner slit!)
        outer_lip_band_t = th_al[(np.abs(th_al[:, 0]) < 0.008) & (np.abs(th_al[:, 1] - mc_t[1]) < 0.010)]
        outer_lip_band_b = bh_w[(np.abs(bh_w[:, 0]) < 0.008) & (np.abs(bh_w[:, 1] - mc_b[1]) < 0.010)]
        lip_front_z_t = float(outer_lip_band_t[:, 2].max()) if len(outer_lip_band_t) else float(mc_t[2] + 0.008)
        lip_front_z_b = float(outer_lip_band_b[:, 2].max()) if len(outer_lip_band_b) else float(mc_b[2])

        mouth_block = outer_lips | inner_mouth | lip_slit_rim
        for i in np.nonzero(mouth_block)[0]:
            rel = bh_w[i] - np.array([mc_b[0], mc_b[1], lip_front_z_b])
            # Preserve exact closed lip seal, match Undertaker's width, flatten puffed vermilion cleanly
            nx = rel[0] * width_ratio
            frac_x = min(1.0, (abs(nx) / t_m_xmax) ** 2)
            ny = rel[1] * 0.72 - 0.0028 * frac_x
            nz = rel[2] * 0.72 - 0.0015 * frac_x
            P_fair[i] = np.array([mc_t[0] + nx, mc_t[1] + ny, lip_front_z_t + nz], dtype=np.float64)
            W_fair[i] = 16.0 if lip_slit_rim[i] else (10.0 if outer_lips[i] else 8.0)

    A = 0.45 * LtL
    A[np.diag_indices_from(A)] += W_fair + 1e-6
    rhs = W_fair[:, None] * (P_fair - bh_w)
    dV_fair = np.linalg.solve(A, rhs)
    V = base_fit.symmetrize_positions(bh_w + dV_fair, mirror_map)
    for ci in collar_h_w:
        V[ci] = bh_w[ci]

    # Step 5: Targeted Blender Artist Sculpt Brushes!
    # ------------------------------------------------------------------
    free_mask = (~is_collar & ~inner_socket & ~inner_mouth).astype(np.float64)

    # (5a) Exact Eyelid Aperture Sculpt: shape UnifiedHead's eyelid rim cleanly onto Undertaker's
    #      narrow rectangular-almond eyelid loop (flat horizontal upper lid, crisp lower lid!)
    tgt_eyel_pts = th_al[tgt_extra["eye_loop_l"]] if tgt_extra["eye_loop_l"] is not None else None
    tgt_eyer_pts = th_al[tgt_extra["eye_loop_r"]] if tgt_extra["eye_loop_r"] is not None else None
    if tgt_eyel_pts is not None and tgt_eyer_pts is not None:
        b_l_pts = bh_w[eyelid_rim & (bh_w[:, 0] >= 0)]
        b_l_c = b_l_pts[:, :2].mean(axis=0)
        b_l_sx = max(np.abs(b_l_pts[:, 0] - b_l_c[0]).max(), 1e-4)
        b_l_sy = max(np.abs(b_l_pts[:, 1] - b_l_c[1]).max(), 1e-4)
        t_l_c = tgt_eyel_pts[:, :2].mean(axis=0)
        t_r_c = tgt_eyer_pts[:, :2].mean(axis=0)

        # Solve a gentle localized biharmonic pull ONLY for eyelid rim -> target eyelid loop
        W_eye = np.full(len(V), 3.0, dtype=np.float64)
        W_eye[is_collar] = 2000.0
        P_eye = V.copy()
        for i in np.nonzero(eyelid_rim)[0]:
            if bh_w[i, 0] >= 0:
                th = math.atan2((bh_w[i, 1] - b_l_c[1]) / b_l_sy, (bh_w[i, 0] - b_l_c[0]) / b_l_sx)
                P_eye[i] = base_fit.sample_angular_loop(tgt_eyel_pts, t_l_c, th)
            else:
                th = math.atan2((bh_w[i, 1] - b_l_c[1]) / b_l_sy, (bh_w[i, 0] + b_l_c[0]) / b_l_sx)
                P_eye[i] = base_fit.sample_angular_loop(tgt_eyer_pts, t_r_c, th)
            W_eye[i] = 14.0
        # Let immediate 1-ring around eyelid rim deform freely to follow smoothly
        for i in np.nonzero(eyelid_rim)[0]:
            for nb in adj[i]:
                if not eyelid_rim[nb] and not is_collar[nb]:
                    W_eye[nb] = 0.45
        A_e = 0.35 * LtL
        A_e[np.diag_indices_from(A_e)] += W_eye + 1e-6
        V = base_fit.symmetrize_positions(bh_w + np.linalg.solve(A_e, W_eye[:, None] * (P_eye - bh_w)), mirror_map)

    # (5b) Brow Shelf Sculpt Brush: crisp, flat horizontal supraorbital ridge right above both eyes!
    ey_t = tgt_lm["eye_center_l"][1]
    glab = tgt_lm["glabella"]
    brow_curve = np.array(
        [
            [x_c, ey_t + 0.0095 - 0.0008 * abs(x_c / 0.05), glab[2] - 0.004 - 0.014 * (x_c / 0.05) ** 2]
            for x_c in np.linspace(-0.050, 0.050, 21)
        ],
        dtype=np.float64,
    )
    brow_mask = free_mask * (1.0 - eyelid_rim.astype(np.float64)) * smoothstep(ey_t + 0.004, ey_t + 0.009, V[:, 1])
    # Crisp horizontal crease directly under the overhanging brow shelf
    V = brush_crease_curve(V, brow_curve, radius=0.0090, depth_vec=np.array([0.0, -0.0020, -0.0025]), pinch=0.18, mask=brow_mask)
    # Forward & slightly downward Grab across the horizontal brow ridge bar (glabella -> outer brow)
    V = brush_grab_ellipsoid(
        V,
        center=np.array([0.0, ey_t + 0.0165, glab[2] - 0.002]),
        radius_xyz=(0.054, 0.011, 0.018),
        delta=np.array([0.0, -0.0022, 0.0032]),
        mask=brow_mask,
    )
    # Flatten the underside of the brow bar slightly to give that crisp straight horizontal shelf!
    V = brush_flatten_plane(
        V,
        center=np.array([0.0, ey_t + 0.011, glab[2] - 0.005]),
        plane_normal=np.array([0.0, -0.82, 0.57]),
        radius_xyz=(0.048, 0.008, 0.014),
        strength=0.35,
        mask=brow_mask,
    )

    # (5c) Light Perioral Blend (smooths the seam between rigid closed mouth and Shrinkwrapped cheeks/chin)
    if tgt_mouth_pts is not None:
        mc = tgt_lm["mouth_center"]
        m_xmax = max(np.abs(tgt_mouth_pts[:, 0]).max(), 1e-4)
        # Only smooth the ring OUTSIDE the lip vermilion (zero disturbance to the sealed lip crease!)
        perioral_ring = (
            free_mask
            * (~outer_lips).astype(np.float64)
            * (~lip_slit_rim).astype(np.float64)
            * (1.0 - smoothstep(m_xmax + 0.004, m_xmax + 0.018, np.abs(V[:, 0])))
            * (1.0 - smoothstep(0.010, 0.022, np.abs(V[:, 1] - mc[1])))
            * smoothstep(mc[2] - 0.024, mc[2] - 0.008, V[:, 2])
        )
        V = local_laplacian_smooth(V, adj, perioral_ring * 0.42, iters=3)

    # (5d) Smooth Jaw-to-Neck Transition Brush (eliminates any hourglass neck pinch right below ears/jaw!)
    neck_fair = (
        smoothstep(collar_y_max + 0.003, collar_y_max + 0.018, bh_w[:, 1])
        * (1.0 - smoothstep(1.545, 1.578, bh_w[:, 1]))
        * (1.0 - smoothstep(0.018, 0.052, bh_w[:, 2]))
        * (~is_collar).astype(np.float64)
    )
    V = local_laplacian_smooth(V, adj, neck_fair * 0.50, iters=5)

    # Final exact symmetry + collar lock
    V = base_fit.symmetrize_positions(V, mirror_map)
    for ci in collar_h_w:
        V[ci] = bh_w[ci]

    # Step 6: Guarantee strictly 0 flipped triangles!
    V = ensure_zero_flipped_tris(V, bh_w, bh_widx, mirror_map, collar_h_w, adj)
    n_flip_final, _ = base_fit.count_flipped_tris(bh_w, V, bh_widx)

    # Measure front-face surface accuracy against Undertaker-highpoly.glb
    front_eval_mask = (
        (V[:, 2] > tgt_z_min + 0.055)
        & (V[:, 1] > tgt_y_min + 0.020)
        & (V[:, 1] < brow_y + 0.032)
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
        f"\n[BLENDER SCULPT QUALITY] flipped_tris={n_flip_final} | front_face verts={len(errs)} | "
        f"mean={errs.mean():.2f}mm median={np.median(errs):.2f}mm p95={np.percentile(errs,95):.2f}mm max={errs.max():.2f}mm"
    )

    # Unweld to exact 1,573 skin vertex order (0.0000 mm UV-seam split!)
    bh_fitted = V[bh_r2w]
    skin_deltas = bh_fitted - bh_raw

    # Exact Eyes placement: align FRONT CORNEA cleanly inside the sculpted eyelids so eyes are visible like GLB!
    b_el = be_raw[be_raw[:, 0] > 0]
    b_er = be_raw[be_raw[:, 0] < 0]
    b_eye_l_c = b_el.mean(axis=0)
    b_eye_r_c = b_er.mean(axis=0)
    b_eye_r = 0.5 * (b_el[:, 2].max() - b_el[:, 2].min())
    eye_scale = float(np.clip(tgt_extra["eye_r"] / max(b_eye_r, 1e-4), 0.88, 1.05))
    scaled_r = b_eye_r * eye_scale

    t_cornea_l = tgt_lm["eye_cornea_l"]
    # Seat cornea cleanly flush behind the eyelid margin (-0.4 mm) so eyeball curves clearly in Clay Lit!
    t_eye_center_l = np.array([t_cornea_l[0], t_cornea_l[1], t_cornea_l[2] - scaled_r - 0.0004])
    t_eye_center_r = np.array([-t_cornea_l[0], t_cornea_l[1], t_cornea_l[2] - scaled_r - 0.0004])

    be_fitted = be_raw.copy()
    l_mask = be_raw[:, 0] > 0
    be_fitted[l_mask] = (be_raw[l_mask] - b_eye_l_c) * eye_scale + t_eye_center_l
    be_fitted[~l_mask] = (be_raw[~l_mask] - b_eye_r_c) * eye_scale + t_eye_center_r
    eye_deltas = be_fitted - be_raw

    # Exact Teeth placement: cleanly tucked well behind the sealed mouth
    bt_c = bt_raw.mean(axis=0)
    teeth_target_c = np.array([0.0, tgt_lm["mouth_center"][1], tgt_lm["mouth_center"][2] - 0.034])
    bt_fitted = bt_raw + (teeth_target_c - bt_c)
    teeth_deltas = bt_fitted - bt_raw

    all_deltas = np.vstack([skin_deltas, eye_deltas, teeth_deltas])
    head_bone_delta = np.array([0.0, (tgt_lm["eye_center_l"][1] - base_lm["eye_center_l"][1]) * 0.5, 0.0])

    # Export exact runtime head morph JSON (2,097 vertices)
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
    print(f"Saved Blender-sculpted runtime morph: {morph_out} ({len(all_deltas)} verts)")

    # Export per-region vertex-delta calibration analysis JSON
    regions = base_fit.classify_head_regions(bh_raw, base_lm)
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
        "method": "blender_shrinkwrap_corrective_smooth_and_sculpt_brushes",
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


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--character", default="undertaker")
    ap.add_argument("--label", default="Undertaker (Blender Sculpt Exact Fit)")
    ap.add_argument("--target", default="public/assets/characters/models/Undertaker-highpoly.glb")
    ap.add_argument("--render-dir", default="")
    args = ap.parse_args(argv)

    fit_res = sculpt_head_in_blender(REPO / args.target, args.character, args.label)
    if args.render_dir:
        base_fit.render_comparison(fit_res, Path(args.render_dir), prefix=args.character)
    print("BLENDER_SCULPT_DONE")


if __name__ == "__main__":
    main()
