"""Bake HHH.glb's muscular bare-skin textures onto Medium 1 (build-02, body set 1) HD UV tiles.

Uses the fitted `sculpted/body-hd-hhh.glb` (`from` -> `to`) surface to map every texel of
Medium 1's bare skin slots (`upper_body`, `upper_body_2`, `lower_abdomen`, `lower_abdomen_2`,
`left/right_upper_arm`, `left/right_upper_leg`) onto `HHH.glb`'s 3D body surface, samples
HHH's bare torso (`Body`), upper arm (`Arm`, with the black armband stripe cleanly removed),
and thigh (`Momo`) textures, and builds calibrated 16-shade skin-recolour masks & palettes so
Medium 1 shifts smoothly across all 8 skin tones.

Writes:
  public/assets/characters/creator/custom/bodies/medium-1-*.png (+ *-mask.png)
and updates `build-02` ("Medium 1") in `data/creator/parts/builds.json` with `assets.textures`.

Usage (inside Blender Python):
  blender --background --factory-startup --python scripts/blender/build_hd_medium1_textures.py
"""
import json
import os
import struct
import sys
import tempfile
import zlib

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_hd_creator_parts import CREATOR, REPO, glb_meshes, read_accessor  # noqa: E402

HHH_GLB = os.path.join(REPO, "public/assets/characters/models/HD_Characters/HHH.glb")
SET01_GLB = os.path.join(CREATOR, "meshes-hd/bodies/set-01.glb")
BODY_HHH_GLB = os.path.join(CREATOR, "sculpted/body-hd-hhh.glb")
OUT_DIR = os.path.join(CREATOR, "custom/bodies")
BUILDS_JSON = os.path.join(REPO, "data/creator/parts/builds.json")

CHIN = 1.505
HHH_CHIN = 1.6155
HHH_SCALE = CHIN / HHH_CHIN


def decode_png_rgba(png_bytes: bytes) -> np.ndarray:
    """Decode PNG bytes into top-down (H, W, 4) float64 RGBA in [0..255] via Blender's native loader."""
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        tmp.write(png_bytes)
        tmp_path = tmp.name
    try:
        img = bpy.data.images.load(tmp_path, check_existing=False)
        img.colorspace_settings.name = "Non-Color"
        w, h = img.size
        buf = np.empty(w * h * 4, dtype=np.float32)
        img.pixels.foreach_get(buf)
        bpy.data.images.remove(img)
        arr = buf.reshape(h, w, 4)[::-1, :, :] * 255.0
        return arr.astype(np.float64)
    finally:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)


def save_png_rgba(path: str, rgba: np.ndarray) -> None:
    """Write a top-down (H, W, 4) uint8 RGBA array as a standard 8-bit PNG using only stdlib zlib."""
    arr = np.ascontiguousarray(rgba, dtype=np.uint8)
    h, w, _ = arr.shape
    raw = b"".join(b"\x00" + arr[y].tobytes() for y in range(h))

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, level=9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as fh:
        fh.write(png)


def gaussian_blur(arr: np.ndarray, sigma: float) -> np.ndarray:
    """Separable 2D Gaussian blur for (H, W) or (H, W, C) float64 arrays."""
    if sigma <= 0:
        return arr.copy()
    radius = max(1, int(round(sigma * 3.0)))
    xs = np.arange(-radius, radius + 1, dtype=np.float64)
    k = np.exp(-0.5 * (xs / sigma) ** 2)
    k /= k.sum()

    def conv1d(a: np.ndarray, axis: int) -> np.ndarray:
        pad = [(0, 0)] * a.ndim
        pad[axis] = (radius, radius)
        p = np.pad(a, pad, mode="edge")
        out = np.zeros_like(a, dtype=np.float64)
        for i, w in enumerate(k):
            sl = [slice(None)] * a.ndim
            sl[axis] = slice(i, i + a.shape[axis])
            out += w * p[tuple(sl)]
        return out

    return conv1d(conv1d(arr.astype(np.float64), axis=1), axis=0)


