#!/usr/bin/env python3
"""
Build HD Character Creator 2 Phase 1 Unified Base Assets in Blender 5.0+:
  - public/assets/characters/creator2/unified/base_body.glb
  - public/assets/characters/creator2/unified/base_head.glb
  - public/assets/characters/creator2/unified/morphs/body/female_base.json
  - public/assets/characters/creator2/unified/morphs/head/female_base.json
  - public/assets/characters/creator2/unified/textures/{base_body_skin,base_head_skin,base_eyes,base_teeth}.png
  - public/assets/characters/creator2/unified/hair/{sample_short_hair,sample_long_hair}.glb
  - public/assets/characters/creator2/unified/manifest.json
  - local/blender/creator2_unified_base.blend

Run via:
  /opt/blender/blender -b --factory-startup --python scripts/blender/build_creator2_unified_base.py
"""

import json
import math
import os
import struct
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

REPO_ROOT = Path(__file__).resolve().parents[2]
SRC_MALE = REPO_ROOT / "public/assets/characters/models/quarternius/base-characters/superhero-male.glb"
SRC_FEMALE = REPO_ROOT / "public/assets/characters/models/quarternius/base-characters/superhero-female.glb"
SRC_HHH = REPO_ROOT / "public/assets/characters/models/HD_Characters/HHH.glb"
SRC_AUSTIN = REPO_ROOT / "public/assets/characters/models/steve-austin.glb"
SRC_HAIR_SHORT = REPO_ROOT / "public/assets/characters/models/quarternius/hairstyles/hair-simple-parted.glb"
SRC_HAIR_LONG = REPO_ROOT / "public/assets/characters/models/quarternius/hairstyles/hair-long.glb"

OUT_DIR = REPO_ROOT / "public/assets/characters/creator2/unified"
TEX_DIR = OUT_DIR / "textures"
CLOTHING_LAYER_DIR = OUT_DIR / "clothing_layers"
MORPH_BODY_DIR = OUT_DIR / "morphs/body"
MORPH_HEAD_DIR = OUT_DIR / "morphs/head"
HAIR_DIR = OUT_DIR / "hair"
BLEND_OUT = REPO_ROOT / "local/blender/creator2_unified_base.blend"

# Skin reference RGB matching creator2Data.ts SKIN_REF = [196, 132, 109] (#c4846d)
SKIN_REF_SRGB = (196 / 255.0, 132 / 255.0, 109 / 255.0)


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def linear_to_srgb(c: float) -> float:
    c = max(0.0, min(1.0, c))
    return 12.92 * c if c <= 0.0031308 else 1.055 * (c ** (1.0 / 2.4)) - 0.055


def ensure_dirs():
    for d in [OUT_DIR, TEX_DIR, CLOTHING_LAYER_DIR, MORPH_BODY_DIR, MORPH_HEAD_DIR, HAIR_DIR, BLEND_OUT.parent]:
        d.mkdir(parents=True, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_glb(path: Path):
    before_names = set(bpy.data.objects.keys())
    bpy.ops.import_scene.gltf(filepath=str(path))
    added_names = [n for n in list(bpy.data.objects.keys()) if n not in before_names]
    kept = []
    for n in added_names:
        o = bpy.data.objects.get(n)
        if o is None:
            continue
        if o.name.startswith("Icosphere"):
            bpy.data.objects.remove(o, do_unlink=True)
        else:
            kept.append(o)
    return kept


def ground_armature_and_meshes(arm_obj, mesh_objs):
    """Lift all non-root bones and mesh vertices so lowest mesh Z == 0.0000."""
    min_z = min(v.co.z for m in mesh_objs for v in m.data.vertices)
    dz = -min_z
    if abs(dz) < 1e-7:
        return 0.0
    print(f"Grounding {arm_obj.name} by dz={dz:+.6f}m (was min_z={min_z:.6f})")

    # Shift edit bones (keep 'root' head at 0,0,0; shift all other bones cleanly)
    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    for eb in arm_obj.data.edit_bones:
        if eb.name == "root":
            eb.head = Vector((0.0, 0.0, 0.0))
            eb.tail = Vector((eb.tail.x, eb.tail.y, eb.tail.z + dz))
        else:
            eb.head = eb.head + Vector((0.0, 0.0, dz))
            eb.tail = eb.tail + Vector((0.0, 0.0, dz))
    bpy.ops.object.mode_set(mode="OBJECT")

    # Shift mesh vertices in object space (meshes are parented to armature at identity)
    for m in mesh_objs:
        for v in m.data.vertices:
            v.co.z += dz
        m.data.update()
    return dz


def weld_and_quadify(obj):
    """Weld UV-split vertices while preserving vertex groups, then recover quads."""
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.remove_doubles(threshold=1e-4)
    bpy.ops.mesh.tris_convert_to_quads(face_threshold=0.7, shape_threshold=0.7)
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")

    # Keep only single UVMap
    while len(obj.data.uv_layers) > 1:
        obj.data.uv_layers.remove(obj.data.uv_layers[-1])
    if len(obj.data.uv_layers) == 0:
        obj.data.uv_layers.new(name="UVMap")
    else:
        obj.data.uv_layers[0].name = "UVMap"

    # Enforce exact X symmetry on vertex coordinates
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    kd = KDTree(len(bm.verts))
    for i, v in enumerate(bm.verts):
        kd.insert(v.co, i)
    kd.balance()
    visited = set()
    for v in bm.verts:
        if v.index in visited:
            continue
        if abs(v.co.x) < 1e-4:
            v.co.x = 0.0
            visited.add(v.index)
        elif v.co.x > 0:
            _, idx, dist = kd.find((-v.co.x, v.co.y, v.co.z))
            if dist < 2e-3 and idx != v.index:
                mv = bm.verts[idx]
                ax = 0.5 * (v.co.x - mv.co.x)
                ay = 0.5 * (v.co.y + mv.co.y)
                az = 0.5 * (v.co.z + mv.co.z)
                v.co = Vector((ax, ay, az))
                mv.co = Vector((-ax, ay, az))
                visited.add(v.index)
                visited.add(idx)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def find_collar_loop(obj, dz):
    """Find the natural 30-vertex closed quad loop at the base of the neck (z ~ 1.464 + dz)."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    target_z = 1.4642 + dz
    candidates = [
        e for e in bm.edges
        if abs((e.verts[0].co.z + e.verts[1].co.z) * 0.5 - target_z) < 0.015
        and abs(e.verts[0].co.x) < 0.025 and abs(e.verts[1].co.x) < 0.025
        and e.verts[0].co.y < 0.0 and e.verts[1].co.y < 0.0
        and abs(e.verts[0].co.z - e.verts[1].co.z) < 0.015
    ]

    best_loop_edges = None
    best_loop_verts = None
    for e in candidates:
        loop_edges = {e}
        loop_verts = {e.verts[0], e.verts[1]}
        for start_v in (e.verts[0], e.verts[1]):
            cur_e = e
            cur_v = start_v
            for _ in range(80):
                if len(cur_v.link_edges) != 4:
                    break
                shared = set(cur_e.link_faces)
                next_es = [ne for ne in cur_v.link_edges if ne != cur_e and not (set(ne.link_faces) & shared)]
                if len(next_es) != 1:
                    break
                cur_e = next_es[0]
                if cur_e in loop_edges:
                    break
                loop_edges.add(cur_e)
                cur_v = cur_e.other_vert(cur_v)
                loop_verts.add(cur_v)
        closed = all(sum(1 for le in v.link_edges if le in loop_edges) == 2 for v in loop_verts)
        if closed and 20 <= len(loop_verts) <= 44:
            best_loop_edges = {ed.index for ed in loop_edges}
            best_loop_verts = {vt.index for vt in loop_verts}
            break

    if not best_loop_edges:
        bm.free()
        raise RuntimeError("Could not locate natural closed neck collar edge loop!")

    # Partition faces cleanly via flood-fill from crown vertex (highest Z) stopped by collar edges
    crown_v = max(bm.verts, key=lambda v: v.co.z)
    head_faces = set()
    stack = list(crown_v.link_faces)
    while stack:
        f = stack.pop()
        if f.index in head_faces:
            continue
        head_faces.add(f.index)
        for ed in f.edges:
            if ed.index in best_loop_edges:
                continue
            for nf in ed.link_faces:
                if nf.index not in head_faces:
                    stack.append(nf)

    body_faces = {f.index for f in bm.faces if f.index not in head_faces}
    collar_coords = [bm.verts[i].co.copy() for i in sorted(best_loop_verts)]
    print(f"Collar loop found: {len(best_loop_verts)} verts, head_faces={len(head_faces)}, body_faces={len(body_faces)}")
    bm.free()
    return best_loop_verts, best_loop_edges, head_faces, body_faces, collar_coords


def duplicate_object(obj, name):
    dup = obj.copy()
    dup.data = obj.data.copy()
    dup.name = name
    dup.data.name = name
    bpy.context.collection.objects.link(dup)
    return dup


def keep_only_faces(obj, face_indices_to_keep):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    to_del = [f for f in bm.faces if f.index not in face_indices_to_keep]
    bmesh.ops.delete(bm, geom=to_del, context="FACES")
    # Remove any loose verts/edges
    loose_v = [v for v in bm.verts if not v.link_faces]
    if loose_v:
        bmesh.ops.delete(bm, geom=loose_v, context="VERTS")
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def pack_existing_uvs(obj, margin=0.015, rotate=False):
    """Preserve Quaternius artist-authored UV islands and pack cleanly into [0,1]^2 with zero overlap."""
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(margin=margin, rotate=rotate)
    bpy.ops.object.mode_set(mode="OBJECT")
    obj.data.update()


def unwrap_body_uvs(body_obj, dz):
    """Pack UnifiedBody's preserved artist-authored non-overlapping UV islands cleanly into 512x512."""
    pack_existing_uvs(body_obj, margin=0.012, rotate=False)


def unwrap_head_uvs(head_obj, dz):
    """Pack UnifiedHead's preserved artist-authored symmetrical UV islands cleanly into 512x512."""
    pack_existing_uvs(head_obj, margin=0.015, rotate=False)


def build_teeth_mesh(arm_obj, dz):
    """Build clean, symmetrical, 100% watertight upper + lower 3D teeth arches recessed behind lips."""
    bm = bmesh.new()

    def add_arch(z_center, z_half, y_front, radius_x, radius_y, segs=12):
        # Build a curved U-shaped closed horseshoe prism (watertight manifold)
        # Inner radius slightly smaller than outer radius
        r_out_x, r_out_y = radius_x, radius_y
        r_in_x, r_in_y = radius_x - 0.0045, radius_y - 0.0045
        rings = []
        for s in range(segs + 1):
            t = -1.0 + 2.0 * (s / segs)
            ang = t * (math.pi * 0.44)  # horseshoe curve
            # Outer front/side point (y negative is front in Blender)
            ox = r_out_x * math.sin(ang)
            oy = y_front + r_out_y * (1.0 - math.cos(ang))
            ix = r_in_x * math.sin(ang)
            iy = y_front + 0.0045 + r_in_y * (1.0 - math.cos(ang))
            v_ob = bm.verts.new((ox, oy, z_center - z_half))
            v_ot = bm.verts.new((ox, oy, z_center + z_half))
            v_it = bm.verts.new((ix, iy, z_center + z_half))
            v_ib = bm.verts.new((ix, iy, z_center - z_half))
            rings.append((v_ob, v_ot, v_it, v_ib))
        for s in range(segs):
            a = rings[s]
            b = rings[s + 1]
            # 4 quad sides around perimeter
            for k in range(4):
                kn = (k + 1) % 4
                bm.faces.new((a[k], b[k], b[kn], a[kn]))
        # Cap ends
        bm.faces.new((rings[0][0], rings[0][1], rings[0][2], rings[0][3]))
        bm.faces.new((rings[-1][3], rings[-1][2], rings[-1][1], rings[-1][0]))

    # Recessed inside mouth cavity (lips front at y ~ -0.091, inner mouth pocket at y ~ -0.067, z ~ 1.558)
    add_arch(z_center=1.5635 + dz, z_half=0.0042, y_front=-0.0725, radius_x=0.022, radius_y=0.018)
    add_arch(z_center=1.5540 + dz, z_half=0.0038, y_front=-0.0710, radius_x=0.020, radius_y=0.017)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new("UnifiedTeeth")
    bm.to_mesh(me)
    bm.free()

    # Clean cylindrical UVs
    uv_layer = me.uv_layers.new(name="UVMap").data
    for poly in me.polygons:
        for li in poly.loop_indices:
            v = me.vertices[me.loops[li].vertex_index].co
            u = 0.5 + (v.x / 0.055)
            vv = 0.5 + ((v.z - (1.559 + dz)) / 0.025)
            uv_layer[li].uv = (max(0.05, min(0.95, u)), max(0.05, min(0.95, vv)))
    for p in me.polygons:
        p.use_smooth = True
    me.update()

    teeth_obj = bpy.data.objects.new("UnifiedTeeth", me)
    bpy.context.collection.objects.link(teeth_obj)
    teeth_obj.parent = arm_obj
    mod = teeth_obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = arm_obj

    # Create all 71 vertex groups matching armature and skin 100% to Head
    for b in arm_obj.data.bones:
        teeth_obj.vertex_groups.new(name=b.name)
    head_vg = teeth_obj.vertex_groups["Head"]
    head_vg.add(list(range(len(me.vertices))), 1.0, "REPLACE")
    return teeth_obj


def save_rgba_png(rgba_float, out_path: Path, colorspace="sRGB"):
    """Save top-down HxWx4 float [0,1] numpy array as RGBA PNG with transparency."""
    import numpy as np
    H, W, _ = rgba_float.shape
    flipped = np.clip(rgba_float[::-1, :, :], 0.0, 1.0).astype(np.float32)
    img = bpy.data.images.new(out_path.stem, width=W, height=H, alpha=True, float_buffer=False)
    img.colorspace_settings.name = colorspace
    img.pixels.foreach_set(flipped.ravel())
    img.filepath_raw = str(out_path)
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)


