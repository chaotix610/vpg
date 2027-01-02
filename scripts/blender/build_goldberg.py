"""Rebake Goldberg’s wardrobe and skin after sculpt_exact_body_and_head_blender.py.

  /opt/blender/blender -b --factory-startup --python-exit-code 1 -P scripts/blender/build_goldberg.py

The rigged source is already in VPG rest space (metres, Y up, +Z front).
The older unrigged goldberg_exact morph remains available to saved characters.
"""
import json
import struct
import sys
import tempfile

from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fit_exact_head_morph as fit
from creator2_highpoly_targets import MODELS, TARGETS
from fit_exact_head_morph import UNIFIED, smoothstep
import build_highpoly_accessories as gear

SLUG = "goldberg_rigged"
SOURCE = MODELS / TARGETS[SLUG].filename


def join(a, b):
    return np.vstack([a[0], b[0]]), np.vstack([a[1], b[1]+len(a[0])])


def read_pixels(path):
    im = bpy.data.images.load(str(path), check_existing=False)
    im.colorspace_settings.name = "Non-Color"
    w, h = im.size
    rgba = np.empty(w*h*4, dtype="f")
    im.pixels.foreach_get(rgba)
    bpy.data.images.remove(im)
    return rgba.reshape(h, w, 4)[::-1].astype(float)*255


def material(path, name):
    """Read tightly packed UVs and embedded diffuse art without reordering seams."""
    data = path.read_bytes()
    n = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20+n])
    buf = memoryview(data)[28+n:]

    def view(i):
        v = doc["bufferViews"][i]
        offset = v.get("byteOffset", 0)
        return buf[offset:offset+v["byteLength"]]

    prim = next(m for m in doc["meshes"] if m["name"] == name)["primitives"][0]
    a = doc["accessors"][prim["attributes"]["TEXCOORD_0"]]
    uv = np.frombuffer(view(a["bufferView"]), "<f4", a["count"]*2, a.get("byteOffset", 0)).reshape(-1, 2)
    if path != SOURCE:
        return uv.astype(float), None
    index = doc["materials"][prim["material"]]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    image = doc["images"][doc["textures"][index]["source"]]
    with tempfile.TemporaryDirectory() as folder:
        jpg = Path(folder)/"material.jpg"
        jpg.write_bytes(view(image["bufferView"]))
        pixels = read_pixels(jpg)
    return uv.astype(float), pixels


def equipment(w, parts):
    # The source gloves are closed fists. Rebuild the cuffs and finger openings
    # on the articulated hands so that each digit can still bend independently.
    gear.gloves(w, "goldberg_gloves")
    for name, ids in [("elbow_pads", ["elbow_pad_l", "elbow_pad_r"]),
                      ("knee_pads", ["knee_pad_l", "knee_pad_r"]), ("boots", ["boots"])]:
        source = [parts[i] for i in ids]
        vertices, faces = join(*source) if len(ids) == 2 else source[0]
        p, t, back = fit.weld_vertices(vertices, faces, tol=5)
        skin = w.pos["body"]
        if name == "boots":
            p = gear.fit_boots(w, p, t)
            # Leave room for the 10 µm convergence tolerance of to_rest.
            p[:, 1] = np.maximum(.00002, p[:, 1])
        else:
            axis = 0 if name == "elbow_pads" else 1
            v = abs(p[:, axis])
            region = (abs(skin[:, axis]) > v.min()+.008) & (abs(skin[:, axis]) < v.max()-.008)
            p = gear.enclose(p, t, w.tree["body"], skin[region], .007)
        uvs, images = zip(*(material(SOURCE, f"goldberg_{i}") for i in ids))
        uv = np.vstack([(entry+[j, 0])/[len(ids), 1] for j, entry in enumerate(uvs)])
        image = np.hstack(images)
        image[:, :, :3] = np.clip(1.85*image[:, :, :3], 0, 255)
        mesh = gear.Mesh()
        # Preserve UV splits but discard the scan's triangle soup. Binding
        # and resculpting cost scale with the number of exported vertices.
        _, take, index = np.unique(np.column_stack([back, uv]), axis=0, return_index=True, return_inverse=True)
        visible = back[take]
        mesh.add(p[visible], uv[take], index.ravel()[faces])
        key = "goldberg_"+name
        rest = w.to_rest(p, "body", key)[visible]
        # The source has no skin under the pads. Line the shell with the
        # articulated skin topology so the fabric still covers a bent joint.
        base = w.base["body"]
        triangles = w.tris["body"]
        centres = skin[triangles].mean(1)
        x, y = abs(centres[:, 0]), centres[:, 1]
        if name == "elbow_pads":
            inside = (x > .455) & (x < .606)
        elif name == "knee_pads":
            inside = (y > .455) & (y < .613)
        else:
            inside = y < .121
        ids, index = np.unique(triangles[inside], return_inverse=True)
        lining = skin[ids]+.0018*w.normals["body"][ids]
        lining[:, 1] = np.maximum(.00002, lining[:, 1])
        mesh.add(lining, np.full((len(ids), 2), .5), index.reshape(-1, 3))
        rest = np.vstack([rest, base[ids]+lining-skin[ids]])
        gear.write_glb(UNIFIED / f"clothing_meshes/{key}.glb", key, mesh, rest, image, mesh.arrays()[0])