def load_glb_images(path):
    """Return dict of mesh_name -> (positions, uvs, indices, rgba_image)."""
    doc, binary, meshes = glb_meshes(path)
    views = [
        binary[v.get("byteOffset", 0) : v.get("byteOffset", 0) + v["byteLength"]]
        for v in doc["bufferViews"]
    ]
    out = {}
    for node in doc["nodes"]:
        if "mesh" not in node:
            continue
        name = node["name"]
        pr = doc["meshes"][node["mesh"]]["primitives"][0]
        mat = doc["materials"][pr["material"]]
        ti = mat["pbrMetallicRoughness"]["baseColorTexture"]["index"]
        ii = doc["textures"][ti]["source"]
        img = decode_png_rgba(views[doc["images"][ii]["bufferView"]])
        pos = meshes[name]["attrs"]["POSITION"].astype(np.float64) * HHH_SCALE
        uv = meshes[name]["attrs"]["TEXCOORD_0"].astype(np.float64)
        idx = meshes[name]["indices"].reshape(-1, 3)
        out[name] = (pos, uv, idx, img)
    return out


def clean_hhh_arm_texture(arm_rgba: np.ndarray) -> np.ndarray:
    """Remove the black armband stripe painted across the middle of HHH's 64x64 Arm texture."""
    out = arm_rgba.copy()
    lum = 0.299 * out[..., 0] + 0.587 * out[..., 1] + 0.114 * out[..., 2]
    row_l = lum.mean(axis=1)
    # Dark rows belong to the horizontal black armband strap.
    dark = row_l < np.median(row_l) * 0.72
    if dark.any():
        idx = np.arange(len(row_l))
        good = idx[~dark]
        # Dilate by 1 row to catch antialiasing fringes
        bad = dark.copy()
        bad[1:] |= dark[:-1]
        bad[:-1] |= dark[1:]
        good = idx[~bad]
        for x in range(out.shape[1]):
            for c in range(3):
                out[bad, x, c] = np.interp(idx[bad], good, out[good, x, c])
    return out


def clean_hhh_body_texture(body_rgba: np.ndarray) -> np.ndarray:
    """Extend clean lower-abdomen skin across the dark trunk waistband at the bottom of HHH's 128x128 Body texture."""
    out = body_rgba.copy()
    lum = 0.299 * out[..., 0] + 0.587 * out[..., 1] + 0.114 * out[..., 2]
    row_l = lum.mean(axis=1)
    # Bottom ~14 rows are dark trunks
    cut = out.shape[0] - 1
    while cut > out.shape[0] - 28 and row_l[cut] < np.median(row_l[20:95]) * 0.78:
        cut -= 1
    cut = max(cut - 2, out.shape[0] - 28)
    for y in range(cut + 1, out.shape[0]):
        out[y] = out[cut]
    return out


def clean_hhh_thigh_texture(momo_rgba: np.ndarray) -> np.ndarray:
    """Remove dark trunk/knee-pad edges from HHH's 64x32 Momo texture."""
    out = momo_rgba.copy()
    lum = 0.299 * out[..., 0] + 0.587 * out[..., 1] + 0.114 * out[..., 2]
    med = np.median(lum[6:24, 8:56])
    bad = lum < med * 0.65
    if bad.any():
        # Fill dark edge pixels from nearest clean skin pixel vertically/horizontally
        skin_col = np.median(out[~bad, :3], axis=0)
        filled = np.where(bad[..., None], np.array([*skin_col, 255.0]), out)
        blurred = gaussian_blur(filled, sigma=3.0)
        # Soft blend on bad regions
        bad_f = gaussian_blur(bad.astype(np.float64), sigma=1.5)
        out[..., :3] = out[..., :3] * (1.0 - bad_f[..., None]) + blurred[..., :3] * bad_f[..., None]
    return out


