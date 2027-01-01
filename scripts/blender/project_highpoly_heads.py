#!/usr/bin/env python3
"""
Multi-View Orthographic Emission High-Poly Head Projector (Blender + NumPy/PIL).

Eliminates ALL glTF CLAMP_TO_EDGE wrap smudges, socket-tunnel snapping, closed-mouth pocket
artifacts, and 128x128 pixel blockiness by:
  1. Rendering 3 crisp 1024x1024 RGBA orthographic Emission views (`front` 0 deg, `left` +55 deg,
     `right` -55 deg) of the rigidly aligned high-poly head skin+neck meshes with `Cubic`
     interpolation and `film_transparent=True` (natively respecting glTF samplers!).
  2. Baking a 512x512 morphed `UnifiedHead` 3D normal map (`{slug}_hp_nrm_map.png`).
  3. Projecting each valid texel of morphed `UnifiedHead` into all 3 views via exact camera
     basis vectors, weighting by `(A > 0.96) * max(0, dot(normal, cam_to_cam))^3` (with 1.5x
     central-face priority for `front`), and saving `/tmp/hp_rebake/{slug}_hp_face_raw.png`.

Two-stage invocation:
  1. Render ortho views & normal map (headless Blender):
     /opt/blender/blender -b --factory-startup --python scripts/blender/project_highpoly_heads.py -- --render-views
  2. Project onto morphed UnifiedHead UV (system python3 PIL/NumPy):
     python3 scripts/blender/project_highpoly_heads.py --project-views
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
ANALYSIS_DIR = REPO / "scripts/blender/exact_head_fits"
OUT = Path("/tmp/hp_rebake")
OUT.mkdir(parents=True, exist_ok=True)

CAM_CENTER = (0.0, 0.0, 1.625)
CAM_RADIUS = 0.60
ORTHO_SCALE = 0.30
RENDER_SIZE = 1024
VIEWS = (
    ("front", 0.0),
    ("left", 55.0),
    ("right", -55.0),
)

CHAR_SPECS = (
    (
        "undertaker",
        REPO / "public/assets/characters/models/Undertaker-highpoly.glb",
        (
            "Undertaker_head_face.001",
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
    ),
)


def _bake_normal_map(head_obj, out_path: Path) -> None:
    import bpy

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 4
    scene.cycles.use_denoising = False
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.render.image_settings.color_mode = "RGB"

    mat = bpy.data.materials.new("NrmMapMat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    comb = nt.nodes.new("ShaderNodeCombineXYZ")

    def map_n(inp):
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.clamp = True
        mr.inputs["From Min"].default_value = -1.0
        mr.inputs["From Max"].default_value = 1.0
        nt.links.new(inp, mr.inputs["Value"])
        return mr.outputs["Result"]

    nt.links.new(geo.outputs["Normal"], sep.inputs["Vector"])
    nt.links.new(map_n(sep.outputs["X"]), comb.inputs["X"])
    neg_y = nt.nodes.new("ShaderNodeMath")
    neg_y.operation = "MULTIPLY"
    neg_y.inputs[1].default_value = -1.0
    nt.links.new(sep.outputs["Y"], neg_y.inputs[0])
    nt.links.new(map_n(neg_y.outputs["Value"]), comb.inputs["Y"])
    nt.links.new(map_n(sep.outputs["Z"]), comb.inputs["Z"])

    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = 1.0
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(comb.outputs["Vector"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out_n.inputs["Surface"])

    img = bpy.data.images.new(out_path.stem, width=512, height=512, alpha=False, float_buffer=True)
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.nodes.active = tex
    head_obj.data.materials.clear()
    head_obj.data.materials.append(mat)

    scene.render.bake.use_selected_to_active = False
    scene.render.bake.margin = 16
    scene.render.bake.use_clear = True
    bpy.ops.object.select_all(action="DESELECT")
    head_obj.select_set(True)
    bpy.context.view_layer.objects.active = head_obj
    bpy.ops.object.bake(type="EMIT")

    import rebake_highpoly_assets as rebake

    rebake.save_float_map(img, out_path)
    img.filepath_raw = str(out_path)
    img.file_format = "PNG"
    img.save_render(str(out_path))
    print(f"  BAKED {out_path.name}")


def render_views() -> None:
    import bpy
    from mathutils import Vector

    sys.path.insert(0, str(REPO / "scripts/blender"))
    import fit_exact_head_morph as base_fit
    import rebake_highpoly_assets as rebake

    base_meshes, _ = base_fit.load_glb_meshes(UNIFIED / "base_head.glb")
    bh_raw, bh_idx = base_meshes["UnifiedHead"]
    rebake.bake_head_island_masks(bh_raw, bh_idx)
    rebake.bake_lid_mask(bh_raw, bh_idx)

    for slug, glb_path, keep_objs in CHAR_SPECS:
        analysis = json.loads((ANALYSIS_DIR / f"{slug}_head_delta_analysis.json").read_text())
        # Rigid translation into the face-local frame used by the cameras,
        # XYZ map and layer masks. Apply it to both meshes, never to the rig.
        dx, dy, dz = analysis.get("projectionOffsetMeters", (0, 0, 0))
        shift = analysis["alignmentShiftMeters"]
        x_bias = float(analysis.get("targetXBiasMeters", 0.0))
        rigid_delta = Vector((shift[0] + dx - x_bias, -shift[2] - dz, shift[1] + dy))

        # 1. Bake morphed UnifiedHead 3D normal map
        rebake.clear_scene()
        head = rebake.load_morphed_unified_head(slug, bh_raw)
        head.location += Vector((dx, -dz, dy))
        bpy.context.view_layer.update()
        rebake.bake_xyz_map(head, OUT / f"{slug}_hp_xyz_map.png",
                            (-0.15, 0.15), (-0.15, 0.15), (1.45, 1.80))
        _bake_normal_map(head, OUT / f"{slug}_hp_nrm_map.png")

        # 2. Load aligned high-poly skin + neck meshes and render 3 ortho Emission views
        rebake.clear_scene()
        src = rebake.import_named_meshes_joined(glb_path, keep_objs, f"{slug}_ortho_src")
        for v in src.data.vertices:
            v.co += rigid_delta
        src.data.update()
        rebake.make_cubic_emission_materials(src)
        for mat in src.data.materials:
            if mat:
                mat.use_backface_culling = False
        for poly in src.data.polygons:
            poly.use_smooth = True

        scene = bpy.context.scene
        scene.render.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = 8
        scene.cycles.use_denoising = False
        scene.render.resolution_x = RENDER_SIZE
        scene.render.resolution_y = RENDER_SIZE
        scene.render.resolution_percentage = 100
        scene.render.film_transparent = True
        scene.render.image_settings.file_format = "PNG"
        scene.render.image_settings.color_mode = "RGBA"
        scene.view_settings.view_transform = "Standard"
        scene.view_settings.look = "None"

        cam_data = bpy.data.cameras.new("OrthoCam")
        cam_data.type = "ORTHO"
        cam_data.ortho_scale = ORTHO_SCALE
        cam_data.clip_start = 0.05
        cam_data.clip_end = 5.0
        cam_obj = bpy.data.objects.new("OrthoCam", cam_data)
        bpy.context.collection.objects.link(cam_obj)
        scene.camera = cam_obj

        cx, cy, cz = CAM_CENTER
        for view_name, yaw_deg in VIEWS:
            yaw = math.radians(yaw_deg)
            cam_obj.location = Vector((
                cx + CAM_RADIUS * math.sin(yaw),
                cy - CAM_RADIUS * math.cos(yaw),
                cz,
            ))
            cam_obj.rotation_euler = (math.pi * 0.5, 0.0, yaw)
            out_png = OUT / f"{slug}_ortho_{view_name}.png"
            scene.render.filepath = str(out_png)
            bpy.ops.render.render(write_still=True)
            print(f"  RENDERED {out_png.name}")

    print("ORTHO_VIEWS_RENDER_DONE")


def _bilinear_sample_grid(img: "np.ndarray", u: "np.ndarray", v: "np.ndarray") -> "np.ndarray":
    import numpy as np

    h, w, c = img.shape
    uu = np.clip(u, 0.0, w - 1.001)
    vv = np.clip(v, 0.0, h - 1.001)
    x0 = np.floor(uu).astype(np.int32)
    y0 = np.floor(vv).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    tx = (uu - x0)[..., None]
    ty = (vv - y0)[..., None]
    c00 = img[y0, x0]
    c10 = img[y0, x1]
    c01 = img[y1, x0]
    c11 = img[y1, x1]
    c0 = c00 * (1.0 - tx) + c10 * tx
    c1 = c01 * (1.0 - tx) + c11 * tx
    return c0 * (1.0 - ty) + c1 * ty


def project_views() -> None:
    import numpy as np
    from PIL import Image, ImageFilter

    cx, cy, cz = CAM_CENTER
    for slug, _, _ in CHAR_SPECS:
        xyz_lin = np.load(OUT / f"{slug}_hp_xyz_map.npy")
        nrm_lin = np.load(OUT / f"{slug}_hp_nrm_map.npy")

        px = xyz_lin[:, :, 0] * 0.30 - 0.15
        pfwd = xyz_lin[:, :, 1] * 0.30 - 0.15
        py = -pfwd
        pz = xyz_lin[:, :, 2] * 0.35 + 1.45
        valid_uv = (xyz_lin[:, :, 0] + xyz_lin[:, :, 1] + xyz_lin[:, :, 2]) > 0.005

        nx = nrm_lin[:, :, 0] * 2.0 - 1.0
        nfwd = nrm_lin[:, :, 1] * 2.0 - 1.0
        ny = -nfwd
        nz = nrm_lin[:, :, 2] * 2.0 - 1.0
        nlen = np.maximum(np.sqrt(nx * nx + ny * ny + nz * nz), 1e-6)
        nx /= nlen
        ny /= nlen
        nz /= nlen

        dx = px - cx
        dy = py - cy
        dz = pz - cz

        accum_rgb = np.zeros((512, 512, 3), dtype=np.float32)
        accum_w = np.zeros((512, 512), dtype=np.float32)
        center_mask = np.abs(px) < 0.055

        for view_name, yaw_deg in VIEWS:
            yaw = math.radians(yaw_deg)
            rx, ry = math.cos(yaw), math.sin(yaw)
            tx, ty = math.sin(yaw), -math.cos(yaw)  # cam_to_cam (from head toward camera)

            u_img = ((dx * rx + dy * ry) / ORTHO_SCALE + 0.5) * (RENDER_SIZE - 1)
            v_img = (0.5 - dz / ORTHO_SCALE) * (RENDER_SIZE - 1)
            in_frame = (u_img >= 0.0) & (u_img <= RENDER_SIZE - 1) & (v_img >= 0.0) & (v_img <= RENDER_SIZE - 1)

            # The 128 px source has a 16-256 colour palette. Remove its contour
            # bands, which are finer than one source pixel (about 6 px here).
            view = Image.open(OUT / f"{slug}_ortho_{view_name}.png").convert("RGBA")
            smooth = view.convert("RGB").filter(ImageFilter.MedianFilter(5)).filter(ImageFilter.GaussianBlur(1.6))
            smooth.putalpha(view.getchannel("A"))
            view_rgba = np.array(smooth, dtype=np.float32)
            sampled = _bilinear_sample_grid(view_rgba, u_img, v_img)
            samp_rgb = sampled[:, :, :3]
            samp_a = sampled[:, :, 3] / 255.0

            ndot = np.maximum(0.0, nx * tx + ny * ty)
            w = (samp_a > 0.96).astype(np.float32) * (ndot ** 3) * valid_uv.astype(np.float32) * in_frame.astype(np.float32)
            if view_name == "front":
                w = np.where(center_mask, w * 1.5, w)

            accum_rgb += samp_rgb * w[:, :, None]
            accum_w += w

        hit = accum_w > 0.05
        out_rgba = np.zeros((512, 512, 4), dtype=np.uint8)
        out_rgb = np.where(hit[:, :, None], accum_rgb / np.maximum(accum_w[:, :, None], 1e-6), 0.0)
        out_rgba[:, :, :3] = np.clip(out_rgb, 0.0, 255.0).astype(np.uint8)
        out_rgba[:, :, 3] = np.where(hit, 255, 0).astype(np.uint8)

        out_path = OUT / f"{slug}_hp_face_raw.png"
        Image.fromarray(out_rgba, mode="RGBA").save(out_path)
        n_hit = int(hit.sum())
        n_val = int(valid_uv.sum())
        print(f"  PROJECTED {out_path.name}: hits={n_hit} / valid_uv={n_val} ({100.0*n_hit/max(n_val,1):.1f}%)")

    print("ORTHO_VIEWS_PROJECT_DONE")


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--render-views", action="store_true")
    ap.add_argument("--project-views", action="store_true")
    args = ap.parse_args(argv)
    if args.render_views:
        render_views()
    if args.project_views:
        project_views()
    if not args.render_views and not args.project_views:
        ap.error("Specify --render-views and/or --project-views")


if __name__ == "__main__":
    main()
