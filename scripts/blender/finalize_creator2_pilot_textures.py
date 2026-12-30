#!/usr/bin/env python3
"""
Phase 2 Step C (Blender part):
1. Fix hornswoggle_hat.glb buckle so sculta reports NM=0, B=0, WT=OK.
2. Re-bake jeff_hardy_neck_tattoo with wider cage so Jeff's neck root tattoo is captured cleanly.
3. Orthographically project the 4 Nano Banana bald clean-shaven front portraits onto UnifiedHead's
   512x512 UV (preserving 100% landmark alignment, outputting front projection + front-facing weight map).

Run headless:
  /opt/blender/blender -b --factory-startup --python scripts/blender/finalize_creator2_pilot_textures.py
"""

import math
from pathlib import Path
import bpy
import bmesh

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
BRAIN = Path("/home/chris/.config/orca/agy-sessions/568c1ed568182252d19b63dd745f140c/brain/3b8aa549-c9cd-43b4-bde0-c8a18814b0df")
OUT_FACES = Path("/tmp/pilot_faces")
SRC = Path("/tmp/pilot_src")

NANO_FACES = {
    "jeff_hardy": BRAIN / "jeff_hardy_front_bald_clean_1798606774862.jpg",
    "undertaker": BRAIN / "undertaker_front_clean_bald_1798606775493.jpg",
    "hornswoggle": BRAIN / "hornswoggle_front_bald_clean_v2_1798606725692.jpg",
    "eve": BRAIN / "eve_front_edited_1798606676562.jpg",
}


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def load_unified_head():
    bpy.ops.import_scene.gltf(filepath=str(UNIFIED / "base_head.glb"))
    head = next(o for o in bpy.data.objects if o.type == "MESH" and "UnifiedHead" in o.name)
    for o in list(bpy.data.objects):
        if o != head:
            bpy.data.objects.remove(o, do_unlink=True)
    head.parent = None
    head.modifiers.clear()
    bpy.context.view_layer.objects.active = head
    bpy.ops.object.select_all(action="DESELECT")
    head.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return head


