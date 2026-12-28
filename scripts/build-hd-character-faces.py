#!/usr/bin/env python3
"""Build 128x256 HD Character Creator face textures, skin masks, and palettes
from the 9 HD_Characters frontal head renders.

Outputs per character under public/assets/characters/creator/custom/faces/:
  - <slug>.png        (128x256 RGBA, aligned to HD Creator head UVs)
  - <slug>-mask.png   (128x256 RGBA grayscale mask: 0 = fixed, 1..12 = skin shade 0..11)

Also prints/returns the JSON asset descriptors (src, mask, palette) for
data/creator/parts/faces.json and generates a multi-skin preview contact sheet
when --preview PATH is supplied.

Usage:
  python3 scripts/build-hd-character-faces.py --renders DIR [--preview SHEET.png] [--write-catalog]
"""

from __future__ import annotations

import argparse
import json
import pathlib
from dataclasses import dataclass

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

REPO = pathlib.Path(__file__).resolve().parent.parent
CREATOR_DIR = REPO / "public/assets/characters/creator"
OUT_DIR = CREATOR_DIR / "custom/faces"
FACES_JSON = REPO / "data/creator/parts/faces.json"
FOLDERS_JSON = REPO / "data/creator/part-folders.json"

W, H = 128, 256
# Target landmarks in 128x256 HD Character Creator face UV space (verified on male-s0-h00 & female-s7-h22).
DST_CX = 64.0
DST_EYE_DX = 26.5
DST_EYE_Y = 117.0
DST_NOSE_Y = 162.0
DST_MOUTH_Y = 194.0
DST_CHIN_Y = 238.0
DST_FOREHEAD_Y = 66.0
DST_CHEEK_DX = 53.0


@dataclass(frozen=True)
class FaceSpec:
    render_name: str
    slug: str
    id: str
    label: str
    pack: int
    pic_id: int
    female: bool
    # Landmarks in 512x512 orthographic frontal render space:
    eye_y: float
    eye_dx: float
    nose_y: float
    mouth_y: float
    chin_y: float
    forehead_y: float  # top of clean forehead skin (below hairline)
    cheek_dx: float    # half-width of clean face (inside ears/side hair)
    # Facial hair / makeup mask hints:
    has_beard: bool = False
    has_eyeshadow: bool = False
    beard_y_start: int = 172
    eye_rx: float = 11.5
    eye_ry: float = 5.5
    brow_y_lo: int = 92
    brow_y_hi: int = 110


