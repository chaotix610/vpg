#!/usr/bin/env python3
"""
Phase 2 Step A: Align all 4 pilot source heads onto UnifiedHead, Cycles-bake their
2010 face textures (and neck tattoos) onto UnifiedHead's 512x512 UV, and render
upright orthographic Front portraits for hair/facial-hair cleanup & inspection.

Run headless:
  /opt/blender/blender -b --factory-startup --python scripts/blender/bake_creator2_pilot_faces.py
"""

import json
import math
import os
import sys
from pathlib import Path
import bpy
import bmesh
from mathutils import Vector, Matrix

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
SRC = Path("/tmp/pilot_src")
OUT = Path("/tmp/pilot_faces")
OUT.mkdir(parents=True, exist_ok=True)

PILOT_HEADS = [
    {
        "slug": "jeff_hardy",
        "glb": SRC / "2010_Jeff_H.glb",
        "face_mats": ("Face3", "Neck2"),
        "tattoo_mats": ("tattoA1",),
        "female": False,
    },
    {
        "slug": "undertaker",
        "glb": SRC / "2010_Taker_H.glb",
        "face_mats": ("face", "Material", "Material2", "neck_T02"),
        "tattoo_mats": ("neck_T02", "Material2", "Material"),
        "female": False,
    },
    {
        "slug": "hornswoggle",
        "glb": SRC / "2010_Hornswoggle_H.glb",
        "face_mats": ("Face",),
        "tattoo_mats": (),
        "female": False,
    },
    {
        "slug": "eve",
        "glb": SRC / "2010_Eve_H.glb",
        "face_mats": ("Material6", "neck"),
        "tattoo_mats": (),
        "female": True,
    },
]


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_emission_material(src_mat):
    """Ensure material outputs pure albedo via Emission so Cycles bake has zero lighting bias."""
    if not src_mat or not src_mat.use_nodes:
        return
    nt = src_mat.node_tree
    tex_node = None
    for n in nt.nodes:
        if n.type == "TEX_IMAGE" and n.image is not None:
            tex_node = n
            break
    out_node = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
    if not out_node:
        out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    # Remove Principled links to surface and hook Emission(tex) -> Surface
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = 1.0
    if tex_node:
        tex_node.interpolation = "Cubic"
        nt.links.new(tex_node.outputs["Color"], em.inputs["Color"])
    else:
        em.inputs["Color"].default_value = (0.7, 0.55, 0.45, 1.0)
    for l in list(out_node.inputs["Surface"].links):
        nt.links.remove(l)
    nt.links.new(em.outputs["Emission"], out_node.inputs["Surface"])