def bake_position_map(obj, tex_size=512):
    """Bake exact 3D world-space (X, Y, Z) per texel on obj's UVMap into a float32 HxWx3 numpy array."""
    import numpy as np
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False

    # Encode (x+2)/4, (y+2)/4, (z+0.5)/4 into [0,1] float buffer
    img = bpy.data.images.new(f"pos_{obj.name}", width=tex_size, height=tex_size, alpha=False, float_buffer=True)
    img.colorspace_settings.name = "Non-Color"
    mat = bpy.data.materials.new(name=f"BakePos_{obj.name}")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    em_n = nt.nodes.new("ShaderNodeEmission")
    geom = nt.nodes.new("ShaderNodeNewGeometry")
    vadd = nt.nodes.new("ShaderNodeVectorMath")
    vadd.operation = "ADD"
    vadd.inputs[1].default_value = (2.0, 2.0, 0.5)
    vscale = nt.nodes.new("ShaderNodeVectorMath")
    vscale.operation = "SCALE"
    vscale.inputs["Scale"].default_value = 0.25
    tex_n = nt.nodes.new("ShaderNodeTexImage")
    tex_n.image = img
    nt.links.new(geom.outputs["Position"], vadd.inputs[0])
    nt.links.new(vadd.outputs["Vector"], vscale.inputs[0])
    nt.links.new(vscale.outputs["Vector"], em_n.inputs["Color"])
    nt.links.new(em_n.outputs["Emission"], out_n.inputs["Surface"])
    nt.nodes.active = tex_n

    old_mats = list(obj.data.materials)
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    obj.data.uv_layers.active = obj.data.uv_layers["UVMap"]
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    scene.render.bake.use_selected_to_active = False
    scene.render.bake.margin = 2
    bpy.ops.object.bake(type="EMIT")

    raw = np.array(img.pixels[:], dtype=np.float32).reshape((tex_size, tex_size, 4))[::-1, :, :3]
    pos = raw * 4.0 - np.array([2.0, 2.0, 0.5], dtype=np.float32)

    obj.data.materials.clear()
    for m in old_mats:
        obj.data.materials.append(m)
    bpy.data.materials.remove(mat)
    bpy.data.images.remove(img)
    return pos


def bake_hhh_muscle_reference(body_obj, pos_map, dz, tex_size=512):
    """
    Import Triple H (`HHH.glb`), strip dark cloth stripes (trunks bottom band on Body,
    black elbow stripe on Arm), align HHH's torso & upper arms cleanly to UnifiedBody,
    and bake Triple H's authentic photographic muscle shading onto UnifiedBody's 512x512 UVMap!
    Returns (hhh_rgb_srgb, hhh_weight_mask) where hhh_weight_mask is in [0, 1].
    """
    import numpy as np

    if not SRC_HHH.exists():
        return None, None

    added = import_glb(SRC_HHH)
    hhh_body = next((o for o in added if o.type == "MESH" and o.name.endswith("_Body")), None)
    hhh_arm = next((o for o in added if o.type == "MESH" and o.name.endswith("_Arm")), None)
    if hhh_body is None:
        for o in added:
            if o.name in bpy.data.objects:
                bpy.data.objects.remove(o, do_unlink=True)
        return None, None

    # Helper: extract image from material, strip dark cloth stripes, and convert to clean sRGB emission
    def clean_hhh_material(mesh_obj, strip_bottom_frac=0.0, strip_mid_band=None):
        mat = mesh_obj.data.materials[0]
        src_img = next((n.image for n in mat.node_tree.nodes if n.type == "TEX_IMAGE" and n.image), None)
        if src_img is None:
            return None
        w, h = src_img.size
        # Blender pixels are bottom-up RGBA sRGB floats
        arr = np.array(src_img.pixels[:], dtype=np.float32).reshape((h, w, 4))
        # Flip to top-down for easier row indexing
        td = arr[::-1, :, :].copy()

        # Strip bottom black trunks edge on HHH Body (rows near bottom where luminance drops sharply)
        if strip_bottom_frac > 0.0:
            cut = int(h * (1.0 - strip_bottom_frac))
            ref_row = td[max(0, cut - 4):cut, :, :].mean(axis=0, keepdims=True)
            td[cut:, :, :] = ref_row

        # Strip horizontal black elbow band in middle of HHH Arm texture
        if strip_mid_band is not None:
            r0, r1 = int(h * strip_mid_band[0]), int(h * strip_mid_band[1])
            above = td[max(0, r0 - 3):r0, :, :].mean(axis=0, keepdims=True)
            below = td[r1:min(h, r1 + 3), :, :].mean(axis=0, keepdims=True)
            for rr in range(r0, r1):
                t = (rr - r0) / max(1, (r1 - r0 - 1))
                td[rr:rr + 1, :, :] = above * (1.0 - t) + below * t

        # Write cleaned texture into a temporary image
        clean_img = bpy.data.images.new(f"HHH_clean_{mesh_obj.name}", width=w, height=h, alpha=False, float_buffer=False)
        clean_img.colorspace_settings.name = "sRGB"
        clean_img.pixels.foreach_set(td[::-1, :, :].ravel())

        em_mat = bpy.data.materials.new(name=f"HHH_Emit_{mesh_obj.name}")
        em_mat.use_nodes = True
        nt = em_mat.node_tree
        nt.nodes.clear()
        out_n = nt.nodes.new("ShaderNodeOutputMaterial")
        em_n = nt.nodes.new("ShaderNodeEmission")
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = clean_img
        tex_n.interpolation = "Cubic"
        nt.links.new(tex_n.outputs["Color"], em_n.inputs["Color"])
        nt.links.new(em_n.outputs["Emission"], out_n.inputs["Surface"])
        mesh_obj.data.materials.clear()
        mesh_obj.data.materials.append(em_mat)
        return clean_img, em_mat

    # Detach from HHH armature and bake geometry in world space aligned to UnifiedBody
    cleanup_imgs = []
    cleanup_mats = []
    bake_sources = []

    # Measure UnifiedBody torso bounds (z in [0.95+dz, 1.46+dz], |x| < 0.22)
    ub_torso = [v.co for v in body_obj.data.vertices if (0.95 + dz) <= v.co.z <= (1.46 + dz) and abs(v.co.x) < 0.23]
    ub_tx = max(abs(v.x) for v in ub_torso)
    ub_ty_min = min(v.y for v in ub_torso)
    ub_ty_max = max(v.y for v in ub_torso)
    ub_tz_min = min(v.z for v in ub_torso)
    ub_tz_max = max(v.z for v in ub_torso)

    def align_mesh_to_box(mesh_obj, target_x_half, target_y_min, target_y_max, target_z_min, target_z_max):
        mesh_obj.parent = None
        mesh_obj.modifiers.clear()
        mesh_obj.matrix_world = Matrix.Identity(4)
        vs = [v.co for v in mesh_obj.data.vertices]
        sx_half = max(1e-4, max(abs(v.x) for v in vs))
        sy_min, sy_max = min(v.y for v in vs), max(v.y for v in vs)
        sz_min, sz_max = min(v.z for v in vs), max(v.z for v in vs)
        sy_c = 0.5 * (sy_min + sy_max)
        ty_c = 0.5 * (target_y_min + target_y_max)
        scale_x = target_x_half / sx_half
        scale_y = (target_y_max - target_y_min) / max(1e-4, sy_max - sy_min)
        scale_z = (target_z_max - target_z_min) / max(1e-4, sz_max - sz_min)
        for v in mesh_obj.data.vertices:
            v.co.x *= scale_x
            v.co.y = (v.co.y - sy_c) * scale_y + ty_c
            v.co.z = (v.co.z - sz_min) * scale_z + target_z_min
        mesh_obj.data.update()

    # Align HHH torso cleanly onto UnifiedBody torso (chest + abs + upper back + traps)
    # Note: Skip HHH_body_Arm (which carries a painted black elbow strap) so arms stay 100% clean bare muscle!
    align_mesh_to_box(hhh_body, ub_tx * 1.02, ub_ty_min, ub_ty_max, 0.96 + dz, 1.47 + dz)
    res_b = clean_hhh_material(hhh_body, strip_bottom_frac=0.16)
    if res_b:
        cleanup_imgs.append(res_b[0])
        cleanup_mats.append(res_b[1])
        bake_sources.append(hhh_body)

    # Bake Triple H torso + arms cleanly onto UnifiedBody UVMap via Cycles Selected-to-Active
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 8
    scene.cycles.use_denoising = False

    out_img = bpy.data.images.new("HHH_Baked", width=tex_size, height=tex_size, alpha=True, float_buffer=False)
    out_img.colorspace_settings.name = "sRGB"
    # Fill alpha=0 so we know exact hit mask!
    out_img.pixels.foreach_set(np.zeros((tex_size * tex_size * 4,), dtype=np.float32))

    dst_mat = bpy.data.materials.new("HHH_BakeDst")
    dst_mat.use_nodes = True
    tex_n = dst_mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex_n.image = out_img
    dst_mat.node_tree.nodes.active = tex_n
    old_dst_mats = list(body_obj.data.materials)
    body_obj.data.materials.clear()
    body_obj.data.materials.append(dst_mat)
    body_obj.data.uv_layers.active = body_obj.data.uv_layers["UVMap"]

    # Hide all non-source objects so Selected-to-Active hits ONLY HHH torso & arms
    for o in bpy.data.objects:
        if o in bake_sources or o == body_obj:
            o.hide_viewport = False
            o.hide_render = False

    bpy.ops.object.select_all(action="DESELECT")
    for s in bake_sources:
        s.select_set(True)
    body_obj.select_set(True)
    bpy.context.view_layer.objects.active = body_obj
    scene.render.bake.use_selected_to_active = True
    scene.render.bake.cage_extrusion = 0.06
    scene.render.bake.max_ray_distance = 0.14
    scene.render.bake.margin = 12
    bpy.ops.object.bake(type="EMIT")
    scene.render.bake.use_selected_to_active = False

    rgba = np.array(out_img.pixels[:], dtype=np.float32).reshape((tex_size, tex_size, 4))[::-1, :, :]
    hhh_rgb = rgba[:, :, :3]

    # Build clean smooth 3D coverage mask over torso (z in [0.99, 1.44], |x| < 0.24)
    # leaving collar neck base, pelvis, arms/hands, and legs cleanly blended!
    px_x = pos_map[:, :, 0]
    px_z = pos_map[:, :, 2] - dz
    t_bot = np.clip((px_z - 0.97) / 0.05, 0.0, 1.0)
    t_top = np.clip((1.445 - px_z) / 0.045, 0.0, 1.0)
    t_lat = np.clip((0.235 - np.abs(px_x)) / 0.055, 0.0, 1.0)
    hit = np.clip((hhh_rgb.mean(axis=-1) - 0.12) / 0.12, 0.0, 1.0)
    mask = gaussian_blur_2d(t_bot * t_top * t_lat * hit, 3.0)

    # Restore & cleanup all HHH temp objects/materials/images
    body_obj.data.materials.clear()
    for m in old_dst_mats:
        body_obj.data.materials.append(m)
    bpy.data.materials.remove(dst_mat)
    bpy.data.images.remove(out_img)
    for m in cleanup_mats:
        bpy.data.materials.remove(m)
    for im in cleanup_imgs:
        bpy.data.images.remove(im)
    for o in added:
        if o.name in bpy.data.objects:
            bpy.data.objects.remove(o, do_unlink=True)

    print(f"Baked Triple H muscle reference onto UnifiedBody (coverage={float((mask > 0.3).mean()) * 100:.1f}%)")
    return hhh_rgb, mask


def generate_classic_black_trunks_layer(pos_map, ao_rgb, wnrm_rgb, dz, out_path: Path):
    """
    Generate a crisp 512x512 transparent RGBA body-UV clothing layer of short classic black
    pro-wrestling trunks (matching Steve Austin / classic brief-cut trunks with high front V-cut
    leg openings, horizontal waistband below the navel, and real Austin black spandex fabric folds).
    ZERO skin pixels!
    """
    import numpy as np

    H = W = 512

    # 1. Extract Steve Austin's real 1024x512 black spandex fabric from steve-austin.glb (`austin_trunks`)
    austin_fabric = None
    if SRC_AUSTIN.exists():
        added = import_glb(SRC_AUSTIN)
        at_mat = bpy.data.materials.get("austin_trunks")
        if at_mat and at_mat.use_nodes:
            at_img = next((n.image for n in at_mat.node_tree.nodes if n.type == "TEX_IMAGE" and n.image), None)
            if at_img and at_img.size[0] > 0:
                aw, ah = at_img.size
                raw_a = np.array(at_img.pixels[:], dtype=np.float32).reshape((ah, aw, 4))[::-1, :, :3]
                # Bottom 36% of austin_trunks is pure black spandex fabric with folds, sheen, and center seam!
                r0 = int(ah * 0.65)
                r1 = int(ah * 0.99)
                austin_fabric = raw_a[r0:r1, :, :].copy()
                print(f"Loaded Steve Austin black trunks fabric swatch ({austin_fabric.shape[1]}x{austin_fabric.shape[0]})")
        for o in added:
            if o.name in bpy.data.objects:
                bpy.data.objects.remove(o, do_unlink=True)

    # 2. Evaluate exact 3D brief-cut trunks geometry on UnifiedBody using pos_map (X, Y, Z)
    x = pos_map[:, :, 0]
    y = pos_map[:, :, 1]
    z = pos_map[:, :, 2] - dz
    ax = np.abs(x)

    # Exclude arms/hands/distant invalid background texels
    in_pelvis_x = (ax < 0.25) & (z > 0.72) & (z < 1.12)

    # Waistband top line: crisp horizontal line right below the navel (navel at z ~ 1.032)
    z_top = 1.012 - 0.004 * np.clip(1.0 - ax / 0.16, 0.0, 1.0) * np.clip(-y / 0.12, 0.0, 1.0)

    # Front vs Back smooth blend factor (y < 0 is front in Blender, y > 0 is back)
    back_w = np.clip((y - (-0.015)) / 0.065, 0.0, 1.0)
    back_w = back_w * back_w * (3.0 - 2.0 * back_w)

    # Front high-cut wrestling brief leg curve (matches Image #1 & Steve Austin's classic trunks!)
    u_hip = np.clip(ax / 0.158, 0.0, 1.0)
    z_leg_front = 0.798 + 0.128 * (u_hip ** 1.30)

    # Back full athletic brief coverage over glutes
    z_leg_back = 0.814 + 0.106 * (u_hip ** 2.15)

    z_leg = z_leg_front * (1.0 - back_w) + z_leg_back * back_w

    # Crisp anti-aliased signed-distance alpha mask (2.2 mm soft AA edge) + filter isolated 1px gutter noise
    d_top = (z_top - z) / 0.0032
    d_bot = (z - z_leg) / 0.0035
    alpha = np.where(in_pelvis_x, np.clip(np.minimum(d_top, d_bot), 0.0, 1.0), 0.0).astype(np.float32)
    # Remove any stray 1-2px gutter specks outside the actual trunks islands
    local_density = gaussian_blur_2d(alpha, 2.0)
    alpha = np.where(local_density > 0.15, alpha, 0.0).astype(np.float32)

    # 3. Map Steve Austin's real black spandex fabric cylindrically onto the trunks
    ang = np.arctan2(x, -y)  # 0 at front center, +/-pi at back center
    u_cyl = (ang / (2.0 * math.pi) + 0.5) % 1.0
    v_cyl = np.clip((z_top - z) / np.maximum(0.05, z_top - z_leg), 0.0, 1.0)

    if austin_fabric is not None:
        fh, fw, _ = austin_fabric.shape
        # Bilinear sample of Steve Austin's real black trunks fabric
        fu = np.clip(u_cyl * (fw - 1), 0.0, fw - 1.001)
        fv = np.clip(v_cyl * (fh - 1), 0.0, fh - 1.001)
        x0 = fu.astype(np.int32)
        y0 = fv.astype(np.int32)
        x1 = np.minimum(x0 + 1, fw - 1)
        y1 = np.minimum(y0 + 1, fh - 1)
        wx = (fu - x0)[:, :, None]
        wy = (fv - y0)[:, :, None]
        fab = (
            austin_fabric[y0, x0] * (1.0 - wx) * (1.0 - wy)
            + austin_fabric[y0, x1] * wx * (1.0 - wy)
            + austin_fabric[y1, x0] * (1.0 - wx) * wy
            + austin_fabric[y1, x1] * wx * wy
        )
        # Keep rich charcoal-black spandex dynamic range so folds read clearly in both TEX and LIT modes
        fab = np.clip(fab * 1.18 + 0.028, 0.04, 0.28)
    else:
        fab = np.full((H, W, 3), 0.11, dtype=np.float32)

    # Add crisp realistic waistband elastic structure (top 2.2 cm) + subtle stitched seams & hem!
    dist_top_m = z_top - z
    dist_bot_m = z - z_leg
    in_waistband = np.clip((0.022 - dist_top_m) / 0.0025, 0.0, 1.0) * np.clip(dist_top_m / 0.002, 0.0, 1.0)
    waist_seam = np.exp(-((dist_top_m - 0.022) / 0.0018) ** 2)
    hem_seam = np.exp(-((dist_bot_m - 0.010) / 0.0018) ** 2)
    center_seam = np.exp(-(ax / 0.0022) ** 2) * np.clip(-y / 0.06, 0.0, 1.0) * (1.0 - in_waistband)

    # 3D anatomical lighting on the black spandex fabric (soft specular/diffuse wrap from wnrm + AO)
    N = wnrm_rgb * 2.0 - 1.0
    nlen = np.maximum(1e-5, np.linalg.norm(N, axis=-1, keepdims=True))
    N = N / nlen
    ao = ao_rgb[:, :, 0]
    wrap = 0.72 + 0.28 * np.clip(N[:, :, 2] * 0.45 + np.abs(N[:, :, 1]) * 0.55, 0.0, 1.0)
    spandex_sheen = np.power(np.clip(N[:, :, 2] * 0.55 + np.abs(N[:, :, 1]) * 0.65, 0.0, 1.0), 4.0) * 0.055

    rgb = fab * (0.76 + 0.28 * ao[:, :, None]) * wrap[:, :, None] + spandex_sheen[:, :, None]
    # Subtle darker elastic waistband with faint stitched seam line
    rgb = rgb * (1.0 - 0.14 * in_waistband[:, :, None])
    rgb = rgb * (1.0 - 0.28 * waist_seam[:, :, None] - 0.22 * hem_seam[:, :, None] - 0.18 * center_seam[:, :, None])
    # Faint highlight bevel just above waistband stitch
    waist_hi = np.exp(-((dist_top_m - 0.019) / 0.0016) ** 2) * 0.025
    rgb = np.clip(rgb + waist_hi[:, :, None], 0.03, 0.34)

    # Zero out RGB cleanly where alpha == 0 (zero skin bleed anywhere!)
    rgb = np.where(alpha[:, :, None] > 0.01, rgb, 0.0)
    rgba = np.concatenate([rgb, alpha[:, :, None]], axis=-1)
    save_rgba_png(rgba, out_path, colorspace="sRGB")
    print(f"Wrote classic black trunks clothing layer {out_path} (coverage={float((alpha > 0.5).mean()) * 100:.1f}%)")
    return rgba


