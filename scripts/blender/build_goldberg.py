"""Build an editable Creator 2 wrestler from the original unrigged Goldberg GLB.

  /opt/blender/blender -b --factory-startup --python-exit-code 1 -P scripts/blender/build_goldberg.py

Mesh numbers refer to this export's node names, not glTF array indices.
All transforms are in glTF axes (Y up, +Z front). The 2.5-unit source has
no height metadata. Use a 1.93 m standing frame including the boot soles.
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
import sculpt_exact_head_blender as head
import sculpt_exact_body_and_head_blender as joint
from fit_exact_head_morph import REPO, UNIFIED, smoothstep
import build_highpoly_accessories as gear
from build_highpoly_accessories import FITS

SOURCE = REPO / "scripts/blender/references/goldberg_unrigged.glb"
SCALE = 1.93 / 2.5


def source_meshes():
    raw, _ = fit.load_glb_meshes(SOURCE)
    parts = {}
    for name, (points, tris) in raw.items():
        i = int(name.split("_")[1])
        p = (points + [0, 1.25, 0])*SCALE
        x, y, z = p.T
        # Straighten the relaxed arms and remove the outward splay of the
        # shins. Use the same change of frame for skin, pads and the ink.
        if i in (4, 5, 19, 20):
            a = abs(x)
            t = smoothstep(.21, .37, a)
            y += t*np.interp(a, [.24, .40, .51, .62, .73], [0, .048, .07, .095, .113])
            z -= t*np.interp(a, [.24, .39, .51, .62, .73], [0, .006, .013, .05, .092])
            x += np.sign(x)*t*(a-.24)*.066
        elif i in (9, 10, 21, 22, 23):
            x -= np.sign(x)*np.clip((.93-y)*.086, 0, .069)
        parts[i] = p, tris
    return parts


def join(a, b):
    return np.vstack([a[0], b[0]]), np.vstack([a[1], b[1]+len(a[0])])


def rest_frame(p):
    """Map base skin and rig pivots together, retaining the open hand chains."""
    x, y, z = p.T
    ax = abs(x)
    arm = smoothstep(.15, .31, ax)*smoothstep(1.19, 1.32, y)
    leg = 1-smoothstep(.76, .95, y)
    head_weight = smoothstep(1.46, 1.55, y)*(1-smoothstep(.12, .19, ax))
    q = p.copy()
    q[:, 1] = np.interp(y, [0, .092, .53, .94, 1.14, 1.406, 1.468, 1.545, 1.746],
                        [0, .10, .545, 1.035, 1.255, 1.55, 1.63, 1.715, 1.93])
    q[:, 0] = x*(1 + .19*(1-leg))
    q[:, 2] = (z+.035)*(1+.21*(1-leg)) - .039
    q[:, 2] += .05*head_weight
    # The file lacks bare elbows and knees. Bridge the pad openings with
    # the base's anatomy instead of collapsing the mesh onto the cut edges.
    q[:, 0] += np.sign(x)*leg*(ax-.11)*.20*smoothstep(.1, .35, y)
    q[:, 2] += leg*(z+.035)*.18*smoothstep(.10, .35, y)
    hand = smoothstep(.55, .67, ax)
    scale = 1.22 - .19*hand
    reach = np.interp(ax, [.15, .203, .444, .678, .90], [.17, .23, .523, .754, .984])
    arm_p = np.column_stack([np.sign(x)*reach, 1.55+(y-1.406)*scale, -.056+(z+.063)*scale])
    q += arm[:, None]*(arm_p-q)
    return q


def fit_goldberg(parts):
    bodies, rest = fit.load_glb_meshes(UNIFIED / "base_body.glb")
    bp, bt = bodies["UnifiedBody"]
    # The neck is part of Mesh_2. Cut below the chin for landmark detection
    # but keep the complete surface for joint registration and UV transfer.
    p, t = parts[2]
    t = t[p[t, 1].min(1) > 1.668]
    used, inverse = np.unique(t, return_inverse=True)
    meshes = {"face": (p[used], inverse.reshape(-1, 3)), "eyes": join(parts[11], parts[12]),
              "teeth": parts[14], "body_torso": parts[3], "body_boot": parts[23]}
    r = head.sculpt_head_in_blender(SOURCE, "goldberg", "Goldberg", write=False, target_meshes=meshes)
    groups = {"torso": [parts[3]], "hips": [parts[24]], "arms": [parts[4], parts[5]],
              "legs": [parts[9], parts[10]], "neck": [parts[2]],
              "pads": [parts[i] for i in (19, 20, 21, 22)]}
    neutral = np.zeros(3)
    anchors = dict(zip(rest, rest_frame(np.array(list(rest.values())))))
    joints = joint.fitted_joints(rest, anchors, groups, neutral)
    initial = rest_frame(bp)
    initial[:, 1] -= initial[:, 1].min()
    b, h, offset, quality, eye = joint.solve_joint("goldberg", r, (bp, bt), rest, joints, groups, neutral,
                                                  complete_scalp=True, initial_body=initial)
    # Smoothing at the floor can lift the soles by a few microns.
    b[:, 1] -= b[:, 1].min() * (1 - smoothstep(.01, .08, b[:, 1]))
    bones = {k: np.round(p-rest[k], 8).tolist() for k, p in joints.items()}
    body = joint.export_morph("goldberg", "body", bp, b, bones)
    hp = r["bh_raw"]
    face = joint.export_morph("goldberg", "head", np.vstack([hp, r["be_raw"], r["bt_raw"]]),
                              np.vstack([h, eye["balls"], r["bt_fitted"]+offset]),
                              {k: bones[k] for k in ("Head", "neck_01")})
    b, h = joint.verify_morphs(body, face, (bp, bt), (hp, r["bh_idx"]), quality)
    quality["crownMm"] = round(float(h[:, 1].max()*1000), 2)
    print(quality)
    report = dict(character="goldberg", targetGlb=str(SOURCE.relative_to(REPO)), scale=SCALE,
                  alignmentShiftMeters=[0, round(1.25*SCALE, 8), 0], projectionOffsetMeters=(-offset).round(8).tolist(),
                  method="unrigged_welded_body_neck_head_bvh_laplacian", fitQuality=quality)
    for doc in [body, face]:
        (UNIFIED / f"morphs/{doc['target']}/goldberg_exact.json").write_text(json.dumps(doc, separators=(",", ":"))+"\n")
    (FITS / "goldberg_head_delta_analysis.json").write_text(json.dumps(report, indent=2)+"\n")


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
    # Mesh_17 and 18 are closed fists. Rebuild the cuffs and finger openings
    # on the articulated hands so that each digit can still bend independently.
    gear.gloves(w, "goldberg_gloves")
    for name, ids in [("elbow_pads", [19, 20]), ("knee_pads", [21, 22]), ("boots", [23])]:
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
        uvs, images = zip(*(material(SOURCE, f"Mesh_{i}") for i in ids))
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


def texels(w, part, *, rest=False):
    """Rasterize the fitted skin in its original UV layout."""
    uv, _ = material(UNIFIED / f"base_{part}.glb", "Unified"+part.title())
    grid = np.full((512, 512, 3), np.nan)
    points = (w.base if rest else w.pos)[part]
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
    uv, im = material(SOURCE, f"Mesh_{key}")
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
    x = abs(x)
    color, dist = sample(p, parts, 2)
    # Normalize to the base skin's palette before the editor applies its tint.
    cheeks = (x > .034) & (x < .055) & (y > 1.75) & (y < 1.78) & (z > .068)
    skin = np.array([196, 134, 109])
    balance = skin/np.median(color[cheeks], axis=0)
    color *= balance
    # At the nose rim, a nearest hit can land inside just one nostril.
    # Blend the two samples there without mirroring the rest of the face.
    rim = (1-smoothstep(.018, .028, x))*(1-smoothstep(.009, .017, abs(y-1.77)))*smoothstep(.11, .13, z)
    at = rim > 0
    opposite, _ = sample(p[at]*[-1, 1, 1], parts, 2)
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
    chest, distance = sample(p[torso], parts, 3)
    reference = torso & (abs(x) > .08) & (abs(x) < .17) & (y > 1.26) & (y < 1.49) & (z > .035)
    # The baked source photos have different white balances. Transfer only
    # the chest detail relative to nearby bare skin, retaining the base tone.
    lum = chest @ [.299, .587, .114]
    lum /= np.percentile(lum[reference[torso]], 78)
    factor = (1-smoothstep(.14, .25, abs(x)))*smoothstep(1.09, 1.20, y)
    blend = factor[torso]*(1-smoothstep(.008, .025, distance))
    base[torso] *= 1 + .62*(np.clip(lum, .35, 1.055)-1)[:, None]*blend[:, None]
    base = skin+(base-skin)*collar_fade(w, p)[:, None]
    paint("textures/goldberg_body.png", mask, base)
    arm = (x > .145) & (x < .47) & (y > 1.39)
    ink, dist = sample(p[arm], parts, 4)
    tattoo = np.zeros(len(p))
    tattoo[arm] = (1-smoothstep(43, 99, ink[:, 0]))*(1-smoothstep(.006, .023, dist))
    paint("tattoos/goldberg_tribal.png", mask, [26, 35, 34], tattoo)
    # Follow the exported trunks' waist and leg openings around the pelvis.
    zone = (y > .87) & (y < 1.22)
    tree = gear.tree_of(*parts[24])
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
    parts = source_meshes()
    if "--textures-only" not in sys.argv:
        fit_goldberg(parts)
        equipment(gear.Wrestler("goldberg"), parts)
    textures(gear.Wrestler("goldberg"), parts)
