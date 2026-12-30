#!/usr/bin/env python3
"""
Generate Phase 1.5 unified texture maps & starter 512x512 face/body overlays:
  1. Muscle Definition body skins:
     - textures/base_body_skin_soft.png & base_body_skin_ripped.png (Male)
     - textures/base_body_skin_female_soft.png & base_body_skin_female_ripped.png (Female)
  2. Lip color mask:
     - textures/base_head_lip_mask.png (512x512 grayscale)
  3. Eyebrow-free base heads (preserving natural brow-bone shading & pores, zero double brows)
     + 5 starter dyeable eyebrow layers in eyebrows/*.png
  4. 4 starter eye types in eyes/*.png (256x256)
  5. 3 starter eyelash layers in eyelashes/*.png (512x512, dyeable)
  6. 4 starter makeup layers in makeup/*.png (512x512, dyeable)
  7. 4 starter facial hair layers in facial_hair/*.png (512x512, dyeable)
  8. 2 starter facepaint layers in facepaint/*.png (512x512, dyeable)
"""

import json, math
import numpy as np
from pathlib import Path
from PIL import Image, ImageFilter

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
TEX = UNIFIED / "textures"

# Ensure subdirectories exist
for sub in ("eyes", "eyebrows", "eyelashes", "makeup", "facial_hair", "facepaint"):
    (UNIFIED / sub).mkdir(parents=True, exist_ok=True)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / max(e1 - e0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def gauss(x, c, s):
    return np.exp(-0.5 * ((x - c) / max(s, 1e-6)) ** 2)


def dilate_rgb(rgb, valid_mask, iters=16):
    out = rgb.copy()
    mask = valid_mask.copy()
    for _ in range(iters):
        if mask.all(): break
        acc = np.zeros_like(out)
        cnt = np.zeros(mask.shape, dtype=np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0: continue
                w = 1.0 if (dx == 0 or dy == 0) else 0.7071
                sy = slice(max(0, -dy), out.shape[0] - max(0, dy))
                sx = slice(max(0, -dx), out.shape[1] - max(0, dx))
                ty = slice(max(0, dy), out.shape[0] - max(0, -dy))
                tx = slice(max(0, dx), out.shape[1] - max(0, -dx))
                m = mask[sy, sx].astype(np.float32) * w
                acc[ty, tx] += out[sy, sx] * m[:, :, None]
                cnt[ty, tx] += m
        fill = (~mask) & (cnt > 0)
        if not fill.any(): break
        out[fill] = acc[fill] / cnt[fill, None]
        mask[fill] = True
    return out


def rasterize_npz_512(npz_path: Path):
    """Rasterize mesh triangles (Blender Z-up world coords from ortho_phase1_polish) into 512x512 UV space."""
    mesh = np.load(str(npz_path))
    v_pos, v_nrm, v_uv = mesh["pos"], mesh["nrm"], mesh["uv"]
    RES = 512
    pos = np.zeros((RES, RES, 3), dtype=np.float32)
    nrm = np.zeros((RES, RES, 3), dtype=np.float32)
    cov = np.zeros((RES, RES), dtype=bool)
    for fi in range(len(v_pos)):
        uv = v_uv[fi]
        px = uv[:, 0] * RES
        py = (1.0 - uv[:, 1]) * RES
        x0 = max(0, int(math.floor(px.min())) - 1)
        x1 = min(RES - 1, int(math.ceil(px.max())) + 1)
        y0 = max(0, int(math.floor(py.min())) - 1)
        y1 = min(RES - 1, int(math.ceil(py.max())) + 1)
        if x1 < x0 or y1 < y0: continue
        xs = np.arange(x0, x1 + 1, dtype=np.float32) + 0.5
        ys = np.arange(y0, y1 + 1, dtype=np.float32) + 0.5
        gx, gy = np.meshgrid(xs, ys)
        ax, ay = px[0], py[0]; bx, by = px[1], py[1]; cx, cy = px[2], py[2]
        denom = (by - cy)*(ax - cx) + (cx - bx)*(ay - cy)
        if abs(denom) < 1e-8: continue
        w0 = ((by - cy)*(gx - cx) + (cx - bx)*(gy - cy)) / denom
        w1 = ((cy - ay)*(gx - cx) + (ax - cx)*(gy - cy)) / denom
        w2 = 1.0 - w0 - w1
        ins = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
        if not ins.any(): continue
        p = w0[ins, None]*v_pos[fi,0] + w1[ins, None]*v_pos[fi,1] + w2[ins, None]*v_pos[fi,2]
        n = w0[ins, None]*v_nrm[fi,0] + w1[ins, None]*v_nrm[fi,1] + w2[ins, None]*v_nrm[fi,2]
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-6)
        cov[y0:y1+1, x0:x1+1][ins] = True
        pos[y0:y1+1, x0:x1+1][ins] = p
        nrm[y0:y1+1, x0:x1+1][ins] = n
    return pos, nrm, cov


# =============================================================================
# 1. MUSCLE DEFINITION MAPS (Soft -100 & Ripped +100 for Male & Female!)
# =============================================================================
def build_muscle_variants(src_path: Path, body_pos, body_cov, soft_out: Path, ripped_out: Path, is_female=False):
    im = Image.open(src_path).convert("RGB")
    arr = np.array(im, dtype=np.float32)

    # Low-frequency smooth skin (preserves overall skin tone & collar, dissolves sharp abs/vein/rib lines)
    low = np.array(im.filter(ImageFilter.GaussianBlur(radius=11 if not is_female else 9)), dtype=np.float32)
    mid = np.array(im.filter(ImageFilter.GaussianBlur(radius=4)), dtype=np.float32)
    high = arr - mid  # micro-pore skin texture (preserve!)
    muscle_band = mid - low  # exact mid-frequency muscle definition!

    # Protect neck collar (z > 1.40), hands (|x| > 0.62), feet (z < 0.11), and nipples (front chest spots)
    x = body_pos[:, :, 0]
    y = body_pos[:, :, 1]
    z = body_pos[:, :, 2]
    protect = (
        smoothstep(1.38, 1.43, z)
        + smoothstep(0.58, 0.65, np.abs(x))
        + (1.0 - smoothstep(0.08, 0.14, z))
    )
    # Keep belly button visible even on soft!
    navel = gauss(x, 0.0, 0.020) * gauss(z, 1.095 if not is_female else 1.065, 0.020) * smoothstep(-0.04, -0.09, y)
    # Keep male nipples intact on soft & ripped
    if not is_female:
        nips = gauss(np.abs(x), 0.105, 0.022) * gauss(z, 1.285, 0.022) * smoothstep(-0.04, -0.09, y)
        protect = np.clip(protect + navel * 0.75 + nips * 0.85, 0.0, 1.0)
    else:
        protect = np.clip(protect + navel * 0.75, 0.0, 1.0)

    effect = np.where(body_cov, 1.0 - protect, 0.0)[:, :, None]

    # SOFT (-100): smooth away 75% of sharp muscle cuts while keeping smooth living skin pores & natural shading
    soft = arr - muscle_band * (0.76 * effect) - high * (0.20 * effect)
    # RIPPED (+100): deepen muscle valleys & crisp separation (warmer darks, highlight-capped so Fair skin never clips!)
    dark_boost = np.minimum(muscle_band, 0.0) * (0.85 if not is_female else 0.72)
    light_boost = np.maximum(muscle_band, 0.0) * (0.35 if not is_female else 0.28)
    ripped = arr + (dark_boost + light_boost) * effect + high * (0.22 * effect)

    # Dilate margins cleanly from eroded interior so UV seams have ZERO dark border line!
    cov_er = np.array(Image.fromarray((body_cov.astype(np.uint8) * 255)).filter(ImageFilter.MinFilter(3))) > 128
    soft_d = dilate_rgb(np.clip(soft, 28, 224), cov_er, iters=24)
    ripped_d = dilate_rgb(np.clip(ripped, 22, 222), cov_er, iters=24)
    # Fill any far background with mean skin tone
    bg_col = arr[body_cov].mean(axis=0)
    soft_d[soft_d.sum(axis=2) < 1.0] = bg_col
    ripped_d[ripped_d.sum(axis=2) < 1.0] = bg_col

    Image.fromarray(np.clip(soft_d, 0, 255).astype(np.uint8)).save(str(soft_out))
    Image.fromarray(np.clip(ripped_d, 0, 255).astype(np.uint8)).save(str(ripped_out))
    print(f"Saved muscle maps: {soft_out.name} & {ripped_out.name}")


# =============================================================================
# 2. HEAD OVERLAYS (Lip Mask, Brow-Free Heads + 5 Eyebrows, 3 Lashes, 4 Makeup, 4 Facial Hair, 2 Facepaint)
# =============================================================================
def save_rgba(rgb_or_col, alpha, path: Path):
    """Save 512x512 transparent RGBA PNG with zeroed RGB where alpha==0."""
    a = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    if np.ndim(rgb_or_col) == 1:
        r = np.zeros((512, 512, 3), dtype=np.uint8)
        r[:, :] = np.clip(rgb_or_col, 0, 255).astype(np.uint8)
    else:
        r = np.clip(rgb_or_col, 0, 255).astype(np.uint8)
    out = np.dstack([r, a])
    out[a == 0] = 0
    Image.fromarray(out, "RGBA").save(str(path))


def build_head_overlays(h_pos, h_nrm, h_cov):
    # Blender Z-up coords on UnifiedHead: X left/right, Y front(-) / back(+), Z up
    # Use fwd = -y so positive fwd means FRONT of face!
    x = h_pos[:, :, 0]
    fwd = -h_pos[:, :, 1]
    z = h_pos[:, :, 2]
    ax = np.abs(x)
    front = smoothstep(0.035, 0.068, fwd) * h_cov.astype(np.float32)

    # 2a. Lip Color Mask (textures/base_head_lip_mask.png)
    # Mouth center in Blender Z-up: fwd ~ 0.088, z ~ 1.568, |x| <= 0.025
    lip_w = (
        np.exp(-0.5 * ((ax / 0.020) ** 2 + ((z - 1.5685) / 0.0075) ** 2))
        * smoothstep(0.072, 0.083, fwd)
        * h_cov.astype(np.float32)
    )
    # Sharpen Cupid's bow & lower lip contour cleanly (exclude inner mouth bag in bottom-left UV corner)
    lip_shape = smoothstep(0.28, 0.62, lip_w)
    lip_shape[450:, :80] = 0.0
    Image.fromarray(np.clip(lip_shape * 255.0, 0, 255).astype(np.uint8), "L").save(str(TEX / "base_head_lip_mask.png"))
    print("Saved textures/base_head_lip_mask.png", int((lip_shape > 0.3).sum()), "lip px")

    # 2b. Clean Eyebrow Removal on base_head_skin.png & base_head_skin_female.png!
    # Brow ridge in Blender Z-up: |x| in [0.011, 0.056], z in [1.652, 1.669], fwd > 0.055
    brow_zone = (
        smoothstep(0.009, 0.015, ax)
        * (1.0 - smoothstep(0.052, 0.060, ax))
        * gauss(z, 1.6605, 0.0075)
        * smoothstep(0.052, 0.072, fwd)
        * h_cov.astype(np.float32)
    )
    brow_mask = brow_zone > 0.20

    # Cleanly strip baked eyebrows while preserving surrounding forehead & brow-bone skin pores!
    for head_file in ("base_head_skin.png", "base_head_skin_female.png"):
        hp = TEX / head_file
        orig = np.array(Image.open(hp).convert("RGB"), dtype=np.float32)
        valid = h_cov & (~brow_mask)
        filled = dilate_rgb(orig, valid, iters=24)
        # Smooth the filled brow patch so the brow ridge blends invisibly with forehead skin
        filled = np.array(Image.fromarray(np.clip(filled, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=4)), dtype=np.float32)
        rng = np.random.default_rng(77)
        grain = rng.normal(0.0, 1.4, orig.shape[:2] + (1,)).astype(np.float32)
        w_blend = smoothstep(0.14, 0.48, brow_zone)[:, :, None]
        clean = orig * (1.0 - w_blend) + (filled + grain) * w_blend
        clean = dilate_rgb(np.clip(clean, 0, 255), h_cov, iters=12)
        Image.fromarray(np.clip(clean, 0, 255).astype(np.uint8)).save(str(hp))
        print(f"Cleaned baked eyebrows from {head_file} ({brow_mask.sum()} px inpainted)")

    # 2c. 5 Starter Dyeable Eyebrows (neutral light base RGB ~210 so ANY hairColor/eyebrowsColor dyes them cleanly!)
    rng_b = np.random.default_rng(2025)
    hair_grain = 0.80 + 0.20 * np.clip(rng_b.normal(0.5, 0.35, (512, 512)), 0.0, 1.0)
    t_b = np.clip((ax - 0.012) / 0.043, 0.0, 1.0)
    end_taper = smoothstep(0.0, 0.14, t_b) * (1.0 - smoothstep(0.76, 1.0, t_b))
    brow_rgb = np.stack([210 * hair_grain, 205 * hair_grain, 200 * hair_grain], axis=2)

    brow_defs = [
        ("brows_natural", 1.6565 + 0.0040 * np.sin(t_b * math.pi * 0.85), 0.0033 * (1.0 - 0.35 * t_b), 0.78),
        ("brows_thick",   1.6565 + 0.0028 * np.sin(t_b * math.pi * 0.80), 0.0048 * (1.0 - 0.22 * t_b), 0.88),
        ("brows_arched",  1.6558 + 0.0072 * np.sin((t_b ** 0.85) * math.pi), 0.0027 * (1.0 - 0.45 * t_b), 0.84),
        ("brows_thin",    1.6570 + 0.0042 * np.sin(t_b * math.pi * 0.88), 0.0020 * (1.0 - 0.40 * t_b), 0.80),
        ("brows_fierce",  1.6538 + 0.0088 * t_b - 0.0022 * (t_b ** 2),    0.0039 * (1.0 - 0.30 * t_b), 0.86),
    ]
    for bid, z_curve, half_h, op in brow_defs:
        a = np.exp(-0.5 * ((z - z_curve) / np.maximum(half_h, 0.001)) ** 2) * end_taper * smoothstep(0.055, 0.072, fwd) * h_cov
        a = smoothstep(0.18, 0.65, a) * op * (0.78 + 0.22 * hair_grain)
        save_rgba(brow_rgb, a, UNIFIED / "eyebrows" / f"{bid}.png")
    print("Saved 5 starter dyeable eyebrow layers")

    # 2d. 3 Starter Dyeable Eyelashes (upper & lower eyelid rim around eye center +-0.0324, z=1.6393, fwd=0.0658)
    dx_e = ax - 0.0324
    t_e = np.clip((dx_e + 0.015) / 0.030, 0.0, 1.0)
    z_up = 1.6442 + 0.0032 * np.sin(t_e * math.pi)
    z_lo = 1.6338 - 0.0018 * np.sin(t_e * math.pi)
    e_span = smoothstep(0.0, 0.12, t_e) * (1.0 - smoothstep(0.88, 1.0, t_e)) * smoothstep(0.058, 0.072, fwd) * h_cov
    lash_rgb = np.array([200, 198, 196], dtype=np.float32)
    for lid, up_h, lo_h, wing, op in [
        ("lashes_natural",  0.0018, 0.0011, 0.000, 0.62),
        ("lashes_full",     0.0028, 0.0016, 0.003, 0.84),
        ("lashes_dramatic", 0.0040, 0.0020, 0.007, 0.94),
    ]:
        a_up = np.exp(-0.5 * ((z - z_up) / up_h) ** 2) * e_span
        a_lo = np.exp(-0.5 * ((z - z_lo) / lo_h) ** 2) * e_span * 0.55
        a_wing = 0.0
        if wing > 0:
            a_wing = np.exp(-0.5 * (((dx_e - (0.015 + wing*0.5)) / (wing*0.7)) ** 2 + ((z - (1.6455 + wing*0.3)) / 0.0022) ** 2)) * smoothstep(0.054, 0.068, fwd) * h_cov
        a = np.clip(np.maximum(np.maximum(a_up, a_lo), a_wing), 0.0, 1.0) * op
        save_rgba(lash_rgb, a, UNIFIED / "eyelashes" / f"{lid}.png")
    print("Saved 3 starter eyelash layers")

    # 2e. 4 Starter Makeup Layers (eye shadow, blush, winged liner, glam)
    a_smoky = np.exp(-0.5 * (((dx_e - 0.002) / 0.017) ** 2 + ((z - 1.648) / 0.0075) ** 2)) * smoothstep(0.054, 0.070, fwd) * h_cov * 0.58
    save_rgba(np.array([75, 58, 82]), a_smoky, UNIFIED / "makeup/makeup_smoky_eyes.png")
    a_blush = np.exp(-0.5 * (((ax - 0.044) / 0.018) ** 2 + ((z - 1.606) / 0.015) ** 2)) * smoothstep(0.045, 0.068, fwd) * h_cov * 0.36
    save_rgba(np.array([218, 108, 112]), a_blush, UNIFIED / "makeup/makeup_rosy_blush.png")
    a_liner = np.clip(
        np.exp(-0.5 * ((z - z_up) / 0.0022) ** 2) * e_span * 0.90 +
        np.exp(-0.5 * (((dx_e - 0.019) / 0.0055) ** 2 + ((z - 1.647) / 0.0018) ** 2)) * smoothstep(0.054, 0.068, fwd) * h_cov * 0.85,
        0.0, 1.0,
    )
    save_rgba(np.array([24, 22, 26]), a_liner, UNIFIED / "makeup/makeup_winged_liner.png")
    glam_a = np.clip(a_blush + a_smoky + a_liner, 0.0, 0.92)
    w_tot = np.maximum(a_blush + a_smoky + a_liner, 1e-5)
    glam_rgb = (
        a_blush[:, :, None] * np.array([218, 108, 112]) +
        a_smoky[:, :, None] * np.array([98, 66, 92]) +
        a_liner[:, :, None] * np.array([22, 20, 24])
    ) / w_tot[:, :, None]
    save_rgba(glam_rgb, glam_a, UNIFIED / "makeup/makeup_glam.png")
    print("Saved 4 starter makeup layers")

    # 2f. 4 Starter Dyeable Facial Hair Layers
    fh_grain = 0.72 + 0.28 * np.clip(rng_b.normal(0.5, 0.4, (512, 512)), 0.0, 1.0)
    fh_rgb = np.stack([205 * fh_grain, 202 * fh_grain, 198 * fh_grain], axis=2)
    not_lips = 1.0 - smoothstep(0.25, 0.55, lip_w)
    jaw_zone = smoothstep(1.515, 1.535, z) * (1.0 - smoothstep(1.588, 1.608, z)) * smoothstep(0.015, 0.048, fwd) * h_cov
    a_stub = jaw_zone * (1.0 - smoothstep(0.056, 0.072, ax)) * not_lips * 0.34 * fh_grain
    save_rgba(fh_rgb, a_stub, UNIFIED / "facial_hair/stubble_light.png")
    stache = np.exp(-0.5 * ((ax / 0.024) ** 2 + ((z - 1.580) / 0.0055) ** 2)) * smoothstep(0.068, 0.082, fwd) * h_cov
    chin_b = np.exp(-0.5 * ((ax / 0.024) ** 2 + ((z - 1.542) / 0.018) ** 2)) * smoothstep(0.052, 0.072, fwd) * h_cov
    conn = np.exp(-0.5 * (((ax - 0.022) / 0.0055) ** 2 + ((z - 1.564) / 0.015) ** 2)) * smoothstep(0.062, 0.076, fwd) * h_cov
    a_goat = smoothstep(0.22, 0.58, np.maximum(np.maximum(stache, chin_b), conn)) * not_lips * 0.86 * (0.76 + 0.24 * fh_grain)
    save_rgba(fh_rgb, a_goat, UNIFIED / "facial_hair/goatee_classic.png")
    sideburn = smoothstep(0.048, 0.058, ax) * (1.0 - smoothstep(0.070, 0.078, ax)) * smoothstep(1.555, 1.575, z) * (1.0 - smoothstep(1.622, 1.638, z)) * smoothstep(0.022, 0.045, fwd) * h_cov
    a_beard = smoothstep(0.20, 0.55, np.maximum(jaw_zone * (1.0 - smoothstep(0.062, 0.075, ax)), np.maximum(stache, sideburn))) * not_lips * 0.90 * (0.75 + 0.25 * fh_grain)
    save_rgba(fh_rgb, a_beard, UNIFIED / "facial_hair/beard_full.png")
    hbar = np.exp(-0.5 * (((ax - 0.025) / 0.0055) ** 2 + ((z - 1.565) / 0.016) ** 2)) * smoothstep(0.062, 0.076, fwd) * h_cov
    a_must = smoothstep(0.22, 0.58, np.maximum(stache, hbar)) * not_lips * 0.88 * (0.76 + 0.24 * fh_grain)
    save_rgba(fh_rgb, a_must, UNIFIED / "facial_hair/mustache_handlebar.png")
    print("Saved 4 starter facial hair layers")

    # 2g. 2 Starter Facepaint Layers (Warrior Stripes & Classic Crow!)
    s1 = gauss(z, 1.612, 0.0065) * smoothstep(0.022, 0.028, ax) * (1.0 - smoothstep(0.065, 0.074, ax))
    s2 = gauss(z, 1.594, 0.0055) * smoothstep(0.026, 0.032, ax) * (1.0 - smoothstep(0.060, 0.068, ax))
    s3 = gauss(ax, 0.0, 0.0055) * smoothstep(1.648, 1.656, z) * (1.0 - smoothstep(1.682, 1.692, z))
    a_war = smoothstep(0.28, 0.60, np.maximum(np.maximum(s1, s2), s3)) * smoothstep(0.040, 0.064, fwd) * h_cov * 0.90
    save_rgba(np.array([225, 225, 225]), a_war, UNIFIED / "facepaint/warrior_stripes.png")

    face_m = smoothstep(1.525, 1.545, z) * (1.0 - smoothstep(1.678, 1.696, z)) * (1.0 - smoothstep(0.064, 0.076, ax)) * smoothstep(0.040, 0.065, fwd) * h_cov
    eye_spike = (
        np.exp(-0.5 * ((dx_e / 0.015) ** 2 + ((z - 1.639) / 0.009) ** 2))
        + np.exp(-0.5 * ((dx_e / 0.0045) ** 2 + ((z - 1.662) / 0.016) ** 2))
        + np.exp(-0.5 * ((dx_e / 0.0045) ** 2 + ((z - 1.615) / 0.018) ** 2))
    )
    mouth_mark = np.exp(-0.5 * (((ax - 0.026) / 0.007) ** 2 + ((z - 1.568) / 0.005) ** 2))
    black_m = smoothstep(0.32, 0.58, np.maximum(eye_spike, mouth_mark))
    crow_rgb = np.where(black_m[:, :, None] > 0.5, np.array([22, 22, 24]), np.array([232, 232, 236]))
    save_rgba(crow_rgb, face_m * 0.90, UNIFIED / "facepaint/crow_classic.png")
    print("Saved 2 starter facepaint layers")


# =============================================================================
# 3. 4 STARTER EYE TYPES (256x256 in eyes/*.png)
# =============================================================================
def build_eye_types():
    base = np.array(Image.open(TEX / "base_eyes.png").convert("RGB"), dtype=np.float32)
    # 1. eye_realistic = exact copy of base_eyes.png
    Image.fromarray(base.astype(np.uint8)).save(str(UNIFIED / "eyes/eye_realistic.png"))

    H, W, _ = base.shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    # Measure exact iris center (darkest pupil centroid) on base_eyes.png!
    lum = base.mean(axis=2)
    py, px = np.where(lum < 45)
    cy = float(py.mean()) if len(py) else H * 0.5
    cx = float(px.mean()) if len(px) else W * 0.5
    dx = (xx - cx) / W
    dy = (yy - cy) / H
    r = np.sqrt(dx * dx + dy * dy)
    ang = np.arctan2(dy, dx)

    # 2. eye_intense: crisper dark limbal ring + bright radial iris fibers
    intense = base.copy()
    iris_m = (r > 0.055) & (r < 0.175)
    fibers = 0.85 + 0.30 * (0.5 + 0.5 * np.sin(ang * 28.0) * np.cos(r * 90.0))
    limbal = 1.0 - 0.55 * gauss(r, 0.165, 0.015)
    intense[iris_m] = np.clip(intense[iris_m] * fibers[iris_m, None] * limbal[iris_m, None] * 1.12, 0, 255)
    Image.fromarray(intense.astype(np.uint8)).save(str(UNIFIED / "eyes/eye_intense.png"))

    # 3. eye_whiteout: Undertaker ghostly pale/white iris & faint pupil
    whiteout = base.copy()
    w_m = r < 0.185
    pale = np.array([222, 226, 232], dtype=np.float32)
    faint_ring = 1.0 - 0.16 * gauss(r, 0.155, 0.018)
    whiteout[w_m] = np.clip(pale * faint_ring[w_m, None], 0, 255)
    Image.fromarray(whiteout.astype(np.uint8)).save(str(UNIFIED / "eyes/eye_whiteout.png"))

    # 4. eye_cat: vertical feline slit pupil inside golden-tinted iris (still dyeable via tintEyePixels!)
    cat = base.copy()
    in_iris = r < 0.175
    slit = (np.abs(dx) < 0.022 * np.clip(1.0 - (dy / 0.135) ** 2, 0.0, 1.0)) & (np.abs(dy) < 0.135)
    cat_iris = np.array([150, 175, 195], dtype=np.float32) * (0.9 + 0.2 * np.sin(ang * 18.0))[:, :, None]
    cat[in_iris] = np.clip(cat_iris[in_iris], 0, 255)
    cat[slit] = [14, 14, 16]
    # Preserve crisp catchlight dot
    catch = ((dx - 0.055) ** 2 + (dy + 0.055) ** 2) < 0.018 ** 2
    cat[catch] = [245, 248, 252]
    Image.fromarray(cat.astype(np.uint8)).save(str(UNIFIED / "eyes/eye_cat.png"))
    print("Saved 4 starter eye types in eyes/")


if __name__ == "__main__":
    print("=== Generating Phase 1.5 Muscle Definition Maps & Face Overlays ===")
    mb_pos, _, mb_cov = rasterize_npz_512(Path("/tmp/ortho_hhh/unified_body_mesh.npz"))
    fb_pos, _, fb_cov = rasterize_npz_512(Path("/tmp/ortho_phase1_polish/female_body_mesh.npz"))
    mh_pos, mh_nrm, mh_cov = rasterize_npz_512(Path("/tmp/ortho_phase1_polish/male_head_mesh.npz"))

    build_muscle_variants(TEX / "base_body_skin.png", mb_pos, mb_cov,
                          TEX / "base_body_skin_soft.png", TEX / "base_body_skin_ripped.png", is_female=False)
    build_muscle_variants(TEX / "base_body_skin_female.png", fb_pos, fb_cov,
                          TEX / "base_body_skin_female_soft.png", TEX / "base_body_skin_female_ripped.png", is_female=True)
    build_head_overlays(mh_pos, mh_nrm, mh_cov)
    build_eye_types()
    print("ALL PHASE 1.5 TEXTURES & STARTER OVERLAYS GENERATED!")