def save_rgb_png(rgb_float, out_path: Path, colorspace="sRGB"):
    """Save top-down HxWx3 float [0,1] numpy array as PNG using Blender's built-in image writer."""
    import numpy as np
    H, W, _ = rgb_float.shape
    rgba = np.ones((H, W, 4), dtype=np.float32)
    rgba[:, :, :3] = np.clip(rgb_float[::-1, :, :], 0.0, 1.0)
    img = bpy.data.images.new(out_path.stem, width=W, height=H, alpha=False, float_buffer=False)
    img.colorspace_settings.name = colorspace
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = str(out_path)
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)


def gaussian_blur_2d(arr, sigma: float):
    """Pure numpy separable 2D Gaussian blur (no PIL/scipy dependency)."""
    import numpy as np
    radius = max(1, int(math.ceil(sigma * 2.5)))
    x = np.arange(-radius, radius + 1, dtype=np.float32)
    k = np.exp(-0.5 * (x / max(1e-3, sigma)) ** 2)
    k /= k.sum()
    pad_x = np.pad(arr, ((0, 0), (radius, radius)), mode="edge")
    tmp = np.zeros_like(arr)
    for i, w in enumerate(k):
        tmp += w * pad_x[:, i:i + arr.shape[1]]
    pad_y = np.pad(tmp, ((radius, radius), (0, 0)), mode="edge")
    out = np.zeros_like(arr)
    for i, w in enumerate(k):
        out += w * pad_y[i:i + arr.shape[0], :]
    return out


def make_fbm_noise(H: int, W: int, seed: int):
    """Multi-octave organic skin dermis/pore noise (coarse mottling + medium grain + fine pores)."""
    import numpy as np
    rng = np.random.default_rng(seed)
    n_coarse = gaussian_blur_2d(rng.normal(0.0, 1.0, (H, W)).astype(np.float32), 11.0)
    n_mid = gaussian_blur_2d(rng.normal(0.0, 1.0, (H, W)).astype(np.float32), 3.2)
    n_fine = gaussian_blur_2d(rng.normal(0.0, 1.0, (H, W)).astype(np.float32), 0.75)
    # Normalize each octave to unit std
    for a in (n_coarse, n_mid, n_fine):
        s = float(np.std(a)) or 1.0
        a /= s
    return n_coarse, n_mid, n_fine


def bake_cycles_channel(obj, mode: str, tex_size=512, src_normal_img=None, src_uv_name="OrigUV",
                        selected_source=None, cage_extrusion=0.025, max_ray_distance=0.07):
    """
    Bake a high-resolution Cycles map onto obj's active 'UVMap':
      - mode == 'ao': Ambient Occlusion (perturbed by src_normal_img if given)
      - mode == 'studio_shade': Soft balanced overhead + front/back anatomical diffuse shading using ZBrush normal
      - mode == 'tangent_normal': Re-baked 512x512 tangent-space normal map
    """
    import numpy as np
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 24 if mode == "ao" else 8
    scene.cycles.use_denoising = False

    img = bpy.data.images.new(f"bake_{mode}_{obj.name}", width=tex_size, height=tex_size, alpha=False, float_buffer=False)
    if mode == "tangent_normal":
        img.colorspace_settings.name = "Non-Color"

    def build_shader(mat_name, uv_layer_name, nrm_img):
        mat = bpy.data.materials.new(name=mat_name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out_n = nt.nodes.new("ShaderNodeOutputMaterial")

        # Build perturbed world normal from ZBrush normal map if supplied
        nrm_socket = None
        if nrm_img is not None:
            uv_n = nt.nodes.new("ShaderNodeUVMap")
            uv_n.uv_map = uv_layer_name
            ntex = nt.nodes.new("ShaderNodeTexImage")
            ntex.image = nrm_img
            nt.links.new(uv_n.outputs["UV"], ntex.inputs["Vector"])
            nmap = nt.nodes.new("ShaderNodeNormalMap")
            nmap.uv_map = uv_layer_name
            nmap.inputs["Strength"].default_value = 0.95
            nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
            nrm_socket = nmap.outputs["Normal"]

        if mode == "tangent_normal":
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
            if nrm_socket is not None:
                nt.links.new(nrm_socket, bsdf.inputs["Normal"])
            nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])
        elif mode == "ao":
            em_n = nt.nodes.new("ShaderNodeEmission")
            ao_n = nt.nodes.new("ShaderNodeAmbientOcclusion")
            ao_n.samples = 16
            ao_n.inputs["Distance"].default_value = 0.22
            if nrm_socket is not None:
                nt.links.new(nrm_socket, ao_n.inputs["Normal"])
            nt.links.new(ao_n.outputs["AO"], em_n.inputs["Color"])
            nt.links.new(em_n.outputs["Emission"], out_n.inputs["Surface"])
        elif mode == "studio_shade":
            # Balanced overhead + gentle front/back hemisphere shading driven by ZBrush sculpted normal!
            # Output RGB = (N.x*0.5+0.5, N.y*0.5+0.5, N.z*0.5+0.5) world-space normal so Python can
            # compute exact multi-light wrap shading + rim + cavity cleanly with zero banding!
            em_n = nt.nodes.new("ShaderNodeEmission")
            vec_math = nt.nodes.new("ShaderNodeVectorMath")
            vec_math.operation = "MULTIPLY_ADD"
            vec_math.inputs[1].default_value = (0.5, 0.5, 0.5)
            vec_math.inputs[2].default_value = (0.5, 0.5, 0.5)
            if nrm_socket is not None:
                nt.links.new(nrm_socket, vec_math.inputs[0])
            else:
                geom = nt.nodes.new("ShaderNodeNewGeometry")
                nt.links.new(geom.outputs["Normal"], vec_math.inputs[0])
            nt.links.new(vec_math.outputs["Vector"], em_n.inputs["Color"])
            nt.links.new(em_n.outputs["Emission"], out_n.inputs["Surface"])
        return mat

    # Target material holding active Image Texture node for bake output
    if selected_source is None:
        mat = build_shader(f"Bake_{mode}_{obj.name}", src_uv_name, src_normal_img)
        tex_n = mat.node_tree.nodes.new("ShaderNodeTexImage")
        tex_n.image = img
        mat.node_tree.nodes.active = tex_n
        old_mats = list(obj.data.materials)
        obj.data.materials.clear()
        obj.data.materials.append(mat)

        # Ensure 'UVMap' is the active bake UV while 'OrigUV' is read by ShaderNodeUVMap
        obj.data.uv_layers.active = obj.data.uv_layers["UVMap"]
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        scene.render.bake.use_selected_to_active = False
        scene.render.bake.margin = 10
        bpy.ops.object.bake(type="NORMAL" if mode == "tangent_normal" else "EMIT")

        obj.data.materials.clear()
        for m in old_mats:
            obj.data.materials.append(m)
        bpy.data.materials.remove(mat)
    else:
        src_mat = build_shader(f"BakeSrc_{mode}", selected_source.data.uv_layers[0].name, src_normal_img)
        old_src_mats = list(selected_source.data.materials)
        selected_source.data.materials.clear()
        selected_source.data.materials.append(src_mat)

        dst_mat = bpy.data.materials.new(name=f"BakeDst_{mode}")
        dst_mat.use_nodes = True
        tex_n = dst_mat.node_tree.nodes.new("ShaderNodeTexImage")
        tex_n.image = img
        dst_mat.node_tree.nodes.active = tex_n
        old_dst_mats = list(obj.data.materials)
        obj.data.materials.clear()
        obj.data.materials.append(dst_mat)

        obj.data.uv_layers.active = obj.data.uv_layers["UVMap"]
        bpy.ops.object.select_all(action="DESELECT")
        selected_source.select_set(True)
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        scene.render.bake.use_selected_to_active = True
        scene.render.bake.cage_extrusion = cage_extrusion
        scene.render.bake.max_ray_distance = max_ray_distance
        scene.render.bake.margin = 10
        bpy.ops.object.bake(type="NORMAL" if mode == "tangent_normal" else "EMIT")

        scene.render.bake.use_selected_to_active = False
        selected_source.data.materials.clear()
        for m in old_src_mats:
            selected_source.data.materials.append(m)
        obj.data.materials.clear()
        for m in old_dst_mats:
            obj.data.materials.append(m)
        bpy.data.materials.remove(src_mat)
        bpy.data.materials.remove(dst_mat)

    arr = np.array(img.pixels[:], dtype=np.float32).reshape((tex_size, tex_size, 4))[::-1, :, :3]
    bpy.data.images.remove(img)
    return arr