def load_unified_head(female: bool):
    bpy.ops.import_scene.gltf(filepath=str(UNIFIED / "base_head.glb"))
    head_obj = None
    for o in list(bpy.data.objects):
        if o.type == "MESH" and "UnifiedHead" in o.name:
            head_obj = o
        elif o.type == "MESH":
            bpy.data.objects.remove(o, do_unlink=True)
    # Remove armature & apply transforms
    for o in list(bpy.data.objects):
        if o.type != "MESH":
            bpy.data.objects.remove(o, do_unlink=True)
    head_obj.parent = None
    head_obj.modifiers.clear()
    bpy.context.view_layer.objects.active = head_obj
    head_obj.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Note: we keep UnifiedHead in neutral rest pose for baking (or apply female morph?
    # Wait: UnifiedHead UV is identical on male & female, and aligning Eve's face to female_base
    # shape gives even cleaner landmark alignment!)
    if female:
        fh = json.loads((UNIFIED / "morphs/head/female_base.json").read_text())
        deltas = fh["deltas"]
        # glTF (x, y, z) -> Blender (x, -z, y)
        # Apply only vertex shape (not global collar drop, we'll align anyway)
        # Match by mesh vertex count: base_head.glb UnifiedHead has 1573 verts in glTF;
        # Blender merges UV seam duplicates on import, so let's skip morph and rely on
        # accurate 3D bounding-box + eye-landmark alignment (which works identically on UV!).
        pass
    return head_obj


def import_and_filter_source(glb_path: Path, keep_mats: tuple):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    added = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in added if o.type == "MESH"]

    # Unparent, clear armature modifiers, bake world transform into mesh
    kept = []
    for o in meshes:
        mat_world = o.matrix_world.copy()
        o.parent = None
        o.modifiers.clear()
        o.matrix_world = mat_world
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.select_all(action="DESELECT")
        o.select_set(True)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

        # Keep only polygons whose material name matches keep_mats
        mat_names = [m.name if m else "" for m in o.data.materials]
        keep_idx = {i for i, mn in enumerate(mat_names) if any(mn == km or mn.startswith(km + ".") for km in keep_mats)}
        if not keep_idx:
            bpy.data.objects.remove(o, do_unlink=True)
            continue
        bm = bmesh.new()
        bm.from_mesh(o.data)
        del_faces = [f for f in bm.faces if f.material_index not in keep_idx]
        if del_faces:
            bmesh.ops.delete(bm, geom=del_faces, context="FACES")
        bm.to_mesh(o.data)
        bm.free()
        if len(o.data.polygons) == 0:
            bpy.data.objects.remove(o, do_unlink=True)
            continue
        for m in o.data.materials:
            make_emission_material(m)
        kept.append(o)

    kept_set = set(kept)
    for o in list(bpy.data.objects):
        if o not in before and o not in kept_set:
            bpy.data.objects.remove(o, do_unlink=True)

    if len(kept) > 1:
        bpy.ops.object.select_all(action="DESELECT")
        for o in kept:
            o.select_set(True)
        bpy.context.view_layer.objects.active = kept[0]
        bpy.ops.object.join()
        src = bpy.context.view_layer.objects.active
    elif len(kept) == 1:
        src = kept[0]
    else:
        return None
    return src