def bilinear_wrap(img: np.ndarray, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    x = (np.mod(u, 1.0) * (w - 1))
    y = (np.mod(v, 1.0) * (h - 1))
    x0 = np.floor(x).astype(np.int32)
    y0 = np.floor(y).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    fx = (x - x0)[..., None]
    fy = (y - y0)[..., None]
    return (img[y0, x0] * (1 - fx) + img[y0, x1] * fx) * (1 - fy) + (img[y1, x0] * (1 - fx) + img[y1, x1] * fx) * fy


def barycentric_2d(px, py, ax, ay, bx, by, cx, cy):
    v0x, v0y = bx - ax, by - ay
    v1x, v1y = cx - ax, cy - ay
    v2x, v2y = px - ax, py - ay
    denom = v0x * v1y - v1x * v0y
    if abs(denom) < 1e-12:
        return None
    v = (v2x * v1y - v1x * v2y) / denom
    w = (v0x * v2y - v2x * v0y) / denom
    u = 1.0 - v - w
    return u, v, w


def bake_slot_tile(
    set_pos: np.ndarray,
    set_uv_texel: np.ndarray,
    set_tris: np.ndarray,
    from_kd: KDTree,
    to_pts: np.ndarray,
    hhh_parts: list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]],
    tile_w: int,
    tile_h: int,
    wrap_u: str,
    wrap_v: str,
    fallback_rgb: np.ndarray,
):
    """Rasterize set-01 UV triangles into (tile_h, tile_w), map 3D `from` -> `to`, sample nearest HHH mesh UV."""
    # Map every set-01 vertex to its exact `to` position via body-hd-hhh.glb.
    mapped_pos = np.zeros_like(set_pos)
    for i, p in enumerate(set_pos):
        _, idx, _ = from_kd.find(Vector(p))
        mapped_pos[i] = to_pts[idx]

    # Build combined BVH over HHH target parts.
    all_v, all_f, part_of_face = [], [], []
    v_off = 0
    for pi, (hp, huv, hf, _) in enumerate(hhh_parts):
        all_v.append(hp)
        all_f.append(hf + v_off)
        part_of_face.append(np.full(len(hf), pi, dtype=np.int32))
        v_off += len(hp)
    all_v = np.concatenate(all_v)
    all_f = np.concatenate(all_f)
    part_of_face = np.concatenate(part_of_face)
    tree = BVHTree.FromPolygons([Vector(p) for p in all_v], all_f.tolist())

    # Scale texel UVs (1x N64 texels) to 4x HD pixel coords (tile_w x tile_h).
    # Note: 1x tile size is (tile_w/4, tile_h/4).
    uv_px = set_uv_texel * 4.0

    # Handle wrapped triangles by checking mirrored/repeated copies if UV spans outside [0, tile_w] or [0, tile_h].
    out = np.zeros((tile_h, tile_w, 3), dtype=np.float64)
    hit = np.zeros((tile_h, tile_w), dtype=bool)
    pos_grid = np.zeros((tile_h, tile_w, 3), dtype=np.float64)

    def fold_coord(val, size, mode):
        if mode == "mirror":
            period = 2.0 * size
            m = np.mod(val, period)
            return np.where(m >= size, period - 1e-4 - m, m)
        if mode == "repeat":
            return np.mod(val, size)
        return np.clip(val, 0.0, size - 1e-4)

    for tri in set_tris:
        u0, v0 = uv_px[tri[0]]
        u1, v1 = uv_px[tri[1]]
        u2, v2 = uv_px[tri[2]]
        # Rasterize in raw UV space, then fold pixel coordinates into [0, tile_w) x [0, tile_h)
        min_x = int(np.floor(min(u0, u1, u2)))
        max_x = int(np.ceil(max(u0, u1, u2)))
        min_y = int(np.floor(min(v0, v1, v2)))
        max_y = int(np.ceil(max(v0, v1, v2)))
        if max_x - min_x > tile_w * 2 or max_y - min_y > tile_h * 2:
            continue
        p0, p1, p2 = mapped_pos[tri[0]], mapped_pos[tri[1]], mapped_pos[tri[2]]
        xs = np.arange(min_x, max_x + 1, dtype=np.float64) + 0.5
        ys = np.arange(min_y, max_y + 1, dtype=np.float64) + 0.5
        gx, gy = np.meshgrid(xs, ys)
        res = barycentric_2d(gx, gy, u0, v0, u1, v1, u2, v2)
        if res is None:
            continue
        b0, b1, b2 = res
        inside = (b0 >= -1e-3) & (b1 >= -1e-3) & (b2 >= -1e-3)
        if not inside.any():
            continue
        fx = np.floor(fold_coord(gx[inside], tile_w, wrap_u)).astype(np.int32).clip(0, tile_w - 1)
        fy = np.floor(fold_coord(gy[inside], tile_h, wrap_v)).astype(np.int32).clip(0, tile_h - 1)
        pts3 = (
            b0[inside, None] * p0
            + b1[inside, None] * p1
            + b2[inside, None] * p2
        )
        pos_grid[fy, fx] = pts3
        hit[fy, fx] = True

    # Query HHH BVH for all hit texels!
    hy, hx = np.nonzero(hit)
    for y, x in zip(hy.tolist(), hx.tolist()):
        p = Vector(pos_grid[y, x])
        loc, _, fi, _ = tree.find_nearest(p)
        if loc is None:
            continue
        pi = int(part_of_face[fi])
        hp, huv, hf, himg = hhh_parts[pi]
        # Compute local triangle index inside this part
        # Re-find vertex indices directly from global all_f[fi] - part offset:
        a, b, c = all_f[fi]
        # Barycentric coords in 3D on triangle (all_v[a], all_v[b], all_v[c])
        va, vb, vc = all_v[a], all_v[b], all_v[c]
        v0 = vb - va
        v1 = vc - va
        v2 = np.array([loc.x, loc.y, loc.z]) - va
        d00, d01, d11 = float(v0 @ v0), float(v0 @ v1), float(v1 @ v1)
        d20, d21 = float(v2 @ v0), float(v2 @ v1)
        denom = d00 * d11 - d01 * d01
        if abs(denom) < 1e-12:
            wa, wb, wc = 1.0, 0.0, 0.0
        else:
            wb = np.clip((d11 * d20 - d01 * d21) / denom, 0.0, 1.0)
            wc = np.clip((d00 * d21 - d01 * d20) / denom, 0.0, 1.0)
            wa = max(0.0, 1.0 - wb - wc)
            s = wa + wb + wc
            wa, wb, wc = wa / s, wb / s, wc / s
        # Local indices inside hhh_parts[pi]
        off = sum(len(hhh_parts[k][0]) for k in range(pi))
        uv = wa * huv[a - off] + wb * huv[b - off] + wc * huv[c - off]
        rgb = bilinear_wrap(himg, np.array([uv[0]]), np.array([uv[1]]))[0, :3]
        out[y, x] = rgb

    # Fill any unhit texels smoothly via iterative neighbor diffusion so no black seams appear!
    if not hit.all():
        if hit.any():
            # Nearest-hit fill via simple multi-pass dilation + Gaussian smooth outside hit mask
            cur = out.copy()
            filled = hit.copy()
            for _ in range(max(tile_w, tile_h)):
                if filled.all():
                    break
                nxt = cur.copy()
                nf = filled.copy()
                for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                    sy0, sy1 = max(0, -dy), min(tile_h, tile_h - dy)
                    sx0, sx1 = max(0, -dx), min(tile_w, tile_w - dx)
                    dy0, dy1 = max(0, dy), min(tile_h, tile_h + dy)
                    dx0, dx1 = max(0, dx), min(tile_w, tile_w + dx)
                    take = (~nf[dy0:dy1, dx0:dx1]) & filled[sy0:sy1, sx0:sx1]
                    if take.any():
                        nxt[dy0:dy1, dx0:dx1][take] = cur[sy0:sy1, sx0:sx1][take]
                        nf[dy0:dy1, dx0:dx1][take] = True
                cur, filled = nxt, nf
            out = cur
        else:
            out[:] = fallback_rgb

    # Light smoothing to remove tiny nearest-triangle UV step noise while keeping sharp muscle definition
    out_soft = gaussian_blur(out, sigma=0.7)
    blended = np.clip(np.round(out * 0.7 + out_soft * 0.3), 0, 255).astype(np.uint8)
    rgba = np.zeros((tile_h, tile_w, 4), dtype=np.uint8)
    rgba[..., :3] = blended
    rgba[..., 3] = 255
    return rgba