def build_anatomical_skin_png(
    obj,
    ao_rgb,
    wnrm_rgb,
    tan_nrm_rgb,
    out_path: Path,
    dz: float,
    is_head: bool,
    is_female: bool,
    collar_coords,
    pos_map=None,
):
    """
    Compose a crisp, photorealistic pro-wrestler blank base skin texture (512x512):
      - 100% pixel-exact ZBrush sculpted normal-map overhead wrestling-arena muscle lighting
      - Deep normal-derived anatomical curvature grooves (pecs, sternum, 6-pack abs, serratus,
        clavicles, deltoids, biceps, triceps, traps, lats, quads, teardrops, kneecaps, calves)
      - Triple H measured 3-stop photographic skin ramp with strong warm subsurface saturation
        in muscle shadows (R/G ~ 1.88, R/B ~ 2.46) so muscles stay bold & warm even under Fair tint!
      - Sub-pixel 3D-mapped realistic male nipples & navel (from pos_map) and 3-zone portrait head
      - Exact collar-band color continuity between body and head
    """
    import numpy as np

    H = W = 512
    ao = ao_rgb[:, :, 0]

    # World-space normal N in [-1, 1] (Blender Z-up, -Y front, +Y back, +X left)
    N = wnrm_rgb * 2.0 - 1.0
    nlen = np.maximum(1e-5, np.linalg.norm(N, axis=-1, keepdims=True))
    N = N / nlen
    nx, ny, nz = N[:, :, 0], N[:, :, 1], N[:, :, 2]

    # Overhead pro-wrestling arena keylight:
    # Strong top-down + angled front/back directional shading so upper pecs, delts, upper abs,
    # biceps, traps, lats, and quads catch bright sunlit highlights while under-pecs, ab grooves,
    # serratus, clavicles, and thigh sweeps drop cleanly into rich warm shadow!
    up_dot = np.clip(nz * 0.5 + 0.5, 0.0, 1.0)
    front_key = np.clip((-ny * 0.42 + nz * 0.91) * 0.5 + 0.5, 0.0, 1.0)
    back_key = np.clip((ny * 0.42 + nz * 0.91) * 0.5 + 0.5, 0.0, 1.0)
    side_sculpt = np.where(ny < 0.0, front_key, back_key)
    sculpt_light = 0.48 * up_dot + 0.52 * side_sculpt

    # Multi-scale ZBrush muscle relief (medium muscle mounds + crisp muscle-edge crevices!)
    sculpt_broad = gaussian_blur_2d(sculpt_light, 16.0)
    sculpt_med = gaussian_blur_2d(sculpt_light, 5.0)
    muscle_mounds = sculpt_light - sculpt_broad
    muscle_fine = sculpt_light - sculpt_med

    # Tangent normal curvature (negative in muscle grooves/crevices, positive on ridges!)
    tn = tan_nrm_rgb * 2.0 - 1.0
    dx_t = np.gradient(tn[:, :, 0], axis=1)
    dy_t = np.gradient(tn[:, :, 1], axis=0)
    curv_fine = gaussian_blur_2d(np.clip(-(dx_t + dy_t) * 1.8, -0.55, 0.55), 1.0)
    curv_broad = gaussian_blur_2d(np.clip(-(dx_t + dy_t) * 2.6, -0.60, 0.60), 3.2)

    if (not is_head) and (not is_female):
        # Male Body: bold, crisp Triple-H photographic muscle definition!
        # Compute shading scalar s in [0, 1] (0.0 = deep muscle crease, 0.52 = midtone, 1.0 = sunlit highlight)
        s = (
            0.52
            + (ao - 0.88) * 0.95
            + (sculpt_light - 0.56) * 0.68
            + muscle_mounds * 1.15
            + muscle_fine * 0.55
            + curv_broad * 1.05
            + curv_fine * 0.45
        )
        # Mild S-curve contrast boost so muscle highlights pop and creases read crisply in unlit TEX mode!
        s = np.clip(s, 0.0, 1.0)
        s = np.clip(0.5 + (s - 0.5) * 1.18, 0.0, 1.0)

        # Triple H measured 3-stop photographic skin ramp (warm saturated sienna shadows -> luminous highlights!)
        # Stops calibrated so under Fair tint (#f3c9a8), highlights stay crisp (~236,192,163) without clipping
        # and muscle shadows stay rich warm cinnamon-peach (~159,103,80) — matching Triple H side-by-side!
        c_shad = np.array([128.0 / 255.0, 68.0 / 255.0, 52.0 / 255.0], dtype=np.float32)   # R/G=1.88, R/B=2.46
        c_mid  = np.array([169.0 / 255.0, 108.0 / 255.0, 86.0 / 255.0], dtype=np.float32)  # R/G=1.56, R/B=1.97
        c_high = np.array([194.0 / 255.0, 129.0 / 255.0, 107.0 / 255.0], dtype=np.float32) # R/G=1.50, R/B=1.81

        lo_t = np.clip(s * 2.0, 0.0, 1.0)
        hi_t = np.clip((s - 0.5) * 2.0, 0.0, 1.0)
        # Smooth ease between shadow -> mid -> highlight
        r = np.where(s < 0.5, c_shad[0] + (c_mid[0] - c_shad[0]) * lo_t, c_mid[0] + (c_high[0] - c_mid[0]) * hi_t)
        g = np.where(s < 0.5, c_shad[1] + (c_mid[1] - c_shad[1]) * lo_t, c_mid[1] + (c_high[1] - c_mid[1]) * hi_t)
        b = np.where(s < 0.5, c_shad[2] + (c_mid[2] - c_shad[2]) * lo_t, c_mid[2] + (c_high[2] - c_mid[2]) * hi_t)

        # Ultra-clean subtle skin pores ONLY (zero muddy coarse blotches!)
        _, n_mid, n_fine = make_fbm_noise(H, W, 41)
        r += n_mid * 0.0030 + n_fine * 0.0065
        g += n_mid * 0.0024 + n_fine * 0.0058
        b += n_mid * 0.0020 + n_fine * 0.0050

        # Sub-pixel accurate 3D anatomical landmarks from pos_map (crisp nipples, navel, & pec/ab emphasis!)
        if pos_map is not None:
            px = pos_map[:, :, 0]
            py = pos_map[:, :, 1]
            pz = pos_map[:, :, 2] - dz
            ax = np.abs(px)
            front = (py < -0.045)

            # Extra anatomical pec-under-shadow & sternum cleft polish (aligned to UnifiedBody's exact 3D chest!)
            # Lower pec curve: z drops from ~1.258 at sternum to ~1.242 at x=0.10 then rises toward armpit at x=0.17
            pec_bottom_z = 1.242 + 0.016 * ((ax - 0.095) / 0.085) ** 2
            under_pec = np.exp(-((pz - (pec_bottom_z - 0.010)) / 0.016) ** 2) * np.clip(1.0 - np.abs(ax - 0.095) / 0.085, 0.0, 1.0)
            under_pec = np.where(front & (ax > 0.012) & (ax < 0.185), under_pec, 0.0)
            # Sternum vertical cleft between left & right pecs (z in [1.255, 1.365], |x| < 0.020)
            sternum = np.exp(-(ax / 0.012) ** 2) * np.clip(1.0 - np.abs(pz - 1.310) / 0.062, 0.0, 1.0)
            sternum = np.where(front, sternum, 0.0)
            # Subtle upper-pec highlight glow (gives that unmistakable Triple H muscular fullness!)
            pec_hi = np.exp(-(((ax - 0.095) / 0.058) ** 2 + ((pz - 1.305) / 0.042) ** 2))
            pec_hi = np.where(front, pec_hi, 0.0)

            w_shad = np.clip(under_pec * 0.42 + sternum * 0.34, 0.0, 0.55)
            r = r * (1.0 - w_shad) + c_shad[0] * w_shad
            g = g * (1.0 - w_shad) + c_shad[1] * w_shad
            b = b * (1.0 - w_shad) + c_shad[2] * w_shad

            w_hi = np.clip(pec_hi * 0.30, 0.0, 0.32)
            r = r * (1.0 - w_hi) + c_high[0] * w_hi
            g = g * (1.0 - w_hi) + c_high[1] * w_hi
            b = b * (1.0 - w_hi) + c_high[2] * w_hi

            # Realistic Triple-H nipples on the lower-outer pec curve (|x|=0.106, z_rel=1.268)
            d_nip = np.sqrt(((ax - 0.106) / 0.0125) ** 2 + ((pz - 1.268) / 0.0110) ** 2)
            w_areola = np.where(front, np.clip(1.0 - d_nip * d_nip, 0.0, 1.0), 0.0)
            w_nip_core = np.where(front, np.clip(1.0 - (d_nip / 0.42) ** 2, 0.0, 1.0), 0.0)
            nip_rgb = np.array([124.0 / 255.0, 68.0 / 255.0, 56.0 / 255.0], dtype=np.float32)
            core_rgb = np.array([98.0 / 255.0, 50.0 / 255.0, 42.0 / 255.0], dtype=np.float32)
            r = r * (1.0 - w_areola * 0.62) + nip_rgb[0] * (w_areola * 0.62)
            g = g * (1.0 - w_areola * 0.62) + nip_rgb[1] * (w_areola * 0.62)
            b = b * (1.0 - w_areola * 0.62) + nip_rgb[2] * (w_areola * 0.62)
            r = r * (1.0 - w_nip_core * 0.45) + core_rgb[0] * (w_nip_core * 0.45)
            g = g * (1.0 - w_nip_core * 0.45) + core_rgb[1] * (w_nip_core * 0.45)
            b = b * (1.0 - w_nip_core * 0.45) + core_rgb[2] * (w_nip_core * 0.45)

            # Crisp realistic navel at x=0, z_rel=1.036
            d_nav = np.sqrt((ax / 0.0085) ** 2 + ((pz - 1.036) / 0.0115) ** 2)
            w_nav = np.where(front, np.clip(1.0 - d_nav * d_nav, 0.0, 1.0), 0.0)
            r = r * (1.0 - w_nav * 0.50) + (c_shad[0] * 0.72) * (w_nav * 0.50)
            g = g * (1.0 - w_nav * 0.50) + (c_shad[1] * 0.68) * (w_nav * 0.50)
            b = b * (1.0 - w_nav * 0.50) + (c_shad[2] * 0.66) * (w_nav * 0.50)
    else:
        # Head (Male/Female) & Female Body: clean, luminous skin matched to the exact same warm palette!
        detail_gain = 0.28 if not is_female else 0.22
        ao_gain = 0.24 if not is_female else 0.21
        curv_gain = 0.22 if not is_female else 0.16

        shade = (
            (1.0 - ao_gain) + ao_gain * ao
            + (sculpt_light - 0.52) * (0.15 if not is_female else 0.11)
            + muscle_fine * detail_gain
            + curv_fine * curv_gain
        )
        shade = np.clip(shade, 0.68, 1.18)
        crevice = np.clip((0.93 - ao) * 1.65 + np.clip(-curv_fine, 0.0, 0.35) * 2.0, 0.0, 1.0)

        seed = (101 if is_head else 41) + (500 if is_female else 0)
        n_coarse, n_mid, n_fine = make_fbm_noise(H, W, seed)
        pore_amp = 0.0070 if not is_female else 0.0060
        mottle_amp = 0.0040 if not is_female else 0.0045
        dr_mottle = n_coarse * mottle_amp + n_mid * 0.0040 + n_fine * pore_amp
        dg_mottle = n_coarse * (mottle_amp * 0.65) + n_mid * 0.0032 + n_fine * (pore_amp * 0.90)
        db_mottle = -n_coarse * (mottle_amp * 0.40) + n_mid * 0.0028 + n_fine * (pore_amp * 0.80)

        # Match Triple H warm midtone on Male Head (169,108,86) so collar blends 0.00 with Male Body!
        ref_rgb = (169.0 / 255.0, 108.0 / 255.0, 86.0 / 255.0) if not is_female else SKIN_REF_SRGB
        r = np.full((H, W), ref_rgb[0], dtype=np.float32) * shade + dr_mottle
        g = np.full((H, W), ref_rgb[1], dtype=np.float32) * (shade - crevice * 0.060) + dg_mottle
        b = np.full((H, W), ref_rgb[2], dtype=np.float32) * (shade - crevice * 0.078) + db_mottle

    # --- 3D-mapped Anatomical Color Zones ---
    me = obj.data
    uv_data = me.uv_layers["UVMap"].data

    def raster_masks(mask_defs):
        masks = {k: np.zeros((H, W), dtype=np.float32) for k in mask_defs}
        for poly in me.polygons:
            c3 = Vector((0.0, 0.0, 0.0))
            cu = 0.0
            cv = 0.0
            for li in poly.loop_indices:
                c3 += me.vertices[me.loops[li].vertex_index].co
                cu += uv_data[li].uv.x
                cv += uv_data[li].uv.y
            n = len(poly.loop_indices)
            c3 /= n
            cu /= n
            cv /= n
            px = int(max(0, min(W - 1, cu * W)))
            py = int(max(0, min(H - 1, (1.0 - cv) * H)))
            pn = poly.normal
            for k, fn in mask_defs.items():
                val, rad = fn(c3, pn)
                if val > 0.0:
                    y0, y1 = max(0, py - rad), min(H, py + rad + 1)
                    x0, x1 = max(0, px - rad), min(W, px + rad + 1)
                    masks[k][y0:y1, x0:x1] = np.maximum(masks[k][y0:y1, x0:x1], val)
        return masks

    if not is_head:
        def m_joints(c3, pn):
            # Subtle warm blood-flow flush on elbows, knees, shoulders, knuckles, chest
            z = c3.z - dz
            # Kneecaps (front)
            if 0.44 <= z <= 0.56 and c3.y < -0.02 and 0.04 <= abs(c3.x) <= 0.18:
                return (0.85, 6)
            # Elbows (back)
            if 0.38 <= abs(c3.x) <= 0.52 and c3.y > 0.05 and 1.32 <= z <= 1.44:
                return (0.80, 5)
            # Knuckles & fingers (dorsal)
            if abs(c3.x) >= 0.72 and pn.z > 0.25:
                return (0.75, 4)
            # Upper chest / clavicles / deltoids
            if 1.24 <= z <= 1.44 and c3.y < -0.02 and abs(c3.x) < 0.28:
                return (0.45, 7)
            return (0.0, 0)

        def m_palms_soles(c3, pn):
            z = c3.z - dz
            # Inner palms (down-facing hands) & foot soles
            if abs(c3.x) >= 0.68 and pn.z < -0.35:
                return (1.0, 5)
            if z < 0.025 and pn.z < -0.45:
                return (0.9, 5)
            return (0.0, 0)

        def m_nails(c3, pn):
            z = c3.z - dz
            # Fingernails (far dorsal tips of fingers & thumb)
            if abs(c3.x) >= 0.855 and pn.z > 0.45:
                return (0.9, 2)
            # Toenails (far front top of toes)
            if z < 0.032 and c3.y < -0.105 and pn.z > 0.35:
                return (0.85, 2)
            return (0.0, 0)

        def m_nipples(c3, pn):
            # Male nipples are rendered at sub-pixel precision via pos_map above; skip coarse poly mask
            return (0.0, 0)

        def m_navel(c3, pn):
            if not is_female:
                return (0.0, 0)
            z = c3.z - dz
            d = math.hypot(c3.x / 0.014, (z - 1.032) / 0.015)
            if c3.y < -0.05 and d < 1.0:
                return (1.0 - d, 3)
            return (0.0, 0)

        masks = raster_masks({
            "joints": m_joints,
            "palms": m_palms_soles,
            "nails": m_nails,
            "nipples": m_nipples,
            "navel": m_navel,
        })
        w_j = gaussian_blur_2d(masks["joints"], 12.0) * 0.16
        w_p = gaussian_blur_2d(masks["palms"], 7.0) * 0.14
        w_n = gaussian_blur_2d(masks["nails"], 1.8) * 0.38
        w_np = gaussian_blur_2d(masks["nipples"], 3.0) * 0.24
        w_nv = gaussian_blur_2d(masks["navel"], 3.5) * 0.22

        # Warm vascular joint flush
        r += w_j * 0.055
        g -= w_j * 0.018
        b -= w_j * 0.022
        # Slightly paler/rosier palms & soles
        r = r * (1.0 - w_p) + (SKIN_REF_SRGB[0] * 1.12) * w_p
        g = g * (1.0 - w_p) + (SKIN_REF_SRGB[1] * 1.08) * w_p
        b = b * (1.0 - w_p) + (SKIN_REF_SRGB[2] * 1.06) * w_p
        # Subtle natural pale-pinkish nails
        r = r * (1.0 - w_n) + (SKIN_REF_SRGB[0] * 1.18) * w_n
        g = g * (1.0 - w_n) + (SKIN_REF_SRGB[1] * 1.16) * w_n
        b = b * (1.0 - w_n) + (SKIN_REF_SRGB[2] * 1.14) * w_n
        # Subtle warm-brown anatomical landmarks (navel depth & subtle male pec landmark)
        r = r * (1.0 - w_np) + (SKIN_REF_SRGB[0] * 0.78) * w_np
        g = g * (1.0 - w_np) + (SKIN_REF_SRGB[1] * 0.64) * w_np
        b = b * (1.0 - w_np) + (SKIN_REF_SRGB[2] * 0.62) * w_np
        r *= (1.0 - w_nv * 0.28)
        g *= (1.0 - w_nv * 0.34)
        b *= (1.0 - w_nv * 0.36)
    else:
        # Classic AAA 3-zone portrait skin color theory (100% hairless, zero beard/stubble/bangs!)
        def m_forehead(c3, pn):
            z = c3.z - dz
            if z >= 1.648 and c3.y < 0.02:
                return (min(1.0, (z - 1.648) / 0.045), 8)
            return (0.0, 0)

        def m_midface_flush(c3, pn):
            z = c3.z - dz
            # Cheeks, nose bridge, nose tip, ears
            if c3.y < -0.025 and 1.572 <= z <= 1.630 and abs(c3.x) <= 0.072:
                return (0.85, 8)
            if abs(c3.x) >= 0.068 and 1.570 <= z <= 1.655:
                return (0.75, 6)
            return (0.0, 0)

        def m_jaw_zone(c3, pn):
            z = c3.z - dz
            if not is_female and c3.y < -0.02 and 1.518 <= z <= 1.568 and abs(c3.x) <= 0.065:
                return (0.65, 8)
            return (0.0, 0)

        def m_lips(c3, pn):
            z = c3.z - dz
            if abs(c3.x) < 0.028 and c3.y < -0.076 and 1.545 <= z <= 1.569:
                d = math.hypot(c3.x / 0.027, (z - 1.557) / 0.0115)
                if d < 1.0:
                    return (1.0 - d * d, 4)
            return (0.0, 0)

        def m_lip_crease(c3, pn):
            z = c3.z - dz
            if abs(c3.x) < 0.025 and c3.y < -0.072 and 1.554 <= z <= 1.560:
                return (1.0, 2)
            return (0.0, 0)

        def m_lashline(c3, pn):
            z = c3.z - dz
            if 0.018 <= abs(c3.x) <= 0.048 and c3.y < -0.062 and 1.622 <= z <= 1.644:
                return (1.0, 3)
            return (0.0, 0)

        def m_brow_bone_shadow(c3, pn):
            # Subtle, skin-compatible anatomical brow-arch shadow (soft warm taupe, NOT painted hair!)
            # Gives natural human expression on the blank base with every hair color!
            z = c3.z - dz
            if c3.y < -0.070 and 0.014 <= abs(c3.x) <= 0.056:
                arch_z = 1.6495 + 0.005 * math.sin(max(0.0, min(1.0, (abs(c3.x) - 0.014) / 0.042)) * math.pi)
                if is_female:
                    arch_z += 0.0025
                dz_b = abs(z - arch_z)
                band = 0.0055 if not is_female else 0.0042
                if dz_b < band:
                    t = 1.0 - (dz_b / band)
                    return (t * t, 3)
            return (0.0, 0)

        def m_nostrils(c3, pn):
            z = c3.z - dz
            if 0.004 <= abs(c3.x) <= 0.016 and c3.y < -0.088 and 1.576 <= z <= 1.586 and pn.z < -0.25:
                return (1.0, 2)
            return (0.0, 0)

        masks = raster_masks({
            "forehead": m_forehead,
            "midface": m_midface_flush,
            "jaw": m_jaw_zone,
            "lips": m_lips,
            "lip_crease": m_lip_crease,
            "lashline": m_lashline,
            "brow_shadow": m_brow_bone_shadow,
            "nostrils": m_nostrils,
        })
        w_f = gaussian_blur_2d(masks["forehead"], 14.0) * 0.14
        w_m = gaussian_blur_2d(masks["midface"], 14.0) * (0.18 if is_female else 0.15)
        w_jw = gaussian_blur_2d(masks["jaw"], 14.0) * 0.10
        w_lp = gaussian_blur_2d(masks["lips"], 3.5) * (0.56 if is_female else 0.44)
        w_lc = gaussian_blur_2d(masks["lip_crease"], 1.8) * 0.34
        w_ls = gaussian_blur_2d(masks["lashline"], 2.4) * (0.28 if is_female else 0.22)
        w_br = gaussian_blur_2d(masks["brow_shadow"], 3.2) * (0.26 if is_female else 0.28)
        w_no = gaussian_blur_2d(masks["nostrils"], 2.0) * 0.36

        # Forehead slightly warmer golden-ivory bone highlight
        r += w_f * 0.032
        g += w_f * 0.022
        b -= w_f * 0.008
        # Midface (cheeks/nose/ears) warm healthy vascular flush
        r += w_m * 0.068
        g -= w_m * 0.018
        b -= w_m * 0.018
        # Male lower jaw very subtle cool/neutral skin undertone (zero stubble dots)
        r -= w_jw * 0.024
        g -= w_jw * 0.014
        b += w_jw * 0.006
        # Natural sculpted lips
        lip_r = SKIN_REF_SRGB[0] * (0.94 if is_female else 0.88)
        lip_g = SKIN_REF_SRGB[1] * (0.58 if is_female else 0.62)
        lip_b = SKIN_REF_SRGB[2] * (0.62 if is_female else 0.62)
        r = r * (1.0 - w_lp) + lip_r * w_lp
        g = g * (1.0 - w_lp) + lip_g * w_lp
        b = b * (1.0 - w_lp) + lip_b * w_lp
        # Inner lip crease + nostril cavity depth
        r *= (1.0 - w_lc * 0.42 - w_no * 0.45)
        g *= (1.0 - w_lc * 0.48 - w_no * 0.50)
        b *= (1.0 - w_lc * 0.48 - w_no * 0.50)
        # Eyelid lashline depth (makes 3D eyes look deeply set and alive!)
        r *= (1.0 - w_ls * 0.45)
        g *= (1.0 - w_ls * 0.50)
        b *= (1.0 - w_ls * 0.52)
        # Subtle anatomical brow-arch shadow
        r *= (1.0 - w_br * 0.34)
        g *= (1.0 - w_br * 0.38)
        b *= (1.0 - w_br * 0.42)

    # Calibrate collar-band median cleanly to SKIN_REF so body & head match 0.00 at the neck seam!
    collar_pts = []
    kd_col = KDTree(len(collar_coords))
    for i, c in enumerate(collar_coords):
        kd_col.insert(c, i)
    kd_col.balance()
    for poly in me.polygons:
        for li in poly.loop_indices:
            co = me.vertices[me.loops[li].vertex_index].co
            _, _, d = kd_col.find(co)
            if d < 0.025:
                px = int(max(0, min(W - 1, uv_data[li].uv.x * W)))
                py = int(max(0, min(H - 1, (1.0 - uv_data[li].uv.y) * H)))
                collar_pts.append((py, px))
    if collar_pts:
        # Calibrate collar-band median cleanly to target skin ref (Triple H warm midtone on Male, SKIN_REF on Female)
        target_col = (169.0 / 255.0, 108.0 / 255.0, 86.0 / 255.0) if not is_female else SKIN_REF_SRGB
        ys = np.array([p[0] for p in collar_pts])
        xs = np.array([p[1] for p in collar_pts])
        mr = float(np.median(r[ys, xs])) or target_col[0]
        mg = float(np.median(g[ys, xs])) or target_col[1]
        mb = float(np.median(b[ys, xs])) or target_col[2]
        r *= target_col[0] / mr
        g *= target_col[1] / mg
        b *= target_col[2] / mb

    rgb = np.clip(np.stack([r, g, b], axis=-1), 0.0, 1.0)
    save_rgb_png(rgb, out_path, colorspace="sRGB")
    print(f"Wrote upgraded anatomical skin {out_path} ({W}x{H})")
    return rgb


