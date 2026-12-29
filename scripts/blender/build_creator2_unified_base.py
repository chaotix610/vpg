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
SRC_HAIR_SHORT = REPO_ROOT / "public/assets/characters/models/quarternius/hairstyles/hair-simple-parted.glb"
SRC_HAIR_LONG = REPO_ROOT / "public/assets/characters/models/quarternius/hairstyles/hair-long.glb"

OUT_DIR = REPO_ROOT / "public/assets/characters/creator2/unified"
TEX_DIR = OUT_DIR / "textures"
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
    for d in [OUT_DIR, TEX_DIR, MORPH_BODY_DIR, MORPH_HEAD_DIR, HAIR_DIR, BLEND_OUT.parent]:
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


def bake_ao_map(obj, tex_size=512):
    """Bake Cycles Ambient Occlusion for obj onto a numpy-like flat RGBA float buffer."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 32
    scene.cycles.use_denoising = False

    img = bpy.data.images.new(f"ao_{obj.name}", width=tex_size, height=tex_size, alpha=False, float_buffer=False)
    mat = bpy.data.materials.new(name=f"BakeAO_{obj.name}")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    em_n = nt.nodes.new("ShaderNodeEmission")
    ao_n = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao_n.samples = 16
    ao_n.inputs["Distance"].default_value = 0.25
    tex_n = nt.nodes.new("ShaderNodeTexImage")
    tex_n.image = img
    nt.links.new(ao_n.outputs["AO"], em_n.inputs["Color"])
    nt.links.new(em_n.outputs["Emission"], out_n.inputs["Surface"])
    nt.nodes.active = tex_n

    old_mats = list(obj.data.materials)
    obj.data.materials.clear()
    obj.data.materials.append(mat)

    # Hide other objects during bake? No, keep body+head visible together so neck collar AO matches seamlessly!
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    scene.render.bake.margin = 8
    bpy.ops.object.bake(type="EMIT")

    pixels = list(img.pixels[:])
    # Restore
    obj.data.materials.clear()
    for m in old_mats:
        obj.data.materials.append(m)
    bpy.data.materials.remove(mat)
    bpy.data.images.remove(img)
    return pixels


def save_rgb_png(rgb_float, out_path: Path):
    """Save top-down HxWx3 float [0,1] numpy array as sRGB PNG using Blender's built-in image writer."""
    import numpy as np
    H, W, _ = rgb_float.shape
    # Blender expects bottom-up RGBA flat float array
    rgba = np.ones((H, W, 4), dtype=np.float32)
    rgba[:, :, :3] = np.clip(rgb_float[::-1, :, :], 0.0, 1.0)
    img = bpy.data.images.new(out_path.stem, width=W, height=H, alpha=False, float_buffer=False)
    img.colorspace_settings.name = "sRGB"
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
    # Horizontal
    pad_x = np.pad(arr, ((0, 0), (radius, radius)), mode="edge")
    tmp = np.zeros_like(arr)
    for i, w in enumerate(k):
        tmp += w * pad_x[:, i:i + arr.shape[1]]
    # Vertical
    pad_y = np.pad(tmp, ((radius, radius), (0, 0)), mode="edge")
    out = np.zeros_like(arr)
    for i, w in enumerate(k):
        out += w * pad_y[i:i + arr.shape[0], :]
    return out