def build_body_skin_mask_and_palette(rgba: np.ndarray, pal_id: str, med_skin: np.ndarray, palettes_dict: dict):
    """Build 16-shade (or 15-shade for upper_leg) skin mask + calibrated palette matching `pal_id`."""
    raw = bytes.fromhex(palettes_dict[pal_id])
    # Decode skin 0 row (16 entries) and keep opaque skin-varying indices
    cols_s0 = []
    valid_shades = []
    for k in range(16):
        # Check across skins 0..7 that entry k is opaque and skin-varying
        entries = []
        for sk in range(8):
            off = (sk * 16 + k) * 2
            w = (raw[off] << 8) | raw[off + 1]
            r = ((w >> 11) & 31); r = (r << 3) | (r >> 2)
            g = ((w >> 6) & 31);  g = (g << 3) | (g >> 2)
            b = ((w >> 1) & 31);  b = (b << 3) | (b >> 2)
            a = 255 if (w & 1) else 0
            entries.append((r, g, b, a))
        if all(e[3] == 255 for e in entries) and len(set(entries)) >= 5:
            valid_shades.append(k)
            cols_s0.append(entries[0][:3])

    cols_s0 = np.array(cols_s0, dtype=np.float64)
    ref_y = 0.299 * cols_s0[:, 0] + 0.587 * cols_s0[:, 1] + 0.114 * cols_s0[:, 2]
    # Shade 7 in pal 10565..10583 is exact canonical mid-skin swatch (#d69484 on skin 0)
    mid_idx = valid_shades.index(7)
    ref_y_mid = float(ref_y[mid_idx])

    # Build calibrated source ramp from HHH's actual median skin colour
    src_ramp = np.zeros_like(cols_s0)
    for i in range(len(valid_shades)):
        ratio = ref_y[i] / ref_y_mid
        c = med_skin * ratio
        if ratio > 1.0:
            t = min(1.0, (ratio - 1.0) * 0.4)
            c = c * (1.0 - t) + np.array([255.0, 240.0, 225.0]) * t
        src_ramp[i] = np.clip(c, 4.0, 255.0)
    src_y = 0.299 * src_ramp[:, 0] + 0.587 * src_ramp[:, 1] + 0.114 * src_ramp[:, 2]

    rgb = rgba[..., :3].astype(np.float64)
    pix_y = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    nearest_i = np.argmin(np.abs(pix_y[..., None] - src_y[None, None, :]), axis=2)
    mask_val = (nearest_i + 1).astype(np.uint8)

    mask_rgba = np.zeros_like(rgba)
    mask_rgba[..., 0] = mask_val
    mask_rgba[..., 1] = mask_val
    mask_rgba[..., 2] = mask_val
    mask_rgba[..., 3] = 255

    palette = {}
    for i, shade in enumerate(valid_shades):
        r, g, b = np.round(src_ramp[i]).astype(int)
        palette[str(i + 1)] = {
            "channel": "skin",
            "shade": shade,
            "source": f"#{r:02x}{g:02x}{b:02x}",
        }
    return mask_rgba, palette


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    manifest = json.loads(open(os.path.join(CREATOR, "manifest.json")).read())
    palettes_dict = json.loads(open(os.path.join(CREATOR, "palettes.json")).read())["palettes"]

    # Load body-hd-hhh.glb (`from` -> `to`)
    _, _, bh = glb_meshes(BODY_HHH_GLB)
    from_pts = bh["from"]["attrs"]["POSITION"].astype(np.float64)
    to_pts = bh["to"]["attrs"]["POSITION"].astype(np.float64)
    from_kd = KDTree(len(from_pts))
    for i, p in enumerate(from_pts):
        from_kd.insert(Vector(p), i)
    from_kd.balance()

    # Load HHH.glb body parts and clean gear edges off bare skin textures
    hhh_meshes = load_glb_images(HHH_GLB)
    body_p, body_uv, body_f, body_img = hhh_meshes["HHH_body_Body"]
    body_img = clean_hhh_body_texture(body_img)
    arm_p, arm_uv, arm_f, arm_img = hhh_meshes["HHH_body_Arm"]
    arm_img = clean_hhh_arm_texture(arm_img)
    momo_p, momo_uv, momo_f, momo_img = hhh_meshes["HHH_body_Momo"]
    momo_img = clean_hhh_thigh_texture(momo_img)

    # Measure HHH's single consistent bare-skin median colour across his clean torso skin
    # so ALL baked body tiles share one unified skin calibration (zero seams between torso/abs/arms/legs!).
    clean_torso_samples = body_img[24:90, 8:120, :3].reshape(-1, 3)
    med_skin = np.median(clean_torso_samples, axis=0)
    print(f"HHH unified bare-skin median RGB: {np.round(med_skin, 1).tolist()}")

    # Load set-01.glb HD meshes
    _, _, set01 = glb_meshes(SET01_GLB)

    # Slots to bake for Medium 1 (build-02, skinSet 0):
    # (output_slug, node_name, slot_keys, pic_id, pal_id, hhh_parts)
    jobs = [
        ("medium-1-upper-body",      "upper_body",      ["3:10566"],              "10566", "10565", [(body_p, body_uv, body_f, body_img)]),
        ("medium-1-upper-body-back", "upper_body_2",    ["24:10572"],             "10572", "10571", [(body_p, body_uv, body_f, body_img)]),
        ("medium-1-lower-abdomen",   "lower_abdomen",   ["2:10568"],              "10568", "10567", [(body_p, body_uv, body_f, body_img)]),
        ("medium-1-lower-back",      "lower_abdomen_2", ["23:10574"],             "10574", "10573", [(body_p, body_uv, body_f, body_img)]),
        ("medium-1-upper-arm",       "left_upper_arm",  ["12:10578", "19:10578"], "10578", "10577", [(arm_p, arm_uv, arm_f, arm_img)]),
        ("medium-1-upper-leg",       "left_upper_leg",  ["7:10584", "14:10584"],  "10584", "10583", [(momo_p, momo_uv, momo_f, momo_img)]),
    ]

    textures_cfg = {}
    baked_preview = []
    for slug, node_name, slot_keys, pic_id, pal_id, hhh_parts in jobs:
        pic_meta = manifest["pictures"][pic_id]
        tw, th = pic_meta["width"] * 4, pic_meta["height"] * 4
        wrap_u, wrap_v = pic_meta.get("wrap", ["repeat", "repeat"])
        m = set01[node_name]
        rgba = bake_slot_tile(
            m["attrs"]["POSITION"].astype(np.float64),
            m["attrs"]["TEXCOORD_0"].astype(np.float64),
            m["indices"].reshape(-1, 3),
            from_kd,
            to_pts,
            hhh_parts,
            tw,
            th,
            wrap_u,
            wrap_v,
            med_skin,
        )
        mask_rgba, palette = build_body_skin_mask_and_palette(rgba, pal_id, med_skin, palettes_dict)
        src_path = os.path.join(OUT_DIR, f"{slug}.png")
        msk_path = os.path.join(OUT_DIR, f"{slug}-mask.png")
        save_png_rgba(src_path, rgba)
        save_png_rgba(msk_path, mask_rgba)
        entry = {
            "src": f"assets/characters/creator/custom/bodies/{slug}.png",
            "mask": f"assets/characters/creator/custom/bodies/{slug}-mask.png",
            "palette": palette,
        }
        for skey in slot_keys:
            textures_cfg[skey] = entry
        baked_preview.append((slug, rgba))
        print(f"Baked {slug:26s} ({tw}x{th}) -> {len(slot_keys)} slot(s), {len(palette)} skin shades")

    # Update build-02 ("Medium 1") in data/creator/parts/builds.json
    builds_doc = json.loads(open(BUILDS_JSON).read())
    for item in builds_doc["items"]:
        if item["id"] == "build-02":
            item["assets"] = {"textures": textures_cfg}
            break
    with open(BUILDS_JSON, "w") as fh:
        json.dump(builds_doc, fh, indent=2)
        fh.write("\n")
    print("Updated build-02 (Medium 1) in builds.json")


if __name__ == "__main__":
    main()
