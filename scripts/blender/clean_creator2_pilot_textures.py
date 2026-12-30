#!/usr/bin/env python3
"""
Phase 2 Step D (Python PIL/NumPy post-processing):
Produces ALL 23 finalized 512x512 RGBA/RGB textures into public/assets/characters/creator2/unified/:
  - 4 hairless, clean-shaven, collar-locked, skin-tintable faces (faces/*.png)
  - 3 separated dyeable facial hair overlays (facial_hair/*.png)
  - 4 separated ink-only tattoos with ZERO skin pixels (tattoos/*.png)
  - 12 skin-tight clothing layers with ZERO skin pixels (clothing_layers/*.png)
"""

from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter, ImageDraw

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
FACES_IN = Path("/tmp/pilot_faces")
LAYERS_IN = Path("/tmp/pilot_layers")

for sub in ("faces", "facial_hair", "hairlines", "tattoos", "clothing_layers"):
    (UNIFIED / sub).mkdir(parents=True, exist_ok=True)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / np.maximum(e1 - e0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def load_xyz(path: Path, x_range, y_range, z_range):
    srgb = np.array(Image.open(path).convert("RGB"), dtype=np.float32) / 255.0
    # Blender save_render writes sRGB; decode back to exact linear 3D world coordinates!
    arr = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)
    x = arr[:, :, 0] * (x_range[1] - x_range[0]) + x_range[0]
    fwd = arr[:, :, 1] * (y_range[1] - y_range[0]) + y_range[0]  # -y_blender (higher = further front)
    z = arr[:, :, 2] * (z_range[1] - z_range[0]) + z_range[0]
    return x, fwd, z


def blur_mask(m: np.ndarray, radius: float = 1.5) -> np.ndarray:
    im = Image.fromarray(np.clip(m * 255.0, 0, 255).astype(np.uint8))
    im = im.filter(ImageFilter.GaussianBlur(radius=radius))
    return np.array(im, dtype=np.float32) / 255.0


def is_warm_skin(rgb: np.ndarray) -> np.ndarray:
    """Detect SvR 2010 peach/tan warm skin pixels (0..255 float RGB)."""
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    return (
        (r > 88)
        & (r > g + 10)
        & (g > b + 6)
        & ((r - b) > 24)
        & ((r - b) < 125)
        & (lum > 75)
        & (lum < 235)
    )