SPECS: list[FaceSpec] = [
    FaceSpec("Chris_Jericho",     "chris-jericho",     "face-hd-chris-jericho",     "Chris Jericho",     0,  7539, False,
             eye_y=245, eye_dx=56, nose_y=312, mouth_y=381, chin_y=494, forehead_y=168, cheek_dx=126,
             has_beard=False),
    FaceSpec("Christian",         "christian",         "face-hd-christian",         "Christian",         0,  7539, False,
             eye_y=227, eye_dx=66, nose_y=318, mouth_y=385, chin_y=494, forehead_y=124, cheek_dx=142,
             has_beard=True, beard_y_start=184),
    FaceSpec("Edge",              "edge",              "face-hd-edge",              "Edge",              0,  7539, False,
             eye_y=212, eye_dx=61, nose_y=282, mouth_y=342, chin_y=462, forehead_y=134, cheek_dx=138,
             has_beard=True, beard_y_start=176),
    FaceSpec("HHH",               "hhh",               "face-hd-hhh",               "Triple H",          0,  7539, False,
             eye_y=229, eye_dx=68, nose_y=302, mouth_y=364, chin_y=494, forehead_y=138, cheek_dx=148,
             has_beard=True, beard_y_start=170),
    FaceSpec("JBL",               "jbl",               "face-hd-jbl",               "JBL",               0,  7539, False,
             eye_y=236, eye_dx=51, nose_y=312, mouth_y=382, chin_y=494, forehead_y=154, cheek_dx=122,
             has_beard=False),
    FaceSpec("Jeff_Hardy",        "jeff-hardy",        "face-hd-jeff-hardy",        "Jeff Hardy",        0,  7539, False,
             eye_y=251, eye_dx=61, nose_y=320, mouth_y=388, chin_y=494, forehead_y=162, cheek_dx=138,
             has_beard=True, beard_y_start=178),
    FaceSpec("Matt_Hardy",        "matt-hardy",        "face-hd-matt-hardy",        "Matt Hardy",        0,  7539, False,
             eye_y=232, eye_dx=63, nose_y=326, mouth_y=406, chin_y=494, forehead_y=142, cheek_dx=140,
             has_beard=True, beard_y_start=186),
    FaceSpec("Stephanie_McMahon", "stephanie-mcmahon", "face-hd-stephanie-mcmahon", "Stephanie McMahon", 61, 7661, True,
             eye_y=224, eye_dx=77, nose_y=308, mouth_y=386, chin_y=494, forehead_y=114, cheek_dx=154,
             has_beard=False, has_eyeshadow=True, eye_rx=13.5, eye_ry=7.0, brow_y_lo=90, brow_y_hi=108),
    FaceSpec("Undertaker",        "undertaker",        "face-hd-undertaker",        "Undertaker",        0,  7539, False,
             eye_y=236, eye_dx=45.2, nose_y=298, mouth_y=368, chin_y=494, forehead_y=118, cheek_dx=136,
             has_beard=False, has_eyeshadow=True, eye_rx=12.5, eye_ry=6.5),
]


def load_reference_skin_ramps(pal_id: str = "7538"):
    """Return 8x16x3 uint8 RGB skin-row ramps for skins 0..7 from a face palette."""
    palettes = json.loads((CREATOR_DIR / "palettes.json").read_text("utf-8"))["palettes"]
    raw = bytes.fromhex(palettes[pal_id])
    ramps = np.zeros((8, 16, 3), dtype=np.uint8)
    for sk in range(8):
        for k in range(16):
            off = (sk * 16 + k) * 2
            w = (raw[off] << 8) | raw[off + 1]
            r = ((w >> 11) & 31); r = (r << 3) | (r >> 2)
            g = ((w >> 6) & 31);  g = (g << 3) | (g >> 2)
            b = ((w >> 1) & 31);  b = (b << 3) | (b >> 2)
            ramps[sk, k] = (r, g, b)
    return ramps


def lum(rgb: np.ndarray) -> np.ndarray:
    return 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]


def bilinear_sample(img: np.ndarray, sx: np.ndarray, sy: np.ndarray) -> np.ndarray:
    sh, sw = img.shape[:2]
    sx = np.clip(sx, 0.0, sw - 1.001)
    sy = np.clip(sy, 0.0, sh - 1.001)
    x0 = np.floor(sx).astype(np.int32)
    y0 = np.floor(sy).astype(np.int32)
    x1 = np.minimum(x0 + 1, sw - 1)
    y1 = np.minimum(y0 + 1, sh - 1)
    fx = (sx - x0)[..., None]
    fy = (sy - y0)[..., None]
    top = img[y0, x0] * (1 - fx) + img[y0, x1] * fx
    bot = img[y1, x0] * (1 - fx) + img[y1, x1] * fx
    return top * (1 - fy) + bot * fy


