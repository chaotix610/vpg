#!/usr/bin/env python3
"""
Phase 2.5 — Step 1: Upgrade `base_head.glb` topology (Option A — keep runtime neck & 0.0000 mm collar).

Idempotent headless Blender script that transforms the baseline 1,573-vertex `UnifiedHead`
(`1,882` visible face tris + `150` hidden cavity tris) into a clean, quad-dominant high-density
face mesh (`~5,600` face tris / `7,174` total skin tris) with:
  - Removed hidden deep mouth-cavity tris (`70`, keeping the 48-tri inward lip-tuck ring) and eye-socket back-cap fans (`32`)
  - Clean open eye inner loops and inner mouth loop (4 boundary loops: [30, 32, 32, 48])
  - Preserved 512x512 UV layout across all existing face skins, brows, lashes, makeup, lip masks,
    hairlines, facial hair, and neck tattoos
  - 1-level Hermite/Coons interpolating quad subdivision on Island 0 (front face mask), preserving
    exact bilateral X-symmetry (< 0.001 mm) and zero displacement on the neck collar
  - Preserved 71-bone VPG Rig 2.0 skinning, `UnifiedEyes` (420 verts), and `UnifiedTeeth` (104 verts)
  - Transferred `female_base` (embedded GLB shape key + JSON) and `undertaker_exact` JSON morphs
  - Updated `manifest.json["neckCollar"]["headVertexIndices"]` (31 indices, < 0.0001 mm gap on M & F)

Usage:
  /opt/blender/blender -b --factory-startup --python scripts/blender/upgrade_base_head_topology.py
  /opt/blender/blender -b --factory-startup --python scripts/blender/upgrade_base_head_topology.py -- --from-git
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import subprocess
import sys
import tempfile
from collections import deque
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
TEX_DIR = UNIFIED / "textures"
BASELINE_COMMIT = "5017f44b"
BASELINE_HEAD_SKIN_VERTS = 1573


# ---------------------------------------------------------------------------
# Minimal glTF 2.0 GLB reader
# ---------------------------------------------------------------------------

def read_glb_raw(path: Path):
    raw = path.read_bytes()
    if raw[:4] != b"glTF":
        raise ValueError(f"{path} is not a GLB")
    jlen = struct.unpack_from("<I", raw, 12)[0]
    gltf = json.loads(raw[20 : 20 + jlen])
    boff = 20 + jlen + 8

    def read_acc(acc_idx: int) -> np.ndarray:
        acc = gltf["accessors"][acc_idx]
        bv = gltf["bufferViews"][acc["bufferView"]]
        off = boff + bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        comp_map = {
            5120: np.int8,
            5121: np.uint8,
            5122: np.int16,
            5123: np.uint16,
            5125: np.uint32,
            5126: np.float32,
        }
        type_n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[acc["type"]]
        dt = comp_map[acc["componentType"]]
        arr = np.frombuffer(raw, dtype=dt, count=acc["count"] * type_n, offset=off).copy()
        return arr.reshape(acc["count"], type_n) if type_n > 1 else arr

    return gltf, read_acc


def get_mesh_prim(gltf, read_acc, name: str):
    for mesh in gltf["meshes"]:
        if mesh.get("name") == name:
            prim = mesh["primitives"][0]
            pos = read_acc(prim["attributes"]["POSITION"]).astype(np.float64)
            nrm = read_acc(prim["attributes"]["NORMAL"]).astype(np.float64)
            uv = read_acc(prim["attributes"]["TEXCOORD_0"]).astype(np.float64)
            idx = read_acc(prim["indices"]).astype(np.int32).reshape(-1, 3)
            morphs = {}
            targets = prim.get("targets", [])
            names = mesh.get("extras", {}).get("targetNames", [])
            for ti, t in enumerate(targets):
                tname = names[ti] if ti < len(names) else str(ti)
                morphs[tname] = read_acc(t["POSITION"]).astype(np.float64)
            return pos, nrm, uv, idx, morphs
    raise KeyError(f"Mesh {name!r} not found in GLB")


def peek_head_vertex_count(glb_path: Path) -> int:
    gltf, read_acc = read_glb_raw(glb_path)
    pos, *_ = get_mesh_prim(gltf, read_acc, "UnifiedHead")
    return int(len(pos))


def extract_git_file(commit: str, rel_path: str, out_path: Path):
    out_path.parent.mkdir(parents=True, exist_ok=True)
    data = subprocess.check_output(["git", "show", f"{commit}:{rel_path}"], cwd=str(REPO))
    out_path.write_bytes(data)


# ---------------------------------------------------------------------------
# Geometry & topology helpers
# ---------------------------------------------------------------------------

def gltf_to_bl_vec(v) -> Vector:
    return Vector((float(v[0]), -float(v[2]), float(v[1])))


def bl_to_gltf_arr(p: np.ndarray) -> np.ndarray:
    out = np.empty_like(p)
    out[:, 0] = p[:, 0]
    out[:, 1] = p[:, 2]
    out[:, 2] = -p[:, 1]
    return out


def boundary_loop_sizes(bm: bmesh.types.BMesh) -> list[int]:
    bdry_e = [e for e in bm.edges if e.is_boundary]
    vis = set()
    sizes = []
    for e in bdry_e:
        if e in vis:
            continue
        comp = []
        st = [e]
        while st:
            ce = st.pop()
            if ce in vis:
                continue
            vis.add(ce)
            comp.append(ce)
            for v in ce.verts:
                for oe in v.link_edges:
                    if oe.is_boundary and oe not in vis:
                        st.append(oe)
        sizes.append(len(comp))
    return sorted(sizes)


def compute_vnormals(bm: bmesh.types.BMesh, get_co) -> dict[int, Vector]:
    nrms = {v.index: Vector((0.0, 0.0, 0.0)) for v in bm.verts}
    for f in bm.faces:
        vs = list(f.verts)
        c0 = get_co(vs[0])
        fn = Vector((0.0, 0.0, 0.0))
        for k in range(1, len(vs) - 1):
            fn += (get_co(vs[k]) - c0).cross(get_co(vs[k + 1]) - c0)
        for v in vs:
            nrms[v.index] += fn
    for k in nrms:
        if nrms[k].length > 1e-12:
            nrms[k].normalize()
    return nrms


def count_flipped_tris_arr(base: np.ndarray, moved: np.ndarray, tris: np.ndarray) -> tuple[int, np.ndarray]:
    nb = np.cross(base[tris[:, 1]] - base[tris[:, 0]], base[tris[:, 2]] - base[tris[:, 0]])
    nm = np.cross(moved[tris[:, 1]] - moved[tris[:, 0]], moved[tris[:, 2]] - moved[tris[:, 0]])
    lb = np.linalg.norm(nb, axis=1, keepdims=True)
    lm = np.linalg.norm(nm, axis=1, keepdims=True)
    valid = (lb[:, 0] > 1e-12) & (lm[:, 0] > 1e-12)
    dots = np.ones(len(tris), dtype=np.float64)
    dots[valid] = np.sum((nb[valid] / lb[valid]) * (nm[valid] / lm[valid]), axis=1)
    return int(np.sum(dots < 0.0)), dots


def relax_flipped_deltas(
    base_pos: np.ndarray,
    moved_pos: np.ndarray,
    tris: np.ndarray,
    collar_mask: np.ndarray,
    mirror_pairs: list[tuple[int, int]] | None = None,
    center_verts: list[int] | None = None,
    label: str = "morph",
) -> np.ndarray:
    """Relax ONLY vertices incident to flipped triangles in displacement space until flips == 0."""
    out = moved_pos.copy()
    flips, dots = count_flipped_tris_arr(base_pos, out, tris)
    if flips == 0:
        return out

    adj_sets = [set() for _ in range(len(base_pos))]
    for a, b, c in tris:
        ia, ib, ic = int(a), int(b), int(c)
        adj_sets[ia].update((ib, ic))
        adj_sets[ib].update((ia, ic))
        adj_sets[ic].update((ia, ib))
    adj = [sorted(s) for s in adj_sets]

    print(f"  Relaxing {flips} flipped triangles on {label}...")
    init_moved = out.copy()
    for step in range(200):
        flips, dots = count_flipped_tris_arr(base_pos, out, tris)
        if flips == 0:
            print(f"  -> {label}: 0 flipped triangles after {step} relaxation step(s)")
            return out
        if step == 30:
            # Reset if neighbor averaging oscillated across a sharp crease (e.g. lip tuck),
            # then switch to direct local damping toward base_pos which never overshoots.
            out = init_moved.copy()
            flips, dots = count_flipped_tris_arr(base_pos, out, tris)
        bad_tris = np.nonzero(dots < 0.0)[0]
        bad_verts = {int(v) for t in bad_tris for v in tris[t] if not collar_mask[int(v)]}
        dV = out - base_pos
        dV_new = dV.copy()
        if step < 30:
            for v in bad_verts:
                nbs = adj[v]
                if not nbs:
                    continue
                dV_new[v] = (0.45 * dV[v] + 0.55 * dV[nbs].mean(axis=0)) * 0.96
        else:
            for v in bad_verts:
                dV_new[v] = dV[v] * 0.85
        out = base_pos + dV_new
        if mirror_pairs is not None and center_verts is not None:
            for i in center_verts:
                if not collar_mask[i]:
                    out[i, 0] = 0.0
            for i, j in mirror_pairs:
                if collar_mask[i] or collar_mask[j]:
                    continue
                mx = 0.5 * (out[i, 0] - out[j, 0])
                my = 0.5 * (out[i, 1] + out[j, 1])
                mz = 0.5 * (out[i, 2] + out[j, 2])
                out[i] = (mx, my, mz)
                out[j] = (-mx, my, mz)
        out[collar_mask] = base_pos[collar_mask]

    flips, _ = count_flipped_tris_arr(base_pos, out, tris)
    if flips != 0:
        raise RuntimeError(f"Failed to eliminate flipped triangles on {label}: {flips} remain")
    return out


def assign_pbr_material(
    obj: bpy.types.Object,
    mat_name: str,
    image_path: Path,
    roughness: float,
    normal_path: Path | None = None,
    normal_strength: float = 0.38,
):
    mat = bpy.data.materials.get(mat_name) or bpy.data.materials.new(mat_name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = 0.0
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex = nt.nodes.new("ShaderNodeTexImage")
    img = bpy.data.images.load(str(image_path), check_existing=True)
    img.colorspace_settings.name = "sRGB"
    img.pack()
    tex.image = img
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

    if normal_path and normal_path.exists():
        n_tex = nt.nodes.new("ShaderNodeTexImage")
        n_img = bpy.data.images.load(str(normal_path), check_existing=True)
        n_img.colorspace_settings.name = "Non-Color"
        n_img.pack()
        n_tex.image = n_img
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(n_tex.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    obj.data.materials.clear()
    obj.data.materials.append(mat)


def export_selected_glb(objs: list[bpy.types.Object], out_path: Path):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(
        filepath=str(out_path),
        export_format="GLB",
        use_selection=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_skins=True,
        export_all_influences=False,
        export_def_bones=False,
        export_morph=True,
        export_morph_normal=False,
        export_animations=False,
        export_yup=True,
    )
    print(f"Exported {out_path} ({out_path.stat().st_size // 1024} KB)")


def classify_head_zones_bl(bm: bmesh.types.BMesh) -> dict[str, int]:
    zones: dict[str, int] = {}
    for f in bm.faces:
        c = f.calc_center_median()
        nt = len(f.verts) - 2
        if c.z < 1.535 and c.y > -0.045:
            z = "neck"
        elif abs(c.x) > 0.072 and 1.585 < c.z < 1.662 and -0.035 < c.y < 0.035:
            z = "ears"
        elif c.y > -0.015 or c.z > 1.710:
            z = "cranium_back_top"
        elif abs(abs(c.x) - 0.033) < 0.024 and 1.620 < c.z < 1.658 and c.y < -0.050:
            z = "eyes"
        elif abs(c.x) < 0.022 and 1.582 < c.z < 1.642 and c.y < -0.072:
            z = "nose"
        elif abs(c.x) < 0.034 and 1.550 < c.z < 1.584 and c.y < -0.060:
            z = "mouth"
        elif c.z >= 1.656 and c.y <= -0.015:
            z = "brow_forehead"
        else:
            z = "cheeks_jaw_chin"
        zones[z] = zones.get(z, 0) + nt
    return zones


# ---------------------------------------------------------------------------
# Main upgrade pipeline
# ---------------------------------------------------------------------------

def run_upgrade(force_from_git: bool = False):
    live_head_glb = UNIFIED / "base_head.glb"
    live_manifest_path = UNIFIED / "manifest.json"
    live_fem_path = UNIFIED / "morphs/head/female_base.json"
    live_ut_path = UNIFIED / "morphs/head/undertaker_exact.json"

    with tempfile.TemporaryDirectory(prefix="vpg_head_baseline_") as tmp_str:
        tmp = Path(tmp_str)
        use_git = force_from_git or peek_head_vertex_count(live_head_glb) != BASELINE_HEAD_SKIN_VERTS
        if use_git:
            print(f"Loading baseline {BASELINE_HEAD_SKIN_VERTS}-vert assets from git commit {BASELINE_COMMIT}...")
            base_head_glb = tmp / "base_head.glb"
            base_manifest_path = tmp / "manifest.json"
            base_fem_path = tmp / "female_base.json"
            base_ut_path = tmp / "undertaker_exact.json"
            extract_git_file(BASELINE_COMMIT, "public/assets/characters/creator2/unified/base_head.glb", base_head_glb)
            extract_git_file(BASELINE_COMMIT, "public/assets/characters/creator2/unified/manifest.json", base_manifest_path)
            extract_git_file(BASELINE_COMMIT, "public/assets/characters/creator2/unified/morphs/head/female_base.json", base_fem_path)
            extract_git_file(BASELINE_COMMIT, "public/assets/characters/creator2/unified/morphs/head/undertaker_exact.json", base_ut_path)
        else:
            print(f"Loading baseline {BASELINE_HEAD_SKIN_VERTS}-vert assets directly from workspace...")
            base_head_glb = live_head_glb
            base_manifest_path = live_manifest_path
            base_fem_path = live_fem_path
            base_ut_path = live_ut_path

        base_manifest = json.loads(base_manifest_path.read_text())
        base_fem_json = json.loads(base_fem_path.read_text())
        base_ut_json = json.loads(base_ut_path.read_text())

        collar_raw = set(base_manifest["neckCollar"]["headVertexIndices"])
        ut_deltas_all = np.array(base_ut_json["deltas"], dtype=np.float64).reshape(-1, 3)
        assert len(ut_deltas_all) == BASELINE_HEAD_SKIN_VERTS + 420 + 104, (
            f"Expected 2097 baseline undertaker_exact deltas, got {len(ut_deltas_all)}"
        )
        ut_skin_gltf = ut_deltas_all[:BASELINE_HEAD_SKIN_VERTS]
        ut_eye_deltas = ut_deltas_all[BASELINE_HEAD_SKIN_VERTS : BASELINE_HEAD_SKIN_VERTS + 420]
        ut_teeth_deltas = ut_deltas_all[BASELINE_HEAD_SKIN_VERTS + 420 :]

        # Reset Blender scene cleanly and import baseline base_head.glb
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=str(base_head_glb))

        arm_obj = next(o for o in bpy.data.objects if o.type == "ARMATURE")
        head_obj = bpy.data.objects["UnifiedHead"]
        eyes_obj = bpy.data.objects["UnifiedEyes"]
        teeth_obj = bpy.data.objects["UnifiedTeeth"]

        # Clear stale imported custom split normals so bmesh edits never scramble normals on export.
        bpy.ops.object.select_all(action="DESELECT")
        head_obj.select_set(True)
        bpy.context.view_layer.objects.active = head_obj
        if head_obj.data.has_custom_normals:
            bpy.ops.mesh.customdata_custom_splitnormals_clear()
        assert not head_obj.data.has_custom_normals

        assert len(head_obj.data.vertices) == BASELINE_HEAD_SKIN_VERTS
        assert len(eyes_obj.data.vertices) == 420
        assert len(teeth_obj.data.vertices) == 104
        sk_names = [k.name for k in head_obj.data.shape_keys.key_blocks]
        assert sk_names == ["Basis", "female_base"], f"Unexpected shape keys: {sk_names}"

        # Confirm embedded GLB female_base shape key matches female_base.json within 0.001 mm
        fem_json_d = np.array(base_fem_json["deltas"], dtype=np.float64).reshape(-1, 3)
        sk_basis = head_obj.data.shape_keys.key_blocks["Basis"]
        sk_fem_blk = head_obj.data.shape_keys.key_blocks["female_base"]
        max_fem_diff_mm = max(
            (Vector(sk_fem_blk.data[i].co) - Vector(sk_basis.data[i].co) - gltf_to_bl_vec(fem_json_d[i])).length * 1000.0
            for i in range(BASELINE_HEAD_SKIN_VERTS)
        )
        print(f"Baseline female_base shape-key vs JSON max diff: {max_fem_diff_mm:.6f} mm")
        assert max_fem_diff_mm < 0.002, f"Embedded female_base drifted from JSON: {max_fem_diff_mm} mm"

        # Stage temporary undertaker_exact shape key so bmesh subdivides it identically
        sk_ut_blk = head_obj.shape_key_add(name="undertaker_exact", from_mix=False)
        for i in range(BASELINE_HEAD_SKIN_VERTS):
            sk_ut_blk.data[i].co = Vector(sk_basis.data[i].co) + gltf_to_bl_vec(ut_skin_gltf[i])

        # Identify the 5 raw UV islands before welding
        bm_raw = bmesh.new()
        bm_raw.from_mesh(head_obj.data)
        bm_raw.faces.ensure_lookup_table()
        vis = set()
        comps = []
        for f in bm_raw.faces:
            if f in vis:
                continue
            comp = []
            q = deque([f])
            vis.add(f)
            while q:
                cf = q.popleft()
                comp.append(cf.index)
                for e in cf.edges:
                    for nf in e.link_faces:
                        if nf not in vis:
                            vis.add(nf)
                            q.append(nf)
            comps.append(comp)
        bm_raw.free()
        comps.sort(key=len, reverse=True)
        comp_sizes = [len(c) for c in comps]
        print(f"Raw UV island sizes: {comp_sizes}")
        assert comp_sizes == [1432, 476, 429, 429, 118], f"Unexpected UV island sizes: {comp_sizes}"
        island_sets = [set(c) for c in comps]

        # Build welded bmesh carrying UV, deform weights, shape keys, island tags & collar tags
        bm = bmesh.new()
        bm.from_mesh(head_obj.data)
        bm.verts.ensure_lookup_table()
        bm.faces.ensure_lookup_table()

        isl_l = bm.faces.layers.int.new("island")
        col_l = bm.verts.layers.int.new("collar")
        sk_fem = bm.verts.layers.shape.get("female_base")
        sk_ut = bm.verts.layers.shape.get("undertaker_exact")
        dvert_l = bm.verts.layers.deform.active
        assert sk_fem is not None and sk_ut is not None and dvert_l is not None

        for v in bm.verts:
            v[col_l] = 1 if v.index in collar_raw else 0
        for f in bm.faces:
            for iid, iset in enumerate(island_sets):
                if f.index in iset:
                    f[isl_l] = iid
                    break

        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        bm.faces.ensure_lookup_table()
        col_cnt = sum(1 for v in bm.verts if v[col_l] == 1)
        print(f"Welded baseline: verts={len(bm.verts)}, faces={len(bm.faces)}, collar={col_cnt}")
        assert len(bm.verts) == 1458, f"Expected 1458 welded verts, got {len(bm.verts)}"
        assert col_cnt == 30, f"Expected 30 welded collar verts, got {col_cnt}"

        # Save exact original baseline coordinates of the 30 collar verts on all 3 shapes
        orig_collar_coords: dict[int, tuple[Vector, Vector, Vector]] = {}

        # Remove deep hidden mouth-cavity tris (m_r0: 70 tris) and eye-socket back-cap fans (32 tris),
        # while keeping the 24-quad (48-tri) inward lip-tuck ring (Island 4: m_r2 <-> m_r1) so the
        # closed lips retain their smooth inward normals and completely hide UnifiedTeeth.
        el = Vector(np.mean([[v.co.x, v.co.y, v.co.z] for v in eyes_obj.data.vertices if v.co.x > 0], axis=0))
        er = Vector(np.mean([[v.co.x, v.co.y, v.co.z] for v in eyes_obj.data.vertices if v.co.x < 0], axis=0))
        eye_r0 = {
            max([v for v in bm.verts if (v.co - ec).length < 0.018], key=lambda v: v.co.y)
            for ec in (el, er)
        }
        assert len(eye_r0) == 2
        m_r0 = {
            v for v in bm.verts
            if abs(v.co.x) < 0.030 and 1.560 < v.co.z < 1.576 and -0.070 < v.co.y < -0.060
        }
        assert len(m_r0) == 24, f"Expected 24 deep mouth-cavity verts, got {len(m_r0)}"
        del_faces = [f for f in bm.faces if any(v in eye_r0 or v in m_r0 for v in f.verts)]
        print(
            f"Deleting {len(del_faces)} hidden cavity tris "
            f"(mouth_back={sum(1 for f in del_faces if any(v in m_r0 for v in f.verts))}, "
            f"eye_back={sum(1 for f in del_faces if any(v in eye_r0 for v in f.verts))})"
        )
        assert len(del_faces) == 102, f"Expected 102 cavity tris, got {len(del_faces)}"
        bmesh.ops.delete(bm, geom=del_faces, context="FACES")
        loose = [v for v in bm.verts if not v.link_faces]
        if loose:
            bmesh.ops.delete(bm, geom=loose, context="VERTS")

        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        bm.faces.ensure_lookup_table()
        nm_pre = sum(1 for e in bm.edges if not e.is_manifold and not e.is_boundary)
        loops_pre = boundary_loop_sizes(bm)
        print(f"After cavity removal: non_manifold={nm_pre}, boundary_loops={loops_pre}")
        assert nm_pre == 0
        assert loops_pre == [16, 16, 24, 30], f"Unexpected pre-subdiv boundary loops: {loops_pre}"

        # Restore Quaternius quads cleanly while preserving UV islands
        bmesh.ops.join_triangles(
            bm,
            faces=bm.faces,
            cmp_uvs=True,
            cmp_materials=True,
            angle_face_threshold=math.radians(85),
            angle_shape_threshold=math.radians(85),
        )
        bm.verts.index_update()
        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        bm.faces.ensure_lookup_table()
        i0_quads = [f for f in bm.faces if f[isl_l] == 0 and len(f.verts) == 4]
        i0_tris = [f for f in bm.faces if f[isl_l] == 0 and len(f.verts) == 3]
        i4_quads = [f for f in bm.faces if f[isl_l] == 4 and len(f.verts) == 4]
        i4_tris = [f for f in bm.faces if f[isl_l] == 4 and len(f.verts) == 3]
        print(f"After join_triangles: Island 0=(q={len(i0_quads)}, t={len(i0_tris)}), lip_tuck=(q={len(i4_quads)}, t={len(i4_tris)})")
        assert len(i0_quads) == 670 and len(i0_tris) == 60, (
            f"Unexpected Island 0 topology: quads={len(i0_quads)} tris={len(i0_tris)}"
        )
        assert len(i4_quads) == 24 and len(i4_tris) == 0, (
            f"Unexpected Island 4 lip-tuck topology: quads={len(i4_quads)} tris={len(i4_tris)}"
        )
        i0_and_lip_quads = [f for f in bm.faces if f[isl_l] in (0, 4) and len(f.verts) == 4]
        assert len(i0_and_lip_quads) == 694

        # Tag pre-subdivision vertices by exact orig_id and snapshot shapes + normals
        orig_id_l = bm.verts.layers.int.new("orig_id")
        orig_pos: dict[int, tuple[Vector, Vector, Vector]] = {}
        for idx_v, v in enumerate(bm.verts):
            v[orig_id_l] = idx_v
            orig_pos[idx_v] = (v.co.copy(), v[sk_fem].copy(), v[sk_ut].copy())
            if v[col_l] == 1:
                orig_collar_coords[idx_v] = (v.co.copy(), v[sk_fem].copy(), v[sk_ut].copy())

        nrm_m = compute_vnormals(bm, lambda v: v.co)
        nrm_f = compute_vnormals(bm, lambda v: v[sk_fem])
        nrm_u = compute_vnormals(bm, lambda v: v[sk_ut])

        # Protect eye inner loops / eyelid rims (r1, r2) and lip-tuck / lip slit (m_r1, m_r2)
        # from Hermite bowing so eyelids and closed lips stay crisp without ridge ringing.
        bdry_non_collar = {v for v in bm.verts if v.is_boundary and v[col_l] == 0}
        crease_verts = set(bdry_non_collar)
        for v in bdry_non_collar:
            for e in v.link_edges:
                crease_verts.add(e.other_vert(v))

        # Select all edges touching Island 0 or Island 4 lip-tuck (zero 2:1 transition poles on visible face!)
        edges_to_cut = [e for e in bm.edges if any(f[isl_l] in (0, 4) for f in e.link_faces)]
        edges_set = set(edges_to_cut)
        print(f"Subdividing {len(edges_to_cut)} edges (Island 0 + lip-tuck, 1-level curvature-aware Hermite/Coons)...")

        def hermite_mid(p0: Vector, p1: Vector, n0: Vector, n1: Vector, max_scale: float) -> Vector:
            if max_scale == 0.0:
                return 0.5 * (p0 + p1)
            t = float(np.clip((n0.dot(n1) - 0.35) / (0.75 - 0.35), 0.0, 1.0))
            scale = max_scale * (t * t * (3.0 - 2.0 * t))
            if scale == 0.0:
                return 0.5 * (p0 + p1)
            d = p1 - p0
            elen = d.length
            corr = (d.dot(n1) * n1 - d.dot(n0) * n0) * (scale / 8.0)
            if corr.length > 0.12 * elen:
                corr *= (0.12 * elen) / corr.length
            return 0.5 * (p0 + p1) + corr

        edge_mid: dict[tuple[int, int], tuple[Vector, Vector, Vector]] = {}
        for e in edges_to_cut:
            v0, v1 = e.verts
            i0, i1 = v0[orig_id_l], v1[orig_id_l]
            key = (min(i0, i1), max(i0, i1))
            keep_linear = (
                e.is_boundary
                or any(f[isl_l] not in (0, 4) for f in e.link_faces)
                or any(f[isl_l] == 4 for f in e.link_faces)
                or v0 in crease_verts
                or v1 in crease_verts
            )
            sc = 0.0 if keep_linear else 0.85
            pm = hermite_mid(v0.co, v1.co, nrm_m[v0.index], nrm_m[v1.index], sc)
            pf = hermite_mid(v0[sk_fem], v1[sk_fem], nrm_f[v0.index], nrm_f[v1.index], sc)
            pu = hermite_mid(v0[sk_ut], v1[sk_ut], nrm_u[v0.index], nrm_u[v1.index], sc)
            edge_mid[key] = (pm, pf, pu)

        # Record all 694 Island-0 + lip-tuck quads (every quad with all 4 edges in edges_to_cut)
        expected_quads: dict[frozenset[int], tuple[int, int, int, int]] = {}
        for f in i0_and_lip_quads:
            assert all(e in edges_set for e in f.edges), "Expected all 4 edges of every Island 0/4 quad to be cut"
            cids = tuple(v[orig_id_l] for v in f.verts)
            expected_quads[frozenset(cids)] = cids

        orig_vert_count = len(bm.verts)
        res = bmesh.ops.subdivide_edges(
            bm,
            edges=edges_to_cut,
            cuts=1,
            smooth=0.0,
            use_grid_fill=True,
            use_single_edge=True,
            quad_corner_type="STRAIGHT_CUT",
        )
        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        bm.faces.ensure_lookup_table()

        ngons = [f for f in bm.faces if len(f.verts) > 4]
        assert len(ngons) == 0, f"Unexpected n-gons after subdivide_edges: {len(ngons)}"

        # `res["geom"]` contains the newly created vertices returned directly by subdivide_edges
        # (creating a bmesh layer afterwards would reallocate BMVert blocks; don't add layers here).
        new_verts = [g for g in res.get("geom", []) if isinstance(g, bmesh.types.BMVert)]
        new_vert_set = set(new_verts)
        print(
            f"After subdivide_edges: total_verts={len(bm.verts)}, orig={orig_vert_count}, "
            f"new={len(new_verts)}"
        )
        assert len(new_verts) == len(bm.verts) - orig_vert_count, (
            f"Expected {len(bm.verts) - orig_vert_count} new verts, got {len(new_verts)}"
        )
        for v in new_verts:
            v[orig_id_l] = -1
        # Sanity check: all original vertices retained their unique orig_id 0..orig_vert_count-1
        orig_ids_after = [v[orig_id_l] for v in bm.verts if v not in new_vert_set]
        assert len(orig_ids_after) == orig_vert_count and len(set(orig_ids_after)) == orig_vert_count, (
            f"orig_id corrupted after subdivide_edges: len={len(orig_ids_after)} unique={len(set(orig_ids_after))}"
        )

        # Pass 1: Edge midpoints via exact graph topology (orig_id neighbors!)
        mid_key_by_vert: dict[bmesh.types.BMVert, tuple[int, int]] = {}
        max_shift_m = 0.0
        max_shift_f = 0.0
        max_shift_u = 0.0
        for v in new_verts:
            orig_nbs = [e.other_vert(v) for e in v.link_edges if e.other_vert(v)[orig_id_l] >= 0]
            if len(orig_nbs) < 2:
                continue
            # On transition faces a midpoint may gain diagonal edges to opposite corners;
            # pick the exact original edge pair matching linear midpoint within 1e-5 m.
            candidates = []
            for a_i in range(len(orig_nbs)):
                for b_i in range(a_i + 1, len(orig_nbs)):
                    ia = orig_nbs[a_i][orig_id_l]
                    ib = orig_nbs[b_i][orig_id_l]
                    key = (min(ia, ib), max(ia, ib))
                    if key in edge_mid:
                        lin = 0.5 * (orig_pos[ia][0] + orig_pos[ib][0])
                        err = (lin - v.co).length
                        candidates.append((err, key))
            assert candidates, f"New vertex with {len(orig_nbs)} orig neighbors matched no cut edge"
            candidates.sort(key=lambda item: item[0])
            best_err, best_key = candidates[0]
            assert best_err < 1e-5, f"Edge midpoint match error too large: {best_err}"
            mid_key_by_vert[v] = best_key

        assert len(mid_key_by_vert) == len(edges_to_cut), (
            f"Matched {len(mid_key_by_vert)} edge midpoints, expected {len(edges_to_cut)}"
        )

        # Apply curved Hermite edge midpoints after classifying all midpoints (so Pass 2 reads curved mids!)
        for v, key in mid_key_by_vert.items():
            pm, pf, pu = edge_mid[key]
            max_shift_m = max(max_shift_m, (pm - v.co).length)
            max_shift_f = max(max_shift_f, (pf - v[sk_fem]).length)
            max_shift_u = max(max_shift_u, (pu - v[sk_ut]).length)
            v.co = pm
            v[sk_fem] = pf
            v[sk_ut] = pu

        # Pass 2: Quad centers via exact graph topology (0 orig neighbors + 4 midpoint neighbors!)
        matched_quads = 0
        for v in new_verts:
            if v in mid_key_by_vert:
                continue
            mid_nbs = [e.other_vert(v) for e in v.link_edges]
            assert len(mid_nbs) == 4 and all(nb in mid_key_by_vert for nb in mid_nbs), (
                f"Unexpected interior new vertex topology: {len(mid_nbs)} neighbors"
            )
            corner_set = frozenset(idx for nb in mid_nbs for idx in mid_key_by_vert[nb])
            assert corner_set in expected_quads, f"Quad center corner set not found: {corner_set}"
            cids = expected_quads[corner_set]
            matched_quads += 1

            for shape_idx, apply_fn in [
                (0, lambda p: setattr(v, "co", p)),
                (1, lambda p: v.__setitem__(sk_fem, p)),
                (2, lambda p: v.__setitem__(sk_ut, p)),
            ]:
                corners = [orig_pos[cid][shape_idx] for cid in cids]
                lin_c = sum(corners, Vector((0.0, 0.0, 0.0))) * 0.25
                mids = [edge_mid[mid_key_by_vert[nb]][shape_idx] for nb in mid_nbs]
                edge_avg = sum(mids, Vector((0.0, 0.0, 0.0))) * 0.25
                corr = 2.0 * (edge_avg - lin_c)
                max_e = max((corners[(k + 1) % 4] - corners[k]).length for k in range(4))
                if corr.length > 0.14 * max_e:
                    corr *= (0.14 * max_e) / corr.length
                apply_fn(lin_c + corr)

        print(
            f"Hermite/Coons graph-matched: edges={len(mid_key_by_vert)}/{len(edges_to_cut)}, "
            f"quads={matched_quads}/{len(expected_quads)}, "
            f"max_shift_mm=(M:{max_shift_m*1000:.3f}, F:{max_shift_f*1000:.3f}, UT:{max_shift_u*1000:.3f})"
        )
        assert matched_quads == len(expected_quads), (
            f"Matched {matched_quads} quad centers, expected {len(expected_quads)}"
        )

        # Read base_body.glb collar positions so we lock the 30 welded head collar vertices
        # EXACTLY onto base_body.glb's float32 coordinates (0.000000 mm gap on Male & Female!)
        b_gltf_pre, b_acc_pre = read_glb_raw(UNIFIED / "base_body.glb")
        b_pos_pre, *_ = get_mesh_prim(b_gltf_pre, b_acc_pre, "UnifiedBody")
        b_fem_pre = json.loads((UNIFIED / "morphs/body/female_base.json").read_text())
        b_fem_d_pre = np.array(b_fem_pre["deltas"], dtype=np.float64).reshape(-1, 3)
        b_collar_idxs_pre = base_manifest["neckCollar"]["bodyVertexIndices"]
        b_collar_m_bl = [gltf_to_bl_vec(b_pos_pre[bi]) for bi in b_collar_idxs_pre]
        b_collar_f_bl = [gltf_to_bl_vec(b_pos_pre[bi] + b_fem_d_pre[bi]) for bi in b_collar_idxs_pre]

        # Restore exact base_body.glb collar coords before symmetry enforcement
        # (remove_doubles and glTF round-trips can otherwise shift seam verts by ~0.5 um!)
        for v in bm.verts:
            oid = v[orig_id_l]
            if oid in orig_collar_coords:
                cm_old, cf_old, cu_old = orig_collar_coords[oid]
                # Find exact matching vertex in base_body.glb collar ring
                best_k = min(range(len(b_collar_m_bl)), key=lambda k: (b_collar_m_bl[k] - cm_old).length)
                assert (b_collar_m_bl[best_k] - cm_old).length < 1e-4
                cm = b_collar_m_bl[best_k]
                cf = b_collar_f_bl[best_k]
                v.co = cm.copy()
                v[sk_fem] = cf.copy()
                # Keep undertaker_exact collar locked to Basis (zero collar delta)
                v[sk_ut] = cm.copy()

        # Enforce exact bilateral X-symmetry across Basis, female_base, and undertaker_exact
        # (keeping all 30 collar verts strictly locked to their baseline coordinates!)
        bm.verts.index_update()
        bm.verts.ensure_lookup_table()
        kd = KDTree(len(bm.verts))
        for i, v in enumerate(bm.verts):
            kd.insert(v.co, i)
        kd.balance()

        center_verts: list[int] = []
        mirror_pairs: list[tuple[int, int]] = []
        paired = set()
        for i, v in enumerate(bm.verts):
            if i in paired:
                continue
            if abs(v.co.x) < 1e-4:
                center_verts.append(i)
                paired.add(i)
                continue
            mco = Vector((-v.co.x, v.co.y, v.co.z))
            _, j, dist = kd.find(mco)
            if j == i or j in paired or dist > 0.005:
                raise RuntimeError(f"Asymmetric vertex {i} at {v.co}: nearest mirror {j} dist={dist*1000:.3f}mm")
            mirror_pairs.append((i, j))
            paired.add(i)
            paired.add(j)

        def sym_layer(get_p, set_p):
            for i in center_verts:
                v = bm.verts[i]
                if v[col_l] == 1:
                    continue
                p = get_p(v).copy()
                p.x = 0.0
                set_p(v, p)
            for i, j in mirror_pairs:
                vi, vj = bm.verts[i], bm.verts[j]
                if vi[col_l] == 1 or vj[col_l] == 1:
                    continue
                pi = get_p(vi)
                pj = get_p(vj)
                mx = 0.5 * (pi.x - pj.x)
                my = 0.5 * (pi.y + pj.y)
                mz = 0.5 * (pi.z + pj.z)
                set_p(vi, Vector((mx, my, mz)))
                set_p(vj, Vector((-mx, my, mz)))

        sym_layer(lambda v: v.co, lambda v, p: setattr(v, "co", p))
        sym_layer(lambda v: v[sk_fem], lambda v, p: v.__setitem__(sk_fem, p))
        sym_layer(lambda v: v[sk_ut], lambda v, p: v.__setitem__(sk_ut, p))

        # Re-verify symmetry error after symmetrization
        kd2 = KDTree(len(bm.verts))
        for i, v in enumerate(bm.verts):
            kd2.insert(v.co, i)
        kd2.balance()
        max_sym_m_mm = max(kd2.find(Vector((-v.co.x, v.co.y, v.co.z)))[2] for v in bm.verts) * 1000.0
        max_sym_f_mm = max(
            (Vector((-v[sk_fem].x, v[sk_fem].y, v[sk_fem].z)) - bm.verts[kd2.find(Vector((-v.co.x, v.co.y, v.co.z)))[1]][sk_fem]).length
            for v in bm.verts
        ) * 1000.0
        print(f"Symmetry check: male={max_sym_m_mm:.5f} mm, female={max_sym_f_mm:.5f} mm")
        assert max_sym_m_mm < 0.001, f"Male symmetry error {max_sym_m_mm} mm"
        assert max_sym_f_mm < 0.001, f"Female symmetry error {max_sym_f_mm} mm"

        # Topology & skinning mesh gate
        nm_post = sum(1 for e in bm.edges if not e.is_manifold and not e.is_boundary)
        loops_post = boundary_loop_sizes(bm)
        zero_wt = sum(1 for v in bm.verts if len(v[dvert_l]) == 0)
        total_tris = sum(len(f.verts) - 2 for f in bm.faces)
        i0_face_tris = sum(len(f.verts) - 2 for f in bm.faces if f[isl_l] == 0)
        zone_counts = classify_head_zones_bl(bm)
        print(
            f"Upgraded welded mesh: verts={len(bm.verts)}, total_tris={total_tris}, "
            f"island0_tris={i0_face_tris}, non_manifold={nm_post}, loops={loops_post}, zero_weight={zero_wt}"
        )
        print(f"Zone tri counts: {dict(sorted(zone_counts.items()))}")
        assert nm_post == 0
        assert loops_post == [30, 32, 32, 48], f"Unexpected post-subdiv boundary loops: {loops_post}"
        assert zero_wt == 0

        # Check flipped triangles on triangulated copy (female_base & undertaker_exact)
        bm_tri = bm.copy()
        bmesh.ops.triangulate(bm_tri, faces=bm_tri.faces, quad_method="BEAUTY", ngon_method="BEAUTY")
        bm_tri.verts.index_update()
        bm_tri.verts.ensure_lookup_table()
        sk_ft = bm_tri.verts.layers.shape.get("female_base")
        sk_ut_t = bm_tri.verts.layers.shape.get("undertaker_exact")
        col_t = bm_tri.verts.layers.int.get("collar")

        tri_base = np.array([[v.co.x, v.co.y, v.co.z] for v in bm_tri.verts], dtype=np.float64)
        tri_fem = np.array([[v[sk_ft].x, v[sk_ft].y, v[sk_ft].z] for v in bm_tri.verts], dtype=np.float64)
        tri_ut = np.array([[v[sk_ut_t].x, v[sk_ut_t].y, v[sk_ut_t].z] for v in bm_tri.verts], dtype=np.float64)
        tri_idx = np.array([[v.index for v in f.verts] for f in bm_tri.faces], dtype=np.int32)
        col_mask_t = np.array([v[col_t] == 1 for v in bm_tri.verts], dtype=bool)
        bm_tri.free()

        flips_f, _ = count_flipped_tris_arr(tri_base, tri_fem, tri_idx)
        print(f"Pre-export female_base flipped tris: {flips_f}")
        assert flips_f == 0, f"female_base has {flips_f} flipped triangles!"

        flips_u_before, _ = count_flipped_tris_arr(tri_base, tri_ut, tri_idx)
        print(f"Pre-export undertaker_exact flipped tris (before relax): {flips_u_before}")
        if flips_u_before > 0:
            tri_ut_relaxed = relax_flipped_deltas(
                tri_base, tri_ut, tri_idx, col_mask_t,
                mirror_pairs=mirror_pairs, center_verts=center_verts, label="undertaker_exact"
            )
            for i, v in enumerate(bm.verts):
                v[sk_ut] = Vector(tri_ut_relaxed[i])
        flips_u_after, _ = count_flipped_tris_arr(
            tri_base,
            np.array([[v[sk_ut].x, v[sk_ut].y, v[sk_ut].z] for v in bm.verts], dtype=np.float64),
            tri_idx,
        )
        assert flips_u_after == 0, f"undertaker_exact still has {flips_u_after} flipped tris"

        # Capture welded undertaker_exact lookup (Blender coords -> Blender delta)
        welded_ut_co_bl = [v.co.copy() for v in bm.verts]
        welded_ut_delta_bl = [
            Vector((0.0, 0.0, 0.0)) if v[col_l] == 1 else (v[sk_ut] - v.co)
            for v in bm.verts
        ]

        # Write upgraded bmesh back to UnifiedHead.data (preserve UVMap, deform weights, Basis & female_base)
        bm.to_mesh(head_obj.data)
        bm.free()

        # Remove temporary undertaker_exact shape key BEFORE GLB export!
        if "undertaker_exact" in head_obj.data.shape_keys.key_blocks:
            head_obj.shape_key_remove(head_obj.data.shape_keys.key_blocks["undertaker_exact"])
        final_sk_names = [k.name for k in head_obj.data.shape_keys.key_blocks]
        assert final_sk_names == ["Basis", "female_base"], f"Expected only Basis & female_base, got {final_sk_names}"

        for p in head_obj.data.polygons:
            p.use_smooth = True
        bpy.ops.object.select_all(action="DESELECT")
        head_obj.select_set(True)
        bpy.context.view_layer.objects.active = head_obj
        if head_obj.data.has_custom_normals:
            bpy.ops.mesh.customdata_custom_splitnormals_clear()
        assert not head_obj.data.has_custom_normals
        head_obj.data.update()

        # Refresh PBR materials from live textures (exact settings from build_creator2_unified_base.py)
        assign_pbr_material(
            head_obj, "unified_head_skin", TEX_DIR / "base_head_skin.png",
            roughness=0.64, normal_path=TEX_DIR / "base_head_normal.png", normal_strength=0.38,
        )
        assign_pbr_material(eyes_obj, "unified_eyes", TEX_DIR / "base_eyes.png", roughness=0.16)
        assign_pbr_material(teeth_obj, "unified_teeth", TEX_DIR / "base_teeth.png", roughness=0.28)

        # Export upgraded base_head.glb
        export_selected_glb([arm_obj, head_obj, eyes_obj, teeth_obj], live_head_glb)

    # -----------------------------------------------------------------------
    # Post-export verification, collar re-indexing & morph JSON emission
    # -----------------------------------------------------------------------
    h_gltf, h_acc = read_glb_raw(live_head_glb)
    h_pos, h_nrm, h_uv, h_idx, h_morphs = get_mesh_prim(h_gltf, h_acc, "UnifiedHead")
    e_pos, *_ = get_mesh_prim(h_gltf, h_acc, "UnifiedEyes")
    t_pos, *_ = get_mesh_prim(h_gltf, h_acc, "UnifiedTeeth")
    new_skin_cnt = len(h_pos)
    assert len(e_pos) == 420 and len(t_pos) == 104
    assert list(h_morphs.keys()) == ["female_base"], f"Exported targetNames mismatch: {list(h_morphs.keys())}"
    h_fem_d = h_morphs["female_base"]

    # Post-export glTF normal-sanity gate: every triangle's winding normal must agree with its vertex normals
    fn = np.cross(h_pos[h_idx[:, 1]] - h_pos[h_idx[:, 0]], h_pos[h_idx[:, 2]] - h_pos[h_idx[:, 0]])
    fl = np.linalg.norm(fn, axis=1)
    valid_fn = fl > 1e-12
    fn_u = fn[valid_fn] / fl[valid_fn, None]
    vn_avg = h_nrm[h_idx[valid_fn]].mean(axis=1)
    vn_avg /= np.maximum(np.linalg.norm(vn_avg, axis=1, keepdims=True), 1e-12)
    tri_nrm_dots = np.sum(fn_u * vn_avg, axis=1)
    inverted_nrm_cnt = int(np.sum(tri_nrm_dots < 0.0))
    min_nrm_dot = float(tri_nrm_dots.min())
    print(f"Post-export normal sanity: inverted_tris={inverted_nrm_cnt}, min_dot={min_nrm_dot:.4f}")
    assert inverted_nrm_cnt == 0, f"Post-export GLB has {inverted_nrm_cnt} triangles with inverted vertex normals!"

    b_gltf, b_acc = read_glb_raw(UNIFIED / "base_body.glb")
    b_pos, *_ = get_mesh_prim(b_gltf, b_acc, "UnifiedBody")
    b_fem_json = json.loads((UNIFIED / "morphs/body/female_base.json").read_text())
    b_fem_d = np.array(b_fem_json["deltas"], dtype=np.float64).reshape(-1, 3)

    live_manifest = json.loads(live_manifest_path.read_text())
    body_collar_indices = live_manifest["neckCollar"]["bodyVertexIndices"]
    assert len(body_collar_indices) == 31

    # Match every body collar index 1-to-1 to a post-export head collar index (handling seam duplicate!)
    used_h = set()
    new_head_collar: list[int] = []
    max_male_gap_mm = 0.0
    max_female_gap_mm = 0.0
    for bi in body_collar_indices:
        bp = b_pos[bi]
        dists = np.linalg.norm(h_pos - bp[None, :], axis=1)
        candidates = np.nonzero(dists < 1e-4)[0].tolist()
        assert candidates, f"No post-export head vertex matches body collar index {bi} at {bp}"
        # Prefer an unused duplicate vertex at the UV seam
        unused = [ci for ci in candidates if ci not in used_h]
        hi = min(unused if unused else candidates, key=lambda ci: float(dists[ci]))
        used_h.add(hi)
        new_head_collar.append(int(hi))
        mg = float(np.linalg.norm(b_pos[bi] - h_pos[hi])) * 1000.0
        fg = float(np.linalg.norm((b_pos[bi] + b_fem_d[bi]) - (h_pos[hi] + h_fem_d[hi]))) * 1000.0
        max_male_gap_mm = max(max_male_gap_mm, mg)
        max_female_gap_mm = max(max_female_gap_mm, fg)

    print(
        f"Post-export neckCollar: {len(new_head_collar)} pairs ({len(used_h)} unique head verts) | "
        f"male max gap={max_male_gap_mm:.6f} mm | female max gap={max_female_gap_mm:.6f} mm"
    )
    assert len(new_head_collar) == 31
    assert max_male_gap_mm < 0.00005, f"Male collar gap too large: {max_male_gap_mm} mm"
    # Embedded GLB target undergoes float32 subtraction (fem - basis); strict 0.0000 mm is enforced on rounded_fem_gap_mm below.
    assert max_female_gap_mm < 0.002, f"Embedded female collar gap too large: {max_female_gap_mm} mm"

    # Verify post-export glTF female_base flipped tris == 0
    post_flips_f, _ = count_flipped_tris_arr(h_pos, h_pos + h_fem_d, h_idx)
    assert post_flips_f == 0, f"Post-export female_base has {post_flips_f} flipped tris!"

    # Write morphs/head/female_base.json (copy exact rounded body collar deltas so JSON round-trip gap is 0.000000 mm)
    fem_out_arr = np.round(h_fem_d, 6)
    for bi, hi in zip(body_collar_indices, new_head_collar):
        fem_out_arr[hi] = b_fem_d[bi]
    rounded_fem_gap_mm = max(
        float(np.linalg.norm((b_pos[bi] + b_fem_d[bi]) - (h_pos[hi] + fem_out_arr[hi]))) * 1000.0
        for bi, hi in zip(body_collar_indices, new_head_collar)
    )
    print(f"JSON-rounded female collar max gap: {rounded_fem_gap_mm:.6f} mm")
    assert rounded_fem_gap_mm < 0.00005, f"JSON-rounded female collar gap too large: {rounded_fem_gap_mm} mm"
    new_fem_doc = {
        "id": "female_base",
        "target": "head",
        "vertexCount": int(new_skin_cnt),
        "female": True,
        "deltas": [float(x) for x in fem_out_arr.reshape(-1)],
        "boneHeadDeltas": base_fem_json["boneHeadDeltas"],
    }
    live_fem_path.write_text(json.dumps(new_fem_doc))
    print(f"Wrote {live_fem_path.relative_to(REPO)} ({new_skin_cnt} verts)")

    # Map each post-export glTF vertex back to welded undertaker_exact delta via KDTree
    kd_ut = KDTree(len(welded_ut_co_bl))
    for i, co in enumerate(welded_ut_co_bl):
        kd_ut.insert(co, i)
    kd_ut.balance()

    collar_h_set = set(new_head_collar)
    new_ut_skin_gltf = np.zeros((new_skin_cnt, 3), dtype=np.float64)
    max_match_err = 0.0
    for i in range(new_skin_cnt):
        bl_co = gltf_to_bl_vec(h_pos[i])
        _, j, dist = kd_ut.find(bl_co)
        max_match_err = max(max_match_err, dist)
        if i in collar_h_set:
            new_ut_skin_gltf[i] = 0.0
        else:
            dbl = welded_ut_delta_bl[j]
            # Blender (x, y, z) -> glTF (x, z, -y)
            new_ut_skin_gltf[i] = (dbl.x, dbl.z, -dbl.y)

    assert max_match_err < 1e-5, f"Post-export vertex match err too large: {max_match_err}"
    post_flips_u, _ = count_flipped_tris_arr(h_pos, h_pos + new_ut_skin_gltf, h_idx)
    print(f"Post-export undertaker_exact match err={max_match_err*1000:.6f} mm, flipped tris={post_flips_u}")
    if post_flips_u > 0:
        # Relax strictly on post-export glTF triangles if diagonal flip introduced any micro-flip
        col_mask_post = np.array([i in collar_h_set for i in range(new_skin_cnt)], dtype=bool)
        relaxed = relax_flipped_deltas(h_pos, h_pos + new_ut_skin_gltf, h_idx, col_mask_post, label="undertaker_exact_post")
        new_ut_skin_gltf = relaxed - h_pos
        new_ut_skin_gltf[col_mask_post] = 0.0
        post_flips_u, _ = count_flipped_tris_arr(h_pos, h_pos + new_ut_skin_gltf, h_idx)
        assert post_flips_u == 0

    new_ut_all = np.vstack([new_ut_skin_gltf, ut_eye_deltas, ut_teeth_deltas])
    new_ut_doc = {
        "id": "undertaker_exact",
        "target": "head",
        "vertexCount": int(len(new_ut_all)),
        "female": False,
        "deltas": [round(float(x), 6) for x in new_ut_all.reshape(-1)],
        "boneHeadDeltas": base_ut_json["boneHeadDeltas"],
    }
    live_ut_path.write_text(json.dumps(new_ut_doc))
    print(f"Wrote {live_ut_path.relative_to(REPO)} ({len(new_ut_all)} verts)")

    # Update ONLY neckCollar.headVertexIndices in manifest.json
    live_manifest["neckCollar"]["headVertexIndices"] = new_head_collar
    live_manifest_path.write_text(json.dumps(live_manifest, indent=2) + "\n")
    print(f"Updated {live_manifest_path.relative_to(REPO)} neckCollar.headVertexIndices (len={len(new_head_collar)})")

    print("\n=== PHASE 2.5 STEP 1 UPGRADE SUMMARY ===")
    print(f"  post_export_skin_verts : {new_skin_cnt}")
    print(f"  post_export_tris       : {len(h_idx)}")
    print(f"  eyes_verts / teeth_v   : {len(e_pos)} / {len(t_pos)}")
    print(f"  total_head_morph_verts : {len(new_ut_all)}")
    print(f"  boundary_loops         : {loops_post}")
    print(f"  male_collar_gap_mm     : {max_male_gap_mm:.6f}")
    print(f"  female_collar_gap_mm   : {max_female_gap_mm:.6f}")
    print(f"  sym_male / sym_female  : {max_sym_m_mm:.5f} mm / {max_sym_f_mm:.5f} mm")
    print(f"  normal_inv / min_dot   : {inverted_nrm_cnt} / {min_nrm_dot:.4f}")
    print(f"  flips_female / flips_ut: {post_flips_f} / {post_flips_u}")


def main():
    argv = sys.argv
    extra = argv[argv.index("--") + 1 :] if "--" in argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--from-git", action="store_true", help=f"Read baseline assets from git commit {BASELINE_COMMIT}")
    args = parser.parse_args(extra)
    run_upgrade(force_from_git=args.from_git)


if __name__ == "__main__":
    main()