def texels(w, part, *, rest=False, surface=None):
    """Rasterize the fitted skin in its original UV layout."""
    uv, _ = material(UNIFIED / f"base_{part}.glb", "Unified"+part.title())
    grid = np.full((512, 512, 3), np.nan)
    points = (w.base if rest else w.pos)[part] if surface is None else surface
    for face in w.tris[part]:
        tri = uv[face]*512 - .5
        lo, hi = np.maximum(np.ceil(tri.min(0)), 0).astype(int), np.minimum(np.floor(tri.max(0)), 511).astype(int)
        if (hi < lo).any():
            continue
        m = tri[1:]-tri[0]
        if abs(np.linalg.det(m)) < 1e-8:
            continue
        xx, yy = np.mgrid[lo[0]:hi[0]+1, lo[1]:hi[1]+1].reshape(2, -1)
        ab = (np.column_stack([xx, yy])-tri[0]) @ np.linalg.inv(m)
        bary = np.column_stack([1-ab.sum(1), ab])
        hit = bary.min(1) >= -1.e-6
        grid[yy[hit], xx[hit]] = bary[hit] @ points[face]
    used = np.isfinite(grid[:, :, 0])
    return used, grid[used]


def sample(points, parts, key):
    """Interpolate the source triangle's UV at the closest point in 3D."""
    vertices, triangles = parts[key]
    tree = gear.tree_of(vertices, triangles)
    hits = [tree.find_nearest(p) for p in points]
    face = triangles[[hit[2] for hit in hits]]
    a, b, c = vertices[face].transpose(1, 0, 2)
    u, v, d = b-a, c-a, np.array([h[0] for h in hits])-a
    normal = np.cross(u, v)
    normal /= np.maximum((normal*normal).sum(1, keepdims=True), 1e-20)
    s, t = (np.cross(d, v)*normal).sum(1), (np.cross(u, d)*normal).sum(1)
    uv, im = material(SOURCE, f"goldberg_{key}")
    coords = np.einsum("ij,ijk->ik", np.column_stack([1-s-t, s, t]), uv[face])
    size = np.array([im.shape[1], im.shape[0]])
    tex = np.clip(coords*size-.5, 0, size-1.001)
    i, j = tex.astype(int).T
    fx, fy = (tex-np.floor(tex)).T[:, :, None]
    color = ((1-fy)*((1-fx)*im[j, i]+fx*im[j, i+1]) + fy*((1-fx)*im[j+1, i]+fx*im[j+1, i+1]))
    return color[:, :3], np.array([h[3] for h in hits])


def atlas(mask, rgb, alpha=1., opaque=False):
    """Bleed colour across UV island boundaries for mip filtering."""
    image = np.zeros((512, 512, 4))
    image[mask, :3] = rgb
    image[mask, 3] = 255*np.clip(alpha, 0, 1)
    valid = mask.copy()
    for _ in range(7):
        for axis, direction in ((0, 1), (1, 1), (0, -1), (1, -1)):
            edge = np.roll(valid, direction, axis) & ~valid
            image[edge] = np.roll(image, direction, axis)[edge]
            valid |= edge
    image[image[..., 3] < .5, :3] = 0
    if opaque:
        image[~valid] = [194, 134, 108, 255]
    return np.rint(image.clip(0, 255))


def paint(path, mask, rgb, alpha=1.):
    image = atlas(mask, rgb, alpha, path.startswith(("faces/", "textures/")))
    (UNIFIED / path).write_bytes(gear.png(image))


def collar_fade(w, points):
    manifest = json.loads((UNIFIED/"manifest.json").read_text())
    ring = w.pos["body"][manifest["neckCollar"]["bodyVertexIndices"]]
    distance = np.full(len(points), np.inf)
    for v in ring:
        distance = np.minimum(distance, np.linalg.norm(points-v, axis=1))
    return smoothstep(.018, .084, distance)


