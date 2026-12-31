#!/usr/bin/env python3
"""
High-Poly Cycles Texture Finalizer (System Python with PIL/NumPy) for Undertaker & Jeff Hardy.

Reads raw 512x512 Cycles bakes from /tmp/hp_rebake/ and writes clean, modular, swappable
512x512 PNGs into public/assets/characters/creator2/unified/:
  - faces/undertaker.png, faces/jeff_hardy.png            (clean-shaven, hairless, lip-tuck darkened, collar-locked)
  - facial_hair/undertaker_goatee.png, jeff_hardy_goatee.png (neutral dyeable facial hair overlay)
  - hairlines/undertaker_hairline.png, jeff_hardy_hairline.png (neutral dyeable scalp hairline, hidden when bald)
  - tattoos/undertaker_neck.png, jeff_hardy_neck.png, undertaker_arms.png, undertaker_chest.png (ink-only, zero skin)
  - clothing_layers/undertaker_{singlet_2010,tights_2010,elbow_pads,wrist_tape,gloves_2010}.png
  - clothing_layers/jeff_hardy_{tank_2010,sleeves_2010}.png
Also writes /tmp/hp_rebake/contact_sheet.png for visual QA.
"""

from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from hairline_shapes import HAIRLINES

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
IN_DIR = Path("/tmp/hp_rebake")


def smoothstep(e0, e1, x):
    """Works cleanly for both ascending (e0 < e1) and descending (e0 > e1) edges."""
    lo = np.minimum(e0, e1)
    hi = np.maximum(e0, e1)
    t = np.clip((x - lo) / np.maximum(hi - lo, 1e-6), 0.0, 1.0)
    s = t * t * (3.0 - 2.0 * t)
    return np.where(e0 <= e1, s, 1.0 - s)


def load_xyz(path: Path, x_range, y_range, z_range):
    exact = path.with_suffix(".npy")
    if exact.exists():
        lin = np.load(exact)
    else:
        srgb = np.array(Image.open(path).convert("RGB"), dtype=np.float32) / 255.0
        lin = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)
    x = lin[:, :, 0] * (x_range[1] - x_range[0]) + x_range[0]
    fwd = lin[:, :, 1] * (y_range[1] - y_range[0]) + y_range[0]
    z = lin[:, :, 2] * (z_range[1] - z_range[0]) + z_range[0]
    return x, fwd, z


def load_mask(path: Path) -> np.ndarray:
    arr = np.array(Image.open(path).convert("L"), dtype=np.float32) / 255.0
    return arr


def blur_mask(m: np.ndarray, radius: float = 1.5) -> np.ndarray:
    im = Image.fromarray(np.clip(m * 255.0, 0, 255).astype(np.uint8))
    im = im.filter(ImageFilter.GaussianBlur(radius=radius))
    return np.array(im, dtype=np.float32) / 255.0


def erode_mask(m: np.ndarray, size: int = 3) -> np.ndarray:
    im = Image.fromarray(np.clip(m * 255.0, 0, 255).astype(np.uint8))
    im = im.filter(ImageFilter.MinFilter(size=size))
    return np.array(im, dtype=np.float32) / 255.0


def dilate_mask(m: np.ndarray, size: int = 3) -> np.ndarray:
    im = Image.fromarray(np.clip(m * 255.0, 0, 255).astype(np.uint8))
    im = im.filter(ImageFilter.MaxFilter(size=size))
    return np.array(im, dtype=np.float32) / 255.0


def remove_small_components(binary: np.ndarray, min_px: int = 40) -> np.ndarray:
    """Drop isolated tiny connected components (< min_px) to eliminate floating bake specks."""
    h, w = binary.shape
    vis = np.zeros((h, w), dtype=bool)
    out = np.zeros((h, w), dtype=bool)
    ys, xs = np.nonzero(binary)
    for sy, sx in zip(ys, xs):
        if vis[sy, sx]:
            continue
        q = deque([(int(sy), int(sx))])
        vis[sy, sx] = True
        comp = [(int(sy), int(sx))]
        while q:
            cy, cx = q.popleft()
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                ny, nx = cy + dy, cx + dx
                if 0 <= ny < h and 0 <= nx < w and not vis[ny, nx] and binary[ny, nx]:
                    vis[ny, nx] = True
                    q.append((ny, nx))
                    comp.append((ny, nx))
        if len(comp) >= min_px:
            for cy, cx in comp:
                out[cy, cx] = True
    return out


def strand_noise(t: np.ndarray, seed: int) -> np.ndarray:
    """Smooth 1D noise in -1..1. Locks of hair keep one value along their length."""
    values = np.random.default_rng(seed).uniform(-1, 1, 4096)
    i = np.floor(t).astype(int)
    u = t - i
    u = u * u * (3 - 2 * u)
    return values[i % 4096] * (1 - u) + values[(i + 1) % 4096] * u


def hairline_height(sp, x, f):
    """Height of the hairline over the forehead, turning into a tapered sideburn at the temples."""
    ax = np.abs(x)
    front = np.interp(ax, *HAIRLINES[sp["slug"]]["front"])
    lo, hi, reach = HAIRLINES[sp["slug"]]["side"]
    side = lo + (hi - lo) * smoothstep(0.0, reach, f)
    t = smoothstep(0.050, 0.068, ax)
    return front * (1 - t) + side * t