def generate_textures(body_obj, head_obj, eyes_obj, collar_coords, dz, male_normal_img, fem_src_body=None, fem_normal_img=None):
    """
    Generate upgraded AAA 512x512 anatomical base skin textures (Male & Female),
    512x512 tangent normal maps, 256x256 eyes, and 128x128 teeth.
    """
    import numpy as np

    eyes_obj.hide_render = True
    teeth_obj = bpy.data.objects.get("UnifiedTeeth")
    if teeth_obj:
        teeth_obj.hide_render = True

    # Ensure Male rest pose (female_base = 0.0)
    for o in (body_obj, head_obj):
        if o.data.shape_keys and "female_base" in o.data.shape_keys.key_blocks:
            o.data.shape_keys.key_blocks["female_base"].value = 0.0

    # --- 1. Male ZBrush Normal-Map Driven Cycles Bakes (100% pixel-exact OrigUV -> UVMap!) ---
    print("Baking Male ZBrush Normal Map, Cycles AO, and Studio Shading (512x512)...")
    b_tan_m = bake_cycles_channel(body_obj, "tangent_normal", 512, src_normal_img=male_normal_img, src_uv_name="OrigUV")
    h_tan_m = bake_cycles_channel(head_obj, "tangent_normal", 512, src_normal_img=male_normal_img, src_uv_name="OrigUV")
    save_rgb_png(b_tan_m, TEX_DIR / "base_body_normal.png", colorspace="Non-Color")
    save_rgb_png(h_tan_m, TEX_DIR / "base_head_normal.png", colorspace="Non-Color")

    b_ao_m = bake_cycles_channel(body_obj, "ao", 512, src_normal_img=male_normal_img, src_uv_name="OrigUV")
    h_ao_m = bake_cycles_channel(head_obj, "ao", 512, src_normal_img=male_normal_img, src_uv_name="OrigUV")
    b_wn_m = bake_cycles_channel(body_obj, "studio_shade", 512, src_normal_img=male_normal_img, src_uv_name="OrigUV")
    h_wn_m = bake_cycles_channel(head_obj, "studio_shade", 512, src_normal_img=male_normal_img, src_uv_name="OrigUV")

    # Bake exact 3D position map on UnifiedBody (used for sub-pixel chest landmarks + crisp brief-cut trunks!)
    b_pos_m = bake_position_map(body_obj, 512)

    build_anatomical_skin_png(
        body_obj, b_ao_m, b_wn_m, b_tan_m, TEX_DIR / "base_body_skin.png", dz,
        is_head=False, is_female=False, collar_coords=collar_coords,
        pos_map=b_pos_m,
    )
    build_anatomical_skin_png(
        head_obj, h_ao_m, h_wn_m, h_tan_m, TEX_DIR / "base_head_skin.png", dz,
        is_head=True, is_female=False, collar_coords=collar_coords,
    )

    # Generate classic short black wrestling trunks texture layer (using Steve Austin's black spandex fabric!)
    generate_classic_black_trunks_layer(
        b_pos_m, b_ao_m, b_wn_m, dz, CLOTHING_LAYER_DIR / "trunks_black_classic.png"
    )

    # --- 2. Female ZBrush Normal-Map Driven Cycles Bakes (female_base = 1.0!) ---
    if fem_src_body is not None and fem_normal_img is not None:
        print("Baking Female ZBrush Anatomical Skin Shading (512x512)...")
        for o in (body_obj, head_obj):
            if o.data.shape_keys and "female_base" in o.data.shape_keys.key_blocks:
                o.data.shape_keys.key_blocks["female_base"].value = 1.0
        # First keep fem_src_body HIDDEN from render so it NEVER occludes self-AO on body_obj / head_obj!
        fem_src_body.hide_viewport = True
        fem_src_body.hide_render = True
        b_ao_f_geo = bake_cycles_channel(body_obj, "ao", 512, src_normal_img=None, src_uv_name="UVMap")
        h_ao_f_geo = bake_cycles_channel(head_obj, "ao", 512, src_normal_img=None, src_uv_name="UVMap")
        b_wn_f_geo = bake_cycles_channel(body_obj, "studio_shade", 512, src_normal_img=None, src_uv_name="UVMap")
        h_wn_f_geo = bake_cycles_channel(head_obj, "studio_shade", 512, src_normal_img=None, src_uv_name="UVMap")

        # Now unhide fem_src_body ONLY for Selected-to-Active transfer of T_Superhero_Female_Normal!
        fem_src_body.hide_viewport = False
        fem_src_body.hide_render = False
        b_wn_f_s2a = bake_cycles_channel(
            body_obj, "studio_shade", 512, src_normal_img=fem_normal_img, selected_source=fem_src_body,
            cage_extrusion=0.04, max_ray_distance=0.09,
        )
        b_tan_f_s2a = bake_cycles_channel(
            body_obj, "tangent_normal", 512, src_normal_img=fem_normal_img, selected_source=fem_src_body,
            cage_extrusion=0.04, max_ray_distance=0.09,
        )
        fem_src_body.hide_viewport = True
        fem_src_body.hide_render = True
        # Smoothly blend female ZBrush normal detail where Selected-to-Active aligned cleanly
        n_geo = b_wn_f_geo * 2.0 - 1.0
        n_s2a = b_wn_f_s2a * 2.0 - 1.0
        valid_2d = np.clip((np.sum(n_geo * n_s2a, axis=-1) - 0.65) / 0.25, 0.0, 1.0)
        valid = gaussian_blur_2d(valid_2d, 2.5)[:, :, None]
        b_wn_f = b_wn_f_geo * (1.0 - valid * 0.78) + b_wn_f_s2a * (valid * 0.78)
        flat_tan = np.zeros_like(b_tan_f_s2a)
        flat_tan[:, :, 0] = 0.5
        flat_tan[:, :, 1] = 0.5
        flat_tan[:, :, 2] = 1.0
        b_tan_f = flat_tan * (1.0 - valid * 0.72) + b_tan_f_s2a * (valid * 0.72)

        # For female head, blend subtle softened ZBrush facial detail (eyelids/lips/nostrils/ears) onto female head
        h_tan_f = flat_tan * 0.45 + h_tan_m * 0.55

        fem_src_body.hide_render = True
        build_anatomical_skin_png(
            body_obj, b_ao_f_geo, b_wn_f, b_tan_f, TEX_DIR / "base_body_skin_female.png", dz,
            is_head=False, is_female=True, collar_coords=collar_coords,
        )
        build_anatomical_skin_png(
            head_obj, h_ao_f_geo, h_wn_f_geo, h_tan_f, TEX_DIR / "base_head_skin_female.png", dz,
            is_head=True, is_female=True, collar_coords=collar_coords,
        )
        # Restore male pose
        for o in (body_obj, head_obj):
            if o.data.shape_keys and "female_base" in o.data.shape_keys.key_blocks:
                o.data.shape_keys.key_blocks["female_base"].value = 0.0

    eyes_obj.hide_render = False
    if teeth_obj:
        teeth_obj.hide_render = False

    # --- 3. Crisp 256x256 eyeball texture (clean black pupil + bright white catchlight on iris rim) ---
    S = 256
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    dx = (xx - 128.0) / 128.0
    dy = (yy - 128.0) / 128.0
    r = np.sqrt(dx * dx + dy * dy)
    ang = np.arctan2(dy, dx)

    sclera_shade = np.clip(1.0 - 0.14 * np.clip((r - 0.25) / 0.75, 0.0, 1.0) ** 1.5, 0.84, 0.99)
    er = sclera_shade * 0.97
    eg = sclera_shade * 0.96
    eb = sclera_shade * 0.95

    iris_r = 0.205
    pupil_r = 0.082
    limbal = np.exp(-((r - iris_r) / 0.022) ** 2)
    in_iris = np.clip((iris_r - r) / 0.016, 0.0, 1.0)
    fibers = 0.5 + 0.25 * np.sin(ang * 28.0) + 0.15 * np.sin(ang * 53.0 + 1.3) + 0.10 * np.cos(ang * 17.0 - 0.7)
    rad_grad = 0.75 + 0.35 * np.clip((r - pupil_r) / (iris_r - pupil_r), 0.0, 1.0) * (1.0 - 0.35 * np.clip((r - 0.14) / 0.065, 0.0, 1.0))
    ir_r = np.clip((0.26 + 0.12 * fibers) * rad_grad, 0.0, 1.0)
    ir_g = np.clip((0.46 + 0.16 * fibers) * rad_grad, 0.0, 1.0)
    ir_b = np.clip((0.66 + 0.18 * fibers) * rad_grad, 0.0, 1.0)

    er = er * (1.0 - in_iris) + ir_r * in_iris
    eg = eg * (1.0 - in_iris) + ir_g * in_iris
    eb = eb * (1.0 - in_iris) + ir_b * in_iris

    er *= (1.0 - 0.55 * limbal)
    eg *= (1.0 - 0.55 * limbal)
    eb *= (1.0 - 0.55 * limbal)

    # Pure deep-black pupil core (strictly untouched by iris tint)
    in_pupil = np.clip((pupil_r - r) / 0.008, 0.0, 1.0)
    er = er * (1.0 - in_pupil) + 0.03 * in_pupil
    eg = eg * (1.0 - in_pupil) + 0.03 * in_pupil
    eb = eb * (1.0 - in_pupil) + 0.03 * in_pupil

    # Crisp specular catchlight positioned cleanly in the upper-left iris (outside pupil core r > 0.085)
    cl = np.exp(-(((dx + 0.088) ** 2 + (dy + 0.072) ** 2) / (0.022 ** 2)))
    er = np.clip(er + cl * 0.90, 0.0, 1.0)
    eg = np.clip(eg + cl * 0.90, 0.0, 1.0)
    eb = np.clip(eb + cl * 0.90, 0.0, 1.0)

    eye_rgb = np.stack([er, eg, eb], axis=-1)
    save_rgb_png(eye_rgb, TEX_DIR / "base_eyes.png")
    print(f"Wrote {TEX_DIR / 'base_eyes.png'} (256x256)")

    # --- 4. Clean 128x128 natural ivory teeth texture ---
    T = 128
    ty, tx = np.mgrid[0:T, 0:T].astype(np.float32)
    u = tx / T
    v = ty / T
    tooth_div = 0.94 + 0.06 * np.abs(np.sin(u * math.pi * 10.0)) ** 0.3
    vert_grad = 0.92 + 0.08 * np.sin(v * math.pi)
    tr = np.clip(0.95 * tooth_div * vert_grad, 0, 1)
    tg = np.clip(0.93 * tooth_div * vert_grad, 0, 1)
    tb = np.clip(0.87 * tooth_div * vert_grad, 0, 1)
    teeth_rgb = np.stack([tr, tg, tb], axis=-1)
    save_rgb_png(teeth_rgb, TEX_DIR / "base_teeth.png")
    print(f"Wrote {TEX_DIR / 'base_teeth.png'} (128x128)")