def textures(w, parts):
    mask, p = texels(w, "head")
    x, y, z = p.T
    # Express the facial masks relative to the new mouth centre. Texture
    # sampling uses the original rig-space points throughout.
    y = y - w.analysis["landmarkDeltasMm"]["mouth_center"]["targetMm"][1] / 1000 + 1.733
    x = abs(x)
    color, dist = sample(p, parts, "head")
    # Normalize to the base skin's palette before the editor applies its tint.
    cheeks = (x > .034) & (x < .055) & (y > 1.75) & (y < 1.78) & (z > .068)
    skin = np.array([196, 134, 109])
    balance = skin/np.median(color[cheeks], axis=0)
    color *= balance
    # At the nose rim, a nearest hit can land inside just one nostril.
    # Blend the two samples there without mirroring the rest of the face.
    rim = (1-smoothstep(.018, .028, x))*(1-smoothstep(.009, .017, abs(y-1.77)))*smoothstep(.11, .13, z)
    at = rim > 0
    opposite, _ = sample(p[at]*[-1, 1, 1], parts, "head")
    tint = np.maximum(.5*(color[at]+opposite*balance), .32*skin)
    color[at] += (tint-color[at])*rim[at, None]
    fade = smoothstep(1.59, 1.69, y)*(1-smoothstep(.012, .038, dist))
    color = skin + (color-skin)*(fade*collar_fade(w, p))[:, None]
    # Reduce the scan's cool green cast on the shaved scalp.
    scalp = (1-smoothstep(.015, .092, z))*smoothstep(1.68, 1.78, y)
    color = color*(1-.45*scalp[:, None]) + .45*scalp[:, None]*skin
    # Separate the dark goatee from the lip and nose. Preserve the original
    # stubble detail on the dyeable overlay, blend from the cheeks when shaved.
    beard = (1-smoothstep(.033, .051, x))*smoothstep(.081, .109, z)
    beard *= 1-smoothstep(1.752, 1.764, y)
    beard *= smoothstep(.75, 1.13, np.hypot(x/.033, (y-1.733)/.009))
    alpha = beard*(1-smoothstep(75, 164, color[:, 0]))
    paint("facial_hair/goldberg_goatee.png", mask, color, alpha)
    beard_edge = (1-smoothstep(.029, .056, x))*smoothstep(.07, .115, z)
    beard_edge *= (1-smoothstep(1.751, 1.766, y))*smoothstep(.74, 1.13, np.hypot(x/.033, (y-1.733)/.009))
    grain = np.random.default_rng(73).normal(0, 4, (len(color), 1))
    shaved = skin*(.90 + .055*smoothstep(1.675, 1.704, y[:, None]))+grain
    color += (shaved-color)*np.maximum(beard_edge, alpha)[:, None]
    paint("faces/goldberg.png", mask, color)

    mask, p = texels(w, "body")
    x, y, z = p.T
    # Keep the source chest hair, sternum and abdominal detail on a
    # separate skin. Fade to the shared base on the arms and below the belt.
    base = read_pixels(UNIFIED/"textures/base_body_skin_ripped.png")[mask, :3]
    torso = (abs(x) < .28) & (y > 1.08)
    chest, distance = sample(p[torso], parts, "torso")
    reference = torso & (abs(x) > .08) & (abs(x) < .17) & (y > 1.26) & (y < 1.49) & (z > .035)
    # Match the body base skin tone to the head skin reference so face and body
    # tint uniformly under Goldberg's deep bronze preset complexion.
    base_med = np.median(base[reference], axis=0)
    base = np.clip(base * (skin / np.maximum(base_med, 1.0)), 0.0, 255.0)
    # Transfer chest hair, sternum and abdominal detail relative to nearby bare skin.
    lum = chest @ [.299, .587, .114]
    lum /= np.percentile(lum[reference[torso]], 78)
    factor = (1-smoothstep(.14, .25, abs(x)))*smoothstep(1.09, 1.20, y)
    blend = factor[torso]*(1-smoothstep(.008, .025, distance))
    base[torso] *= 1 + .80*(np.clip(lum, .35, 1.06)-1)[:, None]*blend[:, None]
    base = skin+(base-skin)*collar_fade(w, p)[:, None]
    paint("textures/goldberg_body.png", mask, base)
    arm = (x > .145) & (x < .47) & (y > 1.39)
    ink, dist = sample(p[arm], parts, "upperarm_l")
    tattoo = np.zeros(len(p))
    tattoo[arm] = (1-smoothstep(43, 99, ink[:, 0]))*(1-smoothstep(.006, .023, dist))
    paint("tattoos/goldberg_tribal.png", mask, [26, 35, 34], tattoo)
    # Follow the exported trunks' waist and leg openings around the pelvis.
    zone = (y > .87) & (y < 1.22)
    tree = gear.tree_of(*parts["trunks"])
    coverage = np.zeros(len(p))
    coverage[zone] = 1-smoothstep(.004, .014, np.array([tree.find_nearest(v)[3] for v in p[zone]]))
    # Bridge the seam between the waistband and brief panels.
    low = .915 + .158*smoothstep(.026, .20, abs(x))
    high = 1.17 + .022*smoothstep(.02, .14, -z)
    belt = smoothstep(low, low+.008, y)*(1-smoothstep(high, high+.004, y))
    coverage = np.maximum(smoothstep(.07, .7, coverage), belt)
    band = smoothstep(1.121, 1.148, y)
    paint("clothing_layers/goldberg_trunks.png", mask, (26 + 6*band + np.sin(y*680)*1.8)[:, None], coverage)


if __name__ == "__main__":
    wrestler = gear.Wrestler(SLUG)
    raw, _ = fit.load_glb_meshes(SOURCE)
    parts = {name.removeprefix("goldberg_"): (p + wrestler.ground, t) for name, (p, t) in raw.items()}
    if "--textures-only" not in sys.argv:
        equipment(wrestler, parts)
    textures(wrestler, parts)
    path = UNIFIED / "roster_presets/goldberg.json"
    preset = json.loads(path.read_text())
    preset["headMorph"] = preset["bodyMorph"] = SLUG + "_exact"
    path.write_text(json.dumps(preset, indent=2) + "\n")