def hair_strands(x, z, seed):
    """Lock-shaped offsets for the hairline: radial over the forehead, level at the sides."""
    angle = np.arctan2(z - 1.650, x)
    t = np.where(np.abs(x) < 0.066, angle * 34, z * 520 + 700)
    return 0.62 * strand_noise(t + 900, seed) + 0.38 * strand_noise(t * 2.7 + 1900, seed + 1)


def draw_brows(rgb: np.ndarray, x, f, z, zone, seed: int) -> np.ndarray:
    """Lay hair strokes over the scan's soft brow smudges, where and as dark as the scan has them."""
    lum = luma(rgb)
    wide = np.array(Image.fromarray(np.clip(lum, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(16)), dtype=np.float32)
    x0, x1, z0, z1 = zone
    ax = np.abs(x)
    window = smoothstep(x0 - .004, x0 + .004, ax) * (1 - smoothstep(x1 - .008, x1 + .004, ax))
    # Brow band between the lid and the forehead, rising a little outwards
    ridge = z0 + (z1 - z0) * np.clip((ax - x0) / (x1 - x0), 0, 1) ** .8
    window *= np.exp(-((z - ridge) / .0042) ** 2) * (f > .02)
    weight = window * (.25 + np.clip((wide - lum) / 40, 0, 1))
    k = 4
    strokes = Image.new("L", (512 * k, 512 * k), 0)
    pen = ImageDraw.Draw(strokes)
    rng = np.random.default_rng(seed)
    ids = np.flatnonzero(weight > .12)
    if not len(ids):
        raise RuntimeError("The brow zone is empty")
    p = weight.ravel()[ids] / weight.ravel()[ids].sum()
    for i in rng.choice(ids, 430, p=p):
        v, u = divmod(int(i), 512)
        side = 1 if x[v, u] > 0 else -1
        along = np.clip((abs(x[v, u]) - x0) / (x1 - x0), 0, 1)
        angle = np.radians(58 - 52 * along + rng.normal(0, 9))
        length = rng.uniform(5.0, 9.0)
        du, dv = side * np.cos(angle) * length, -np.sin(angle) * length
        a = (np.array([u, v]) + rng.uniform(0, 1, 2)) * k
        b = a + np.array([du, dv * (1 - .35 * along)]) * k
        bow = (a + b) / 2 + np.array([0, -length * .10 * k])
        pen.line([tuple(a), tuple(bow), tuple(b)], fill=int(rng.uniform(120, 235)), width=int(rng.integers(2, 4)))
    ink = np.array(strokes.resize((512, 512), Image.Resampling.LANCZOS), dtype=np.float32) / 255 * .50
    return rgb * (1 - ink[:, :, None]) + rgb * np.array([.27, .23, .21]) * ink[:, :, None]


def luma(rgb: np.ndarray) -> np.ndarray:
    return 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]


def is_warm_skin(rgb: np.ndarray) -> np.ndarray:
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    lum = luma(rgb)
    return (
        (r > 88)
        & (r > g + 10)
        & (g > b + 6)
        & ((r - b) > 22)
        & ((r - b) < 130)
        & (lum > 72)
        & (lum < 238)
    )


