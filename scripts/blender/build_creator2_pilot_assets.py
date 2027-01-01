#!/usr/bin/env python3
"""
Phase 2 Step B: Extract & bake ALL modular assets for the 3 pilot wrestlers
(Jeff Hardy, Undertaker, Eve) + harvested 2009/2008 garments:
  - Standalone 3D Hair meshes (hair/*.glb) -> target: "head", unskinned, NM=0
  - Standalone 3D Clothing meshes (clothing_meshes/*.glb) -> ZERO skin faces/textures, NM=0
  - Raw Cycles-baked body clothing layers & arm/chest tattoos -> /tmp/pilot_layers/
    (post-processed by clean_creator2_pilot_textures.py into 512x512 RGBA PNGs with ZERO skin!)

Run headless:
  /opt/blender/blender -b --factory-startup --python scripts/blender/build_creator2_pilot_assets.py
"""

import json
import math
import os
import sys
from pathlib import Path
import bpy
import bmesh
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
SRC = Path("/tmp/pilot_src")
RAW_LAYERS = Path("/tmp/pilot_layers")
RAW_LAYERS.mkdir(parents=True, exist_ok=True)
(UNIFIED / "hair").mkdir(parents=True, exist_ok=True)
(UNIFIED / "clothing_meshes").mkdir(parents=True, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def load_unified_mesh(glb_name: str, keep_substr: str):
    bpy.ops.import_scene.gltf(filepath=str(UNIFIED / glb_name))
    target = None
    for o in list(bpy.data.objects):
        if o.type == "MESH" and keep_substr in o.name:
            target = o
        else:
            bpy.data.objects.remove(o, do_unlink=True)
    target.parent = None
    target.modifiers.clear()
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.select_all(action="DESELECT")
    target.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return target


def make_emission_material(mat):
    if not mat or not mat.use_nodes:
        return
    nt = mat.node_tree
    tex_node = next((n for n in nt.nodes if n.type == "TEX_IMAGE" and n.image is not None), None)
    out_node = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
    if not out_node:
        out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = 1.0
    if tex_node:
        tex_node.interpolation = "Cubic"
        nt.links.new(tex_node.outputs["Color"], em.inputs["Color"])
    else:
        em.inputs["Color"].default_value = (0.1, 0.1, 0.1, 1.0)
    for l in list(out_node.inputs["Surface"].links):
        nt.links.remove(l)
    nt.links.new(em.outputs["Emission"], out_node.inputs["Surface"])


def import_source_all(glb_path: Path):
    """Import GLB, unparent/apply transforms, join all real scene meshes into one object."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    vl_objs = set(bpy.context.view_layer.objects)
    added = [o for o in bpy.data.objects if o not in before]
    meshes = [
        o for o in added
        if o.type == "MESH" and o in vl_objs and "icosphere" not in o.name.lower() and len(o.data.polygons) > 0
    ]
    for o in meshes:
        mw = o.matrix_world.copy()
        o.parent = None
        o.modifiers.clear()
        o.matrix_world = mw
        bpy.ops.object.select_all(action="DESELECT")
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for o in list(bpy.data.objects):
        if o not in before and o not in meshes:
            bpy.data.objects.remove(o, do_unlink=True)
    if len(meshes) > 1:
        bpy.ops.object.select_all(action="DESELECT")
        for o in meshes:
            o.select_set(True)
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.object.join()
        return bpy.context.view_layer.objects.active
    return meshes[0]


def filter_materials(obj, keep_mats: tuple, exact: bool = True):
    """Keep only polygons whose material matches keep_mats; purge unused material slots."""
    mat_names = [m.name if m else "" for m in obj.data.materials]
    if exact:
        keep_idx = {i for i, mn in enumerate(mat_names) if any(mn == km or mn.startswith(km + ".") for km in keep_mats)}
    else:
        keep_idx = {i for i, mn in enumerate(mat_names) if any(km.lower() in mn.lower() for km in keep_mats)}
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    del_f = [f for f in bm.faces if f.material_index not in keep_idx]
    if del_f:
        bmesh.ops.delete(bm, geom=del_f, context="FACES")
    loose = [v for v in bm.verts if not v.link_faces]
    if loose:
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
    bm.to_mesh(obj.data)
    bm.free()
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.material_slot_remove_unused()


def filter_eve_dress_fabric_only(obj):
    """
    On 2010_Eve_B, Material2 (bodice+chest skin) and leg2 (skirt+upper thigh skin)
    mix ice-blue/gold dress fabric with peach skin on the same primitive.
    Keep ONLY the strapless ice-blue bodice, gold neckline trim, and flared skirt
    polygons (Z in [8.2, 14.0] in raw SvR units), strictly deleting bare skin above
    the neckline and below the hem!
    """
    mat_imgs = {}
    for mi, m in enumerate(obj.data.materials):
        if not m or not m.use_nodes:
            continue
        tn = next((n for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image), None)
        if tn and tn.image:
            im = tn.image
            w, h = im.size[0], im.size[1]
            px = list(im.pixels)
            mat_imgs[mi] = (w, h, px)

    def sample_rgb(mi, u, v):
        if mi not in mat_imgs:
            return (0.8, 0.6, 0.5)
        w, h, px = mat_imgs[mi]
        x = int(min(max(u % 1.0, 0.0), 0.9999) * w)
        y = int(min(max(v % 1.0, 0.0), 0.9999) * h)
        idx = (y * w + x) * 4
        return (px[idx], px[idx + 1], px[idx + 2])

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    uv_lay = bm.loops.layers.uv.active
    del_faces = []
    for f in bm.faces:
        cz = sum(v.co.z for v in f.verts) / len(f.verts)
        # Dress bodice + flared skirt live strictly in SvR Z [8.15, 14.15]
        if cz > 14.15 or cz < 8.15:
            del_faces.append(f)
            continue
        # Within [8.6, 13.4] the entire torso/skirt circumference is 100% dress fabric (keep all faces so zero chest holes!)
        if 8.65 <= cz <= 13.35:
            continue
        # Near top neckline (13.35..14.15) or bottom hem (8.15..8.65), sample texture color to trim pure peach skin cleanly
        cu = sum(l[uv_lay].uv.x for l in f.loops) / len(f.loops)
        cv = sum(l[uv_lay].uv.y for l in f.loops) / len(f.loops)
        r, g, b = sample_rgb(f.material_index, cu, cv)
        is_pure_skin = (r > g + 0.07) and (g > b + 0.05) and ((r - b) > 0.18) and (b < 0.62)
        if is_pure_skin:
            del_faces.append(f)
    if del_faces:
        bmesh.ops.delete(bm, geom=del_faces, context="FACES")
    loose = [v for v in bm.verts if not v.link_faces]
    if loose:
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
    bm.to_mesh(obj.data)
    bm.free()
    print(f"[eve_dress] Kept {len(obj.data.polygons)} pure fabric polygons (removed {len(del_faces)} skin faces)")


def compute_body_landmarks(obj):
    """Measure key vertical & lateral landmarks of a T-pose body mesh in Blender space (X right, -Y front, Z up)."""
    pts = [v.co for v in obj.data.vertices]
    z_min = min(p.z for p in pts)
    z_max = max(p.z for p in pts)
    x_min = min(p.x for p in pts)
    x_max = max(p.x for p in pts)
    cx = 0.5 * (x_min + x_max)
    max_ax = max(abs(p.x - cx) for p in pts)
    arm_pts = [p for p in pts if abs(p.x - cx) > 0.65 * max_ax]
    z_arm = sorted(p.z for p in arm_pts)[len(arm_pts) // 2] if arm_pts else z_min + 0.90 * (z_max - z_min)
    z_hip = z_min + 0.58 * (z_arm - z_min)

    # Use front-to-back bounding midpoint of torso AND legs separately so coat tails never skew cy!
    torso_pts = [p for p in pts if abs(p.x - cx) < 0.22 * max_ax and z_hip <= p.z <= z_arm]
    leg_pts = [p for p in pts if abs(p.x - cx) < 0.25 * max_ax and (z_min + 0.12 * (z_hip - z_min)) <= p.z <= z_hip]
    foot_pts = [p for p in pts if p.z <= z_min + 0.12 * (z_hip - z_min)]

    def y_bounds(ps):
        if not ps:
            return (-0.1, 0.1)
        ys = sorted(p.y for p in ps)
        # 5th and 95th percentile resist single-vertex coat-tail outliers!
        return (ys[max(0, int(len(ys) * 0.05))], ys[min(len(ys) - 1, int(len(ys) * 0.95))])

    ty0, ty1 = y_bounds(torso_pts)
    ly0, ly1 = y_bounds(leg_pts)
    fy0 = min((p.y for p in foot_pts), default=-0.16)
    fy1 = max((p.y for p in foot_pts), default=0.06)
    cy = 0.5 * (ty0 + ty1)
    chest_pts = [p for p in pts if abs(p.x - cx) < 0.35 * max_ax and (z_hip + 0.45 * (z_arm - z_hip)) <= p.z <= (z_arm - 0.12 * (z_arm - z_hip))]
    torso_w = max((abs(p.x - cx) for p in chest_pts), default=0.18 * max_ax)
    torso_d = max(0.5 * (ty1 - ty0), 1e-4)
    return {
        "z_min": z_min, "z_max": z_max, "z_hip": z_hip, "z_arm": z_arm,
        "cx": cx, "cy": cy, "cy_leg": 0.5 * (ly0 + ly1),
        "foot_y0": fy0, "foot_y1": fy1,
        "max_ax": max_ax, "torso_w": torso_w, "torso_d": torso_d,
    }


def align_body_piecewise(src_obj, src_lm, dst_lm, extra_xy_scale=(1.0, 1.0), is_footwear: bool = False):
    """
    Piecewise-linear anatomical alignment from source T-pose body to UnifiedBody neutral rest pose.
    Matches torso Y center AND foot front-toe/heel Y bounds accurately so jackets/pants/boots never shift!
    """
    sz0, sz1, sz2, sz3 = src_lm["z_min"], src_lm["z_hip"], src_lm["z_arm"], src_lm["z_max"]
    dz0, dz1, dz2, dz3 = dst_lm["z_min"], dst_lm["z_hip"], dst_lm["z_arm"], dst_lm["z_max"]

    def map_z(z):
        if z <= sz1:
            t = (z - sz0) / max(sz1 - sz0, 1e-5)
            return dz0 + t * (dz1 - dz0)
        elif z <= sz2:
            t = (z - sz1) / max(sz2 - sz1, 1e-5)
            return dz1 + t * (dz2 - dz1)
        else:
            t = (z - sz2) / max(sz3 - sz2, 1e-5)
            return dz2 + t * (dz3 - dz2)

    sx_arm = dst_lm["max_ax"] / max(src_lm["max_ax"], 1e-5)
    sx_torso = dst_lm["torso_w"] / max(src_lm["torso_w"], 1e-5)
    sy = dst_lm["torso_d"] / max(src_lm["torso_d"], 1e-5)
    sy = max(min(sy, sx_arm * 1.25), sx_arm * 0.85)
    sx_torso = max(min(sx_torso, sx_arm * 1.20), sx_arm * 0.85)

    for v in src_obj.data.vertices:
        dx = v.co.x - src_lm["cx"]
        # Use leg center Y below hip, torso center Y above hip
        t_hip = max(0.0, min(1.0, (v.co.z - sz0) / max(sz1 - sz0, 1e-5)))
        src_cy = src_lm["cy_leg"] * (1.0 - t_hip) + src_lm["cy"] * t_hip
        dst_cy = dst_lm["cy_leg"] * (1.0 - t_hip) + dst_lm["cy"] * t_hip
        dy = v.co.y - src_cy
        ax_norm = min(1.0, abs(dx) / max(src_lm["torso_w"] * 1.35, 1e-5))
        s = ax_norm * ax_norm * (3.0 - 2.0 * ax_norm)
        sx = sx_torso * (1.0 - s) + sx_arm * s
        v.co.x = dst_lm["cx"] + dx * sx * extra_xy_scale[0]
        v.co.y = dst_cy + dy * sy * extra_xy_scale[1]
        v.co.z = map_z(v.co.z)

    if is_footwear and len(src_obj.data.vertices) > 0:
        # Ensure boot/shoe toe box completely wraps UnifiedBody's actual big-toe tip (-Y) and heel (+Y) with 22mm margin!
        f_verts = [v for v in src_obj.data.vertices if v.co.z < 0.14]
        if f_verts:
            s_fy0 = min(v.co.y for v in f_verts)
            s_fy1 = max(v.co.y for v in f_verts)
            d_fy0 = dst_lm["foot_y0"] - 0.022  # 22mm ahead of actual big-toe tip (-Y)
            d_fy1 = dst_lm["foot_y1"] + 0.014  # 14mm behind heel (+Y)
            s_span = max(s_fy1 - s_fy0, 1e-4)
            d_span = max(d_fy1 - d_fy0, 1e-4)
            for v in src_obj.data.vertices:
                blend = 1.0 - max(0.0, min(1.0, (v.co.z - 0.11) / 0.18))
                y_new = d_fy0 + ((v.co.y - s_fy0) / s_span) * d_span
                v.co.y = v.co.y * (1.0 - blend) + y_new * blend
    src_obj.data.update()


def push_outside_skin(garment_obj, skin_obj, min_clearance: float = 0.005, max_push: float = 0.035):
    """Push any garment vertex that fell inside or closer than min_clearance to skin_obj outward along skin normal."""
    deps = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(skin_obj, deps)
    pushed = 0
    for v in garment_obj.data.vertices:
        loc, norm, idx, dist = bvh.find_nearest(v.co)
        if loc is None:
            continue
        vec = v.co - loc
        signed = vec.dot(norm)
        if signed < min_clearance:
            need = min(min_clearance - signed, max_push)
            v.co += norm * need
            pushed += 1
    garment_obj.data.update()
    return pushed


def clean_manifold_and_export(obj, out_glb: Path, ensure_double_sided: bool = True, solidify_thick: float = 0.0):
    """Clean degenerate/non-manifold edges, optionally add tiny thickness, verify NM=0, export unskinned GLB."""
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0002)
    bmesh.ops.dissolve_degenerate(bm, dist=0.0001, edges=bm.edges)

    # Fix any edge shared by >2 faces (non-manifold) by splitting offending extra faces cleanly
    for _ in range(4):
        nm_edges = [e for e in bm.edges if len(e.link_faces) > 2]
        if not nm_edges:
            break
        # Split all faces around non-manifold edges via bmesh.ops.split_edges
        bmesh.ops.split_edges(bm, edges=nm_edges)
        bmesh.ops.dissolve_degenerate(bm, dist=0.0001, edges=bm.edges)

    # Remove stray loose verts/edges
    loose_v = [v for v in bm.verts if not v.link_faces]
    if loose_v:
        bmesh.ops.delete(bm, geom=loose_v, context="VERTS")

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    nm_count = sum(1 for e in bm.edges if len(e.link_faces) > 2)
    bm.to_mesh(obj.data)
    bm.free()

    if solidify_thick > 0.0:
        mod = obj.modifiers.new("Solid", "SOLIDIFY")
        mod.thickness = solidify_thick
        mod.offset = 1.0
        bpy.ops.object.modifier_apply(modifier=mod.name)

    # Ensure clean Principled BSDF materials (reversing Emission if needed) with roughness=0.85, metallic=0.0
    for mat in obj.data.materials:
        if not mat:
            continue
        mat.use_nodes = True
        mat.use_backface_culling = not ensure_double_sided
        nt = mat.node_tree
        tex_n = next((n for n in nt.nodes if n.type == "TEX_IMAGE" and n.image), None)
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        out_n = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
        if not bsdf:
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        if not out_n:
            out_n = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf.inputs["Roughness"].default_value = 0.85
        bsdf.inputs["Metallic"].default_value = 0.0
        if tex_n:
            nt.links.new(tex_n.outputs["Color"], bsdf.inputs["Base Color"])
            if tex_n.image and mat.blend_method != "OPAQUE":
                # Keep alpha cutout only if texture actually has meaningful alpha
                pass
        for l in list(out_n.inputs["Surface"].links):
            nt.links.remove(l)
        nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])

    # Smooth shading on all polygons so Clay & Lit views match high-poly smoothness (no faceted subdivision grid!)
    for poly in obj.data.polygons:
        poly.use_smooth = True

    # Keep only this object selected and export clean GLB
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=str(out_glb),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_yup=True,
    )
    print(f"  EXPORTED {out_glb.name}: verts={len(obj.data.vertices)}, tris={len(obj.data.polygons)}, NM_edges={nm_count}")


def cycles_bake_layer(src_obj, dst_obj, out_png: Path, size: int = 512, ray_dist: float = 0.08, cage_ext: float = 0.045):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 16
    scene.cycles.use_denoising = False

    img = bpy.data.images.new(name=out_png.stem, width=size, height=size, alpha=True)
    img.generated_color = (0.0, 0.0, 0.0, 0.0)

    mat = bpy.data.materials.new("BakeTarget")
    mat.use_nodes = True
    nt = mat.node_tree
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.nodes.active = tex
    dst_obj.data.materials.clear()
    dst_obj.data.materials.append(mat)

    for m in src_obj.data.materials:
        make_emission_material(m)

    bpy.ops.object.select_all(action="DESELECT")
    src_obj.select_set(True)
    dst_obj.select_set(True)
    bpy.context.view_layer.objects.active = dst_obj

    scene.render.bake.use_selected_to_active = True
    scene.render.bake.cage_extrusion = cage_ext
    scene.render.bake.max_ray_distance = ray_dist
    scene.render.bake.margin = 3
    scene.render.bake.use_clear = True

    bpy.ops.object.bake(type="EMIT")
    scene.render.image_settings.color_mode = "RGBA"
    img.filepath_raw = str(out_png)
    img.file_format = "PNG"
    img.save_render(str(out_png))
    print(f"  BAKED {out_png.name}")


def align_head_exact_transform(src_full, dst_head, face_mats):
    """Compute nose/crown/width scale from face_mats subset of src_full and apply to ALL vertices of src_full."""
    mat_names = [m.name if m else "" for m in src_full.data.materials]
    f_idx = {i for i, mn in enumerate(mat_names) if any(mn == km or mn.startswith(km + ".") for km in face_mats)}
    f_vids = set()
    for poly in src_full.data.polygons:
        if poly.material_index in f_idx:
            f_vids.update(poly.vertices)
    if not f_vids:
        print(f"  WARN: face_mats {face_mats} not matched in {mat_names}; falling back to all verts")
        f_vids = set(range(len(src_full.data.vertices)))
    src_pts = [src_full.data.vertices[i].co.copy() for i in f_vids]
    dst_pts = [v.co.copy() for v in dst_head.data.vertices]

    d_max_z = max(p.z for p in dst_pts)
    d_cx = 0.5 * (min(p.x for p in dst_pts) + max(p.x for p in dst_pts))
    mid_dst = [p for p in dst_pts if abs(p.x - d_cx) < 0.025 and p.z > 1.54]
    d_nose = min(mid_dst, key=lambda p: p.y)
    d_c2n = d_max_z - d_nose.z

    s_min_x = min(p.x for p in src_pts); s_max_x = max(p.x for p in src_pts)
    s_min_z = min(p.z for p in src_pts); s_max_z = max(p.z for p in src_pts)
    s_cx = 0.5 * (s_min_x + s_max_x)
    mid_src = [p for p in src_pts if abs(p.x - s_cx) < 0.15 * (s_max_x - s_min_x) and p.z > s_min_z + 0.25 * (s_max_z - s_min_z)]
    s_nose = min(mid_src, key=lambda p: p.y)
    s_c2n = s_max_z - s_nose.z

    scale_z = d_c2n / max(s_c2n, 1e-4)
    s_band = [p for p in src_pts if s_nose.z - 0.15 * s_c2n <= p.z <= s_nose.z + 0.55 * s_c2n]
    d_band = [p for p in dst_pts if d_nose.z - 0.15 * d_c2n <= p.z <= d_nose.z + 0.55 * d_c2n]
    scale_x = (max(p.x for p in d_band) - min(p.x for p in d_band)) / max(max(p.x for p in s_band) - min(p.x for p in s_band), 1e-4)
    scale_y = 0.5 * (scale_x + scale_z)

    for v in src_full.data.vertices:
        v.co.x = d_cx + (v.co.x - s_cx) * scale_x
        v.co.y = d_nose.y + (v.co.y - s_nose.y) * scale_y
        v.co.z = d_nose.z + (v.co.z - s_nose.z) * scale_z
    src_full.data.update()


def add_front_scalp_cap(hair_obj, dst_head, front_z: float, color_rgba, mat_name: str):
    """
    SvR 2010 male long hairs (Jeff Hardy, Undertaker) painted the front hairline on the face
    and only modeled 3D strands from the crown back. Build a natural swept-back front scalp cap
    with organic hairline contour AND reuse hair_obj's own textured hair material (mapped front-to-back)
    so it blends seamlessly into the 3D hair strands instead of looking like a flat untextured strip!
    """
    bm = bmesh.new()
    bm.from_mesh(dst_head.data)
    uv_lay = bm.loops.layers.uv.active or bm.loops.layers.uv.new("UVMap")
    del_f = []
    for f in bm.faces:
        c = f.calc_center_median()
        # Natural organic swept-back hairline: slight widow's peak at center, gently receding at temples
        temple_lift = 0.018 * max(0.0, (abs(c.x) - 0.032) / 0.045) if c.y < 0.01 else 0.0
        peak_dip = -0.005 * max(0.0, 1.0 - abs(c.x) / 0.025) if c.y < 0.0 else 0.0
        lim_z = (front_z + temple_lift + peak_dip) if c.y < 0.01 else 1.625
        if c.z < lim_z:
            del_f.append(f)
    bmesh.ops.delete(bm, geom=del_f, context="FACES")
    loose = [v for v in bm.verts if not v.link_faces]
    if loose:
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
    bm.edges.ensure_lookup_table()
    bverts = {v for e in bm.edges if e.is_boundary for v in e.verts}
    for v in bm.verts:
        n = v.normal.normalized()
        # Taper cleanly right to scalp at the hairline boundary, fuller volume over crown
        lift = 0.0018 if v in bverts else 0.0075
        v.co += n * lift
    # Project clean swept-back hair UVs (u across head width, v along front-to-back strand direction!)
    for f in bm.faces:
        for l in f.loops:
            co = l.vert.co
            u = min(max((co.x + 0.095) / 0.19, 0.08), 0.92)
            v_uv = min(max((co.y + 0.10) / 0.21, 0.10), 0.90)
            l[uv_lay].uv = (u, v_uv)
    cap_mesh = bpy.data.meshes.new(mat_name + "_mesh")
    bm.to_mesh(cap_mesh)
    bm.free()
    cap_obj = bpy.data.objects.new(mat_name + "_obj", cap_mesh)
    bpy.context.collection.objects.link(cap_obj)

    # Reuse the main textured hair material from hair_obj so streaks/texture match seamlessly!
    src_mat = next((m for m in hair_obj.data.materials if m and m.use_nodes and any(n.type == "TEX_IMAGE" and n.image for n in m.node_tree.nodes)), None)
    if src_mat:
        cap_obj.data.materials.append(src_mat)
    else:
        mat = bpy.data.materials.new(mat_name)
        mat.use_nodes = True
        bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        bsdf.inputs["Base Color"].default_value = color_rgba
        bsdf.inputs["Roughness"].default_value = 0.80
        cap_obj.data.materials.append(mat)

    for o in (hair_obj, cap_obj):
        o.vertex_groups.clear()
        if not o.data.uv_layers:
            o.data.uv_layers.new(name="UVMap")
        else:
            o.data.uv_layers[0].name = "UVMap"
            while len(o.data.uv_layers) > 1:
                o.data.uv_layers.remove(o.data.uv_layers[-1])
        for attr in list(o.data.color_attributes):
            o.data.color_attributes.remove(attr)

    bpy.ops.object.select_all(action="DESELECT")
    hair_obj.select_set(True)
    cap_obj.select_set(True)
    bpy.context.view_layer.objects.active = hair_obj
    bpy.ops.object.join()
    return bpy.context.view_layer.objects.active


def build_pilot_hairs():
    print("\n================ 1. EXTRACTING 3D HAIR MESHES ================")
    specs = [
        ("jeff_hardy_hair.glb", SRC / "2010_Jeff_H.glb", ("Face3", "Neck2"), ("Top1", "Material", "Material6"), None, None),
        ("undertaker_hair.glb", SRC / "2010_Taker_H.glb", ("face", "Material", "Material2", "neck_T02"), ("_c_hair1", "_b_hair2"), None, None),
        ("eve_hair.glb", SRC / "2010_Eve_H.glb", ("Material6", "neck"), ("Material3", "Material13", "Material5"), None, None),
    ]
    for out_name, glb, face_mats, hair_mats, cap_z, cap_col in specs:
        clear_scene()
        dst_head = load_unified_mesh("base_head.glb", "UnifiedHead")
        src = import_source_all(glb)
        align_head_exact_transform(src, dst_head, face_mats)
        filter_materials(src, hair_mats, exact=True)
        src.name = out_name.replace(".glb", "")
        push_outside_skin(src, dst_head, min_clearance=0.004, max_push=0.018)
        if cap_z is not None:
            src = add_front_scalp_cap(src, dst_head, cap_z, cap_col, src.name + "_cap")
        clean_manifold_and_export(src, UNIFIED / "hair" / out_name, ensure_double_sided=True)

def build_pilot_3d_garments():
    print("\n================ 3. EXTRACTING STANDALONE 3D CLOTHING MESHES ================")
    garment_specs = [
        # (out_glb, src_glb, keep_mats, is_eve_dress, is_footwear, extra_xy_scale, clearance, subdiv_levels)
        ("jeff_hardy_pants_2010.glb", SRC / "2010_Jeff_B.glb", ("Zubon1", "Zubon_pocket1"), False, False, (1.05, 1.06), 0.012, 1),
        ("jeff_hardy_pants_2009.glb", SRC / "2009_Jeff_B.glb", ("Zubon", "Zubon_pocket"), False, False, (1.05, 1.06), 0.012, 1),
        ("jeff_hardy_boots_2010.glb", SRC / "2010_Jeff_B.glb", ("Boot1",), False, True, (1.06, 1.06), 0.010, 1),
        ("undertaker_boots_2010.glb", SRC / "2010_Taker_B.glb", ("boot_c", "Material1"), False, True, (1.06, 1.06), 0.010, 1),
        ("eve_dress_2010.glb", SRC / "2010_Eve_B.glb", ("Material2", "leg2"), True, False, (1.06, 1.08), 0.012, 1),
    ]
    for out_name, glb, keep_mats, is_eve_dress, is_foot, xy_sc, clr, subdiv in garment_specs:
        clear_scene()
        dst_body = load_unified_mesh("base_body.glb", "UnifiedBody")
        dst_lm = compute_body_landmarks(dst_body)

        src = import_source_all(glb)
        src_lm = compute_body_landmarks(src)

        filter_materials(src, keep_mats, exact=True)
        if is_eve_dress:
            filter_eve_dress_fabric_only(src)

        align_body_piecewise(src, src_lm, dst_lm, extra_xy_scale=xy_sc, is_footwear=is_foot)

        # Simple-subdivide coarse SvR garments 1 level so they wrap UnifiedBody's smooth curvature cleanly
        # with ZERO chord-clipping through breasts, hips, knees, or toes!
        if subdiv > 0:
            bpy.ops.object.select_all(action="DESELECT")
            src.select_set(True)
            bpy.context.view_layer.objects.active = src
            mod = src.modifiers.new("Sub", "SUBSURF")
            mod.subdivision_type = "SIMPLE"
            mod.levels = subdiv
            mod.render_levels = subdiv
            bpy.ops.object.modifier_apply(modifier=mod.name)

        pushed = push_outside_skin(src, dst_body, min_clearance=clr, max_push=0.055)
        print(f"[{out_name}] pushed {pushed} verts for clearance")
        src.name = out_name.replace(".glb", "")
        clean_manifold_and_export(src, UNIFIED / "clothing_meshes" / out_name, ensure_double_sided=True)


def bake_pilot_body_layers():
    print("\n================ 4. CYCLES-BAKING BODY LAYERS & TATTOOS ================")
    bake_specs = [
        # (raw_png_name, src_glb, keep_mats)
        ("jeff_hardy_tank_2010_raw.png", SRC / "2010_Jeff_B.glb", ("Body4",)),
        ("jeff_hardy_sleeves_2010_raw.png", SRC / "2010_Jeff_B.glb", ("Arm_L1", "Arm_R1")),
        ("jeff_hardy_sleeves_2008_raw.png", SRC / "2008_Hardy_B.glb", ("Arms_MT",)),
        ("undertaker_singlet_2010_raw.png", SRC / "2010_Taker_B.glb", ("tanktop",)),
        ("undertaker_tights_2010_raw.png", SRC / "2010_Taker_B.glb", ("tights", "tights_2")),
        ("undertaker_tights_2009_raw.png", SRC / "2009_Taker_B.glb", ("tights", "tights_2")),
        ("undertaker_tights_2008_raw.png", SRC / "2008_Taker_B.glb", ("Leg_MT",)),
        ("undertaker_elbow_pads_raw.png", SRC / "2010_Taker_B.glb", ("elbow",)),
        ("undertaker_wrist_tape_raw.png", SRC / "2010_Taker_B.glb", ("wrist",)),
        ("undertaker_gloves_2010_raw.png", SRC / "2010_Taker_B.glb", ("glove",)),
        ("undertaker_arms_tattoo_raw.png", SRC / "2010_Taker_B.glb", ("arm_L", "arm_R")),
        ("eve_sandals_2010_raw.png", SRC / "2010_Eve_B.glb", ("Material8",)),
    ]
    for raw_name, glb, keep_mats in bake_specs:
        clear_scene()
        dst_body = load_unified_mesh("base_body.glb", "UnifiedBody")
        dst_lm = compute_body_landmarks(dst_body)

        src = import_source_all(glb)
        src_lm = compute_body_landmarks(src)
        filter_materials(src, keep_mats, exact=True)
        align_body_piecewise(src, src_lm, dst_lm, extra_xy_scale=(1.0, 1.0))

        cycles_bake_layer(src, dst_body, RAW_LAYERS / raw_name, size=512, ray_dist=0.085, cage_ext=0.045)


def main():
    build_pilot_hairs()
    build_pilot_3d_garments()
    bake_pilot_body_layers()
    print("\nALL PHASE 2 BLENDER EXTRACTION & BAKING COMPLETE!")


if __name__ == "__main__":
    main()