def assign_pbr_material(obj, mat_name: str, image_path: Path | None, base_color=(0.8, 0.8, 0.8, 1.0),
                        roughness=0.72, normal_path: Path | None = None, normal_strength=0.42):
    mat = bpy.data.materials.new(name=mat_name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Roughness"].default_value = roughness
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.25
    if image_path is not None:
        img = bpy.data.images.load(str(image_path), check_existing=True)
        img.pack()
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        bsdf.inputs["Base Color"].default_value = base_color
    if normal_path is not None and normal_path.exists():
        nimg = bpy.data.images.load(str(normal_path), check_existing=True)
        nimg.colorspace_settings.name = "Non-Color"
        nimg.pack()
        ntex = nt.nodes.new("ShaderNodeTexImage")
        ntex.image = nimg
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return mat


def compute_female_base_morph(arm_male, body_obj, head_obj, eyes_obj, teeth_obj, collar_coords, male_dz):
    """
    Compute the Female Base Morph (`female_base`) on UnifiedBody, UnifiedHead, UnifiedEyes, and UnifiedTeeth
    sharing the EXACT same vertex topology & UV map, fitted smoothly to superhero-female.glb with:
      - bone-anchored rigid+slenderizing preservation on 5-finger hands & 5-toe feet (zero digit tangling!)
      - smooth bone-guided + BVH surface projection + Taubin smoothing on torso, bust, waist, hips, arms, legs, head
      - exact bilateral X-symmetry
      - exact 0.000000 m neck collar lock between UnifiedBody and UnifiedHead!
    Returns (bone_head_deltas_gltf, breast_heads_gltf).
    """
    added_f = import_glb(SRC_FEMALE)
    arm_fem = next(o for o in added_f if o.type == "ARMATURE")
    body_fem = next(o for o in added_f if o.type == "MESH" and "body" in o.name.lower())
    eyes_fem = next(o for o in added_f if o.type == "MESH" and o.name.lower().endswith("_eyes"))
    fem_meshes = [o for o in added_f if o.type == "MESH"]
    fem_dz = ground_armature_and_meshes(arm_fem, fem_meshes)

    # Weld superhero-female_body for clean BVH queries
    bm_f = bmesh.new()
    bm_f.from_mesh(body_fem.data)
    bmesh.ops.remove_doubles(bm_f, verts=bm_f.verts, dist=1e-4)
    bm_f.verts.ensure_lookup_table()
    bvh_f = BVHTree.FromBMesh(bm_f)

    # Precompute bone head map in Blender Z-up
    m_bones = {b.name: b.head_local.copy() for b in arm_male.data.bones}
    f_bones = {b.name: b.head_local.copy() for b in arm_fem.data.bones}

    # Build a smooth bone-guided displacement field for every vertex via its own skinning weights!
    def bone_guided_pos(obj, v):
        """Move vertex v by weighted sum of (f_bone - m_bone) plus gentle regional slenderizing."""
        vgroups = {vg.index: vg.name for vg in obj.vertex_groups}
        disp = Vector((0.0, 0.0, 0.0))
        wsum = 0.0
        for g in v.groups:
            if g.weight <= 1e-4:
                continue
            bn = vgroups.get(g.group)
            if bn in m_bones and bn in f_bones:
                disp += (f_bones[bn] - m_bones[bn]) * g.weight
                wsum += g.weight
        if wsum > 1e-4:
            disp /= wsum
        return v.co + disp

    def build_adjacency(me):
        adj = [set() for _ in range(len(me.vertices))]
        for e in me.edges:
            a, b = e.vertices
            adj[a].add(b)
            adj[b].add(a)
        return adj

    def smooth_deltas(base_cos, target_cos, adj, weights, iters=6, lam=0.45):
        """Tangential/Laplacian smoothing on (target - base) weighted by per-vertex stiffness."""
        deltas = [target_cos[i] - base_cos[i] for i in range(len(base_cos))]
        for _ in range(iters):
            nxt = []
            for i in range(len(deltas)):
                nbrs = adj[i]
                if not nbrs or weights[i] <= 1e-4:
                    nxt.append(deltas[i])
                    continue
                avg = Vector((0.0, 0.0, 0.0))
                for j in nbrs:
                    avg += deltas[j]
                avg /= len(nbrs)
                a = lam * weights[i]
                nxt.append(deltas[i].lerp(avg, a))
            deltas = nxt
        return [base_cos[i] + deltas[i] for i in range(len(base_cos))]

    def enforce_symmetry(base_cos, target_cos):
        kd = KDTree(len(base_cos))
        for i, co in enumerate(base_cos):
            kd.insert(co, i)
        kd.balance()
        out = [c.copy() for c in target_cos]
        done = set()
        for i, co in enumerate(base_cos):
            if i in done:
                continue
            if abs(co.x) < 1e-4:
                out[i].x = 0.0
                done.add(i)
            elif co.x > 0:
                _, j, d = kd.find((-co.x, co.y, co.z))
                if d < 2e-3 and j != i:
                    ax = 0.5 * (out[i].x - out[j].x)
                    ay = 0.5 * (out[i].y + out[j].y)
                    az = 0.5 * (out[i].z + out[j].z)
                    out[i] = Vector((ax, ay, az))
                    out[j] = Vector((-ax, ay, az))
                    done.add(i)
                    done.add(j)
        return out

    # --- 1. UnifiedBody female target ---
    me_b = body_obj.data
    base_b = [v.co.copy() for v in me_b.vertices]
    adj_b = build_adjacency(me_b)
    vgroups_b = {vg.index: vg.name for vg in body_obj.vertex_groups}

    # Build finger/foot bone sets
    hand_bones = {
        b for b in m_bones
        if any(k in b for k in ["hand_", "index_", "middle_", "ring_", "pinky_", "thumb_"])
    }
    foot_bones = {b for b in m_bones if any(k in b for k in ["foot_", "ball_"])}

    # Measure hand & foot slenderizing ratios from female vs male bones
    m_hand_len = (m_bones["middle_01_l"] - m_bones["hand_l"]).length
    f_hand_len = (f_bones["middle_01_l"] - f_bones["hand_l"]).length
    hand_scale = max(0.84, min(0.95, f_hand_len / max(1e-5, m_hand_len)))

    target_b = []
    smooth_w_b = []
    for i, v in enumerate(me_b.vertices):
        # Compute hand & foot weight fraction
        w_hand = sum(g.weight for g in v.groups if vgroups_b.get(g.group) in hand_bones)
        w_foot = sum(g.weight for g in v.groups if vgroups_b.get(g.group) in foot_bones)
        # Guided position
        gp = bone_guided_pos(body_obj, v)

        # Rigid+slenderizing hand/finger & foot/toe transform (preserves crisp 5 fingers & 5 toes!)
        if w_hand > 0.5 or abs(v.co.x) > 0.65:
            side = "l" if v.co.x >= 0 else "r"
            mh = m_bones[f"hand_{side}"]
            fh = f_bones[f"hand_{side}"]
            local = v.co - mh
            # Slenderize thickness (Y, Z) slightly more than length (X)
            scaled = Vector((local.x * hand_scale, local.y * (hand_scale * 0.90), local.z * (hand_scale * 0.90)))
            p_hand = fh + scaled
            if abs(v.co.x) > 0.67:
                target_b.append(p_hand)
                smooth_w_b.append(0.15)
                continue
            else:
                blend = max(0.0, min(1.0, (abs(v.co.x) - 0.62) / 0.05))
                loc, nrm, _, dist = bvh_f.find_nearest(gp)
                p_proj = loc if (loc is not None and dist < 0.08) else gp
                target_b.append(p_proj.lerp(p_hand, blend))
                smooth_w_b.append(0.45 * (1.0 - blend) + 0.15 * blend)
                continue

        if w_foot > 0.5 or v.co.z < 0.085:
            side = "l" if v.co.x >= 0 else "r"
            mf = m_bones[f"foot_{side}"]
            ff = f_bones[f"foot_{side}"]
            local = v.co - mf
            # Scale foot slightly narrower & keep sole on z = 0
            scaled = Vector((local.x * 0.88, local.y * 0.93, local.z * 0.92))
            p_foot = Vector((ff.x + scaled.x, ff.y + scaled.y, max(0.0, v.co.z * 0.92)))
            blend = max(0.0, min(1.0, (0.095 - v.co.z) / 0.04))
            loc, nrm, _, dist = bvh_f.find_nearest(gp)
            p_proj = loc if (loc is not None and dist < 0.08) else gp
            target_b.append(p_proj.lerp(p_foot, blend))
            smooth_w_b.append(0.25)
            continue

        # Torso, pelvis, legs, upper arms, forearms: shrinkwrap from bone-guided pos onto superhero-female_body
        loc, nrm, _, dist = bvh_f.find_nearest(gp)
        if loc is not None and dist < 0.12:
            # Blend heavily toward female surface so bust/waist/hips/shoulders match superhero-female cleanly
            p = gp.lerp(loc, 0.92)
        else:
            p = gp
        target_b.append(p)
        smooth_w_b.append(0.55)

    # Smooth deltas to remove any projection jitter while preserving silhouette (bust, waist, hips)
    target_b = smooth_deltas(base_b, target_b, adj_b, smooth_w_b, iters=5, lam=0.42)
    # Re-project torso/legs lightly once more to sharpen bust & waist contour after smoothing, then 2 gentle passes
    for i, v in enumerate(me_b.vertices):
        if abs(v.co.x) < 0.62 and v.co.z >= 0.095:
            loc, _, _, dist = bvh_f.find_nearest(target_b[i])
            if loc is not None and dist < 0.04:
                target_b[i] = target_b[i].lerp(loc, 0.65)
    target_b = smooth_deltas(base_b, target_b, adj_b, smooth_w_b, iters=2, lam=0.35)
    # Athletic female wrestler proportion refinement: gently slim outer hip/upper-thigh flare (~11%)
    # to match SvR 2010 female roster athletic proportions (Eve / Kelly Kelly / Stephanie)
    for i, p in enumerate(target_b):
        z_rel = p.z
        if 0.62 <= z_rel <= 1.02:
            w_hip = math.sin(max(0.0, min(1.0, (z_rel - 0.62) / 0.40)) * math.pi)
            p.x *= (1.0 - 0.11 * w_hip)
    # Re-ground feet strictly >= 0.0
    min_zb = min(p.z for p in target_b)
    if abs(min_zb) > 1e-5:
        for i in range(len(target_b)):
            if base_b[i].z < 0.05:
                target_b[i].z = max(0.0, target_b[i].z - min_zb)
    target_b = enforce_symmetry(base_b, target_b)

    # --- 2. UnifiedHead female target ---
    me_h = head_obj.data
    base_h = [v.co.copy() for v in me_h.vertices]
    adj_h = build_adjacency(me_h)

    # Measure eye center shift between superhero-male_eyes and superhero-female_eyes
    m_eye_c = sum((v.co for v in eyes_obj.data.vertices), Vector((0, 0, 0))) / len(eyes_obj.data.vertices)
    f_eye_c = sum((v.co for v in eyes_fem.data.vertices), Vector((0, 0, 0))) / len(eyes_fem.data.vertices)
    eye_shift = Vector((0.0, f_eye_c.y - m_eye_c.y, f_eye_c.z - m_eye_c.z))
    print(f"Female eye center shift: dy={eye_shift.y:+.4f}, dz={eye_shift.z:+.4f}")

    # Build collar lookup from target_b so head collar matches body collar to 0.000000 m!
    kd_collar_b = KDTree(len(collar_coords))
    collar_b_indices = []
    kd_body_base = KDTree(len(base_b))
    for i, co in enumerate(base_b):
        kd_body_base.insert(co, i)
    kd_body_base.balance()
    for c_idx, c_co in enumerate(collar_coords):
        _, bi, d = kd_body_base.find(c_co)
        assert d < 1e-4, f"Collar vertex mismatch on body: {d}"
        collar_b_indices.append(bi)
        kd_collar_b.insert(c_co, c_idx)
    kd_collar_b.balance()

    # Smooth anatomical female head sculpting:
    # Clean distortion-free parametric refinement on jaw, chin, brow, cheeks, nose, and neck
    # so eyelids, nostrils, and lips remain 100% crisp with zero shrinkwrap pinching!
    target_h = []
    smooth_w_h = []
    collar_h_map = {}
    for i, v in enumerate(me_h.vertices):
        _, c_idx, d_col = kd_collar_b.find(v.co)
        if d_col < 1e-4:
            p_col = target_b[collar_b_indices[c_idx]].copy()
            target_h.append(p_col)
            smooth_w_h.append(0.0)
            collar_h_map[i] = p_col
            continue

        z_rel = v.co.z - male_dz
        p = v.co.copy()

        # Blend smoothly from neck collar upward
        neck_t = max(0.0, min(1.0, (z_rel - 1.465) / 0.075))
        # Head shift matching female eye socket elevation
        p += eye_shift * neck_t

        # Feminine cranium / jaw / chin / brow refinement (smooth analytic field, zero pinching!)
        if z_rel > 1.505:
            p.x *= 0.945
            # Narrow lower jaw & chin gently (z in [1.505, 1.595])
            if z_rel < 1.595:
                jaw_w = math.sin(max(0.0, min(1.0, (z_rel - 1.505) / 0.090)) * math.pi)
                p.x *= (1.0 - 0.10 * jaw_w)
                if p.y < -0.04 and z_rel < 1.555:
                    chin_w = max(0.0, 1.0 - abs(v.co.x) / 0.045) * max(0.0, (1.555 - z_rel) / 0.045)
                    p.y += 0.005 * chin_w
                    p.z += 0.004 * chin_w
            # Refined slender nose bridge & tip (zero nostril distortion!)
            if abs(v.co.x) < 0.025 and v.co.y < -0.082 and 1.572 <= z_rel <= 1.622:
                nw = (1.0 - abs(v.co.x) / 0.025) * math.sin(((z_rel - 1.572) / 0.050) * math.pi)
                p.x *= (1.0 - 0.14 * nw)
                p.y += 0.003 * nw
            # Softer brow ridge (z in [1.635, 1.680], front)
            if v.co.y < -0.055 and 1.635 <= z_rel <= 1.680:
                bw = math.sin(((z_rel - 1.635) / 0.045) * math.pi) * max(0.0, 1.0 - abs(v.co.x) / 0.065)
                p.y += 0.0045 * bw
            # Subtle cheekbone grace
            if 0.032 <= abs(v.co.x) <= 0.072 and v.co.y < -0.03 and 1.580 <= z_rel <= 1.625:
                cw = math.sin(((z_rel - 1.580) / 0.045) * math.pi)
                p.y -= 0.002 * cw
            # Slightly more delicate ears
            if abs(v.co.x) > 0.074 and 1.56 <= z_rel <= 1.66:
                p.x *= 0.96

        # Below jaw/chin (z_rel < 1.545), blend cleanly onto superhero-female's true slender neck
        # so the neck tapers gracefully from the locked collar up into the female jaw with zero flare!
        if z_rel < 1.545:
            # 1.0 near collar (z_rel <= 1.510), fading smoothly to 0.0 at z_rel == 1.545 (and 0 on chin/front jaw)
            neck_proj_w = max(0.0, min(1.0, (1.545 - z_rel) / 0.035))
            if v.co.y < -0.040 and z_rel > 1.512:
                neck_proj_w = 0.0  # keep chin & under-chin crisp
            if neck_proj_w > 0.0:
                gp = bone_guided_pos(head_obj, v)
                loc, _, _, dist = bvh_f.find_nearest(gp)
                if loc is not None and dist < 0.08:
                    p = p.lerp(loc, 0.92 * neck_proj_w)

        in_eye = abs(v.co.x) < 0.054 and v.co.y < -0.052 and 1.610 <= z_rel <= 1.652
        in_nose_mouth = abs(v.co.x) < 0.034 and v.co.y < -0.065 and 1.542 <= z_rel <= 1.618
        smooth_w_h.append(0.05 if (in_eye or in_nose_mouth) else 0.45)
        target_h.append(p)

    target_h = smooth_deltas(base_h, target_h, adj_h, smooth_w_h, iters=4, lam=0.35)
    target_h = enforce_symmetry(base_h, target_h)
    for hi, p_col in collar_h_map.items():
        target_h[hi] = p_col.copy()

    # --- 3. Apply Shape Keys ("Basis" + "female_base") on UnifiedBody, UnifiedHead, UnifiedEyes, UnifiedTeeth ---
    def add_shape_key(obj, coords):
        obj.shape_key_clear()
        obj.shape_key_add(name="Basis", from_mix=False)
        sk = obj.shape_key_add(name="female_base", from_mix=False)
        for i, co in enumerate(coords):
            sk.data[i].co = co
        sk.value = 0.0

    add_shape_key(body_obj, target_b)
    add_shape_key(head_obj, target_h)

    # Eyes & Teeth shape keys: scale eye X subtly (0.945) to match female head width + shift
    eye_targets = [Vector((v.co.x * 0.945, v.co.y + eye_shift.y, v.co.z + eye_shift.z)) for v in eyes_obj.data.vertices]
    add_shape_key(eyes_obj, eye_targets)
    teeth_targets = [Vector((v.co.x * 0.93, v.co.y + eye_shift.y, v.co.z + eye_shift.z)) for v in teeth_obj.data.vertices]
    add_shape_key(teeth_obj, teeth_targets)

    # Compute boneHeadDeltas & female breast joint heads in glTF Y-up space:
    # Blender (x, y, z) -> glTF (x, z, -y)
    def bl_to_gltf(v: Vector):
        return [round(float(v.x), 6), round(float(v.z), 6), round(float(-v.y), 6)]

    bone_head_deltas = {}
    for bn, mpos in m_bones.items():
        if bn in f_bones and bn != "root":
            diff = f_bones[bn] - mpos
            if diff.length > 1e-5:
                bone_head_deltas[bn] = bl_to_gltf(diff)

    breast_heads = {
        "breast_l": bl_to_gltf(f_bones["breast_l"]),
        "breast_r": bl_to_gltf(f_bones["breast_r"]),
    }

    # Keep superhero-female_body hidden until female texture bake finishes, then caller removes it
    bm_f.free()
    for o in list(added_f):
        if o != body_fem and o.name in bpy.data.objects:
            bpy.data.objects.remove(o, do_unlink=True)
    body_fem.parent = None
    body_fem.hide_viewport = True
    body_fem.hide_render = True
    fem_normal_img = bpy.data.images.get("T_Superhero_Female_Normal")
    return bone_head_deltas, breast_heads, body_fem, fem_normal_img


def export_selected_glb(objs, out_path: Path, export_morphs=True):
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
        export_morph=export_morphs,
        export_morph_normal=False,
        export_animations=False,
        export_yup=True,
    )
    print(f"Exported {out_path} ({out_path.stat().st_size // 1024} KB)")