def warp_face(render_rgba: np.ndarray, spec: FaceSpec) -> np.ndarray:
    """Warp 512x512 frontal render onto 128x256 HD Creator face UV space, cleanly removing hairline/edge artifacts."""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)

    # Piecewise linear vertical mapping between exact facial landmarks.
    dst_ys = np.array([0.0, DST_FOREHEAD_Y, DST_EYE_Y, DST_NOSE_Y, DST_MOUTH_Y, DST_CHIN_Y, 255.0])
    # Clamp above forehead_y to sample clean forehead skin rather than hairline!
    src_forehead_top = max(0.0, spec.forehead_y - 12.0)
    src_ys = np.array([
        src_forehead_top,
        spec.forehead_y,
        spec.eye_y,
        spec.nose_y,
        spec.mouth_y,
        spec.chin_y,
        min(511.0, spec.chin_y + 12.0),
    ])
    sy = np.interp(yy, dst_ys, src_ys)

    # Horizontal mapping: keep eyes dead-on at ±26.5, taper jaw naturally at mouth/chin,
    # and keep ears/side hair out of the face tile.
    dx_dst = xx - DST_CX
    adx = np.abs(dx_dst)
    # Jaw tapers inward slightly below mouth just like the HD face mesh UVs.
    jaw_t = np.clip((yy - DST_NOSE_Y) / (DST_CHIN_Y - DST_NOSE_Y), 0.0, 1.0)
    local_cheek_src = spec.cheek_dx * (1.0 - 0.14 * jaw_t * jaw_t)
    # Piecewise horizontal: [0 -> 0], [DST_EYE_DX -> spec.eye_dx], [DST_CHEEK_DX -> local_cheek_src], [64 -> local_cheek_src * 1.06]
    src_adx = np.where(
        adx <= DST_EYE_DX,
        adx * (spec.eye_dx / DST_EYE_DX),
        np.where(
            adx <= DST_CHEEK_DX,
            spec.eye_dx + (adx - DST_EYE_DX) * ((local_cheek_src - spec.eye_dx) / (DST_CHEEK_DX - DST_EYE_DX)),
            local_cheek_src + (adx - DST_CHEEK_DX) * (local_cheek_src * 0.06 / (64.0 - DST_CHEEK_DX)),
        ),
    )
    sx = 256.0 + np.sign(dx_dst) * src_adx

    sampled = bilinear_sample(render_rgba.astype(np.float64), sx, sy)
    rgb = sampled[..., :3]
    alpha = sampled[..., 3] / 255.0

    # Measure clean skin colour from forehead & upper cheek bands to build seamless skin backdrop.
    fore_band = rgb[74:94, 42:86].reshape(-1, 3)
    cheek_l = rgb[136:162, 80:100].reshape(-1, 3)
    cheek_r = rgb[136:162, 28:48].reshape(-1, 3)
    skin_samples = np.vstack([fore_band, cheek_l, cheek_r])
    med_skin = np.median(skin_samples, axis=0)

    # Build a clean oval interior mask (smoothly feather out upper hairline, outer ears/sideburns, and below chin).
    # Forehead fade: full face from y >= 78, smoothly fades to clean forehead skin above y = 66..78.
    fore_keep = np.clip((yy - (DST_FOREHEAD_Y + 2.0)) / 14.0, 0.0, 1.0)
    # Side fade: keeps clean cheeks up to x_limit(y), fades out side hair/ears at outer border.
    # Wider at cheeks (51 px from center), narrower at forehead (42 px) and chin (34 px).
    side_lim = np.interp(
        yy,
        [0.0, 60.0, 95.0, 145.0, 195.0, 232.0, 255.0],
        [36.0, 40.0, 47.0, 51.0,  44.0,  32.0,  22.0],
    )
    side_keep = np.clip((side_lim - adx) / 10.0, 0.0, 1.0)
    # Chin fade: full up to y=234, smooth fade to y=244.
    chin_keep = np.clip((244.0 - yy) / 10.0, 0.0, 1.0)

    # Also drop any pixel with alpha < 0.95 (render silhouette outside head mesh)
    # or pure white/black background corner artifacts in the upper forehead corners.
    valid_alpha = np.clip((alpha - 0.5) / 0.45, 0.0, 1.0)
    corner_bg = (yy < 105.0) & (((rgb[..., 0] > 245) & (rgb[..., 1] > 245) & (rgb[..., 2] > 245)) | ((rgb[..., 0] < 12) & (rgb[..., 1] < 12) & (rgb[..., 2] < 12)))
    if corner_bg.any():
        valid_alpha = np.where(corner_bg, 0.0, valid_alpha)
    keep = fore_keep * side_keep * chin_keep * valid_alpha
    # Smoothstep keep mask
    keep = keep * keep * (3.0 - 2.0 * keep)

    # Create a natural skin backdrop by smoothly blurring the valid face skin and blending to med_skin at borders.
    base_rgb = np.where(keep[..., None] > 0.25, rgb, med_skin[None, None, :])
    blur_img = Image.fromarray(np.clip(base_rgb, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=9))
    backdrop = np.asarray(blur_img, dtype=np.float64)
    # Pull far outer edges gently toward slightly shaded med_skin (matches head slot 5 skin seamlessly).
    edge_t = np.clip((1.0 - keep) * 0.85, 0.0, 1.0)
    # Add subtle forehead highlight gradient like existing creator faces.
    fore_grad = 1.0 + 0.04 * np.exp(-(((xx - DST_CX) / 36.0) ** 2 + ((yy - 68.0) / 36.0) ** 2)) - 0.05 * np.clip((adx - 40.0) / 24.0, 0.0, 1.0)
    border_skin = np.clip(med_skin[None, None, :] * fore_grad[..., None], 0.0, 255.0)
    backdrop = backdrop * (1.0 - edge_t[..., None]) + border_skin * edge_t[..., None]

    # Extra hairline cleanup on upper forehead (y in [64..92]): if a pixel is much darker than forehead median
    # (stray bangs/hairline creeping below forehead_y), blend it toward backdrop.
    fore_med_y = float(lum(np.median(fore_band, axis=0)))
    pix_y = lum(rgb)
    hair_creep = (yy < 90.0) & (pix_y < fore_med_y - 24.0)
    # Only suppress hair creep above the eyebrow arch (outside eyebrows)
    hair_creep &= (yy < 88.0) | (adx > 42.0)
    if hair_creep.any():
        hc_mask = Image.fromarray((hair_creep.astype(np.uint8) * 255)).filter(ImageFilter.GaussianBlur(radius=2.5))
        hc_f = np.asarray(hc_mask, dtype=np.float64) / 255.0
        keep = keep * (1.0 - hc_f)

    # Extra side-hair cleanup on temples (y in [66..126], |x-64| > 38): suppress dark hair creeping onto temples.
    temple_hair = (yy >= 64.0) & (yy <= 135.0) & (adx > 37.0) & (pix_y < fore_med_y - 28.0)
    if temple_hair.any():
        th_mask = Image.fromarray((temple_hair.astype(np.uint8) * 255)).filter(ImageFilter.GaussianBlur(radius=2.0))
        th_f = np.asarray(th_mask, dtype=np.float64) / 255.0
        keep = keep * (1.0 - th_f)

    out_rgb = rgb * keep[..., None] + backdrop * (1.0 - keep[..., None])
    out_rgba = np.zeros((H, W, 4), dtype=np.uint8)
    out_rgba[..., :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
    out_rgba[..., 3] = 255
    return out_rgba


def build_skin_mask_and_palette(face_rgba: np.ndarray, spec: FaceSpec, ref_ramps: np.ndarray):
    """Build 128x256 grayscale mask (0 = fixed eyeball/sclera/iris, 1..12 = skin shade 0..11,
    plus 13..15 = adaptive female lip shades on Stephanie) and calibrated skin palette."""
    rgb = face_rgba[..., :3].astype(np.float64)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)

    # Clean skin statistics from forehead + upper cheeks (never eyes/brows/mouth/beard).
    fore_band = rgb[55:88, 36:92].reshape(-1, 3)
    cheek_l = rgb[136:164, 78:102].reshape(-1, 3)
    cheek_r = rgb[136:164, 26:50].reshape(-1, 3)
    skin_pts = np.vstack([fore_band, cheek_l, cheek_r])
    med_skin = np.median(skin_pts, axis=0)
    med_y = float(lum(med_skin))
    med_rg = (med_skin[0] - med_skin[1]) / max(med_y, 1.0)
    med_rb = (med_skin[0] - med_skin[2]) / max(med_y, 1.0)

    pix_y = lum(rgb)
    pix_rg = (rgb[..., 0] - rgb[..., 1]) / np.maximum(pix_y, 1.0)
    pix_rb = (rgb[..., 0] - rgb[..., 2]) / np.maximum(pix_y, 1.0)
    chroma = rgb.max(axis=2) - rgb.min(axis=2)

    # ONLY keep the true eyeball opening (sclera, blue/green/grey iris, black pupil) fixed at mask=0,
    # NEVER surrounding skin-toned eyelids/brows/beards — matching built-in creator faces so Skin 0..7
    # all shade cleanly without pale peach rings on dark skin!
    fixed = np.zeros((H, W), dtype=bool)
    rx = 8.2 if not spec.female else 9.2
    ry = 3.6 if not spec.female else 4.2
    for ex in (DST_CX - DST_EYE_DX, DST_CX + DST_EYE_DX):
        d_eye = ((xx - ex) / rx) ** 2 + ((yy - DST_EYE_Y) / ry) ** 2
        in_eye = d_eye <= 1.0
        # Clearly non-skin eyeball pixels: cool/neutral sclera or colored iris or very dark pupil.
        not_skin_hue = (pix_rb < med_rb - 0.14) | (chroma < 22.0)
        very_dark_pupil = pix_y < med_y * 0.42
        fixed |= in_eye & (not_skin_hue | very_dark_pupil)

    # Calibrate 12-shade source skin ramp from this wrestler's skin, matching the luminance curve of ref_ramps[0, :12].
    ref_y = lum(ref_ramps[0, :12].astype(np.float64))
    ref_y4 = float(ref_y[4])
    src_ramp = np.zeros((12, 3), dtype=np.float64)
    for k in range(12):
        ratio = ref_y[k] / ref_y4
        c = med_skin * ratio
        if ratio > 1.0:
            t = min(1.0, (ratio - 1.0) * 0.45)
            c = c * (1.0 - t) + np.array([255.0, 240.0, 225.0]) * t
        src_ramp[k] = np.clip(c, 4.0, 255.0)
    src_y = lum(src_ramp)

    # Assign every non-fixed pixel to the closest skin shade k in 0..11 by luminance -> mask value = k + 1.
    diffs = np.abs(pix_y[..., None] - src_y[None, None, :])
    shade_idx = np.argmin(diffs, axis=2)  # 0..11
    mask_val = np.where(fixed, 0, shade_idx + 1).astype(np.uint8)

    palette = {}
    for k in range(12):
        r, g, b = np.round(src_ramp[k]).astype(int)
        palette[str(k + 1)] = {
            "channel": "skin",
            "shade": k,
            "source": f"#{r:02x}{g:02x}{b:02x}",
        }

    # On Stephanie (pack 61, palette 7660), map lip pixels to palette indices 14..15 (adaptive rose -> dark berry
    # across skins 0..7, matching face-060/061!).
    if spec.female:
        d_lip = ((xx - DST_CX) / 18.0) ** 2 + ((yy - DST_MOUTH_Y) / 8.0) ** 2
        is_lip = (d_lip <= 1.0) & ((pix_rg > med_rg + 0.055) | (pix_y < med_y * 0.82))
        if is_lip.any():
            lip_rgb = rgb[is_lip]
            lip_y = pix_y[is_lip]
            q_mid = float(np.percentile(lip_y, 35))
            lip_cols = [
                np.median(lip_rgb[lip_y >= q_mid], axis=0),
                np.median(lip_rgb[lip_y <= q_mid], axis=0),
            ]
            lip_shade = np.where(pix_y >= q_mid, 14, 15).astype(np.uint8)
            mask_val = np.where(is_lip, lip_shade, mask_val)
            for idx_off, (sh, col) in enumerate(zip((14, 15), lip_cols)):
                r, g, b = np.clip(np.round(col), 0, 255).astype(int)
                palette[str(14 + idx_off)] = {
                    "channel": "skin",
                    "shade": sh,
                    "source": f"#{r:02x}{g:02x}{b:02x}",
                }

    mask_rgba = np.zeros((H, W, 4), dtype=np.uint8)
    mask_rgba[..., 0] = mask_val
    mask_rgba[..., 1] = mask_val
    mask_rgba[..., 2] = mask_val
    mask_rgba[..., 3] = 255

    return mask_rgba, palette