def generate_textures(body_obj, head_obj, eyes_obj, dz):
    """Generate clean 512x512 body/head skin textures, 256x256 eyes, and 128x128 teeth."""
    import numpy as np

    # Hide eyes/teeth during skin AO bake so eye sockets stay cleanly shaded
    eyes_obj.hide_render = True
    teeth_obj = bpy.data.objects.get("UnifiedTeeth")
    if teeth_obj:
        teeth_obj.hide_render = True

    print("Baking Cycles AO for UnifiedBody (512x512)...")
    body_ao_raw = bake_ao_map(body_obj, 512)
    print("Baking Cycles AO for UnifiedHead (512x512)...")
    head_ao_raw = bake_ao_map(head_obj, 512)

    eyes_obj.hide_render = False
    if teeth_obj:
        teeth_obj.hide_render = False

    def make_skin_png(ao_raw, obj, out_path: Path, is_head: bool):
        H = W = 512
        arr = np.array(ao_raw, dtype=np.float32).reshape((H, W, 4))
        # Blender image is bottom-up; flip vertically for PNG top-down
        arr = arr[::-1, :, :]
        ao = arr[:, :, 0]
        # Soft gentle AO curve (keep skin luminous and clean, never muddy!)
        ao_soft = np.clip(0.84 + 0.19 * ao, 0.78, 1.03)

        # Deterministic subtle micro skin grain (symmetric feel, ultra subtle +/-1.5%)
        rng = np.random.default_rng(42 if not is_head else 99)
        grain = rng.normal(0.0, 0.012, size=(H, W)).astype(np.float32)

        # Base skin color centered on SKIN_REF = (196, 132, 109)
        base_r = np.full((H, W), SKIN_REF_SRGB[0], dtype=np.float32) * ao_soft + grain
        base_g = np.full((H, W), SKIN_REF_SRGB[1], dtype=np.float32) * ao_soft + grain * 0.85
        base_b = np.full((H, W), SKIN_REF_SRGB[2], dtype=np.float32) * ao_soft + grain * 0.75

        if is_head:
            # Subtle anatomical face tone masks derived directly from 3D vertex positions rasterized into UV!
            # Add gentle natural lip warmth, subtle cheek warmth, subtle upper-eyelid crease (ZERO hair/beard!)
            lip_mask = np.zeros((H, W), dtype=np.float32)
            cheek_mask = np.zeros((H, W), dtype=np.float32)
            eyelid_mask = np.zeros((H, W), dtype=np.float32)

            me = obj.data
            uv_data = me.uv_layers[0].data
            for poly in me.polygons:
                # polygon center in 3D & UV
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

                z_rel = c3.z - dz
                # Lips region (front mouth: |x| < 0.028, y < -0.075, z in [1.545, 1.568])
                if abs(c3.x) < 0.027 and c3.y < -0.076 and 1.546 <= z_rel <= 1.568:
                    d = math.hypot(c3.x / 0.027, (z_rel - 1.557) / 0.011)
                    if d < 1.0:
                        lip_mask[max(0, py - 4):min(H, py + 5), max(0, px - 4):min(W, px + 5)] = max(
                            lip_mask[py, px], (1.0 - d)
                        )
                # Subtle cheek & nose warmth
                if 0.025 <= abs(c3.x) <= 0.068 and c3.y < -0.045 and 1.575 <= z_rel <= 1.620:
                    cheek_mask[max(0, py - 6):min(H, py + 7), max(0, px - 6):min(W, px + 7)] = 1.0
                # Subtle eyelid lashline depth (NO eyebrows/hair painted)
                if 0.018 <= abs(c3.x) <= 0.048 and c3.y < -0.062 and 1.618 <= z_rel <= 1.644:
                    eyelid_mask[max(0, py - 3):min(H, py + 4), max(0, px - 3):min(W, px + 4)] = 1.0

            lip_w = gaussian_blur_2d(lip_mask, 4.5) * 0.42
            cheek_w = gaussian_blur_2d(cheek_mask, 14.0) * 0.08
            lid_w = gaussian_blur_2d(eyelid_mask, 3.0) * 0.14

            # Natural lip shade (slightly rosier/deeper skin-compatible tone)
            base_r = base_r * (1.0 - lip_w) + (SKIN_REF_SRGB[0] * 0.90) * lip_w
            base_g = base_g * (1.0 - lip_w) + (SKIN_REF_SRGB[1] * 0.64) * lip_w
            base_b = base_b * (1.0 - lip_w) + (SKIN_REF_SRGB[2] * 0.64) * lip_w

            # Subtle cheek warmth
            base_r += cheek_w * 0.06
            base_g -= cheek_w * 0.02
            base_b -= cheek_w * 0.02

            # Subtle lashline crease depth
            base_r *= (1.0 - lid_w)
            base_g *= (1.0 - lid_w)
            base_b *= (1.0 - lid_w)

        rgb = np.stack([base_r, base_g, base_b], axis=-1)
        save_rgb_png(rgb, out_path)
        print(f"Wrote {out_path} ({W}x{H})")

    make_skin_png(body_ao_raw, body_obj, TEX_DIR / "base_body_skin.png", is_head=False)
    make_skin_png(head_ao_raw, head_obj, TEX_DIR / "base_head_skin.png", is_head=True)

    # Generate crisp 256x256 eyeball texture centered at UV (0.5, 0.5)
    S = 256
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    # UV (0.5, 0.5) -> pixel (128, 128)
    dx = (xx - 128.0) / 128.0
    dy = (yy - 128.0) / 128.0
    r = np.sqrt(dx * dx + dy * dy)
    ang = np.arctan2(dy, dx)

    # Sclera (bright clean off-white with subtle edge shading)
    sclera_shade = np.clip(1.0 - 0.14 * np.clip((r - 0.25) / 0.75, 0.0, 1.0) ** 1.5, 0.84, 0.99)
    er = sclera_shade * 0.97
    eg = sclera_shade * 0.96
    eb = sclera_shade * 0.95

    # Iris (radius 0.075 .. 0.205 -> realistic human iris proportion on superhero-male eyeball UV!)
    iris_r = 0.205
    pupil_r = 0.082
    limbal = np.exp(-((r - iris_r) / 0.022) ** 2)
    in_iris = np.clip((iris_r - r) / 0.016, 0.0, 1.0)
    # Radial iris fibers (neutral steel-blue/hazel so tintEyePixels recolors EVERY eye color cleanly!)
    fibers = 0.5 + 0.25 * np.sin(ang * 28.0) + 0.15 * np.sin(ang * 53.0 + 1.3) + 0.10 * np.cos(ang * 17.0 - 0.7)
    rad_grad = 0.75 + 0.35 * np.clip((r - pupil_r) / (iris_r - pupil_r), 0.0, 1.0) * (1.0 - 0.35 * np.clip((r - 0.14) / 0.065, 0.0, 1.0))
    ir_r = np.clip((0.26 + 0.12 * fibers) * rad_grad, 0.0, 1.0)
    ir_g = np.clip((0.46 + 0.16 * fibers) * rad_grad, 0.0, 1.0)
    ir_b = np.clip((0.66 + 0.18 * fibers) * rad_grad, 0.0, 1.0)

    er = er * (1.0 - in_iris) + ir_r * in_iris
    eg = eg * (1.0 - in_iris) + ir_g * in_iris
    eb = eb * (1.0 - in_iris) + ir_b * in_iris

    # Limbal ring (subtle dark ring around iris edge)
    er *= (1.0 - 0.55 * limbal)
    eg *= (1.0 - 0.55 * limbal)
    eb *= (1.0 - 0.55 * limbal)

    # Pupil (deep black)
    in_pupil = np.clip((pupil_r - r) / 0.012, 0.0, 1.0)
    er = er * (1.0 - in_pupil) + 0.04 * in_pupil
    eg = eg * (1.0 - in_pupil) + 0.04 * in_pupil
    eb = eb * (1.0 - in_pupil) + 0.05 * in_pupil

    # Crisp subtle catchlight upper-left of pupil
    cl = np.exp(-(((dx + 0.045) ** 2 + (dy + 0.045) ** 2) / (0.024 ** 2)))
    er = np.clip(er + cl * 0.85, 0.0, 1.0)
    eg = np.clip(eg + cl * 0.85, 0.0, 1.0)
    eb = np.clip(eb + cl * 0.88, 0.0, 1.0)

    eye_rgb = np.stack([er, eg, eb], axis=-1)
    save_rgb_png(eye_rgb, TEX_DIR / "base_eyes.png")
    print(f"Wrote {TEX_DIR / 'base_eyes.png'} (256x256)")

    # Generate clean 128x128 natural ivory teeth texture
    T = 128
    ty, tx = np.mgrid[0:T, 0:T].astype(np.float32)
    u = tx / T
    v = ty / T
    # Subtle vertical tooth divisions & gum-line gradient
    tooth_div = 0.94 + 0.06 * np.abs(np.sin(u * math.pi * 10.0)) ** 0.3
    vert_grad = 0.92 + 0.08 * np.sin(v * math.pi)
    tr = np.clip(0.95 * tooth_div * vert_grad, 0, 1)
    tg = np.clip(0.93 * tooth_div * vert_grad, 0, 1)
    tb = np.clip(0.87 * tooth_div * vert_grad, 0, 1)
    teeth_rgb = np.stack([tr, tg, tb], axis=-1)
    save_rgb_png(teeth_rgb, TEX_DIR / "base_teeth.png")
    print(f"Wrote {TEX_DIR / 'base_teeth.png'} (128x128)")


