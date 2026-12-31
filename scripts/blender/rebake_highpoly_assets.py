#!/usr/bin/env python3
"""
High-Poly Cycles Texture Re-Bake Pipeline (Blender Stage) for Undertaker & Jeff Hardy.

Bakes into /tmp/hp_rebake/ at 512x512 (Cycles CPU, samples=32, Cubic interpolation, Standard view transform):
  Head (morphed UnifiedHead matching undertaker_exact / jeff_hardy_exact within 0.18-0.38 mm):
    - {slug}_hp_face_raw.png       (1:1 rigidly aligned high-poly head skin + neck)
    - {slug}_hp_neck_raw.png       (1:1 rigidly aligned high-poly neck/tattoo meshes)
    - {slug}_hp_xyz_map.png        (morphed 3D XYZ map for exact anatomical masking)
    - head_island4_mask.png        (Island 4 inward lip-tuck mask on base_head.glb)
    - head_neck_island1_mask.png   (Island 1 neck column mask on base_head.glb)
  Body (neutral UnifiedBody from base_body.glb, piecewise-aligned from high-poly body):
    - body_xyz_map.png
    - undertaker_{singlet,tights,elbow,wrist,gloves,arms}_raw.png
    - jeff_hardy_{tank,sleeves}_raw.png

Run headless:
  /opt/blender/blender -b --factory-startup --python scripts/blender/rebake_highpoly_assets.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
ANALYSIS_DIR = REPO / "scripts/blender/exact_head_fits"
OUT = Path("/tmp/hp_rebake")
OUT.mkdir(parents=True, exist_ok=True)

sys.path.insert(0, str(REPO / "scripts/blender"))
import build_creator2_pilot_assets as pilot
import fit_exact_head_morph as base_fit
import sculpt_exact_head_blender as sculpt


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def setup_cycles(samples: int = 32) -> None:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.render.image_settings.color_mode = "RGBA"


def save_bake_image(img, out_path: Path, color_mode: str = "RGBA") -> None:
    scene = bpy.context.scene
    scene.render.image_settings.color_mode = color_mode
    img.filepath_raw = str(out_path)
    img.file_format = "PNG"
    img.save_render(str(out_path))
    print(f"  BAKED {out_path.name}")


def save_float_map(img, out_path: Path) -> None:
    """Keep positions and normals at full precision: 8 bits quantize a face to 1 mm stairs."""
    w, h = img.size
    data = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(data)
    np.save(out_path.with_suffix(".npy"), data.reshape(h, w, 4)[::-1, :, :3])


def load_morphed_unified_head(character_id: str, bh_raw: np.ndarray):
    """Load UnifiedHead from base_head.glb and displace vertices by {character_id}_exact.json deltas."""
    morph_path = UNIFIED / f"morphs/head/{character_id}_exact.json"
    morph_doc = json.loads(morph_path.read_text())
    n_skin = len(bh_raw)
    deltas_all = np.array(morph_doc["deltas"], dtype=np.float64).reshape(-1, 3)
    skin_deltas = deltas_all[:n_skin]

    bpy.ops.import_scene.gltf(filepath=str(UNIFIED / "base_head.glb"))
    head = next(o for o in bpy.data.objects if o.type == "MESH" and "UnifiedHead" in o.name)
    for o in list(bpy.data.objects):
        if o != head:
            bpy.data.objects.remove(o, do_unlink=True)
    head.parent = None
    head.modifiers.clear()
    bpy.ops.object.select_all(action="DESELECT")
    head.select_set(True)
    bpy.context.view_layer.objects.active = head
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    # Otherwise the dependency graph reapplies the imported Basis shape key
    # during baking and BVH construction, silently undoing the fit.
    head.shape_key_clear()
    if head.data.has_custom_normals:
        bpy.ops.mesh.customdata_custom_splitnormals_clear()

    # KDTree in glTF Y-up space to match every Blender vertex (including UV splits) exactly to bh_raw
    kd = KDTree(n_skin)
    for i, (x, y, z) in enumerate(bh_raw):
        kd.insert((float(x), float(y), float(z)), i)
    kd.balance()

    max_dist = 0.0
    for v in head.data.vertices:
        # Blender Z-up (bx, by, bz) -> glTF Y-up (bx, bz, -by)
        g_co = (float(v.co.x), float(v.co.z), float(-v.co.y))
        _, idx, dist = kd.find(g_co)
        max_dist = max(max_dist, dist)
        dx, dy, dz = skin_deltas[idx]
        # glTF delta (dx, dy, dz) -> Blender Z-up (dx, -dz, dy)
        v.co.x += float(dx)
        v.co.y += float(-dz)
        v.co.z += float(dy)
    head.data.update()
    bpy.context.view_layer.update()
    evaluated = head.evaluated_get(bpy.context.evaluated_depsgraph_get())
    top = max(v.co.z for v in evaluated.data.vertices)
    if abs(top - (bh_raw + skin_deltas)[:, 1].max()) > 1e-5:
        raise RuntimeError(f"{character_id}: evaluated head does not match the fitted crown")
    assert max_dist < 1e-4, f"Vertex match error too high for {character_id}: {max_dist:.6f} m"
    print(f"  Loaded morphed UnifiedHead ({character_id}): verts={len(head.data.vertices)} max_match={max_dist*1000:.4f} mm")
    return head


def import_named_meshes_joined(glb_path: Path, keep_names: tuple[str, ...], join_name: str):
    """Import GLB, keep only listed mesh objects (exact name match), apply transforms, and join."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    vl_objs = set(bpy.context.view_layer.objects)
    keep_set = set(keep_names)
    kept = []
    for o in list(bpy.data.objects):
        if o in before:
            continue
        if o.type == "MESH" and o in vl_objs and o.name in keep_set and len(o.data.polygons) > 0:
            mw = o.matrix_world.copy()
            o.parent = None
            o.modifiers.clear()
            o.matrix_world = mw
            bpy.ops.object.select_all(action="DESELECT")
            o.select_set(True)
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
            kept.append(o)
        else:
            bpy.data.objects.remove(o, do_unlink=True)
    if not kept:
        raise RuntimeError(f"No objects matched {keep_names} in {glb_path}")
    if len(kept) > 1:
        bpy.ops.object.select_all(action="DESELECT")
        for o in kept:
            o.select_set(True)
        bpy.context.view_layer.objects.active = kept[0]
        bpy.ops.object.join()
    joined = kept[0]
    joined.name = join_name
    return joined