def simulate_paint_part_texture(face_rgba: np.ndarray, mask_rgba: np.ndarray, palette: dict, dst_ramp: np.ndarray) -> np.ndarray:
    """Exact Python mirror of shiftDetailColor + paintPartTexture in src/content/characterLook.ts."""
    out = face_rgba.copy().astype(np.float64)
    m = mask_rgba[..., 0]
    for key, entry in palette.items():
        k = int(key)
        sel = m == k
        if not sel.any():
            continue
        sh = entry["shade"]
        hexv = entry["source"][1:]
        sr, sg, sb = int(hexv[0:2], 16), int(hexv[2:4], 16), int(hexv[4:6], 16)
        dr, dg, db = float(dst_ramp[sh, 0]), float(dst_ramp[sh, 1]), float(dst_ramp[sh, 2])
        sY = 0.299 * sr + 0.587 * sg + 0.114 * sb
        dY = 0.299 * dr + 0.587 * dg + 0.114 * db
        gain = min(1.8, max(0.35, (dY + 42.0) / (sY + 42.0)))
        cw = 0.35
        r, g, b = out[sel, 0], out[sel, 1], out[sel, 2]
        hY = 0.299 * r + 0.587 * g + 0.114 * b
        dl = hY - sY
        out[sel, 0] = np.clip(np.round(dr + dl * gain + (r - sr - dl) * cw), 0, 255)
        out[sel, 1] = np.clip(np.round(dg + dl * gain + (g - sg - dl) * cw), 0, 255)
        out[sel, 2] = np.clip(np.round(db + dl * gain + (b - sb - dl) * cw), 0, 255)
    return out.astype(np.uint8)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--renders", type=pathlib.Path, required=True, help="Directory with 512x512 frontal renders")
    ap.add_argument("--preview", type=pathlib.Path, help="Optional contact sheet PNG showing source, mask, skins 0/3/7")
    ap.add_argument("--write-catalog", action="store_true", help="Update data/creator/parts/faces.json and part-folders.json")
    args = ap.parse_args()

    ref_male = load_reference_skin_ramps("7538")
    ref_female = load_reference_skin_ramps("7660")
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    catalog_entries = []
    preview_rows = []

    for spec in SPECS:
        ref_ramps = ref_female if spec.female else ref_male
        render_path = args.renders / f"{spec.render_name}.png"
        render_rgba = np.asarray(Image.open(render_path).convert("RGBA"))
        face_rgba = warp_face(render_rgba, spec)
        mask_rgba, palette = build_skin_mask_and_palette(face_rgba, spec, ref_ramps)

        src_file = OUT_DIR / f"{spec.slug}.png"
        mask_file = OUT_DIR / f"{spec.slug}-mask.png"
        Image.fromarray(face_rgba).save(src_file)
        Image.fromarray(mask_rgba).save(mask_file)

        fixed_pct = float((mask_rgba[..., 0] == 0).mean() * 100.0)
        print(f"{spec.label:18s} -> {src_file.name:24s} (fixed={fixed_pct:4.1f}%, shade4_src={palette['5']['source']})")

        catalog_entries.append({
            "id": spec.id,
            "label": spec.label,
            "pack": spec.pack,
            "custom": True,
            "subcategory": "hd",
            "assets": {
                "textures": {
                    f"20:{spec.pic_id}": {
                        "src": f"assets/characters/creator/custom/faces/{spec.slug}.png",
                        "mask": f"assets/characters/creator/custom/faces/{spec.slug}-mask.png",
                        "palette": palette,
                    }
                }
            },
        })

        if args.preview:
            s0 = simulate_paint_part_texture(face_rgba, mask_rgba, palette, ref_ramps[0])
            s3 = simulate_paint_part_texture(face_rgba, mask_rgba, palette, ref_ramps[3])
            s7 = simulate_paint_part_texture(face_rgba, mask_rgba, palette, ref_ramps[7])
            # Visualize mask: fixed=blue, shades 1..12=green gradient, lip shades 14..16=red
            mv = mask_rgba[..., 0]
            mvis = np.zeros((H, W, 4), dtype=np.uint8)
            mvis[..., 3] = 255
            mvis[mv == 0, 2] = 220
            sk_m = (mv >= 1) & (mv <= 12)
            mvis[sk_m, 1] = np.clip(255 - (mv[sk_m] - 1) * 18, 40, 255)
            mvis[mv >= 13, 0] = 240
            preview_rows.append((spec.label, face_rgba, mvis, s0, s3, s7))

    if args.preview:
        # 9 rows x 5 cols (Orig, Mask, Skin0 Pale, Skin3 Tan, Skin7 Dark), half-size 64x128 each
        cw, ch = 64, 128
        pad = 6
        sheet = Image.new("RGBA", (5 * (cw + pad) + 40, len(preview_rows) * (ch + pad) + 24), (30, 30, 30, 255))
        draw = ImageDraw.Draw(sheet)
        headers = ["Raw", "Mask", "Skin 0", "Skin 3", "Skin 7"]
        for c, hdr in enumerate(headers):
            draw.text((c * (cw + pad) + 4, 4), hdr, fill=(255, 255, 0, 255))
        for r, (label, orig, mvis, s0, s3, s7) in enumerate(preview_rows):
            y0 = 22 + r * (ch + pad)
            for c, arr in enumerate((orig, mvis, s0, s3, s7)):
                im = Image.fromarray(arr).resize((cw, ch), Image.LANCZOS if c != 1 else Image.NEAREST)
                sheet.paste(im, (c * (cw + pad), y0))
                # Draw reference swatch bar at top-right of skins 0, 3, 7
                if c >= 2:
                    sk = (0, 3, 7)[c - 2]
                    sw_col = tuple(int(v) for v in ref_ramps[sk, 4]) + (255,)
                    draw.rectangle((c * (cw + pad) + cw - 14, y0, c * (cw + pad) + cw - 1, y0 + 14), fill=sw_col)
            draw.text((2, y0 + 2), label[:10], fill=(255, 255, 255, 255))
        args.preview.parent.mkdir(parents=True, exist_ok=True)
        sheet.save(args.preview)
        print("Saved preview sheet:", args.preview)

    if args.write_catalog:
        folders = json.loads(FOLDERS_JSON.read_text("utf-8"))
        face_folders = folders["categories"]["face"]
        if not any(f["id"] == "hd" for f in face_folders):
            face_folders.append({"id": "hd", "label": "HD Faces"})
            FOLDERS_JSON.write_text(json.dumps(folders, indent=2) + "\n", "utf-8")

        faces = json.loads(FACES_JSON.read_text("utf-8"))
        existing_ids = {entry["id"] for entry in catalog_entries}
        kept = [item for item in faces["items"] if item["id"] not in existing_ids]
        faces["items"] = kept + catalog_entries
        FACES_JSON.write_text(json.dumps(faces, indent=2) + "\n", "utf-8")
        print(f"Updated {FACES_JSON.name} ({len(faces['items'])} total items) and {FOLDERS_JSON.name}")


if __name__ == "__main__":
    main()