def inpaint_border_fill(rgb: np.ndarray, valid_mask: np.ndarray, fallback: np.ndarray) -> np.ndarray:
    """Quick multi-pass Gaussian normalized-convolution fill strictly where valid_mask is False."""
    num = rgb * valid_mask[:, :, None]
    den = valid_mask.astype(np.float32)
    cur_rgb = num.copy()
    cur_den = den.copy()
    for rad in (2.5, 5.0, 9.0, 15.0):
        # Smooth numerator & denominator in consistent weighted units!
        s_rgb = np.stack([
            np.array(Image.fromarray(np.clip(cur_rgb[:, :, c], 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(rad)), dtype=np.float32)
            for c in range(3)
        ], axis=-1)
        s_den = blur_mask(cur_den, rad)
        has_fill = s_den > 0.05
        filled = np.where(has_fill[:, :, None], np.clip(s_rgb / np.maximum(s_den[:, :, None], 0.05), 0.0, 255.0), fallback)
        next_den = np.where(valid_mask | has_fill, 1.0, 0.0).astype(np.float32)
        cur_rgb = np.where(valid_mask[:, :, None], rgb, filled) * next_den[:, :, None]
        cur_den = next_den
    return np.where(cur_den[:, :, None] > 0.5, cur_rgb, fallback)


def build_faces_hairlines_facial_hair() -> None:
    print("=== 1. FINALIZING HIGH-POLY FACES, HAIRLINES & FACIAL HAIR ===")
    base_male = np.array(Image.open(UNIFIED / "textures/base_head_skin.png").convert("RGB"), dtype=np.float32)
    base_lum = luma(base_male)
    base_blur_lum = np.array(
        Image.fromarray(np.clip(base_lum, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=6.0)),
        dtype=np.float32,
    )
    # High-pass pore micro-detail from base_head_skin.png (zero-mean)
    base_hp = base_male - np.stack([
        np.array(Image.fromarray(np.clip(base_male[:, :, c], 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=2.0)), dtype=np.float32)
        for c in range(3)
    ], axis=-1)

    island4_mask = load_mask(IN_DIR / "head_island4_mask.png")
    neck_island1_mask = load_mask(IN_DIR / "head_neck_island1_mask.png")
    island0_face_mask = np.clip(1.0 - dilate_mask((neck_island1_mask > 0.4).astype(np.float32), 3) - dilate_mask((island4_mask > 0.4).astype(np.float32), 3), 0.0, 1.0)

    specs = [
        {
            "slug": "undertaker",
            "beard_file": "undertaker_goatee.png",
            "hairline_file": "undertaker_hairline.png",
            # Upper-cheek clean zone in morphed Undertaker coordinates
            "cheek_fn": lambda x, f, z: (f > 0.040) & (z > 1.580) & (z < 1.622) & (np.abs(x) > 0.028) & (np.abs(x) < 0.064),
            # Front beard/mustache/chinstrap zone strictly on front lower face (excludes lips!)
            "beard_fn": lambda x, f, z: (f > 0.015) & (z > 1.512) & (z < 1.586) & (np.abs(x) < 0.064),
            "lip_excl_fn": lambda x, f, z: (f > 0.055) & (z > 1.554) & (z < 1.580) & (np.abs(x) < 0.030),
            "beard_lo": 16.0,
            "beard_hi": 54.0,
            "beard_max_alpha": 0.66,
            "beard_shade_lo": 175.0,
            "beard_shade_hi": 235.0,
            "strand_reach": .0085,
            "brow": (.017, .049, 1.654, 1.665),
            "hl_shade_lo": 140.0,
            "hl_shade_hi": 225.0,
            "hl_root_dark": 1.0,
            "neck_z_cut": 1.522,
        },
        {
            "slug": "jeff_hardy",
            "beard_file": "jeff_hardy_goatee.png",
            "hairline_file": "jeff_hardy_hairline.png",
            "cheek_fn": lambda x, f, z: (f > 0.042) & (z > 1.584) & (z < 1.624) & (np.abs(x) > 0.028) & (np.abs(x) < 0.068),
            # Jeff Hardy: thin sculpted mustache + soft chinstrap along jawline
            "beard_fn": lambda x, f, z: (f > 0.012) & (z > 1.512) & (z < 1.588) & (np.abs(x) < 0.066),
            "lip_excl_fn": lambda x, f, z: (f > 0.055) & (z > 1.554) & (z < 1.580) & (np.abs(x) < 0.031),
            "beard_lo": 24.0,
            "beard_hi": 62.0,
            "beard_max_alpha": 0.52,
            "beard_shade_lo": 185.0,
            "beard_shade_hi": 238.0,
            "strand_reach": .0070,
            "brow": (.017, .058, 1.660, 1.676),
            # Dark roots under the 3D front hair. dyePixels() scales by the brightest
            # tenth, so the back of the head stays at 245 and the roots stay dark.
            "hl_shade_lo": 34.0,
            "hl_shade_hi": 78.0,
            "hl_root_dark": 1.0,
            "neck_z_cut": 1.522,
        },
    ]

    for sp in specs:
        slug = sp["slug"]
        raw_rgba = np.array(Image.open(IN_DIR / f"{slug}_hp_face_raw.png").convert("RGBA"), dtype=np.float32)
        raw_rgb = raw_rgba[:, :, :3]
        raw_a = raw_rgba[:, :, 3] / 255.0
        hx, hfwd, hz = load_xyz(IN_DIR / f"{slug}_hp_xyz_map.png", (-0.15, 0.15), (-0.15, 0.15), (1.45, 1.80))

        # Strictly opaque interior baked pixels (exclude transparent (255,255,255,0) & black pad & 1px anti-aliased fringe!)
        orig_valid = (raw_a > 0.96) & (luma(raw_rgb) > 12.0)
        valid_bake = erode_mask(orig_valid.astype(np.float32), size=3) > 0.5

        # Tone-calibrate high-poly raw bake cheeks -> base_head_skin cheeks
        cheek_zone = sp["cheek_fn"](hx, hfwd, hz) & valid_bake & (island0_face_mask > 0.5)
        if cheek_zone.sum() < 100:
            raise RuntimeError(f"Cheek zone too small for {slug}: {cheek_zone.sum()}")
        ref_mean = base_male[cheek_zone].mean(axis=0)
        raw_mean = raw_rgb[cheek_zone].mean(axis=0)
        gain = np.clip(ref_mean / np.maximum(raw_mean, 1.0), 0.72, 1.35)
        raw_cal = np.clip(raw_rgb * gain[None, None, :], 0.0, 255.0)
        print(f"  [{slug}] cheek_px={cheek_zone.sum()} raw_mean={np.round(raw_mean,1)} ref_mean={np.round(ref_mean,1)} gain={np.round(gain,3)}")

        # Fill missed-ray holes (inner eye corner, nose crease, mouth cutout, outer cheek seam)
        # strictly by blurring ONLY true interior baked pixels (`valid_bake`) -> ZERO white fringe bleed!
        hole_zone = (~valid_bake) & (island0_face_mask > 0.5) & (hfwd > -0.01) & (hz > 1.515) & (hz < 1.690)
        if hole_zone.any():
            inpainted = inpaint_border_fill(raw_cal, valid_bake, base_male)
            raw_cal = np.where(valid_bake[:, :, None], raw_cal, inpainted)
            valid_fill = valid_bake | hole_zone
            print(f"  [{slug}] inpainted {int(hole_zone.sum())} missed-ray face px")
        else:
            valid_fill = valid_bake

        # Subtle unsharp mask on baked RGB to crisp up eyes/brows/lips after Cubic resample
        sharp_im = Image.fromarray(np.clip(raw_cal, 0, 255).astype(np.uint8)).filter(
            ImageFilter.UnsharpMask(radius=1.0, percent=35, threshold=2)
        )
        raw_sharp = np.array(sharp_im, dtype=np.float32)

        # Front face valid coverage mask (keep 100% of eyes/brows/smoky shadow/nose/cheeks/lips from high-poly!)
        # Blend out smoothly into base_head_skin around ears/back of skull/lower neck collar
        m_front = smoothstep(-0.025, 0.015, hfwd)
        m_ear = 1.0 - smoothstep(0.078, 0.095, np.abs(hx))
        m_neck_keep = smoothstep(sp["neck_z_cut"] - 0.010, sp["neck_z_cut"] + 0.024, hz)
        m_island_neck = 1.0 - blur_mask((neck_island1_mask > 0.35).astype(np.float32), radius=3.0)
        m_valid = blur_mask(valid_fill.astype(np.float32), radius=1.5)

        face_w = np.clip(m_front * m_ear * m_neck_keep * m_island_neck * m_valid, 0.0, 1.0)
        # Keep baked lips/chin slightly stronger inside front face
        face_rgb = raw_sharp * face_w[:, :, None] + base_male * (1.0 - face_w[:, :, None])

        # --- Extract Hairline & Replace Scalp with Clean Hairless Skin ---
        strands = hair_strands(hx, hz, 11 if slug == "undertaker" else 23)
        hair_z = hairline_height(sp, hx, hfwd)
        edge = hz - hair_z + sp["strand_reach"] * strands
        raw_lum = luma(raw_cal)
        clean_ref_lum = luma(base_male)
        # The analytic line closes the scalp; darker locks of the scan break it up
        # in a narrow band below, never as patches on the forehead.
        diff_hl = (clean_ref_lum - raw_lum) * valid_bake.astype(np.float32)
        back = (1.0 - smoothstep(-0.035, 0.005, hfwd)) * smoothstep(1.572, 1.606, hz)
        hl_alpha = np.maximum.reduce([
            smoothstep(-0.0045, 0.0085, edge),
            0.8 * smoothstep(14.0, 60.0, diff_hl) * smoothstep(-0.016, 0.0, edge),
            back * 0.95,
        ])
        # Never put hairline on face below brow line, on lower neck, OR on the ears!
        ax = np.abs(hx)
        ear = ((ax > 0.068) & (hz < 1.662) & (hfwd > -0.030) & (hfwd < 0.014)) | (
            (ax > 0.079) & (hz > 1.585) & (hz < 1.666) & (hfwd > -0.060) & (hfwd < 0.014))
        ear_excl = blur_mask(ear.astype(np.float32), radius=2.0)
        hl_alpha *= smoothstep(1.568, 1.592, hz) * (1.0 - (neck_island1_mask > 0.35).astype(np.float32)) * (1.0 - ear_excl)
        hl_alpha = blur_mask(hl_alpha, radius=0.9)
        hl_alpha[hl_alpha < 0.05] = 0.0
        hl_alpha = np.clip(hl_alpha, 0.0, 0.96)

        # Neutral shaded grayscale hairline PNG for dyePixels(hairColor, true)
        shade_t = 1.0 - np.clip(raw_lum / 145.0, 0.0, 1.0)
        hl_shade = sp["hl_shade_hi"] - (sp["hl_shade_hi"] - sp["hl_shade_lo"]) * shade_t
        if slug == "jeff_hardy":
            # Lock ONLY rear-of-head pixels (strictly under the 3D hair) to V=245 so visible forehead & temples stay dark roots!
            is_back_crown = hfwd < -0.040
            back_blend = blur_mask(is_back_crown.astype(np.float32), radius=4.0)
            hl_shade = hl_shade * (1.0 - back_blend) + 245.0 * back_blend
        hl_rgba = np.zeros((512, 512, 4), dtype=np.uint8)
        hl_rgba[:, :, 0] = np.clip(hl_shade, 0, 255).astype(np.uint8)
        hl_rgba[:, :, 1] = np.clip(hl_shade, 0, 255).astype(np.uint8)
        hl_rgba[:, :, 2] = np.clip(hl_shade, 0, 255).astype(np.uint8)
        hl_rgba[:, :, 3] = np.clip(hl_alpha * 255.0, 0, 255).astype(np.uint8)
        hl_out = UNIFIED / "hairlines" / sp["hairline_file"]
        Image.fromarray(hl_rgba).save(hl_out)
        print(f"  Saved {hl_out.relative_to(UNIFIED)} (opaque px={(hl_rgba[:,:,3] > 20).sum()})")

        # Replace scalp area on base face with clean hairless base_head_skin (smooth feather so bald head looks spotless!)
        scalp_clean_w = smoothstep(hair_z - 0.012, hair_z + 0.004, hz)
        scalp_clean_w = np.maximum(scalp_clean_w, 1.0 - smoothstep(-0.020, 0.015, hfwd))
        scalp_clean_w = blur_mask(np.maximum(scalp_clean_w, hl_alpha * 0.95), radius=2.2) * (1.0 - ear_excl)
        face_rgb = face_rgb * (1.0 - scalp_clean_w[:, :, None]) + base_male * scalp_clean_w[:, :, None]

        # --- Extract Facial Hair & Reconstruct Clean-Shaven Skin Underneath ---
        # Restrict strictly to originally baked Island-0 pixels (exclude missed-ray mouth holes & ear islands!)
        lip_excl_raw = sp["lip_excl_fn"](hx, hfwd, hz) | (island4_mask > 0.25)
        lip_excl_soft = blur_mask(lip_excl_raw.astype(np.float32), radius=1.8)
        lip_excl = lip_excl_soft > 0.15
        yy, xx = np.mgrid[0:512, 0:512]
        front_uv_box = (yy > 260) & (xx < 350)
        beard_zone = sp["beard_fn"](hx, hfwd, hz) & valid_bake & (island0_face_mask > 0.5) & front_uv_box

        # Estimate clean chin/cheek reference luminance from surrounding clean skin (modulating base shading ratio)
        # so dark chin shadows aren't falsely misclassified as beard hair!
        shade_ratio = np.clip(base_lum / np.maximum(base_blur_lum, 30.0), 0.72, 1.18)
        local_skin_ref = ref_mean[None, None, :] * (0.35 + 0.65 * shade_ratio[:, :, None])
        local_skin_lum = luma(local_skin_ref)

        # Beard detection: pixels darker than local clean skin AND less warm/saturated than flushed lips
        rb_diff_raw = raw_cal[:, :, 0] - raw_cal[:, :, 2]
        rb_diff_ref = float(np.percentile(rb_diff_raw[cheek_zone], 50))
        darkness = (local_skin_lum - raw_lum) + 0.20 * np.maximum(0.0, rb_diff_ref - rb_diff_raw)
        b_raw_a = smoothstep(sp["beard_lo"], sp["beard_hi"], darkness) * beard_zone.astype(np.float32) * (1.0 - lip_excl_soft)
        # Modulate with deterministic fine follicle/stubble texture so beard never looks like a flat solid slab!
        rng = np.random.default_rng(42 if slug == "undertaker" else 99)
        follicle_noise = rng.random((512, 512), dtype=np.float32)
        b_alpha = blur_mask(b_raw_a, radius=1.1)
        b_alpha = b_alpha * (0.78 + 0.22 * follicle_noise)
        b_alpha[b_alpha < 0.06] = 0.0
        b_alpha = np.clip(b_alpha * sp["beard_max_alpha"], 0.0, sp["beard_max_alpha"])
        # Re-zero strictly on mouth hole (~valid_bake) so chin hole never produces a white beard slab!
        b_alpha = b_alpha * valid_bake.astype(np.float32)

        b_shade = np.clip(sp["beard_shade_hi"] - (sp["beard_shade_hi"] - sp["beard_shade_lo"]) * (b_alpha / max(sp["beard_max_alpha"], 0.1)), 165.0, 238.0)
        b_rgba = np.zeros((512, 512, 4), dtype=np.uint8)
        b_rgba[:, :, 0] = b_shade.astype(np.uint8)
        b_rgba[:, :, 1] = b_shade.astype(np.uint8)
        b_rgba[:, :, 2] = b_shade.astype(np.uint8)
        b_rgba[:, :, 3] = np.clip(b_alpha * 255.0, 0, 255).astype(np.uint8)
        bf_out = UNIFIED / "facial_hair" / sp["beard_file"]
        Image.fromarray(b_rgba).save(bf_out)
        print(f"  Saved {bf_out.relative_to(UNIFIED)} (opaque px={(b_rgba[:,:,3] > 20).sum()})")

        # Reconstruct clean-shaven skin smoothly ONLY where beard was detected (zero grey chin boxes, crisp lips!)
        replace_w = blur_mask((b_alpha > 0.06).astype(np.float32), radius=2.2) * (1.0 - lip_excl_soft) * beard_zone.astype(np.float32)
        face_rgb = face_rgb * (1.0 - replace_w[:, :, None]) + np.clip(local_skin_ref, 0.0, 255.0) * replace_w[:, :, None]

        face_rgb = draw_brows(face_rgb, hx, hfwd, hz, sp["brow"], 5 if slug == "undertaker" else 8)

        # Subtle 12% skin-pore micro-detail from base_head_skin strictly on skin pixels (protect eyes/brows/lips!)
        is_skin_px = is_warm_skin(face_rgb) & (face_w > 0.2) & (~lip_excl)
        face_rgb = np.where(is_skin_px[:, :, None], np.clip(face_rgb + 0.12 * base_hp, 0.0, 255.0), face_rgb)

        # Darken inward lip-tuck UV island (Island 4) by 0.50x so ZERO bright lip edge shows between sealed lips!
        tuck_w = np.clip(island4_mask, 0.0, 1.0)
        face_rgb = face_rgb * (1.0 - 0.50 * tuck_w[:, :, None])

        # Lash line and shaded socket wall, which make the lids read as thick
        # and hooded over the eyeball without a dark ring on the cheek
        lids = blur_mask(np.load(IN_DIR / "head_lid_mask.npy")[:, :, 0], radius=0.8)[:, :, None]
        face_rgb = face_rgb * (1.0 - lids * np.array([0.70, 0.76, 0.78]))

        # Ensure Island 1 (neck) & back-of-head match base_head_skin cleanly
        neck_clean_w = blur_mask((neck_island1_mask > 0.45).astype(np.float32), radius=2.0)
        face_rgb = face_rgb * (1.0 - neck_clean_w[:, :, None]) + base_male * neck_clean_w[:, :, None]

        f_out = UNIFIED / "faces" / f"{slug}.png"
        Image.fromarray(np.clip(face_rgb, 0, 255).astype(np.uint8), mode="RGB").save(f_out)
        print(f"  Saved {f_out.relative_to(UNIFIED)}")


def extract_ink_tattoo(raw_path: Path, zone_mask: np.ndarray, out_path: Path,
                       ink_rgb=(40, 44, 50), thresh_lo=12.0, thresh_hi=46.0, max_alpha=0.82, min_px=25) -> int:
    im = np.array(Image.open(raw_path).convert("RGBA"), dtype=np.float32)
    rgb = im[:, :, :3]
    a_raw = im[:, :, 3] / 255.0
    lum = luma(rgb)

    hit = (a_raw > 0.85) & (lum > 14.0)
    hit_clean = erode_mask(hit.astype(np.float32), size=5) > 0.5
    valid = hit_clean & zone_mask
    if valid.sum() < 20:
        print(f"  WARN: very few valid pixels ({valid.sum()}) in {raw_path.name}")
        return 0
    skin_ref = float(np.percentile(lum[valid], 90))
    rb = rgb[:, :, 0] - rgb[:, :, 2]
    skin_rb = float(np.percentile(rb[valid], 85))
    darkness = (skin_ref - lum) + 0.40 * np.maximum(0.0, skin_rb - rb)
    ink_a = smoothstep(thresh_lo, thresh_hi, darkness) * valid.astype(np.float32)
    # Remove tiny noise specks
    keep_cc = remove_small_components(ink_a > 0.14, min_px=min_px)
    ink_a = blur_mask(ink_a * dilate_mask(keep_cc.astype(np.float32), 3), radius=0.65)
    ink_a[ink_a < 0.08] = 0.0
    ink_a = np.clip(ink_a * max_alpha, 0.0, max_alpha)

    rgba = np.zeros((512, 512, 4), dtype=np.uint8)
    rgba[:, :, 0] = ink_rgb[0]
    rgba[:, :, 1] = ink_rgb[1]
    rgba[:, :, 2] = ink_rgb[2]
    rgba[:, :, 3] = np.clip(ink_a * 255.0, 0, 255).astype(np.uint8)
    count = int((rgba[:, :, 3] > 20).sum())
    if count > 0:
        Image.fromarray(rgba).save(out_path)
    print(f"  Saved {out_path.relative_to(UNIFIED)} (ink px={count}, skin_ref={skin_ref:.1f})")
    return count


def build_tattoos() -> None:
    print("\n=== 2. EXTRACTING HIGH-POLY INK-ONLY TATTOOS ===")
    bx, bfwd, bz = load_xyz(IN_DIR / "body_xyz_map.png", (-0.95, 0.95), (-0.20, 0.20), (0.0, 1.60))
    tx, tfwd, tz = load_xyz(IN_DIR / "undertaker_hp_xyz_map.png", (-0.15, 0.15), (-0.15, 0.15), (1.45, 1.80))
    jx, jfwd, jz = load_xyz(IN_DIR / "jeff_hardy_hp_xyz_map.png", (-0.15, 0.15), (-0.15, 0.15), (1.45, 1.80))

    # Undertaker arm sleeves (higher threshold & softer max_alpha so skin shows naturally between ink lines!)
    arms_zone = (np.abs(bx) > 0.165) & (np.abs(bx) < 0.72) & (bz > 1.25)
    extract_ink_tattoo(
        IN_DIR / "undertaker_arms_raw.png",
        arms_zone,
        UNIFIED / "tattoos/undertaker_arms.png",
        ink_rgb=(38, 44, 52), thresh_lo=26.0, thresh_hi=72.0, max_alpha=0.56, min_px=40,
    )

    # Undertaker upper chest/collarbone tattoo (bare skin inside singlet bake)
    sing_raw = np.array(Image.open(IN_DIR / "undertaker_singlet_raw.png").convert("RGBA"), dtype=np.float32)
    s_lum = luma(sing_raw[:, :, :3])
    chest_skin_zone = (np.abs(bx) < 0.15) & (bz > 1.29) & (bz < 1.48) & (bfwd > 0.01) & (s_lum > 56.0)
    extract_ink_tattoo(
        IN_DIR / "undertaker_singlet_raw.png",
        chest_skin_zone,
        UNIFIED / "tattoos/undertaker_chest.png",
        ink_rgb=(40, 44, 50), thresh_lo=14.0, thresh_hi=46.0, max_alpha=0.72, min_px=12,
    )

    # Undertaker neck tattoo
    t_neck_zone = (tz < 1.562) & (tz > 1.472)
    extract_ink_tattoo(
        IN_DIR / "undertaker_hp_neck_raw.png",
        t_neck_zone,
        UNIFIED / "tattoos/undertaker_neck.png",
        ink_rgb=(40, 46, 54), thresh_lo=12.0, thresh_hi=46.0, max_alpha=0.82, min_px=20,
    )

    # Jeff Hardy neck root tattoo (verify >200 ink px from high-poly bake)
    j_neck_zone = (jz < 1.565) & (jz > 1.472)
    j_px = extract_ink_tattoo(
        IN_DIR / "jeff_hardy_hp_neck_raw.png",
        j_neck_zone,
        UNIFIED / "tattoos/jeff_hardy_neck.png",
        ink_rgb=(36, 40, 44), thresh_lo=12.0, thresh_hi=48.0, max_alpha=0.84, min_px=20,
    )
    if j_px <= 200:
        print(f"  NOTE: Jeff Hardy neck tattoo bake captured {j_px} px (keeping existing fallback)")


def clean_cloth_layer(
    raw_path: Path,
    out_path: Path,
    zone_mask: np.ndarray,
    strip_skin: bool = True,
    dark_only_lum: float | None = None,
    fill_solid_rgb=None,
    min_cc_px: int = 40,
    tuck: np.ndarray | None = None,
    fill_holes: bool = False,
) -> None:
    im = np.array(Image.open(raw_path).convert("RGBA"), dtype=np.float32)
    rgb = im[:, :, :3]
    lum = luma(rgb)
    non_pad = (im[:, :, 3] > 200) & (lum > 4.0)
    non_pad = erode_mask(non_pad.astype(np.float32), size=3) > 0.5
    a = non_pad & zone_mask

    if strip_skin:
        a = a & (~is_warm_skin(rgb))
    if dark_only_lum is not None:
        not_dark = (lum > dark_only_lum) & ((rgb[:, :, 0] - rgb[:, :, 2]) > 14.0)
        a = a & (~not_dark)

    # Drop tiny floating bake specks / stray lines (< min_cc_px)
    if min_cc_px > 0 and fill_solid_rgb is None:
        a = remove_small_components(a, min_px=min_cc_px)
    elif min_cc_px > 0 and fill_solid_rgb is not None:
        # Still clean stray logo specks before compositing onto solid spandex
        a = remove_small_components(a, min_px=min_cc_px)

    # Close pinholes the skin test left inside the cloth (armholes are far larger)
    if fill_holes:
        holes = ~a & ~remove_small_components(~a, min_px=260)
        rgb[holes] = np.median(rgb[a], axis=0)
        a = a | holes

    if fill_solid_rgb is not None:
        out_rgb = np.zeros_like(rgb)
        out_rgb[:, :, 0] = fill_solid_rgb[0]
        out_rgb[:, :, 1] = fill_solid_rgb[1]
        out_rgb[:, :, 2] = fill_solid_rgb[2]
        out_rgb[a] = rgb[a]
        rgb = out_rgb
        a_f = zone_mask.astype(np.float32)
    else:
        a_f = a.astype(np.float32)

    if tuck is not None:
        rows = np.median(rgb[a], axis=0)
        rgb = np.where((tuck & ~a)[:, :, None], rows, rgb)
        a_f = np.maximum(a_f, tuck.astype(np.float32))

    # Smooth 0.8px antialiased alpha edge
    a_f = blur_mask(a_f, radius=0.8)
    a_f[a_f < 0.16] = 0.0

    out = np.zeros((512, 512, 4), dtype=np.uint8)
    out[:, :, :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    out[:, :, 3] = np.clip(a_f * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(out).save(out_path)
    print(f"  Saved {out_path.relative_to(UNIFIED)} (cloth px={(out[:,:,3] > 20).sum()})")


def build_clothing_layers() -> None:
    print("\n=== 3. CLEANING HIGH-POLY BODY CLOTHING LAYERS ===")
    bx, bfwd, bz = load_xyz(IN_DIR / "body_xyz_map.png", (-0.95, 0.95), (-0.20, 0.20), (0.0, 1.60))

    torso_zone = (np.abs(bx) < 0.24) & (bz > 0.84) & (bz < 1.49)
    arms_forearm_zone = (np.abs(bx) > 0.30) & (np.abs(bx) < 0.90) & (bz > 1.25)
    arms_full_zone = (np.abs(bx) > 0.20) & (np.abs(bx) < 0.78) & (bz > 1.25)
    wrist_zone = (np.abs(bx) > 0.56) & (np.abs(bx) < 0.78) & (bz > 1.25)
    hands_zone = (np.abs(bx) > 0.68) & (bz > 1.25)
    tights_solid_zone = (np.abs(bx) < 0.26) & (bz > 0.20) & (bz < 1.055)

    clean_cloth_layer(
        IN_DIR / "undertaker_singlet_raw.png",
        UNIFIED / "clothing_layers/undertaker_singlet_2010.png",
        torso_zone, strip_skin=True, dark_only_lum=68.0, min_cc_px=400, fill_holes=True,
    )
    clean_cloth_layer(
        IN_DIR / "undertaker_tights_raw.png",
        UNIFIED / "clothing_layers/undertaker_tights_2010.png",
        tights_solid_zone, strip_skin=True, fill_solid_rgb=(20, 20, 24), min_cc_px=40,
    )
    clean_cloth_layer(
        IN_DIR / "undertaker_elbow_raw.png",
        UNIFIED / "clothing_layers/undertaker_elbow_pads.png",
        arms_full_zone, strip_skin=True, dark_only_lum=85.0, min_cc_px=40,
    )
    clean_cloth_layer(
        IN_DIR / "undertaker_wrist_raw.png",
        UNIFIED / "clothing_layers/undertaker_wrist_tape.png",
        wrist_zone, strip_skin=True, dark_only_lum=95.0, min_cc_px=40,
    )
    clean_cloth_layer(
        IN_DIR / "undertaker_gloves_raw.png",
        UNIFIED / "clothing_layers/undertaker_gloves_2010.png",
        hands_zone, strip_skin=True, dark_only_lum=105.0, min_cc_px=40,
    )
    clean_cloth_layer(
        IN_DIR / "jeff_hardy_tank_raw.png",
        UNIFIED / "clothing_layers/jeff_hardy_tank_2010.png",
        torso_zone, strip_skin=True, dark_only_lum=95.0, min_cc_px=400,
        # Tucked in: the scan's tank ends under the belt, this body's ended above it
        tuck=(np.abs(bx) < 0.24) & (bz > 0.93) & (bz < 1.16),
    )
    clean_cloth_layer(
        IN_DIR / "jeff_hardy_sleeves_raw.png",
        UNIFIED / "clothing_layers/jeff_hardy_sleeves_2010.png",
        arms_forearm_zone, strip_skin=True, min_cc_px=40,
    )


def make_contact_sheet() -> None:
    items = [
        UNIFIED / "faces/undertaker.png",
        UNIFIED / "faces/jeff_hardy.png",
        UNIFIED / "facial_hair/undertaker_goatee.png",
        UNIFIED / "facial_hair/jeff_hardy_goatee.png",
        UNIFIED / "hairlines/undertaker_hairline.png",
        UNIFIED / "hairlines/jeff_hardy_hairline.png",
        UNIFIED / "tattoos/undertaker_neck.png",
        UNIFIED / "tattoos/jeff_hardy_neck.png",
        UNIFIED / "tattoos/undertaker_arms.png",
        UNIFIED / "tattoos/undertaker_chest.png",
        UNIFIED / "eyes/eye_realistic.png",
        UNIFIED / "clothing_layers/undertaker_singlet_2010.png",
        UNIFIED / "clothing_layers/undertaker_tights_2010.png",
        UNIFIED / "clothing_layers/undertaker_elbow_pads.png",
        UNIFIED / "clothing_layers/undertaker_wrist_tape.png",
        UNIFIED / "clothing_layers/undertaker_gloves_2010.png",
        UNIFIED / "clothing_layers/jeff_hardy_tank_2010.png",
        UNIFIED / "clothing_layers/jeff_hardy_sleeves_2010.png",
    ]
    cols = 6
    tw, th = 220, 240
    rows = (len(items) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * tw, rows * th), (30, 32, 38))
    draw = ImageDraw.Draw(sheet)
    for i, p in enumerate(items):
        r, c = divmod(i, cols)
        im = Image.open(p).convert("RGBA").resize((200, 200), Image.Resampling.LANCZOS)
        bg = Image.new("RGB", (200, 200), (76, 66, 94))
        bg.paste(im, (0, 0), im)
        sheet.paste(bg, (c * tw + 10, r * th + 28))
        draw.text((c * tw + 8, r * th + 6), f"{p.parent.name}/{p.stem}", fill=(245, 240, 175))
    out = IN_DIR / "contact_sheet.png"
    sheet.save(out)
    print(f"Saved contact sheet: {out}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--layers-only", action="store_true", help="Refresh the clothing layers only")
    parser.add_argument("--faces-only", action="store_true", help="Refresh faces, facial hair and hairlines after ortho projection")
    args = parser.parse_args()
    if args.layers_only:
        build_clothing_layers()
        return
    build_faces_hairlines_facial_hair()
    if args.faces_only:
        return
    build_tattoos()
    build_clothing_layers()
    make_contact_sheet()
    print("\nHIGHPOLY_TEXTURES_FINALIZED")


if __name__ == "__main__":
    main()