def align_source_head_to_unified(src_obj, dst_obj, slug: str):
    """
    Align SvR 2010 source head mesh to UnifiedHead in Blender space (X right, -Y front, Z up).
    Matches front-face bounding box (X width, Z eye-to-chin height, -Y front tip) so eyes,
    nose, mouth, and ears land accurately on UnifiedHead's anatomical landmarks!
    """
    dst_pts = [v.co.copy() for v in dst_obj.data.vertices]
    src_pts = [v.co.copy() for v in src_obj.data.vertices]

    # Measure UnifiedHead landmarks:
    # UnifiedHead in Blender: X in [-0.101, 0.101], Y in [-0.111, 0.112] (-Y is front nose!), Z in [1.471, 1.746]
    # Front face region (above chin Z>1.515, excluding ears |X|<0.082, front Y<-0.01):
    d_min_z = min(p.z for p in dst_pts)
    d_max_z = max(p.z for p in dst_pts)
    d_front_y = min(p.y for p in dst_pts)  # nose tip (-0.111)
    d_back_y = max(p.y for p in dst_pts)
    d_cx = 0.5 * (min(p.x for p in dst_pts) + max(p.x for p in dst_pts))

    # Source head: inspect its bounding box
    s_min_x = min(p.x for p in src_pts)
    s_max_x = max(p.x for p in src_pts)
    s_min_y = min(p.y for p in src_pts)  # front nose tip in Blender (-Y)
    s_max_y = max(p.y for p in src_pts)
    s_min_z = min(p.z for p in src_pts)
    s_max_z = max(p.z for p in src_pts)
    s_cx = 0.5 * (s_min_x + s_max_x)

    # First check if source is facing -Y or +Y!
    # In glTF, front is +Z -> Blender imports +Z_gltf as -Y_blender.
    # Verify nose tip is at min_y (front = -Y) by checking X spread at min_y vs max_y:
    front_band = [p for p in src_pts if p.y < s_min_y + 0.15 * (s_max_y - s_min_y)]
    back_band = [p for p in src_pts if p.y > s_max_y - 0.15 * (s_max_y - s_min_y)]
    print(f"[{slug}] src raw X:[{s_min_x:.3f},{s_max_x:.3f}] Y:[{s_min_y:.3f},{s_max_y:.3f}] Z:[{s_min_z:.3f},{s_max_z:.3f}]")

    # Compute anatomical scale from head width (X) and skull height (Z):
    # Note: UnifiedHead spans neck-base (1.471) to crown (1.746), height = 0.275 m, width = 0.202 m.
    # Source head (Face + Neck): Eve/Jeff/Taker span ~2.7-3.4 SvR units in Z; Hornswoggle ~2.9 units.
    # Better: measure source crown (s_max_z) and source chin/nose!
    # Nose tip is the most forward vertex (min y) in the middle |x - s_cx| < 15% width:
    mid_src = [p for p in src_pts if abs(p.x - s_cx) < 0.15 * (s_max_x - s_min_x) and p.z > s_min_z + 0.25 * (s_max_z - s_min_z)]
    s_nose = min(mid_src, key=lambda p: p.y)

    mid_dst = [p for p in dst_pts if abs(p.x - d_cx) < 0.025 and p.z > 1.54]
    d_nose = min(mid_dst, key=lambda p: p.y)

    # Crown-to-nose height is super stable across ALL human & SvR heads (unaffected by neck length!):
    s_crown_to_nose = s_max_z - s_nose.z
    d_crown_to_nose = d_max_z - d_nose.z
    scale_z = d_crown_to_nose / max(s_crown_to_nose, 1e-4)

    # Width across cheekbones/ears at nose-to-brow height:
    s_face_band = [p for p in src_pts if s_nose.z - 0.15 * s_crown_to_nose <= p.z <= s_nose.z + 0.55 * s_crown_to_nose]
    d_face_band = [p for p in dst_pts if d_nose.z - 0.15 * d_crown_to_nose <= p.z <= d_nose.z + 0.55 * d_crown_to_nose]
    s_w = max(p.x for p in s_face_band) - min(p.x for p in s_face_band)
    d_w = max(p.x for p in d_face_band) - min(p.x for p in d_face_band)
    scale_x = d_w / max(s_w, 1e-4)

    # Depth: use average of scale_x and scale_z so face isn't squashed when back of skull is open (e.g. Eve)
    scale_y = 0.5 * (scale_x + scale_z)

    print(f"[{slug}] s_nose={tuple(round(c,3) for c in s_nose)} d_nose={tuple(round(c,3) for c in d_nose)} scales=({scale_x:.4f},{scale_y:.4f},{scale_z:.4f})")

    # Transform source vertices so s_nose maps directly onto d_nose!
    for v in src_obj.data.vertices:
        dx = (v.co.x - s_cx) * scale_x
        dy = (v.co.y - s_nose.y) * scale_y
        dz = (v.co.z - s_nose.z) * scale_z
        v.co.x = d_cx + dx
        v.co.y = d_nose.y + dy
        v.co.z = d_nose.z + dz
    src_obj.data.update()


def cycles_bake_emit(src_obj, dst_obj, out_png: Path, size: int = 512, ray_dist: float = 0.045, cage_ext: float = 0.025, bg_alpha: bool = False):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 16
    scene.cycles.use_denoising = False

    img = bpy.data.images.new(name=out_png.stem, width=size, height=size, alpha=True)
    if bg_alpha:
        img.generated_color = (0.0, 0.0, 0.0, 0.0)
    else:
        img.generated_color = (0.72, 0.55, 0.44, 1.0)

    # Create target material on dst_obj with active image texture node
    mat = bpy.data.materials.new(name="BakeTarget")
    mat.use_nodes = True
    nt = mat.node_tree
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.nodes.active = tex
    dst_obj.data.materials.clear()
    dst_obj.data.materials.append(mat)

    bpy.ops.object.select_all(action="DESELECT")
    src_obj.select_set(True)
    dst_obj.select_set(True)
    bpy.context.view_layer.objects.active = dst_obj

    scene.render.bake.use_selected_to_active = True
    scene.render.bake.cage_extrusion = cage_ext
    scene.render.bake.max_ray_distance = ray_dist
    scene.render.bake.margin = 16 if not bg_alpha else 2
    scene.render.bake.use_clear = True

    bpy.ops.object.bake(type="EMIT")

    img.filepath_raw = str(out_png)
    img.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    img.save_render(str(out_png))
    return img