def make_cubic_emission_materials(obj) -> None:
    """Convert all materials on `obj` to Cubic-interpolated Emission shaders for crisp Cycles EMIT baking."""
    seen = set()
    for m in obj.data.materials:
        if not m or m.name in seen or not m.use_nodes:
            continue
        seen.add(m.name)
        nt = m.node_tree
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


def bake_selected_to_active(src_obj, dst_obj, out_path: Path, size: int = 512, samples: int = 32,
                            cage_ext: float = 0.012, ray_dist: float = 0.030, margin: int = 8) -> None:
    setup_cycles(samples=samples)
    img = bpy.data.images.new(name=out_path.stem, width=size, height=size, alpha=True)
    img.generated_color = (0.0, 0.0, 0.0, 0.0)

    mat = bpy.data.materials.new("BakeDst")
    mat.use_nodes = True
    nt = mat.node_tree
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.nodes.active = tex
    dst_obj.data.materials.clear()
    dst_obj.data.materials.append(mat)

    make_cubic_emission_materials(src_obj)

    bpy.ops.object.select_all(action="DESELECT")
    src_obj.select_set(True)
    dst_obj.select_set(True)
    bpy.context.view_layer.objects.active = dst_obj

    scene = bpy.context.scene
    scene.render.bake.use_selected_to_active = True
    scene.render.bake.cage_extrusion = cage_ext
    scene.render.bake.max_ray_distance = ray_dist
    scene.render.bake.margin = margin
    scene.render.bake.use_clear = True

    bpy.ops.object.bake(type="EMIT")
    save_bake_image(img, out_path, color_mode="RGBA")