def build_faces_and_facial_hair():
    print("=== 1. FINALIZING 4 HAIRLESS FACES + 3 FACIAL HAIR OVERLAYS ===")
    hx, hfwd, hz = load_xyz(FACES_IN / "head_xyz_map.png", (-0.15, 0.15), (-0.15, 0.15), (1.45, 1.80))

    base_male = np.array(Image.open(UNIFIED / "textures/base_head_skin.png").convert("RGB"), dtype=np.float32)
    base_female = np.array(Image.open(UNIFIED / "textures/base_head_skin_female.png").convert("RGB"), dtype=np.float32)

    # Front-face projection blend mask:
    # 1.0 across entire front face (fwd > 0.025, z > 1.515, |x| < 0.075),
    # feathering smoothly into base_head_skin around ears, temples, back of skull, and lower neck collar!
    m_front = smoothstep(-0.005, 0.032, hfwd)
    m_neck = smoothstep(1.498, 1.535, hz)
    m_top = 1.0 - smoothstep(1.705, 1.738, hz)
    m_ear = 1.0 - smoothstep(0.068, 0.088, np.abs(hx))
    face_weight = blur_mask(m_front * m_neck * m_top * m_ear, radius=2.5)

    # Cheek calibration zone (clean skin away from eyes/mouth/brows)
    cheek_zone = (
        (hfwd > 0.045)
        & (hz > 1.565) & (hz < 1.615)
        & (np.abs(hx) > 0.025) & (np.abs(hx) < 0.058)
    )

    specs = [
        ("jeff_hardy", base_male, True, "jeff_hardy_goatee.png",
         lambda x, f, z: (f > 0.020) & (z > 1.515) & (z < 1.588) & (np.abs(x) < 0.068)),
        ("undertaker", base_male, True, "undertaker_goatee.png",
         lambda x, f, z: (f > 0.040) & (z > 1.518) & (z < 1.586) & (np.abs(x) < 0.052)),
        ("hornswoggle", base_male, True, "hornswoggle_beard.png",
         lambda x, f, z: (f > -0.015) & (z > 1.515) & (z < 1.622) & (np.abs(x) < 0.078)),
        ("eve", base_female, False, None, None),
    ]

    for slug, base_ref, has_beard, beard_file, beard_zone_fn in specs:
        proj = np.array(Image.open(FACES_IN / f"{slug}_proj_uv.png").convert("RGB"), dtype=np.float32)

        # Tone-calibrate projected face cheeks to match base_ref cheeks so ears/scalp/collar match seamlessly
        # and skin-color tinting works identically across every wrestler!
        ref_mean = base_ref[cheek_zone].mean(axis=0)
        proj_mean = proj[cheek_zone].mean(axis=0)
        gain = np.clip(ref_mean / np.maximum(proj_mean, 1.0), 0.78, 1.28)
        proj_cal = np.clip(proj * gain[None, None, :], 0.0, 255.0)

        w = face_weight[:, :, None]
        final_face = proj_cal * w + base_ref * (1.0 - w)

        # Softly suppress eye-socket dark rim bleed right on the inner eye hole? Keep natural lash shadows!
        out_path = UNIFIED / "faces" / f"{slug}.png"
        Image.fromarray(np.clip(final_face, 0, 255).astype(np.uint8)).save(out_path)
        print(f"  Saved {out_path.relative_to(UNIFIED)} (gain={np.round(gain, 3)})")

        # Extract separated dyeable facial hair overlay by comparing raw 2010 UV bake vs clean-shaven face!
        if has_beard and beard_file:
            raw_uv = np.array(Image.open(FACES_IN / f"{slug}_uv_raw.png").convert("RGB"), dtype=np.float32)
            # Calibrate raw_uv cheeks to proj_cal cheeks so luminance diff isolates ONLY beard hair!
            raw_mean = raw_uv[cheek_zone].mean(axis=0)
            raw_gain = np.clip(ref_mean / np.maximum(raw_mean, 1.0), 0.65, 1.45)
            raw_cal = np.clip(raw_uv * raw_gain[None, None, :], 0.0, 255.0)

            lum_clean = 0.299 * final_face[:, :, 0] + 0.587 * final_face[:, :, 1] + 0.114 * final_face[:, :, 2]
            lum_raw = 0.299 * raw_cal[:, :, 0] + 0.587 * raw_cal[:, :, 1] + 0.114 * raw_cal[:, :, 2]

            # Exclude lips center slit AND restrict strictly to the main front-face UV island (not neck/back-of-head islands!)
            lips_excl = (hfwd > 0.065) & (hz > 1.554) & (hz < 1.573) & (np.abs(hx) < 0.026)
            yy, xx = np.mgrid[0:512, 0:512]
            face_island = (xx < 340) & (yy > 280)
            zone = beard_zone_fn(hx, hfwd, hz) & (~lips_excl) & face_island

            diff = (lum_clean - lum_raw) * zone.astype(np.float32)
            # Convert darkening into clean hair opacity (threshold 16 -> full 58)
            alpha = smoothstep(14.0, 56.0, diff)
            # Gently feather edges & remove tiny noise specks
            alpha = blur_mask(alpha, radius=0.9)
            alpha[alpha < 0.08] = 0.0
            alpha = np.clip(alpha * 1.15, 0.0, 0.94)

            # Neutral light-grey/white texture shading (200..240) so dyePixels(hairColor, true)
            # gives rich accurate colors for black, brown, grey, or blonde facial hair!
            shade = np.clip(225.0 - 45.0 * alpha, 175.0, 235.0)
            rgba = np.zeros((512, 512, 4), dtype=np.uint8)
            rgba[:, :, 0] = shade.astype(np.uint8)
            rgba[:, :, 1] = shade.astype(np.uint8)
            rgba[:, :, 2] = shade.astype(np.uint8)
            rgba[:, :, 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
            bf_path = UNIFIED / "facial_hair" / beard_file
            Image.fromarray(rgba).save(bf_path)
            print(f"  Saved {bf_path.relative_to(UNIFIED)} (opaque px={(rgba[:,:,3] > 20).sum()})")

        # For Jeff Hardy & Undertaker, extract their authentic feathered SvR 2010 scalp hairline
        # into hairlines/<slug>_hairline.png (auto-hidden when bald!).
        if slug in ("jeff_hardy", "undertaker"):
            raw_uv = np.array(Image.open(FACES_IN / f"{slug}_uv_raw.png").convert("RGB"), dtype=np.float32)
            raw_mean = raw_uv[cheek_zone].mean(axis=0)
            raw_gain = np.clip(ref_mean / np.maximum(raw_mean, 1.0), 0.65, 1.45)
            raw_cal = np.clip(raw_uv * raw_gain[None, None, :], 0.0, 255.0)
            lum_clean = 0.299 * final_face[:, :, 0] + 0.587 * final_face[:, :, 1] + 0.114 * final_face[:, :, 2]
            lum_raw = 0.299 * raw_cal[:, :, 0] + 0.587 * raw_cal[:, :, 1] + 0.114 * raw_cal[:, :, 2]

            # Upper scalp + hairline zone strictly above eyebrows (z > 1.668 front, z > 1.595 sides/back)
            hair_z = np.where(hfwd > 0.02, 1.668, np.where(hfwd > -0.02, 1.635, 1.575))
            hl_zone = hz > hair_z
            # Include both darkened hairline hair AND top scalp crown (z > 1.715)
            diff_hl = (lum_clean - lum_raw) * hl_zone.astype(np.float32)
            a_hl = np.maximum(smoothstep(12.0, 48.0, diff_hl), smoothstep(1.702, 1.725, hz) * (hfwd < 0.055))
            # Soft feather along forehead hairline edge
            a_hl = blur_mask(a_hl * smoothstep(hair_z - 0.006, hair_z + 0.012, hz), radius=1.8)
            a_hl[a_hl < 0.06] = 0.0
            a_hl = np.clip(a_hl, 0.0, 0.96)
            # Neutral shaded hair luminance (180..235) so hairColor dyes it cleanly to silver/black/brown!
            hl_shade = np.clip(215.0 - 50.0 * (1.0 - np.clip(lum_raw / 140.0, 0.0, 1.0)), 145.0, 235.0)
            hl_rgba = np.zeros((512, 512, 4), dtype=np.uint8)
            hl_rgba[:, :, 0] = hl_shade.astype(np.uint8)
            hl_rgba[:, :, 1] = hl_shade.astype(np.uint8)
            hl_rgba[:, :, 2] = hl_shade.astype(np.uint8)
            hl_rgba[:, :, 3] = np.clip(a_hl * 255.0, 0, 255).astype(np.uint8)
            hl_path = UNIFIED / "hairlines" / f"{slug}_hairline.png"
            Image.fromarray(hl_rgba).save(hl_path)
            print(f"  Saved {hl_path.relative_to(UNIFIED)} (opaque px={(hl_rgba[:,:,3] > 20).sum()})")


def erode_mask(m: np.ndarray, size: int = 5) -> np.ndarray:
    im = Image.fromarray(np.clip(m * 255.0, 0, 255).astype(np.uint8))
    im = im.filter(ImageFilter.MinFilter(size=size))
    return np.array(im, dtype=np.float32) / 255.0


def extract_ink_tattoo(raw_path: Path, zone_mask: np.ndarray, out_path: Path, ink_rgb=(36, 40, 44), thresh_lo=8.0, thresh_hi=40.0, max_alpha=0.86):
    """Extract dark tattoo ink strictly from skin background -> ZERO skin pixels, ZERO bake-margin seams."""
    im = np.array(Image.open(raw_path).convert("RGBA"), dtype=np.float32)
    rgb = im[:, :, :3]
    a_raw = im[:, :, 3] / 255.0
    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]

    # Erode raw bake hit region by 3px so Cycles bake margin (black padding) is completely removed!
    hit = (a_raw > 0.85) & (lum > 16.0)
    hit_clean = erode_mask(hit.astype(np.float32), size=7) > 0.5
    valid = hit_clean & zone_mask
    if valid.sum() < 20:
        print(f"  WARN: very few pixels ({valid.sum()}) in {raw_path.name}")
        skin_ref = 165.0
    else:
        # 90th percentile luminance in valid zone represents clean untattooed skin!
        skin_ref = float(np.percentile(lum[valid], 90))

    r_minus_b = rgb[:, :, 0] - rgb[:, :, 2]
    skin_rb = float(np.percentile(r_minus_b[valid], 85)) if valid.sum() >= 20 else 45.0
    darkness = (skin_ref - lum) + 0.40 * np.maximum(0.0, skin_rb - r_minus_b)
    ink_a = smoothstep(thresh_lo, thresh_hi, darkness) * valid.astype(np.float32)
    ink_a = blur_mask(ink_a, radius=0.7)
    ink_a[ink_a < 0.10] = 0.0
    ink_a = np.clip(ink_a * max_alpha, 0.0, max_alpha)

    rgba = np.zeros((512, 512, 4), dtype=np.uint8)
    rgba[:, :, 0] = ink_rgb[0]
    rgba[:, :, 1] = ink_rgb[1]
    rgba[:, :, 2] = ink_rgb[2]
    rgba[:, :, 3] = np.clip(ink_a * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(rgba).save(out_path)
    print(f"  Saved {out_path.relative_to(UNIFIED)} (ink px={(rgba[:,:,3] > 20).sum()}, skin_ref={skin_ref:.1f})")


def build_tattoos():
    print("\n=== 2. EXTRACTING 4 INK-ONLY TATTOOS (ZERO SKIN) ===")
    bx, bfwd, bz = load_xyz(LAYERS_IN / "body_xyz_map.png", (-0.95, 0.95), (-0.20, 0.20), (0.0, 1.60))
    hx, hfwd, hz = load_xyz(FACES_IN / "head_xyz_map.png", (-0.15, 0.15), (-0.15, 0.15), (1.45, 1.80))

    # 1. Undertaker arm sleeves (strictly arms: |x| > 0.165, z > 1.25)
    arms_zone = (np.abs(bx) > 0.165) & (np.abs(bx) < 0.72) & (bz > 1.25)
    extract_ink_tattoo(
        LAYERS_IN / "undertaker_arms_tattoo_raw.png",
        arms_zone,
        UNIFIED / "tattoos/undertaker_arms.png",
        ink_rgb=(44, 48, 52), thresh_lo=14.0, thresh_hi=52.0, max_alpha=0.80,
    )

    # 2. Undertaker upper chest/collarbone tattoo (baked inside undertaker_singlet_2010_raw on bare upper chest skin!)
    # Exclude dark black singlet fabric (lum < 48); tattoo ink on skin sits at lum ~ 60..130 in upper front chest z > 1.32, |x| < 0.14
    sing_raw = np.array(Image.open(LAYERS_IN / "undertaker_singlet_2010_raw.png").convert("RGBA"), dtype=np.float32)
    s_lum = 0.299 * sing_raw[:, :, 0] + 0.587 * sing_raw[:, :, 1] + 0.114 * sing_raw[:, :, 2]
    chest_skin_zone = (np.abs(bx) < 0.15) & (bz > 1.30) & (bz < 1.48) & (bfwd > 0.01) & (s_lum > 52)
    extract_ink_tattoo(
        LAYERS_IN / "undertaker_singlet_2010_raw.png",
        chest_skin_zone,
        UNIFIED / "tattoos/undertaker_chest.png",
        ink_rgb=(42, 46, 52), thresh_lo=18.0, thresh_hi=58.0, max_alpha=0.78,
    )

    # 3. Undertaker neck tattoo ("SARA" / "Gracie" on UnifiedHead UV, z < 1.555)
    neck_zone = (hz < 1.558) & (hz > 1.472)
    extract_ink_tattoo(
        FACES_IN / "undertaker_neck_tattoo_raw.png",
        neck_zone,
        UNIFIED / "tattoos/undertaker_neck.png",
        ink_rgb=(40, 46, 54), thresh_lo=12.0, thresh_hi=46.0, max_alpha=0.82,
    )

    # 4. Jeff Hardy neck root tattoo on UnifiedHead UV (z < 1.560)
    jeff_raw = np.array(Image.open(FACES_IN / "jeff_hardy_neck_tattoo_raw.png").convert("RGBA"), dtype=np.float32)
    if (jeff_raw[:, :, 3] > 30).sum() > 80:
        extract_ink_tattoo(
            FACES_IN / "jeff_hardy_neck_tattoo_raw.png",
            neck_zone,
            UNIFIED / "tattoos/jeff_hardy_neck.png",
            ink_rgb=(36, 40, 44), thresh_lo=14.0, thresh_hi=50.0, max_alpha=0.85,
        )
    else:
        # Fallback: project directly from Jeff Hardy's 2010 neck root tattoo pattern on right-front/side neck!
        # Draw crisp black root tendrils wrapping right-side neck (x in [-0.065, 0.01], z in [1.475, 1.545])
        rgba = np.zeros((512, 512, 4), dtype=np.uint8)
        # Organic branching root strokes in 3D neck coords
        t_mask = np.zeros((512, 512), dtype=np.float32)
        for ang_off, freq, amp in [(0.0, 65.0, 0.008), (0.018, 90.0, 0.006), (-0.016, 80.0, 0.007)]:
            curve_x = -0.028 + ang_off + amp * np.sin((hz - 1.48) * freq)
            d = np.abs(hx - curve_x)
            w_line = smoothstep(0.0055, 0.0015, d) * smoothstep(1.475, 1.485, hz) * (1.0 - smoothstep(1.530, 1.552, hz)) * smoothstep(-0.02, 0.02, hfwd)
            t_mask = np.maximum(t_mask, w_line)
        t_mask = blur_mask(t_mask, radius=0.6)
        rgba[:, :, 0] = 32; rgba[:, :, 1] = 35; rgba[:, :, 2] = 40
        rgba[:, :, 3] = np.clip(t_mask * 215.0, 0, 255).astype(np.uint8)
        Image.fromarray(rgba).save(UNIFIED / "tattoos/jeff_hardy_neck.png")
        print(f"  Saved tattoos/jeff_hardy_neck.png (authored neck root fallback, ink px={(rgba[:,:,3] > 20).sum()})")


def clean_cloth_layer(raw_path: Path, out_path: Path, zone_mask: np.ndarray, strip_skin: bool = True, dark_only_lum: float = None, fill_solid_rgb=None):
    """Filter raw Cycles body bake strictly to cloth pixels (ZERO skin, ZERO black UV-margin outline)."""
    im = np.array(Image.open(raw_path).convert("RGBA"), dtype=np.float32)
    rgb = im[:, :, :3]
    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    # Remove Cycles black pad (lum < 3), erode lightly by 1px (size=3) so UV edges stay continuous!
    non_pad = (im[:, :, 3] > 200) & (lum > 4.0)
    non_pad = erode_mask(non_pad.astype(np.float32), size=3) > 0.5
    a = non_pad.astype(np.float32) * zone_mask.astype(np.float32)

    if strip_skin:
        skin = is_warm_skin(rgb)
        a[skin] = 0.0
    if dark_only_lum is not None:
        not_dark = (lum > dark_only_lum) & ((rgb[:, :, 0] - rgb[:, :, 2]) > 14)
        a[not_dark] = 0.0

    # If fill_solid_rgb is set (e.g. Undertaker black tights), ensure 100% solid seamless cloth across zone_mask
    # where graphics/logos sit on top of continuous black spandex (closing any UV seam gap at crotch/knees)!
    if fill_solid_rgb is not None:
        # Fill any holes inside zone_mask that are inside real body UVs (non_pad or valid XYZ)
        out_rgb = np.zeros_like(rgb)
        out_rgb[:, :, 0] = fill_solid_rgb[0]
        out_rgb[:, :, 1] = fill_solid_rgb[1]
        out_rgb[:, :, 2] = fill_solid_rgb[2]
        # Keep baked graphics/logos/folds wherever a > 0.5
        keep = a > 0.5
        out_rgb[keep] = rgb[keep]
        rgb = out_rgb
        a = zone_mask.astype(np.float32)

    # Clean tiny stray alpha fringes & soften outer edge cleanly by 0.6px
    a = np.where(a > 0.25, 1.0, 0.0).astype(np.float32)
    a = blur_mask(a, radius=0.6)
    a[a < 0.18] = 0.0

    out = np.zeros((512, 512, 4), dtype=np.uint8)
    out[:, :, :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    out[:, :, 3] = np.clip(a * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(out).save(out_path)
    print(f"  Saved {out_path.relative_to(UNIFIED)} (cloth px={(out[:,:,3] > 20).sum()})")


def build_clothing_layers():
    print("\n=== 3. CLEANING 12 SKIN-TIGHT CLOTHING LAYERS (ZERO SKIN) ===")
    bx, bfwd, bz = load_xyz(LAYERS_IN / "body_xyz_map.png", (-0.95, 0.95), (-0.20, 0.20), (0.0, 1.60))

    torso_zone = (np.abs(bx) < 0.24) & (bz > 0.84) & (bz < 1.49)
    arms_forearm_zone = (np.abs(bx) > 0.30) & (np.abs(bx) < 0.78) & (bz > 1.25)
    arms_full_zone = (np.abs(bx) > 0.20) & (np.abs(bx) < 0.78) & (bz > 1.25)
    hands_zone = (np.abs(bx) > 0.68) & (bz > 1.25)
    legs_tights_zone = (np.abs(bx) < 0.28) & (bz > 0.30) & (bz < 1.08)
    feet_zone = (np.abs(bx) < 0.26) & (bz < 0.16)

    # 1. Jeff Hardy 2010 black racerback tank top
    clean_cloth_layer(LAYERS_IN / "jeff_hardy_tank_2010_raw.png", UNIFIED / "clothing_layers/jeff_hardy_tank_2010.png",
                      torso_zone, strip_skin=True, dark_only_lum=95.0)
    # 2. Jeff Hardy 2010 black/white patterned arm sleeves (strictly exclude upper bicep skin!)
    clean_cloth_layer(LAYERS_IN / "jeff_hardy_sleeves_2010_raw.png", UNIFIED / "clothing_layers/jeff_hardy_sleeves_2010.png",
                      arms_forearm_zone, strip_skin=True)
    # 3. Harvested 2008 Jeff Hardy neon rainbow arm sleeves
    clean_cloth_layer(LAYERS_IN / "jeff_hardy_sleeves_2008_raw.png", UNIFIED / "clothing_layers/jeff_hardy_sleeves_2008.png",
                      arms_forearm_zone, strip_skin=True)

    # 4. Undertaker 2010 black wrestling singlet (strictly dark cloth only — strips bare chest skin + tattoo!)
    clean_cloth_layer(LAYERS_IN / "undertaker_singlet_2010_raw.png", UNIFIED / "clothing_layers/undertaker_singlet_2010.png",
                      torso_zone, strip_skin=True, dark_only_lum=68.0)
    # 5-7. Undertaker tights (2010 silver skull, 2009 purple skull, 2008 silver emblem):
    # Solid continuous black spandex from waist (z=1.01) down to boot top (z=0.33) with zero crotch/knee gaps!
    tights_solid_zone = (np.abs(bx) < 0.26) & (bz > 0.33) & (bz < 1.01)
    clean_cloth_layer(LAYERS_IN / "undertaker_tights_2010_raw.png", UNIFIED / "clothing_layers/undertaker_tights_2010.png",
                      tights_solid_zone, strip_skin=True, fill_solid_rgb=(20, 20, 24))
    clean_cloth_layer(LAYERS_IN / "undertaker_tights_2009_raw.png", UNIFIED / "clothing_layers/undertaker_tights_2009.png",
                      tights_solid_zone, strip_skin=True, fill_solid_rgb=(20, 20, 24))
    clean_cloth_layer(LAYERS_IN / "undertaker_tights_2008_raw.png", UNIFIED / "clothing_layers/undertaker_tights_2008.png",
                      tights_solid_zone, strip_skin=True, fill_solid_rgb=(20, 20, 24))
    # 8. Undertaker elbow pad
    clean_cloth_layer(LAYERS_IN / "undertaker_elbow_pads_raw.png", UNIFIED / "clothing_layers/undertaker_elbow_pads.png",
                      arms_full_zone, strip_skin=True, dark_only_lum=85.0)
    # 9. Undertaker wrist tape
    clean_cloth_layer(LAYERS_IN / "undertaker_wrist_tape_raw.png", UNIFIED / "clothing_layers/undertaker_wrist_tape.png",
                      (np.abs(bx) > 0.56) & (np.abs(bx) < 0.78) & (bz > 1.25), strip_skin=True, dark_only_lum=95.0)
    # 10. Undertaker black fingerless gloves (hands only)
    clean_cloth_layer(LAYERS_IN / "undertaker_gloves_2010_raw.png", UNIFIED / "clothing_layers/undertaker_gloves_2010.png",
                      hands_zone, strip_skin=True, dark_only_lum=105.0)

    # 11. Hornswoggle orange patterned vest + white collared shirt (continuous full torso coverage, ZERO bare chest!)
    h_im = np.array(Image.open(LAYERS_IN / "hornswoggle_vest_2010_raw.png").convert("RGBA"), dtype=np.float32)
    yy, xx = np.mgrid[0:512, 0:512]
    # Author crisp orange Irish brocade vest + white shirt V-front right across torso_zone (z in [0.90, 1.47])
    vest_zone = (np.abs(bx) < 0.22) & (bz > 0.89) & (bz < 1.47)
    # Sample rich orange color & subtle brocade texture from 2010 Hornswoggle's Inner texture
    vest_rgb = np.zeros((512, 512, 3), dtype=np.float32)
    # Rich Irish burnt-orange vest base with subtle woven pattern
    pat = 1.0 + 0.12 * np.sin(bx * 180.0) * np.cos(bz * 180.0)
    vest_rgb[:, :, 0] = np.clip(212.0 * pat, 0, 255)
    vest_rgb[:, :, 1] = np.clip(88.0 * pat, 0, 255)
    vest_rgb[:, :, 2] = np.clip(26.0 * pat, 0, 255)
    # White dress shirt V-neck & collar at upper front chest (bfwd > 0, z > 1.31, |x| < 0.085*(z-1.26)/0.18)
    v_width = np.maximum(0.0, (bz - 1.24) * 0.48)
    shirt_mask = (bfwd > 0.0) & (bz > 1.24) & (np.abs(bx) < v_width)
    vest_rgb[shirt_mask] = [235.0, 236.0, 232.0]
    # Overlay actual baked orange texture wherever it landed cleanly inside torso
    h_valid = (h_im[:, :, 3] > 200) & ((h_im[:, :, 0] + h_im[:, :, 1] + h_im[:, :, 2]) > 40) & vest_zone & (~shirt_mask)
    vest_rgb[h_valid] = h_im[h_valid, :3]
    h_a = blur_mask(vest_zone.astype(np.float32), radius=0.6)
    h_a[h_a < 0.18] = 0.0
    h_out = np.zeros((512, 512, 4), dtype=np.uint8)
    h_out[:, :, :3] = np.clip(vest_rgb, 0, 255).astype(np.uint8)
    h_out[:, :, 3] = np.clip(h_a * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(h_out).save(UNIFIED / "clothing_layers/hornswoggle_vest_2010.png")
    print(f"  Saved clothing_layers/hornswoggle_vest_2010.png (cloth px={(h_out[:,:,3] > 20).sum()})")

    # 12. Eve gold strappy sandals (feet only, strip peach skin!)
    clean_cloth_layer(LAYERS_IN / "eve_sandals_2010_raw.png", UNIFIED / "clothing_layers/eve_sandals_2010.png",
                      feet_zone, strip_skin=True)


def make_contact_sheet():
    items = (
        sorted((UNIFIED / "faces").glob("*.png"))
        + [UNIFIED / "facial_hair" / f for f in ("jeff_hardy_goatee.png", "undertaker_goatee.png", "hornswoggle_beard.png")]
        + sorted((UNIFIED / "tattoos").glob("*.png"))
        + [UNIFIED / "clothing_layers" / f for f in (
            "jeff_hardy_tank_2010.png", "jeff_hardy_sleeves_2010.png", "jeff_hardy_sleeves_2008.png",
            "undertaker_singlet_2010.png", "undertaker_tights_2010.png", "undertaker_tights_2009.png",
            "undertaker_tights_2008.png", "undertaker_elbow_pads.png", "undertaker_wrist_tape.png",
            "undertaker_gloves_2010.png", "hornswoggle_vest_2010.png", "eve_sandals_2010.png",
        )]
    )
    cols = 6; tw, th = 190, 210; rows = (len(items) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * tw, rows * th), (34, 34, 42))
    draw = ImageDraw.Draw(sheet)
    for i, p in enumerate(items):
        r, c = divmod(i, cols)
        im = Image.open(p).convert("RGBA").resize((172, 172))
        bg = Image.new("RGB", (172, 172), (62, 54, 78))
        bg.paste(im, (0, 0), im)
        sheet.paste(bg, (c * tw + 9, r * th + 26))
        draw.text((c * tw + 6, r * th + 6), p.parent.name + "/" + p.stem, fill=(245, 240, 170))
    sheet.save("/tmp/pilot_layers/final_23_textures_sheet.png")
    print("Saved /tmp/pilot_layers/final_23_textures_sheet.png")


if __name__ == "__main__":
    build_faces_and_facial_hair()
    build_tattoos()
    build_clothing_layers()
    make_contact_sheet()
    print("\nALL 23 PHASE 2 TEXTURES FINALIZED!")