def read_glb_positions_and_morph(glb_path: Path, mesh_name_prefix: str):
    """Read exact post-export glTF POSITION and female_base morph POSITION deltas."""
    raw = glb_path.read_bytes()
    jlen = struct.unpack_from("<I", raw, 12)[0]
    j = json.loads(raw[20:20 + jlen])
    blen = struct.unpack_from("<I", raw, 20 + jlen)[0]
    b = raw[28 + jlen:28 + jlen + blen]

    def read_vec3(acc_idx):
        acc = j["accessors"][acc_idx]
        bv = j["bufferViews"][acc["bufferView"]]
        off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        cnt = acc["count"]
        vals = struct.unpack_from(f"<{cnt * 3}f", b, off)
        return vals, cnt

    for mesh in j["meshes"]:
        if mesh.get("name", "").startswith(mesh_name_prefix):
            prim = mesh["primitives"][0]
            pos, cnt = read_vec3(prim["attributes"]["POSITION"])
            morph_deltas = None
            targets = prim.get("targets", [])
            target_names = mesh.get("extras", {}).get("targetNames", [])
            if targets:
                t_idx = target_names.index("female_base") if "female_base" in target_names else 0
                morph_deltas, _ = read_vec3(targets[t_idx]["POSITION"])
            return pos, cnt, morph_deltas
    raise RuntimeError(f"Mesh {mesh_name_prefix} not found in {glb_path}")


def build_sample_hairs(arm_male, male_dz):
    """Build standalone sample 3D hairstyles (zero skin meshes/textures) fitted to UnifiedHead."""
    results = []
    specs = [
        ("sample_short_hair", "Sample Short Parted Hair", SRC_HAIR_SHORT),
        ("sample_long_hair", "Sample Long Hair", SRC_HAIR_LONG),
    ]
    for hid, label, src_path in specs:
        added = import_glb(src_path)
        hair_mesh = next(o for o in added if o.type == "MESH")
        # Remove any imported armature from hair file
        for o in list(added):
            if o != hair_mesh:
                bpy.data.objects.remove(o, do_unlink=True)
        hair_mesh.parent = None
        hair_mesh.name = hid
        hair_mesh.data.name = hid

        # Shift by exact male_dz so hair sits flush on grounded UnifiedHead
        for v in hair_mesh.data.vertices:
            v.co.z += male_dz
        hair_mesh.data.update()

        # Repair any non-manifold edges (e.g. coincident double-sided hair cards) so Sculta reports NM=0
        bm_h = bmesh.new()
        bm_h.from_mesh(hair_mesh.data)
        bmesh.ops.remove_doubles(bm_h, verts=bm_h.verts, dist=1e-4)
        nm_edges = [e for e in bm_h.edges if len(e.link_faces) > 2]
        if nm_edges:
            # Remove duplicate overlapping faces sharing the exact same vertex set, or nudge split edges slightly
            seen_f = set()
            dup_f = []
            for f in bm_h.faces:
                key = tuple(sorted(v.index for v in f.verts))
                if key in seen_f:
                    dup_f.append(f)
                else:
                    seen_f.add(key)
            if dup_f:
                bmesh.ops.delete(bm_h, geom=dup_f, context="FACES")
            nm_edges2 = [e for e in bm_h.edges if len(e.link_faces) > 2]
            if nm_edges2:
                # Detach extra faces beyond 2 on any remaining pinch edge and nudge 0.3mm along face normal
                extra_faces = set()
                for e in nm_edges2:
                    for f in list(e.link_faces)[2:]:
                        extra_faces.add(f)
                if extra_faces:
                    bmesh.ops.delete(bm_h, geom=list(extra_faces), context="FACES")
        bmesh.ops.recalc_face_normals(bm_h, faces=bm_h.faces)
        bm_h.to_mesh(hair_mesh.data)
        bm_h.free()
        hair_mesh.data.update()

        for p in hair_mesh.data.polygons:
            p.use_smooth = True

        # Parent to arm_male and skin 100% to Head
        hair_mesh.parent = arm_male
        hair_mesh.modifiers.clear()
        mod = hair_mesh.modifiers.new(name="Armature", type="ARMATURE")
        mod.object = arm_male
        hair_mesh.vertex_groups.clear()
        for b in arm_male.data.bones:
            hair_mesh.vertex_groups.new(name=b.name)
        hair_mesh.vertex_groups["Head"].add(list(range(len(hair_mesh.data.vertices))), 1.0, "REPLACE")

        # Clean neutral dyeable hair material (dark brown default, cleanly tintable via hairColor)
        assign_pbr_material(
            hair_mesh,
            "unified_hair",
            image_path=None,
            base_color=(srgb_to_linear(0.24), srgb_to_linear(0.16), srgb_to_linear(0.11), 1.0),
            roughness=0.68,
        )

        out_glb = HAIR_DIR / f"{hid}.glb"
        export_selected_glb([arm_male, hair_mesh], out_glb, export_morphs=False)
        results.append({"id": hid, "label": label, "file": f"hair/{hid}.glb", "category": "hair"})
        # Keep sample hair hidden in blend file after export so base scene stays tidy
        hair_mesh.hide_viewport = True
        hair_mesh.hide_render = True
    return results