def bake_xyz_map(obj, out_path: Path, x_range, fwd_range, z_range, size: int = 512, margin: int = 16) -> None:
    setup_cycles(samples=4)
    mat = bpy.data.materials.new("XYZMapMat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    comb = nt.nodes.new("ShaderNodeCombineXYZ")

    def mr(inp, lo: float, hi: float):
        n = nt.nodes.new("ShaderNodeMapRange")
        n.clamp = True
        n.inputs["From Min"].default_value = lo
        n.inputs["From Max"].default_value = hi
        nt.links.new(inp, n.inputs["Value"])
        return n.outputs["Result"]

    nt.links.new(geo.outputs["Position"], sep.inputs["Vector"])
    nt.links.new(mr(sep.outputs["X"], x_range[0], x_range[1]), comb.inputs["X"])
    neg_y = nt.nodes.new("ShaderNodeMath")
    neg_y.operation = "MULTIPLY"
    neg_y.inputs[1].default_value = -1.0
    nt.links.new(sep.outputs["Y"], neg_y.inputs[0])
    nt.links.new(mr(neg_y.outputs["Value"], fwd_range[0], fwd_range[1]), comb.inputs["Y"])
    nt.links.new(mr(sep.outputs["Z"], z_range[0], z_range[1]), comb.inputs["Z"])

    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = 1.0
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(comb.outputs["Vector"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out_n.inputs["Surface"])

    img = bpy.data.images.new(out_path.stem, width=size, height=size, alpha=False, float_buffer=True)
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.nodes.active = tex
    obj.data.materials.clear()
    obj.data.materials.append(mat)

    scene = bpy.context.scene
    scene.render.bake.use_selected_to_active = False
    scene.render.bake.margin = margin
    scene.render.bake.use_clear = True
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type="EMIT")
    save_float_map(img, out_path)
    save_bake_image(img, out_path, color_mode="RGB")


def bake_lid_mask(bh_raw: np.ndarray, bh_idx: np.ndarray) -> None:
    """Paint guide for the lash line: 1 on the socket wall, fading out just past the lid rim."""
    pts, tris, raw_map = base_fit.weld_vertices(bh_raw, bh_idx, tol=5)
    adj = sculpt.build_adj(len(pts), tris)
    value = np.zeros(len(pts))
    loops = [lp for lp in base_fit.find_boundary_loops(pts, tris) if len(lp) == 32]
    if len(loops) != 2:
        raise RuntimeError(f"Expected two eye sockets, found {len(loops)}")
    for loop in loops:
        hops = {int(v): 0 for v in loop}
        edge = list(hops)
        for step in range(1, 4):
            edge = {n for v in edge for n in adj[v] if n not in hops}
            hops.update(dict.fromkeys(edge, step))
        rim = [v for v, hop in hops.items() if hop == 2]
        low, high = pts[rim, 1].min(), pts[rim, 1].max()
        for v, hop in hops.items():
            upper = np.clip((pts[v, 1] - low) / (high - low), 0, 1)
            value[v] = (1.0, 1.0, 0.85, 0.12)[hop] * (0.45 + 0.55 * upper ** 0.7)

    clear_scene()
    setup_cycles(samples=4)
    head = pilot.load_unified_mesh("base_head.glb", "UnifiedHead")
    tree = KDTree(len(bh_raw))
    for i, point in enumerate(bh_raw):
        tree.insert(point, i)
    tree.balance()
    attr = head.data.color_attributes.new(name="LidMask", type="FLOAT_COLOR", domain="POINT")
    for i, v in enumerate(head.data.vertices):
        m = float(value[raw_map[tree.find((v.co.x, v.co.z, -v.co.y))[1]]])
        attr.data[i].color = (m, m, m, 1.0)
    mat = bpy.data.materials.new("LidMask")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    attr_n = nt.nodes.new("ShaderNodeAttribute")
    attr_n.attribute_name = "LidMask"
    em = nt.nodes.new("ShaderNodeEmission")
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(attr_n.outputs["Color"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out_n.inputs["Surface"])
    img = bpy.data.images.new("head_lid_mask", width=512, height=512, alpha=False, float_buffer=True)
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.nodes.active = tex
    head.data.materials.clear()
    head.data.materials.append(mat)
    bake = bpy.context.scene.render.bake
    bake.use_selected_to_active = False
    bake.margin = 2
    bake.use_clear = True
    bpy.ops.object.select_all(action="DESELECT")
    head.select_set(True)
    bpy.context.view_layer.objects.active = head
    bpy.ops.object.bake(type="EMIT")
    save_float_map(img, OUT / "head_lid_mask.png")
    print("  BAKED head_lid_mask.npy")


def bake_head_island_masks(bh_raw: np.ndarray, bh_idx: np.ndarray) -> None:
    print("\n================ 1. BAKING HEAD UV-ISLAND MASKS ================")
    face_island = sculpt.identify_raw_uv_islands(len(bh_idx), bh_idx)
    tri_centroids = bh_raw[bh_idx].mean(axis=1)  # glTF Y-up

    kd = KDTree(len(tri_centroids))
    for ti, (x, y, z) in enumerate(tri_centroids):
        kd.insert((float(x), float(y), float(z)), ti)
    kd.balance()

    for island_id, out_name in ((4, "head_island4_mask.png"), (1, "head_neck_island1_mask.png")):
        clear_scene()
        setup_cycles(samples=4)
        head = pilot.load_unified_mesh("base_head.glb", "UnifiedHead")
        me = head.data
        attr = me.color_attributes.new(name="IslandMask", type="FLOAT_COLOR", domain="CORNER")
        hits = 0
        max_cd = 0.0
        for poly in me.polygons:
            c = poly.center
            g_c = (float(c.x), float(c.z), float(-c.y))
            _, ti, dist = kd.find(g_c)
            max_cd = max(max_cd, dist)
            val = 1.0 if int(face_island[ti]) == island_id else 0.0
            hits += int(val > 0.5)
            for li in poly.loop_indices:
                attr.data[li].color = (val, val, val, 1.0)
        print(f"  Island {island_id} matched faces={hits} max_centroid_dist={max_cd*1000:.4f} mm")

        mat = bpy.data.materials.new("MaskMat")
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        attr_n = nt.nodes.new("ShaderNodeAttribute")
        attr_n.attribute_name = "IslandMask"
        em_n = nt.nodes.new("ShaderNodeEmission")
        em_n.inputs["Strength"].default_value = 1.0
        out_n = nt.nodes.new("ShaderNodeOutputMaterial")
        nt.links.new(attr_n.outputs["Color"], em_n.inputs["Color"])
        nt.links.new(em_n.outputs["Emission"], out_n.inputs["Surface"])
        img = bpy.data.images.new(out_name, width=512, height=512, alpha=False)
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        nt.nodes.active = tex
        me.materials.clear()
        me.materials.append(mat)

        scene = bpy.context.scene
        scene.render.bake.use_selected_to_active = False
        scene.render.bake.margin = 4
        scene.render.bake.use_clear = True
        bpy.ops.object.select_all(action="DESELECT")
        head.select_set(True)
        bpy.context.view_layer.objects.active = head
        bpy.ops.object.bake(type="EMIT")
        save_bake_image(img, OUT / out_name, color_mode="RGB")


def bake_head_textures(bh_raw: np.ndarray) -> None:
    print("\n================ 2. CYCLES-BAKING HIGH-POLY HEAD & NECK ================")
    specs = [
        (
            "undertaker",
            REPO / "public/assets/characters/models/Undertaker-highpoly.glb",
            (
                "Undertaker_head_face.001",
                "Undertaker_head_Material.001",
                "Undertaker_head_Material2.001",
                "Undertaker_head_neck_T02.001",
            ),
            (
                "Undertaker_head_Material.001",
                "Undertaker_head_Material2.001",
                "Undertaker_head_neck_T02.001",
            ),
        ),
        (
            "jeff_hardy",
            REPO / "public/assets/characters/models/jeff-hardy-highpoly.glb",
            (
                "Jeff_Hardy_head_Face3",
                "Jeff_Hardy_head_Neck2",
                "Jeff_Hardy_head_tattoA1",
            ),
            (
                "Jeff_Hardy_head_Neck2",
                "Jeff_Hardy_head_tattoA1",
                "Jeff_Hardy_body_tattoA1",
            ),
        ),
    ]

    for slug, glb_path, face_objs, neck_objs in specs:
        analysis = json.loads((ANALYSIS_DIR / f"{slug}_head_delta_analysis.json").read_text())
        shift = analysis["alignmentShiftMeters"]
        x_bias = float(analysis.get("targetXBiasMeters", 0.0))
        rigid_delta = Vector((float(shift[0]) - x_bias, -float(shift[2]), float(shift[1])))
        print(f"\n--- {slug}: rigid_delta_blender={tuple(round(c, 5) for c in rigid_delta)} ---")

        # 2a. Texture masks use the same face-local coordinates as the ortho
        # projection. The selected-to-active bakes below stay in the rest frame.
        clear_scene()
        head = load_morphed_unified_head(slug, bh_raw)
        dx, dy, dz = analysis.get("projectionOffsetMeters", (0, 0, 0))
        head.location += Vector((dx, -dz, dy))
        bpy.context.view_layer.update()
        bake_xyz_map(head, OUT / f"{slug}_hp_xyz_map.png", (-0.15, 0.15), (-0.15, 0.15), (1.45, 1.80))

        # 2b. High-poly Face + Neck Cycles bake
        clear_scene()
        head = load_morphed_unified_head(slug, bh_raw)
        src_face = import_named_meshes_joined(glb_path, face_objs, f"{slug}_hp_face_src")
        for v in src_face.data.vertices:
            v.co += rigid_delta
        src_face.data.update()
        bake_selected_to_active(
            src_face, head, OUT / f"{slug}_hp_face_raw.png",
            size=512, samples=32, cage_ext=0.012, ray_dist=0.030, margin=8,
        )

        # 2c. High-poly Neck-only tattoo bake
        clear_scene()
        head = load_morphed_unified_head(slug, bh_raw)
        src_neck = import_named_meshes_joined(glb_path, neck_objs, f"{slug}_hp_neck_src")
        for v in src_neck.data.vertices:
            v.co += rigid_delta
        src_neck.data.update()
        bake_selected_to_active(
            src_neck, head, OUT / f"{slug}_hp_neck_raw.png",
            size=512, samples=32, cage_ext=0.025, ray_dist=0.050, margin=4,
        )


def import_body_and_filter_objects(glb_path: Path, body_prefix: str, keep_objs: tuple[str, ...]):
    """Import GLB, compute landmarks on the FULL body mesh, and return aligned garment mesh only."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    vl_objs = set(bpy.context.view_layer.objects)
    keep_set = set(keep_objs)

    body_objs = []
    garment_copies = []
    for o in list(bpy.data.objects):
        if o in before:
            continue
        if o.type == "MESH" and o in vl_objs and body_prefix in o.name and "icosphere" not in o.name.lower() and len(o.data.polygons) > 0:
            mw = o.matrix_world.copy()
            o.parent = None
            o.modifiers.clear()
            o.matrix_world = mw
            bpy.ops.object.select_all(action="DESELECT")
            o.select_set(True)
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
            if o.name in keep_set:
                dup = o.copy()
                dup.data = o.data.copy()
                bpy.context.collection.objects.link(dup)
                garment_copies.append(dup)
            body_objs.append(o)
        else:
            bpy.data.objects.remove(o, do_unlink=True)

    if not body_objs:
        raise RuntimeError(f"No {body_prefix} meshes found in {glb_path}")
    if not garment_copies:
        raise RuntimeError(f"No garment meshes matched {keep_objs} in {glb_path}")

    if len(body_objs) > 1:
        bpy.ops.object.select_all(action="DESELECT")
        for o in body_objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = body_objs[0]
        bpy.ops.object.join()
    full_body = body_objs[0]
    src_lm = pilot.compute_body_landmarks(full_body)
    bpy.data.objects.remove(full_body, do_unlink=True)

    if len(garment_copies) > 1:
        bpy.ops.object.select_all(action="DESELECT")
        for o in garment_copies:
            o.select_set(True)
        bpy.context.view_layer.objects.active = garment_copies[0]
        bpy.ops.object.join()
    return garment_copies[0], src_lm


def bake_body_textures() -> None:
    print("\n================ 3. CYCLES-BAKING HIGH-POLY BODY LAYERS ================")
    clear_scene()
    dst_body = pilot.load_unified_mesh("base_body.glb", "UnifiedBody")
    bake_xyz_map(dst_body, OUT / "body_xyz_map.png", (-0.95, 0.95), (-0.20, 0.20), (0.0, 1.60))

    undertaker_glb = REPO / "public/assets/characters/models/Undertaker-highpoly.glb"
    jeff_glb = REPO / "public/assets/characters/models/jeff-hardy-highpoly.glb"

    specs = [
        ("undertaker_singlet_raw.png", undertaker_glb, "Undertaker_body_", ("Undertaker_body_tanktop.001",)),
        ("undertaker_tights_raw.png", undertaker_glb, "Undertaker_body_", ("Undertaker_body_tights.001", "Undertaker_body_tights_2.001")),
        ("undertaker_elbow_raw.png", undertaker_glb, "Undertaker_body_", ("Undertaker_body_elbow.001",)),
        ("undertaker_wrist_raw.png", undertaker_glb, "Undertaker_body_", ("Undertaker_body_wrist.001",)),
        ("undertaker_gloves_raw.png", undertaker_glb, "Undertaker_body_", ("Undertaker_body_glove.001",)),
        ("undertaker_arms_raw.png", undertaker_glb, "Undertaker_body_", ("Undertaker_body_arm_L.001", "Undertaker_body_arm_R.001")),
        ("jeff_hardy_tank_raw.png", jeff_glb, "Jeff_Hardy_body_", ("Jeff_Hardy_body_Body4",)),
        (
            "jeff_hardy_sleeves_raw.png",
            jeff_glb,
            "Jeff_Hardy_body_",
            (
                "Jeff_Hardy_body_Arm_L1",
                "Jeff_Hardy_body_Arm_R1",
                "Jeff_Hardy_body_Hand_L1",
                "Jeff_Hardy_body_Hand_R1",
            ),
        ),
    ]

    for out_name, glb_path, body_prefix, keep_objs in specs:
        clear_scene()
        dst_body = pilot.load_unified_mesh("base_body.glb", "UnifiedBody")
        dst_lm = pilot.compute_body_landmarks(dst_body)
        src_g, src_lm = import_body_and_filter_objects(glb_path, body_prefix, keep_objs)
        pilot.align_body_piecewise(src_g, src_lm, dst_lm, extra_xy_scale=(1.0, 1.0))
        bake_selected_to_active(
            src_g, dst_body, OUT / out_name,
            size=512, samples=32, cage_ext=0.045, ray_dist=0.085, margin=3,
        )


def main() -> None:
    if "--body-only" not in sys.argv:
        base_meshes, _ = base_fit.load_glb_meshes(UNIFIED / "base_head.glb")
        bh_raw, bh_idx = base_meshes["UnifiedHead"]
        bake_head_island_masks(bh_raw, bh_idx)
        bake_lid_mask(bh_raw, bh_idx)
        bake_head_textures(bh_raw)
    bake_body_textures()
    print("\nHIGHPOLY_CYCLES_REBAKE_DONE")


if __name__ == "__main__":
    main()
