#!/usr/bin/env python3
"""
Upgrade `eyes/eye_realistic.png` and `textures/base_eyes.png` using an exact 3D UV coordinate map
baked from `UnifiedEyes` in `base_head.glb`.

On `UnifiedEyes`, the 3D +Z (up) axis on the front hemisphere is rotated +34.8 deg toward (+u, +v)
from UV center (0.496, 0.499). Baking normalized per-eyeball local coordinates ensures the soft
upper-eyelid ambient occlusion shadow and catchlight sit horizontally level in 3D space.

Two-stage invocation:
  1. Bake 3D map (headless Blender):
     /opt/blender/blender -b --factory-startup --python scripts/blender/upgrade_realistic_eyes.py -- --bake-eye-map
  2. Paint 256x256 RGBA eye textures (system python3 with PIL/NumPy):
     python3 scripts/blender/upgrade_realistic_eyes.py --paint-eyes
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
TMP_DIR = Path("/tmp/hp_rebake")
EYE_MAP_PATH = TMP_DIR / "eye_3d_map.png"


def bake_eye_map() -> None:
    import bpy
    import numpy as np

    TMP_DIR.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(UNIFIED / "base_head.glb"))

    eye_obj = next(o for o in bpy.data.objects if o.type == "MESH" and "UnifiedEyes" in o.name)
    for o in list(bpy.data.objects):
        if o != eye_obj:
            bpy.data.objects.remove(o, do_unlink=True)

    eye_obj.parent = None
    eye_obj.modifiers.clear()
    bpy.ops.object.select_all(action="DESELECT")
    eye_obj.select_set(True)
    bpy.context.view_layer.objects.active = eye_obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    me = eye_obj.data
    coords = np.array([[v.co.x, v.co.y, v.co.z] for v in me.vertices], dtype=np.float64)

    # Separate left (+X) and right (-X) eyeballs; mirror lx on +X so both share identical UV semantics
    left_mask = coords[:, 0] > 0.0
    centers = {}
    radii = {}
    for side, mask in (("L", left_mask), ("R", ~left_mask)):
        pts = coords[mask]
        c = 0.5 * (pts.min(axis=0) + pts.max(axis=0))
        r = float(np.linalg.norm(pts - c, axis=1).max())
        centers[side] = c
        radii[side] = max(r, 1e-4)
        print(f"Eyeball {side}: center={np.round(c, 5).tolist()} radius={r:.5f} m")

    # Store normalized local coordinates as a FLOAT_COLOR vertex/corner attribute:
    # R = 0.5 + 0.5 * lx, G = 0.5 + 0.5 * lz_up, B = 0.5 + 0.5 * ly_front (-Y is front in Blender)
    attr = me.color_attributes.new(name="EyeLocal", type="FLOAT_COLOR", domain="POINT")
    for i, (x, y, z) in enumerate(coords):
        side = "L" if x > 0.0 else "R"
        cx, cy, cz = centers[side]
        r = radii[side]
        lx = ((x - cx) / r) * (-1.0 if side == "L" else 1.0)
        ly_front = -(y - cy) / r
        lz_up = (z - cz) / r
        attr.data[i].color = (
            max(0.0, min(1.0, 0.5 + 0.5 * lx)),
            max(0.0, min(1.0, 0.5 + 0.5 * lz_up)),
            max(0.0, min(1.0, 0.5 + 0.5 * ly_front)),
            1.0,
        )

    mat = bpy.data.materials.new("EyeCoordBake")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    attr_n = nt.nodes.new("ShaderNodeAttribute")
    attr_n.attribute_name = "EyeLocal"
    em_n = nt.nodes.new("ShaderNodeEmission")
    em_n.inputs["Strength"].default_value = 1.0
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(attr_n.outputs["Color"], em_n.inputs["Color"])
    nt.links.new(em_n.outputs["Emission"], out_n.inputs["Surface"])

    bake_img = bpy.data.images.new("eye_3d_map", width=256, height=256, alpha=False, float_buffer=False)
    bake_tex = nt.nodes.new("ShaderNodeTexImage")
    bake_tex.image = bake_img
    nt.nodes.active = bake_tex

    me.materials.clear()
    me.materials.append(mat)

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 4
    scene.cycles.use_denoising = False
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.render.bake.use_selected_to_active = False
    scene.render.bake.margin = 16
    scene.render.bake.use_clear = True
    scene.render.image_settings.color_mode = "RGB"

    bpy.ops.object.select_all(action="DESELECT")
    eye_obj.select_set(True)
    bpy.context.view_layer.objects.active = eye_obj
    bpy.ops.object.bake(type="EMIT")

    bake_img.filepath_raw = str(EYE_MAP_PATH)
    bake_img.file_format = "PNG"
    bake_img.save_render(str(EYE_MAP_PATH))
    print(f"Saved eye 3D UV map: {EYE_MAP_PATH}")


def _smoothstep(e0: float, e1: float, x):
    import numpy as np

    t = np.clip((x - e0) / np.maximum(e1 - e0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def paint_hooded(rgb, lx, lz_up, ly_front):
    """Darker variant for deep-set eyes: the same iris art under a heavier lid shadow.

    The scans paint a grey sclera under a heavy lid shadow. Leave the shared
    Realistic eye alone, because other presets wear it too.
    """
    import numpy as np

    front = _smoothstep(-0.05, 0.45, ly_front)
    lid = 0.60 * _smoothstep(-0.10, 0.34, lz_up) * front
    corners = 0.38 * _smoothstep(0.34, 0.92, np.abs(lx)) * front
    shade = (1 - lid) * (1 - corners) * 0.80
    # Reflections stay on top of the shadow
    glint = np.clip((rgb.min(axis=2) - 226) / 14, 0, 1) * (np.hypot(lx, lz_up) < 0.24)
    shade = shade * (1 - glint) + 0.92 * glint
    return rgb * shade[:, :, None]


def paint_eyes(hooded_only: bool = False) -> None:
    import numpy as np
    from PIL import Image, ImageFilter

    if not EYE_MAP_PATH.exists():
        raise FileNotFoundError(f"Missing {EYE_MAP_PATH}; run --bake-eye-map first")

    srgb = np.array(Image.open(EYE_MAP_PATH).convert("RGB"), dtype=np.float32) / 255.0
    lin = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)

    lx = lin[:, :, 0] * 2.0 - 1.0
    lz_up = lin[:, :, 1] * 2.0 - 1.0
    ly_front = lin[:, :, 2] * 2.0 - 1.0

    # Front hemisphere cornea/iris polar coordinates
    front = ly_front > -0.15
    rho = np.sqrt(lx * lx + lz_up * lz_up)
    theta = np.arctan2(lz_up, lx)

    # Sclera: natural off-white with low saturation (< 0.04) so tintEyePixels() keeps it untouched!
    # Subtle corner/perimeter curvature darkening + slight warm-neutral tint near extreme edges.
    corner_shade = 1.0 - 0.16 * _smoothstep(0.55, 0.98, rho)
    back_shade = 1.0 - 0.12 * (1.0 - _smoothstep(-0.1, 0.65, ly_front))
    sclera_base = np.array([224.0, 220.0, 217.0], dtype=np.float32)  # s ~= 0.031 < 0.06
    sclera = sclera_base[None, None, :] * (corner_shade * back_shade)[:, :, None]

    # Ultra-delicate corner tone strictly far outside visible sclera (no distracting stripes)
    vein_wave = np.sin(theta * 21.0 + rho * 26.0) * np.sin(theta * 33.0 - rho * 13.0)
    vein_mask = _smoothstep(0.74, 0.96, rho) * _smoothstep(0.84, 0.98, np.abs(vein_wave)) * (ly_front > 0.0)
    sclera[:, :, 0] -= 3.0 * vein_mask
    sclera[:, :, 1] -= 5.0 * vein_mask
    sclera[:, :, 2] -= 5.0 * vein_mask

    # Fine radial iris fibers (multi-frequency angular streaks)
    fibers = (
        0.48 * np.sin(theta * 36.0 + 1.5 * np.sin(theta * 7.0))
        + 0.30 * np.sin(theta * 64.0 + rho * 26.0 + 0.8 * np.cos(theta * 11.0))
        + 0.22 * np.sin(theta * 98.0 - rho * 14.0)
    )
    fibers = 0.5 + 0.5 * fibers  # 0..1

    # Iris radial profile: dark limbal ring outer (0.36..0.43), mid blue body (0.19..0.36), bright collarette (0.16..0.21)
    # Neutral saturated blue base (H ~ 0.58, S ~ 0.55, V ~ 0.45..0.72) so tintEyePixels() maps cleanly to ANY eyeColor!
    iris_outer = np.array([34.0, 62.0, 88.0], dtype=np.float32)
    iris_mid = np.array([62.0, 114.0, 162.0], dtype=np.float32)
    iris_inner = np.array([96.0, 148.0, 186.0], dtype=np.float32)

    t_body = _smoothstep(0.16, 0.31, rho)
    iris_rgb = iris_inner[None, None, :] * (1.0 - t_body[:, :, None]) + iris_mid[None, None, :] * t_body[:, :, None]
    # Add fibrous variation
    fiber_mod = 0.80 + 0.40 * fibers
    iris_rgb = iris_rgb * fiber_mod[:, :, None]
    # Subtle inner collarette ring around rho=0.205
    collarette = np.exp(-((rho - 0.205) / 0.024) ** 2)
    iris_rgb += collarette[:, :, None] * np.array([24.0, 26.0, 22.0], dtype=np.float32)
    # Crisp dark limbal ring around outer edge of iris
    limbal = _smoothstep(0.325, 0.398, rho)
    iris_rgb = iris_rgb * (1.0 - 0.72 * limbal[:, :, None]) + iris_outer[None, None, :] * (0.45 * limbal[:, :, None])
    # Clamp iris value cleanly away from pure white/black for crisp tintEyePixels() hue mapping
    iris_rgb = np.clip(iris_rgb, 24.0, 186.0)

    # Compose sclera -> iris -> pupil
    iris_mask = (1.0 - _smoothstep(0.388, 0.422, rho)) * front.astype(np.float32)
    pupil_mask = (1.0 - _smoothstep(0.132, 0.156, rho)) * front.astype(np.float32)
    pupil_rgb = np.array([14.0, 15.0, 18.0], dtype=np.float32)

    # Soft feathered outer transition around limbal ring
    rgb = sclera * (1.0 - iris_mask[:, :, None]) + iris_rgb * iris_mask[:, :, None]
    rgb = rgb * (1.0 - pupil_mask[:, :, None]) + pupil_rgb[None, None, :] * pupil_mask[:, :, None]

    # Soft horizontally-level UPPER-EYELID ambient occlusion shadow (neutral charcoal, s < 0.04!)
    # Smoothly ramps across the upper hemisphere with zero hard crease line across the sclera midline.
    lid_ao_sclera = 0.36 * _smoothstep(-0.08, 0.56, lz_up) * _smoothstep(-0.05, 0.45, ly_front)
    lid_ao_iris = 0.30 * _smoothstep(0.06, 0.42, lz_up) * iris_mask
    # Very gentle lower-lid crease contact shadow so bottom rim doesn't float flat
    lower_ao = 0.08 * (1.0 - _smoothstep(-0.58, -0.22, lz_up)) * _smoothstep(-0.05, 0.45, ly_front)
    ao_factor = np.clip(1.0 - np.maximum(lid_ao_sclera, lid_ao_iris) - lower_ao, 0.56, 1.0)
    rgb *= ao_factor[:, :, None]

    # Small, crisp off-center specular catchlight (upper-left quadrant, neutral white)
    d_glint = np.sqrt((lx - (-0.115)) ** 2 + (lz_up - 0.135) ** 2)
    glint = (1.0 - _smoothstep(0.022, 0.048, d_glint)) * front.astype(np.float32)
    # Faint tiny secondary micro-glint lower right for realism
    d_glint2 = np.sqrt((lx - 0.11) ** 2 + (lz_up - (-0.10)) ** 2)
    glint2 = 0.38 * (1.0 - _smoothstep(0.012, 0.028, d_glint2)) * front.astype(np.float32)
    total_glint = np.clip(glint + glint2, 0.0, 1.0)
    rgb = rgb * (1.0 - total_glint[:, :, None]) + np.array([242.0, 242.0, 244.0])[None, None, :] * total_glint[:, :, None]

    # Scale the front view so the iris covers 47% of the eyeball instead of 42%
    grow = 1.13
    hooded = np.zeros((256, 256, 4), dtype=np.uint8)
    # The map from surface position to texture is close to linear near the iris.
    ys, xs = np.nonzero(front)
    A = np.c_[lx[ys, xs], lz_up[ys, xs], np.ones(len(xs))]
    near = np.hypot(A[:, 0], A[:, 1]) < 0.5
    to_uv = np.linalg.lstsq(A[near], np.c_[xs, ys][near], rcond=None)[0]
    centre = to_uv[2]
    vv, uu = np.mgrid[0:256, 0:256].astype(np.float32)
    keep = 1 + (grow - 1) * (1 - _smoothstep(0.50, 0.85, rho))
    su = np.clip(np.rint(centre[0] + (uu - centre[0]) / keep), 0, 255).astype(int)
    sv = np.clip(np.rint(centre[1] + (vv - centre[1]) / keep), 0, 255).astype(int)
    hooded[:, :, :3] = np.clip(paint_hooded(rgb[sv, su], lx, lz_up, ly_front), 0, 255).astype(np.uint8)
    hooded[:, :, 3] = 255
    Image.fromarray(hooded).filter(ImageFilter.GaussianBlur(radius=0.5)).save(UNIFIED / "eyes/eye_hooded.png")
    print(f"Saved {UNIFIED / 'eyes/eye_hooded.png'}")
    if hooded_only:
        return

    rgba = np.zeros((256, 256, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.clip(rgb, 0.0, 255.0).astype(np.uint8)
    rgba[:, :, 3] = 255

    img = Image.fromarray(rgba, mode="RGBA")
    # Ultra-subtle anti-aliasing soften strictly to blend fiber transitions naturally
    img = img.filter(ImageFilter.GaussianBlur(radius=0.35))

    out_realistic = UNIFIED / "eyes/eye_realistic.png"
    out_base = UNIFIED / "textures/base_eyes.png"
    img.save(out_realistic)
    img.save(out_base)
    print(f"Saved upgraded eye textures:\n  {out_realistic}\n  {out_base}")
    # Diagnostic check on sclera saturation and upper-vs-lower luminance
    arr = np.array(img, dtype=np.float32)
    scl_px = (rho > 0.45) & (ly_front > 0.2)
    up_scl = scl_px & (lz_up > 0.22)
    lo_scl = scl_px & (lz_up < -0.10) & (lz_up > -0.40)
    if up_scl.any() and lo_scl.any():
        u_lum = float((0.299 * arr[up_scl, 0] + 0.587 * arr[up_scl, 1] + 0.114 * arr[up_scl, 2]).mean())
        l_lum = float((0.299 * arr[lo_scl, 0] + 0.587 * arr[lo_scl, 1] + 0.114 * arr[lo_scl, 2]).mean())
        print(f"  Sclera luminance: upper={u_lum:.1f} lower={l_lum:.1f} (lid shadow ratio={u_lum / max(l_lum, 1.0):.2f})")
    iris_px = (rho > 0.20) & (rho < 0.32) & front
    if iris_px.any():
        r, g, b = arr[iris_px, 0], arr[iris_px, 1], arr[iris_px, 2]
        sat = ((np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)) / np.maximum(np.maximum(r, g), b)).mean()
        print(f"  Iris mid mean RGB=({r.mean():.1f}, {g.mean():.1f}, {b.mean():.1f}) mean_sat={sat:.2f}")


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser()
    ap.add_argument("--bake-eye-map", action="store_true")
    ap.add_argument("--paint-eyes", action="store_true")
    ap.add_argument("--hooded-only", action="store_true", help="With --paint-eyes: write only eyes/eye_hooded.png")
    args = ap.parse_args(argv)
    if args.bake_eye_map:
        bake_eye_map()
    if args.paint_eyes:
        paint_eyes(args.hooded_only)
    if not args.bake_eye_map and not args.paint_eyes:
        ap.error("Specify --bake-eye-map and/or --paint-eyes")


if __name__ == "__main__":
    main()