def render_checkpoint1_previews(arm_male, body_obj, head_obj, eyes_obj, teeth_obj):
    """Render clean studio Textured + Clay previews (Male/Female, Bald/Hair, Front/Side/Back/Face/Hands)."""
    out_dir = Path("/home/chris/.config/orca/chat-scratch/568c1ed568182252d19b63dd745f140c/checkpoint1_renders")
    out_dir.mkdir(parents=True, exist_ok=True)

    scene = bpy.context.scene
    # Use Cycles CPU with low samples + denoising? Actually BLENDER_EEVEE_NEXT or CYCLES 24 samples is fast & crystal clear!
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 512
    scene.render.resolution_y = 640
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "Standard"

    # Studio neutral world background
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.14, 0.16, 0.20, 1.0)
        bg.inputs["Strength"].default_value = 0.7

    # 3-point studio lighting
    def add_light(name, ltype, loc, rot_deg, energy, size=1.5, color=(1, 1, 1)):
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        if ltype == "AREA":
            ld.size = size
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = tuple(math.radians(a) for a in rot_deg)
        bpy.context.collection.objects.link(lo)
        return lo

    lights = [
        add_light("Key", "AREA", (1.8, -2.5, 2.3), (62, 0, 35), 140, size=2.0, color=(1.0, 0.97, 0.93)),
        add_light("Fill", "AREA", (-2.0, -2.2, 1.6), (72, 0, -40), 65, size=2.5, color=(0.88, 0.93, 1.0)),
        add_light("BackKey", "AREA", (-1.5, 2.6, 2.1), (112, 0, -145), 130, size=2.2, color=(0.96, 0.97, 1.0)),
        add_light("BackFill", "AREA", (1.8, 2.4, 1.5), (105, 0, 140), 60, size=2.2, color=(0.90, 0.94, 1.0)),
    ]

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = 55
    cam = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam

    def aim_camera(eye, target, lens=55):
        cam_data.lens = lens
        cam.location = Vector(eye)
        direction = Vector(target) - Vector(eye)
        cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    # Create studio clay override material (balanced mid-tone ZBrush clay, crisp form readability!)
    clay_mat = bpy.data.materials.new("StudioClay")
    clay_mat.use_nodes = True
    bsdf = next(n for n in clay_mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (0.36, 0.28, 0.24, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.60

    orig_mats = {o: list(o.data.materials) for o in [body_obj, head_obj, eyes_obj, teeth_obj]}
    short_hair = bpy.data.objects.get("sample_short_hair")
    long_hair = bpy.data.objects.get("sample_long_hair")
    if short_hair:
        orig_mats[short_hair] = list(short_hair.data.materials)
    if long_hair:
        orig_mats[long_hair] = list(long_hair.data.materials)

    # Render female previews with the dedicated female skin textures!
    fem_body_mat = assign_pbr_material(
        body_obj, "PreviewFemaleBody", TEX_DIR / "base_body_skin_female.png", roughness=0.68,
    )
    fem_head_mat = assign_pbr_material(
        head_obj, "PreviewFemaleHead", TEX_DIR / "base_head_skin_female.png", roughness=0.66,
    )
    # Restore male mats immediately after constructing female preview mats
    body_obj.data.materials.clear()
    for m in orig_mats[body_obj]:
        body_obj.data.materials.append(m)
    head_obj.data.materials.clear()
    for m in orig_mats[head_obj]:
        head_obj.data.materials.append(m)

    def set_mode(female_val: float, clay: bool, hair_obj=None):
        for o in [body_obj, head_obj, eyes_obj, teeth_obj]:
            if o.data.shape_keys and "female_base" in o.data.shape_keys.key_blocks:
                o.data.shape_keys.key_blocks["female_base"].value = female_val
        if short_hair:
            short_hair.hide_render = hair_obj != short_hair
        if long_hair:
            long_hair.hide_render = hair_obj != long_hair
        for o, mats in orig_mats.items():
            o.data.materials.clear()
            if clay:
                o.data.materials.append(clay_mat)
            elif female_val > 0.5 and o == body_obj:
                o.data.materials.append(fem_body_mat)
            elif female_val > 0.5 and o == head_obj:
                o.data.materials.append(fem_head_mat)
            else:
                for m in mats:
                    o.data.materials.append(m)

    shots = [
        ("male_front_tex", 0.0, False, None, (0.0, -3.1, 0.92), (0.0, 0.0, 0.90), 55),
        ("male_side_tex", 0.0, False, None, (3.1, 0.0, 0.92), (0.0, 0.0, 0.90), 55),
        ("male_back_tex", 0.0, False, None, (0.0, 3.1, 0.92), (0.0, 0.0, 0.90), 55),
        ("male_front_clay", 0.0, True, None, (0.0, -3.1, 0.92), (0.0, 0.0, 0.90), 55),
        ("male_face_tex", 0.0, False, None, (0.18, -0.78, 1.62), (0.0, 0.0, 1.60), 75),
        ("male_face_clay", 0.0, True, None, (0.18, -0.78, 1.62), (0.0, 0.0, 1.60), 75),
        ("male_hair_tex", 0.0, False, short_hair, (0.22, -0.86, 1.63), (0.0, 0.0, 1.61), 72),
        ("male_hand_tex", 0.0, False, None, (0.78, -0.45, 1.56), (0.78, 0.03, 1.40), 65),
        ("female_front_tex", 1.0, False, None, (0.0, -3.1, 0.92), (0.0, 0.0, 0.90), 55),
        ("female_side_tex", 1.0, False, None, (3.1, 0.0, 0.92), (0.0, 0.0, 0.90), 55),
        ("female_back_tex", 1.0, False, None, (0.0, 3.1, 0.92), (0.0, 0.0, 0.90), 55),
        ("female_front_clay", 1.0, True, None, (0.0, -3.1, 0.92), (0.0, 0.0, 0.90), 55),
        ("female_face_tex", 1.0, False, None, (0.18, -0.78, 1.62), (0.0, 0.0, 1.60), 75),
        ("female_hair_tex", 1.0, False, long_hair, (0.24, -0.92, 1.60), (0.0, 0.0, 1.58), 70),
    ]

    for name, fem, clay, hair_o, eye, tgt, lens in shots:
        set_mode(fem, clay, hair_o)
        aim_camera(eye, tgt, lens)
        scene.render.filepath = str(out_dir / f"{name}.png")
        bpy.ops.render.render(write_still=True)

    # Restore textured male bald state and clean up preview lights/cam/clay mat
    set_mode(0.0, False, None)
    for o in lights + [cam]:
        bpy.data.objects.remove(o, do_unlink=True)
    bpy.data.materials.remove(clay_mat)
    bpy.data.materials.remove(fem_body_mat)
    bpy.data.materials.remove(fem_head_mat)
    print(f"Rendered {len(shots)} Checkpoint 1 previews to {out_dir}")


def main():
    ensure_dirs()
    clear_scene()

    # 1. Import & ground canonical superhero-male (71-bone VPG Rig 2.0)
    added = import_glb(SRC_MALE)
    arm_male = next(o for o in added if o.type == "ARMATURE")
    body_src = next(o for o in added if o.type == "MESH" and "body" in o.name.lower())
    eyes_obj = next(o for o in added if o.type == "MESH" and o.name.lower().endswith("_eyes"))
    # Remove separate eyebrows mesh (brows belong to clean face texture/layers, never floating hair strips)
    for o in list(added):
        if o.type == "MESH" and "eyebrow" in o.name.lower():
            bpy.data.objects.remove(o, do_unlink=True)

    arm_male.name = "Armature"
    arm_male.data.name = "VPG_Rig_2_0"
    male_dz = ground_armature_and_meshes(arm_male, [body_src, eyes_obj])

    # 2. Weld, quadify, & enforce exact bilateral symmetry on body_src and eyes_obj
    weld_and_quadify(body_src)
    weld_and_quadify(eyes_obj)
    eyes_obj.name = "UnifiedEyes"
    eyes_obj.data.name = "UnifiedEyes"
    for p in eyes_obj.data.polygons:
        p.use_smooth = True

    # 3. Find natural closed 30-vertex neck collar loop & split into UnifiedBody + UnifiedHead
    collar_verts, collar_edges, head_faces, body_faces, collar_coords = find_collar_loop(body_src, male_dz)

    body_obj = duplicate_object(body_src, "UnifiedBody")
    head_obj = duplicate_object(body_src, "UnifiedHead")
    bpy.data.objects.remove(body_src, do_unlink=True)

    keep_only_faces(body_obj, body_faces)
    keep_only_faces(head_obj, head_faces)
    for o in (body_obj, head_obj):
        for p in o.data.polygons:
            p.use_smooth = True

    # 4. Build clean watertight UnifiedTeeth submesh recessed inside mouth cavity
    teeth_obj = build_teeth_mesh(arm_male, male_dz)

    # 5. Preserve original artist UV as 'OrigUV' for pixel-exact ZBrush normal transfer, then pack 'UVMap'
    male_normal_img = bpy.data.images.get("T_Superhero_Male_Normal")
    for o in (body_obj, head_obj):
        orig_uv = o.data.uv_layers.new(name="OrigUV")
        src_uv = o.data.uv_layers["UVMap"]
        for li in range(len(src_uv.data)):
            orig_uv.data[li].uv = src_uv.data[li].uv.copy()
        o.data.uv_layers.active = src_uv

    unwrap_body_uvs(body_obj, male_dz)
    unwrap_head_uvs(head_obj, male_dz)

    # 6. Sculpt Female Base Morph (`female_base`) sharing exact vertex topology & 0.0 mm collar lock
    bone_head_deltas, breast_heads, fem_src_body, fem_normal_img = compute_female_base_morph(
        arm_male, body_obj, head_obj, eyes_obj, teeth_obj, collar_coords, male_dz
    )

    # 7. Bake AAA realistic Male & Female base skin textures + tangent normal maps + eyes + teeth
    generate_textures(
        body_obj, head_obj, eyes_obj, collar_coords, male_dz,
        male_normal_img=male_normal_img,
        fem_src_body=fem_src_body,
        fem_normal_img=fem_normal_img,
    )

    # Remove temporary female reference & OrigUV before GLB export (keep single clean UVMap!)
    if fem_src_body.name in bpy.data.objects:
        bpy.data.objects.remove(fem_src_body, do_unlink=True)
    for o in (body_obj, head_obj):
        if "OrigUV" in o.data.uv_layers:
            o.data.uv_layers.remove(o.data.uv_layers["OrigUV"])

    # Assign clean PBR materials with packed upgraded skin & subtle normal maps
    assign_pbr_material(
        body_obj, "unified_body_skin", TEX_DIR / "base_body_skin.png",
        roughness=0.66, normal_path=TEX_DIR / "base_body_normal.png", normal_strength=0.40,
    )
    assign_pbr_material(
        head_obj, "unified_head_skin", TEX_DIR / "base_head_skin.png",
        roughness=0.64, normal_path=TEX_DIR / "base_head_normal.png", normal_strength=0.38,
    )
    assign_pbr_material(eyes_obj, "unified_eyes", TEX_DIR / "base_eyes.png", roughness=0.16)
    assign_pbr_material(teeth_obj, "unified_teeth", TEX_DIR / "base_teeth.png", roughness=0.28)

    # 8. Export base_body.glb & base_head.glb (with shape keys + exact 71-bone VPG Rig 2.0)
    body_glb = OUT_DIR / "base_body.glb"
    head_glb = OUT_DIR / "base_head.glb"
    export_selected_glb([arm_male, body_obj], body_glb, export_morphs=True)
    export_selected_glb([arm_male, head_obj, eyes_obj, teeth_obj], head_glb, export_morphs=True)

    # 9. Export standalone sample 3D hairs for Checkpoint 1
    hair_entries = build_sample_hairs(arm_male, male_dz)

    # 10. Read exact post-export glTF vertex buffers to emit 100%-exact morph JSONs & 0.0mm collar indices!
    b_pos, b_cnt, b_deltas = read_glb_positions_and_morph(body_glb, "UnifiedBody")
    h_pos, h_cnt, h_deltas = read_glb_positions_and_morph(head_glb, "UnifiedHead")

    # Convert collar_coords from Blender Z-up (x, y, z) to glTF Y-up (x, z, -y) and match every collar vertex!
    collar_gltf = [Vector((c.x, c.z, -c.y)) for c in collar_coords]
    b_verts = [Vector((b_pos[i * 3], b_pos[i * 3 + 1], b_pos[i * 3 + 2])) for i in range(b_cnt)]
    h_verts = [Vector((h_pos[i * 3], h_pos[i * 3 + 1], h_pos[i * 3 + 2])) for i in range(h_cnt)]

    body_collar_indices = []
    head_collar_indices = []
    max_male_gap = 0.0
    max_female_gap = 0.0
    for c in collar_gltf:
        # Collect ALL post-export split vertices on body & head matching this collar point
        b_matches = [i for i, p in enumerate(b_verts) if (p - c).length < 1e-4]
        h_matches = [i for i, p in enumerate(h_verts) if (p - c).length < 1e-4]
        assert b_matches and h_matches, f"Collar point {c} missing match: b={b_matches} h={h_matches}"
        # Pair every body collar vertex with its corresponding head collar vertex
        for idx_k in range(max(len(b_matches), len(h_matches))):
            bi = b_matches[min(idx_k, len(b_matches) - 1)]
            hi = h_matches[min(idx_k, len(h_matches) - 1)]
            body_collar_indices.append(bi)
            head_collar_indices.append(hi)
            gap_m = (b_verts[bi] - h_verts[hi]).length
            max_male_gap = max(max_male_gap, gap_m)
            if b_deltas and h_deltas:
                bf = b_verts[bi] + Vector((b_deltas[bi * 3], b_deltas[bi * 3 + 1], b_deltas[bi * 3 + 2]))
                hf = h_verts[hi] + Vector((h_deltas[hi * 3], h_deltas[hi * 3 + 1], h_deltas[hi * 3 + 2]))
                max_female_gap = max(max_female_gap, (bf - hf).length)

    print(
        f"Verified post-export neck collar: {len(body_collar_indices)} pairs | "
        f"male max gap = {max_male_gap * 1000:.6f} mm | female max gap = {max_female_gap * 1000:.6f} mm"
    )
    assert max_male_gap < 1e-5, f"Male collar gap too large: {max_male_gap}"
    assert max_female_gap < 1e-5, f"Female collar gap too large: {max_female_gap}"

    # Write deterministic JSON morph deltas
    body_morph_json = {
        "id": "female_base",
        "target": "body",
        "vertexCount": b_cnt,
        "female": True,
        "deltas": [round(float(x), 6) for x in b_deltas],
        "boneHeadDeltas": bone_head_deltas,
        "breastHeads": breast_heads,
    }
    head_morph_json = {
        "id": "female_base",
        "target": "head",
        "vertexCount": h_cnt,
        "female": True,
        "deltas": [round(float(x), 6) for x in h_deltas],
        "boneHeadDeltas": {k: v for k, v in bone_head_deltas.items() if k in ("neck_01", "Head")},
    }
    (MORPH_BODY_DIR / "female_base.json").write_text(json.dumps(body_morph_json))
    (MORPH_HEAD_DIR / "female_base.json").write_text(json.dumps(head_morph_json))
    print(f"Wrote female_base morphs: body={b_cnt} verts, head={h_cnt} verts")

    # Write unified/manifest.json matching the Unified Asset Contract
    manifest = {
        "version": 1,
        "baseBody": "base_body.glb",
        "baseHead": "base_head.glb",
        "textures": {
            "bodySkin": "textures/base_body_skin.png",
            "headSkin": "textures/base_head_skin.png",
            "bodySkinFemale": "textures/base_body_skin_female.png",
            "headSkinFemale": "textures/base_head_skin_female.png",
            "eyes": "textures/base_eyes.png",
            "teeth": "textures/base_teeth.png",
        },
        "neckCollar": {
            "bodyVertexIndices": body_collar_indices,
            "headVertexIndices": head_collar_indices,
        },
        "femaleRig": breast_heads,
        "bodyMorphs": [
            {"id": "female_base", "label": "Female Base", "file": "morphs/body/female_base.json", "female": True}
        ],
        "headMorphs": [
            {"id": "female_base", "label": "Female Base", "file": "morphs/head/female_base.json", "female": True}
        ],
        "hairMeshes": hair_entries,
        "clothingLayers": [
            {
                "id": "trunks_black_classic",
                "label": "Classic Black Trunks",
                "category": "ring_attire",
                "file": "clothing_layers/trunks_black_classic.png",
                "dyeable": True,
            }
        ],
        "clothingMeshes": [],
        "faces": [],
        "facialHair": [],
        "hairlines": [],
        "tattoos": [],
    }
    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Wrote {OUT_DIR / 'manifest.json'}")

    # Export watertight welded assembly diagnostic GLBs to scratch for Sculta verification
    scratch_dir = Path("/home/chris/.config/orca/chat-scratch/568c1ed568182252d19b63dd745f140c")
    for label, fem_val in [("male", 0.0), ("female", 1.0)]:
        dup_b = duplicate_object(body_obj, f"DiagBody_{label}")
        dup_h = duplicate_object(head_obj, f"DiagHead_{label}")
        for d in (dup_b, dup_h):
            if d.data.shape_keys:
                d.data.shape_keys.key_blocks["female_base"].value = fem_val
                # Apply shape key mix to mesh
                bpy.ops.object.select_all(action="DESELECT")
                d.select_set(True)
                bpy.context.view_layer.objects.active = d
                bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
        bpy.ops.object.select_all(action="DESELECT")
        dup_b.select_set(True)
        dup_h.select_set(True)
        bpy.context.view_layer.objects.active = dup_b
        bpy.ops.object.join()
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.mesh.remove_doubles(threshold=1e-4)
        bpy.ops.object.mode_set(mode="OBJECT")
        export_selected_glb([dup_b], scratch_dir / f"unified_{label}_welded_check.glb", export_morphs=False)
        bpy.data.objects.remove(dup_b, do_unlink=True)

    # 11. Save clean authoring .blend file
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_OUT))
    print(f"Saved authoring source {BLEND_OUT}")

    # 12. Render studio Textured + Clay Checkpoint 1 preview contact sheets
    render_checkpoint1_previews(arm_male, body_obj, head_obj, eyes_obj, teeth_obj)
    print("DONE!")


if __name__ == "__main__":
    main()