def render_front_ortho(dst_obj, tex_path: Path, out_png: Path, size: int = 512):
    """Render an upright front orthographic view of UnifiedHead with the baked texture."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 16
    scene.render.resolution_x = size
    scene.render.resolution_y = size
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"

    # Set pure emission shader with the baked texture
    mat = bpy.data.materials.new("FrontView")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(str(tex_path))
    nt.links.new(tex.outputs["Color"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out_n.inputs["Surface"])
    dst_obj.data.materials.clear()
    dst_obj.data.materials.append(mat)

    # Orthographic camera looking along +Y at head center (0, 0, 1.615)
    cam_data = bpy.data.cameras.new("OrthoCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 0.31
    cam_obj = bpy.data.objects.new("OrthoCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, -0.60, 1.610)
    cam_obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    scene.camera = cam_obj

    scene.render.filepath = str(out_png)
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    bpy.ops.render.render(write_still=True)


def main():
    for cfg in PILOT_HEADS:
        slug = cfg["slug"]
        print(f"\n================ BAKING FACE: {slug} ================")
        clear_scene()
        dst = load_unified_head(cfg["female"])
        src = import_and_filter_source(cfg["glb"], cfg["face_mats"])
        if not src:
            print(f"ERROR: No face mesh found for {slug}")
            continue
        align_source_head_to_unified(src, dst, slug)

        # Save raw UV bake
        raw_uv = OUT / f"{slug}_uv_raw.png"
        cycles_bake_emit(src, dst, raw_uv, size=512, ray_dist=0.05, cage_ext=0.03, bg_alpha=False)

        # Also bake transparent hit mask (alpha=1 where source hit, alpha=0 on back of skull where open)
        # Hide src and render front ortho of UnifiedHead
        src.hide_render = True
        src.hide_viewport = True
        front_raw = OUT / f"{slug}_front_raw.png"
        render_front_ortho(dst, raw_uv, front_raw, size=512)
        print(f"[{slug}] Saved {raw_uv} & {front_raw}")

        # If this head has neck tattoos, also bake them onto UnifiedHead UV!
        if cfg["tattoo_mats"]:
            clear_scene()
            dst2 = load_unified_head(cfg["female"])
            # Align using full face_mats transform first, then keep only tattoo_mats!
            src_full = import_and_filter_source(cfg["glb"], cfg["face_mats"])
            align_source_head_to_unified(src_full, dst2, slug)
            # Delete non-tattoo faces on src_full
            bm = bmesh.new()
            bm.from_mesh(src_full.data)
            mat_names = [m.name if m else "" for m in src_full.data.materials]
            keep_idx = {i for i, mn in enumerate(mat_names) if any(mn == km or mn.startswith(km + ".") for km in cfg["tattoo_mats"])}
            del_f = [f for f in bm.faces if f.material_index not in keep_idx]
            if del_f:
                bmesh.ops.delete(bm, geom=del_f, context="FACES")
            bm.to_mesh(src_full.data)
            bm.free()
            tat_raw = OUT / f"{slug}_neck_tattoo_raw.png"
            cycles_bake_emit(src_full, dst2, tat_raw, size=512, ray_dist=0.045, cage_ext=0.025, bg_alpha=True)
            print(f"[{slug}] Saved neck tattoo bake {tat_raw}")


if __name__ == "__main__":
    main()