def project_nano_faces():
    """
    Project each Nano Banana 512x512/1024x1024 orthographic front portrait
    (captured with ortho_scale=0.31 at (0, -0.60, 1.610)) onto UnifiedHead's UV!
    Also bakes a 512x512 XYZ position + normal map of UnifiedHead so Python can do exact
    anatomical feathering (front face, neck collar, chin/beard region, skull back).
    """
    print("\n================ PROJECTING 4 NANO BANANA CLEAN FACES ================")
    ortho_scale = 0.31
    cam_cx, cam_cz = 0.0, 1.610

    for slug, img_path in NANO_FACES.items():
        clear_scene()
        head = load_unified_head()

        # Add a second UV map "OrthoFront" computed directly from the exact orthographic camera projection!
        uv_orig = head.data.uv_layers.active
        uv_orig.active_render = True
        uv_ortho = head.data.uv_layers.new(name="OrthoFront")
        for poly in head.data.polygons:
            for li in poly.loop_indices:
                v = head.data.vertices[head.data.loops[li].vertex_index].co
                u = (v.x - cam_cx) / ortho_scale + 0.5
                v_coord = (v.z - cam_cz) / ortho_scale + 0.5
                uv_ortho.data[li].uv = (u, v_coord)

        # Build Cycles material reading Nano Banana image via OrthoFront UV -> Emission
        mat = bpy.data.materials.new("ProjMat")
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        uv_n = nt.nodes.new("ShaderNodeUVMap")
        uv_n.uv_map = "OrthoFront"
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = bpy.data.images.load(str(img_path))
        tex_n.extension = "EXTEND"
        tex_n.interpolation = "Cubic"
        em_n = nt.nodes.new("ShaderNodeEmission")
        out_n = nt.nodes.new("ShaderNodeOutputMaterial")
        nt.links.new(uv_n.outputs["UV"], tex_n.inputs["Vector"])
        nt.links.new(tex_n.outputs["Color"], em_n.inputs["Color"])
        nt.links.new(em_n.outputs["Emission"], out_n.inputs["Surface"])

        # Target bake image node (uses active UV = original UnifiedHead UV!)
        bake_img = bpy.data.images.new(f"{slug}_proj", width=512, height=512, alpha=True)
        bake_tex = nt.nodes.new("ShaderNodeTexImage")
        bake_tex.image = bake_img
        nt.nodes.active = bake_tex

        head.data.materials.clear()
        head.data.materials.append(mat)
        head.data.uv_layers.active = uv_orig

        scene = bpy.context.scene
        scene.render.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = 16
        scene.view_settings.view_transform = "Standard"
        scene.render.bake.use_selected_to_active = False
        scene.render.bake.margin = 16
        scene.render.bake.use_clear = True

        bpy.ops.object.select_all(action="DESELECT")
        head.select_set(True)
        bpy.context.view_layer.objects.active = head
        bpy.ops.object.bake(type="EMIT")

        out_png = OUT_FACES / f"{slug}_proj_uv.png"
        scene.render.image_settings.color_mode = "RGBA"
        bake_img.filepath_raw = str(out_png)
        bake_img.file_format = "PNG"
        bake_img.save_render(str(out_png))
        print(f"  Projected {slug} -> {out_png.name}")

    # Also bake a 512x512 UnifiedHead UV->3D-Position map (R=x, G=-y (frontness), B=z) once!
    clear_scene()
    head = load_unified_head()
    mat = bpy.data.materials.new("PosMat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    comb = nt.nodes.new("ShaderNodeCombineXYZ")
    # Encode: R = (x + 0.15)/0.30, G = (-y + 0.15)/0.30 (higher = further front), B = (z - 1.45)/0.35
    def map_range(inp, lo, hi):
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.clamp = True
        mr.inputs["From Min"].default_value = lo
        mr.inputs["From Max"].default_value = hi
        nt.links.new(inp, mr.inputs["Value"])
        return mr.outputs["Result"]

    nt.links.new(geo.outputs["Position"], sep.inputs["Vector"])
    nt.links.new(map_range(sep.outputs["X"], -0.15, 0.15), comb.inputs["X"])
    # Negate Y so front (-Y) becomes higher G!
    neg_y = nt.nodes.new("ShaderNodeMath")
    neg_y.operation = "MULTIPLY"
    neg_y.inputs[1].default_value = -1.0
    nt.links.new(sep.outputs["Y"], neg_y.inputs[0])
    nt.links.new(map_range(neg_y.outputs["Value"], -0.15, 0.15), comb.inputs["Y"])
    nt.links.new(map_range(sep.outputs["Z"], 1.45, 1.80), comb.inputs["Z"])

    em = nt.nodes.new("ShaderNodeEmission")
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(comb.outputs["Vector"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out_n.inputs["Surface"])

    pos_img = bpy.data.images.new("head_pos", width=512, height=512, alpha=False)
    pos_tex = nt.nodes.new("ShaderNodeTexImage")
    pos_tex.image = pos_img
    nt.nodes.active = pos_tex
    head.data.materials.clear()
    head.data.materials.append(mat)

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 4
    scene.view_settings.view_transform = "Standard"
    scene.render.bake.use_selected_to_active = False
    scene.render.bake.margin = 16
    bpy.ops.object.select_all(action="DESELECT")
    head.select_set(True)
    bpy.context.view_layer.objects.active = head
    bpy.ops.object.bake(type="EMIT")
    pos_png = OUT_FACES / "head_xyz_map.png"
    scene.render.image_settings.color_mode = "RGB"
    pos_img.save_render(str(pos_png))
    print(f"  Baked UnifiedHead 3D XYZ map -> {pos_png.name}")

    # Also bake UnifiedBody 3D XYZ map (R=(x+0.95)/1.90, G=(-y+0.20)/0.40, B=z/1.60) for precise body masking!
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=str(UNIFIED / "base_body.glb"))
    body = next(o for o in bpy.data.objects if o.type == "MESH" and "UnifiedBody" in o.name)
    for o in list(bpy.data.objects):
        if o != body:
            bpy.data.objects.remove(o, do_unlink=True)
    body.parent = None; body.modifiers.clear()
    bpy.context.view_layer.objects.active = body
    body.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    mat = bpy.data.materials.new("BodyPosMat")
    mat.use_nodes = True
    nt = mat.node_tree; nt.nodes.clear()
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    comb = nt.nodes.new("ShaderNodeCombineXYZ")
    def mr_b(inp, lo, hi):
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.clamp = True; mr.inputs["From Min"].default_value = lo; mr.inputs["From Max"].default_value = hi
        nt.links.new(inp, mr.inputs["Value"]); return mr.outputs["Result"]
    nt.links.new(geo.outputs["Position"], sep.inputs["Vector"])
    nt.links.new(mr_b(sep.outputs["X"], -0.95, 0.95), comb.inputs["X"])
    ny = nt.nodes.new("ShaderNodeMath"); ny.operation = "MULTIPLY"; ny.inputs[1].default_value = -1.0
    nt.links.new(sep.outputs["Y"], ny.inputs[0])
    nt.links.new(mr_b(ny.outputs["Value"], -0.20, 0.20), comb.inputs["Y"])
    nt.links.new(mr_b(sep.outputs["Z"], 0.0, 1.60), comb.inputs["Z"])
    em = nt.nodes.new("ShaderNodeEmission"); out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(comb.outputs["Vector"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out_n.inputs["Surface"])
    bpos_img = bpy.data.images.new("body_pos", width=512, height=512, alpha=False)
    bpos_tex = nt.nodes.new("ShaderNodeTexImage"); bpos_tex.image = bpos_img; nt.nodes.active = bpos_tex
    body.data.materials.clear(); body.data.materials.append(mat)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"; scene.cycles.device = "CPU"; scene.cycles.samples = 4
    scene.view_settings.view_transform = "Standard"
    scene.render.bake.use_selected_to_active = False; scene.render.bake.margin = 16
    bpy.ops.object.select_all(action="DESELECT"); body.select_set(True); bpy.context.view_layer.objects.active = body
    bpy.ops.object.bake(type="EMIT")
    bpos_png = Path("/tmp/pilot_layers/body_xyz_map.png")
    scene.render.image_settings.color_mode = "RGB"
    bpos_img.save_render(str(bpos_png))
    print(f"  Baked UnifiedBody 3D XYZ map -> {bpos_png.name}")


def rebuild_watertight_hornswoggle_hat():
    """Rebuild hornswoggle_hat.glb with non-overlapping buckle bars so sculta reports NM=0, B=0, WT=OK."""
    print("\n================ REBUILDING WATERTIGHT HORNSWOGGLE HAT ================")
    clear_scene()
    dst_head = load_unified_head()
    head_top = max(v.co.z for v in dst_head.data.vertices)

    def make_mat(name, rgba, rough=0.82, metal=0.0):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        b.inputs["Base Color"].default_value = rgba
        b.inputs["Roughness"].default_value = rough
        b.inputs["Metallic"].default_value = metal
        return m

    m_green = make_mat("lep_green", (0.04, 0.34, 0.08, 1.0), 0.88, 0.0)
    m_band = make_mat("lep_band", (0.04, 0.04, 0.05, 1.0), 0.72, 0.0)
    m_gold = make_mat("lep_gold", (0.88, 0.68, 0.14, 1.0), 0.30, 0.80)

    z0 = head_top - 0.034
    segs = 32
    prof = [
        (0.086, 0.000), (0.115, -0.004), (0.148, 0.002), (0.150, 0.011),
        (0.112, 0.012), (0.092, 0.018), (0.094, 0.052), (0.114, 0.165),
        (0.106, 0.174), (0.008, 0.176),
    ]
    bm = bmesh.new()
    rings = []
    for ri, (rad, dz) in enumerate(prof):
        ring = []
        for si in range(segs):
            ang = 2.0 * math.pi * si / segs
            x = rad * math.cos(ang) * 0.94
            y = rad * math.sin(ang) * 1.08 + 0.006
            brim_curl = 0.010 * math.cos(2.0 * ang) if ri in (2, 3) else 0.0
            ring.append(bm.verts.new((x, y, z0 + dz + brim_curl)))
        rings.append(ring)
    bot_c = bm.verts.new((0.0, 0.006, z0 + 0.008))
    top_c = bm.verts.new((0.0, 0.006, z0 + 0.177))
    for si in range(segs):
        sn = (si + 1) % segs
        bm.faces.new((bot_c, rings[0][sn], rings[0][si])).material_index = 0
        bm.faces.new((top_c, rings[-1][si], rings[-1][sn])).material_index = 0
    for ri in range(len(rings) - 1):
        mat_idx = 1 if ri == 5 else 0
        for si in range(segs):
            sn = (si + 1) % segs
            bm.faces.new((rings[ri][si], rings[ri][sn], rings[ri + 1][sn], rings[ri + 1][si])).material_index = mat_idx

    # Clean single manifold gold buckle frame (4 disjoint closed boxes that do NOT share edges!)
    bw, bh, bd = 0.030, 0.026, 0.007
    cy_b = -0.094 * 1.08 + 0.006 - 0.005
    cz_b = z0 + 0.035
    bt = 0.0055
    gap = 0.0004  # tiny gap between top/bottom & side bars so zero vertices merge into NM edges!
    bars = [
        ((0, cy_b, cz_b + bh * 0.5 - bt * 0.5), (bw, bd, bt)),
        ((0, cy_b, cz_b - bh * 0.5 + bt * 0.5), (bw, bd, bt)),
        ((-bw * 0.5 + bt * 0.5, cy_b, cz_b), (bt, bd, bh - 2 * bt - 2 * gap)),
        ((bw * 0.5 - bt * 0.5, cy_b, cz_b), (bt, bd, bh - 2 * bt - 2 * gap)),
    ]
    for (bx, by, bz), (sx, sy, sz) in bars:
        res = bmesh.ops.create_cube(bm, size=1.0)
        for v in res["verts"]:
            v.co.x = v.co.x * sx + bx
            v.co.y = v.co.y * sy + by
            v.co.z = v.co.z * sz + bz
        for v in res["verts"]:
            for f in v.link_faces:
                f.material_index = 2

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    hat_mesh = bpy.data.meshes.new("hornswoggle_hat")
    bm.to_mesh(hat_mesh)
    bm.free()
    hat_obj = bpy.data.objects.new("hornswoggle_hat", hat_mesh)
    bpy.context.collection.objects.link(hat_obj)
    for m in (m_green, m_band, m_gold):
        hat_obj.data.materials.append(m)
    bpy.ops.object.select_all(action="DESELECT")
    hat_obj.select_set(True)
    bpy.context.view_layer.objects.active = hat_obj
    bpy.ops.export_scene.gltf(
        filepath=str(UNIFIED / "clothing_meshes/hornswoggle_hat.glb"),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_yup=True,
    )
    print("  Exported watertight hornswoggle_hat.glb")


def rebake_jeff_neck_tattoo():
    """Bake Jeff Hardy's tattoA1 neck tattoo with larger cage distance onto UnifiedHead."""
    print("\n================ RE-BAKING JEFF HARDY NECK TATTOO ================")
    clear_scene()
    dst = load_unified_head()
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(SRC / "2010_Jeff_H.glb"))
    vl = set(bpy.context.view_layer.objects)
    meshes = [o for o in bpy.data.objects if o not in before and o.type == "MESH" and o in vl and "icosphere" not in o.name.lower()]
    src = meshes[0]
    mw = src.matrix_world.copy(); src.parent = None; src.modifiers.clear(); src.matrix_world = mw
    bpy.ops.object.select_all(action="DESELECT"); src.select_set(True); bpy.context.view_layer.objects.active = src
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for o in list(bpy.data.objects):
        if o not in before and o != src:
            bpy.data.objects.remove(o, do_unlink=True)

    # Align via Face3 + Neck2
    import sys
    sys.path.insert(0, str(REPO / "scripts/blender"))
    import build_creator2_pilot_assets as bpa
    bpa.align_head_exact_transform(src, dst, ("Face3", "Neck2"))
    bpa.filter_materials(src, ("tattoA1",), exact=True)
    # Push tattoA1 slightly outward so Selected-to-Active rays hit cleanly
    bpa.cycles_bake_layer(src, dst, OUT_FACES / "jeff_hardy_neck_tattoo_raw.png", size=512, ray_dist=0.12, cage_ext=0.06)


def main():
    project_nano_faces()
    rebuild_watertight_hornswoggle_hat()
    rebake_jeff_neck_tattoo()
    print("\nDONE!")


if __name__ == "__main__":
    main()