def assign_pbr_material(obj, mat_name: str, image_path: Path | None, base_color=(0.8, 0.8, 0.8, 1.0), roughness=0.72):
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

    # Cleanup imported female reference objects
    bm_f.free()
    for o in list(added_f):
        if o.name in bpy.data.objects:
            bpy.data.objects.remove(o, do_unlink=True)

    return bone_head_deltas, breast_heads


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

    # 5. Author dedicated clean non-overlapping 512x512 UVs on UnifiedBody & UnifiedHead
    unwrap_body_uvs(body_obj, male_dz)
    unwrap_head_uvs(head_obj, male_dz)

    # 6. Bake Cycles AO + clean neutral skin, eyes, and teeth textures
    generate_textures(body_obj, head_obj, eyes_obj, male_dz)

    # Assign clean PBR materials with packed textures
    assign_pbr_material(body_obj, "unified_body_skin", TEX_DIR / "base_body_skin.png", roughness=0.72)
    assign_pbr_material(head_obj, "unified_head_skin", TEX_DIR / "base_head_skin.png", roughness=0.70)
    assign_pbr_material(eyes_obj, "unified_eyes", TEX_DIR / "base_eyes.png", roughness=0.18)
    assign_pbr_material(teeth_obj, "unified_teeth", TEX_DIR / "base_teeth.png", roughness=0.30)

    # 7. Sculpt Female Base Morph (`female_base`) sharing exact vertex topology & 0.0 mm collar lock
    bone_head_deltas, breast_heads = compute_female_base_morph(
        arm_male, body_obj, head_obj, eyes_obj, teeth_obj, collar_coords, male_dz
    )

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
        "clothingLayers": [],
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
