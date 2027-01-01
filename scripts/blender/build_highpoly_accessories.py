#!/usr/bin/env python3
"""
Removable 3D gear for the two high-poly anchors of HD Character Creator 2.

  Jeff Hardy   hair/jeff_hardy_front_hair.glb               swept-back front hair volume
               clothing_meshes/jeff_hardy_necklace.glb      bead string and pendant
               clothing_meshes/jeff_hardy_earrings.glb      open hoops
  Undertaker   clothing_meshes/undertaker_gloves_3d.glb     fingerless gloves
               clothing_meshes/undertaker_elbow_pad_3d.glb  left elbow pad
               clothing_meshes/undertaker_hat.glb           wide-brim hat (entrance)
               clothing_meshes/undertaker_trench_coat.glb   trench coat (entrance)

Every part is modelled on the FITTED body or head, in glTF axes and metres. The
runtime binds parts to the four nearest vertices of the UNDEFORMED base mesh, so
each part is then moved back through that binding (`to_rest`). Worn by their
owner the parts land where they were modelled; on others they follow the skin.

Run after sculpt_exact_body_and_head_blender.py and build_highpoly_hair_and_gear.py:
  /opt/blender/blender -b --factory-startup --python-exit-code 1 \
      --python scripts/blender/build_highpoly_accessories.py [-- --only NAME]
"""

from __future__ import annotations

import json
import struct
import sys
import zlib
from pathlib import Path

import numpy as np
from mathutils.bvhtree import BVHTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fit_exact_head_morph as fit
from fit_exact_head_morph import REPO, UNIFIED, smoothstep
from hairline_shapes import HAIRLINES

MODELS = REPO / "public/assets/characters/models"
FITS = Path(__file__).resolve().parent / "exact_head_fits"
GLB = {"undertaker": "Undertaker-highpoly.glb", "jeff_hardy": "jeff-hardy-highpoly.glb"}


# ---------------------------------------------------------------------------
# The fitted wrestler
# ---------------------------------------------------------------------------

def nearest4_delta(query, base, delta):
    """`bindMeshToSurface(k=4)` + `deformBoundMesh` of src/content/creator2Unified.ts."""
    out = np.empty_like(query)
    for i in range(0, len(query), 256):
        q = query[i:i + 256]
        d2 = np.sum((q[:, None] - base[None]) ** 2, axis=2)
        idx = np.argpartition(d2, 4, axis=1)[:, :4]
        w = 1 / (np.take_along_axis(d2, idx, 1) + 1e-10)
        w /= w.sum(1, keepdims=True)
        out[i:i + 256] = np.sum(delta[idx] * w[..., None], axis=1)
    return out


def tree_of(p, t):
    return BVHTree.FromPolygons([tuple(v) for v in p], [tuple(map(int, f)) for f in t], all_triangles=True)


def cast(tree, origin, direction, far=2.0):
    hit, normal, _, dist = tree.ray_cast(tuple(origin), tuple(direction), far)
    return (None, None, None) if hit is None else (np.array(hit), np.array(normal), dist)


class Wrestler:
    def __init__(self, slug):
        self.slug = slug
        meshes, self.rest_joints = fit.load_glb_meshes(UNIFIED / "base_body.glb")
        heads, _ = fit.load_glb_meshes(UNIFIED / "base_head.glb")
        self.base, self.tris, self.delta, self.pos, self.tree = {}, {}, {}, {}, {}
        for part, (p, t) in (("body", meshes["UnifiedBody"]), ("head", heads["UnifiedHead"])):
            doc = json.loads((UNIFIED / f"morphs/{part}/{slug}_exact.json").read_text())
            d = np.array(doc["deltas"]).reshape(-1, 3)[:len(p)]
            self.base[part], self.tris[part], self.delta[part] = p.astype(float), t, d
            self.pos[part] = p + d
            self.tree[part] = tree_of(self.pos[part], t)
            if part == "body":
                self.joints = {k: v + np.array(doc["boneHeadDeltas"].get(k, [0, 0, 0]))
                               for k, v in self.rest_joints.items()}
        self.normals = {k: fit.compute_vertex_normals(self.pos[k], self.tris[k]) for k in self.pos}
        n = len(self.pos["body"])
        self.skin = tree_of(np.vstack([self.pos["body"], self.pos["head"]]),
                            np.vstack([self.tris["body"], self.tris["head"] + n]))
        self.analysis = json.loads((FITS / f"{slug}_head_delta_analysis.json").read_text())
        self.ground = np.array(self.analysis["alignmentShiftMeters"])
        self.local = np.array(self.analysis["projectionOffsetMeters"])

    def scan(self, *names):
        """Meshes of the high-poly scan, standing on the same floor as the fit."""
        meshes, _ = fit.load_glb_meshes(MODELS / GLB[self.slug])
        pts, tris = [], []
        for name, (p, t) in meshes.items():
            if any(n in name for n in names):
                tris.append(t + sum(map(len, pts)))
                pts.append(p + self.ground)
        return np.vstack(pts), np.vstack(tris)

    def to_rest(self, points, target, label, tolerance=0.004):
        """Undo the runtime binding. Keeps the best iterate where the neighbours keep changing."""
        base, delta = self.base[target], self.delta[target]
        q = points - nearest4_delta(points - delta.mean(0), base, delta)
        best, err = q.copy(), np.full(len(q), np.inf)
        active = np.arange(len(q))
        for step in range(60):
            miss = points[active] - (q[active] + nearest4_delta(q[active], base, delta))
            e = np.linalg.norm(miss, axis=1)
            better = e < err[active]
            best[active[better]], err[active[better]] = q[active[better]], e[better]
            q[active] += miss * (0.7 if step < 25 else 0.35)
            active = active[err[active] > 1e-5]
            if not len(active):
                break
        # Between two limbs the nearest vertices can alternate forever. Try the
        # movements that the skin around the point really makes.
        for i in np.flatnonzero(err > .0008):
            near = np.argsort(np.sum((base + delta - points[i]) ** 2, axis=1))[:700:3]
            tries = points[i] - np.vstack([delta[near], (delta[near] + delta[near[0]]) / 2])
            for _ in range(3):
                miss = points[i] - (tries + nearest4_delta(tries, base, delta))
                e = np.linalg.norm(miss, axis=1)
                k = e.argmin()
                if e[k] < err[i]:
                    best[i], err[i] = tries[k], e[k]
                tries = tries + miss * .5
        print(f"  {label}: {len(points)} verts, binding round trip mean {err.mean()*1000:.3f} mm, max {err.max()*1000:.3f} mm")
        if np.percentile(err, 99) > tolerance:
            raise ValueError(f"{label}: {np.percentile(err, 99) * 1000:.1f} mm off after binding")
        return best


def signed_distance(tree, points):
    out, normals = np.empty(len(points)), np.empty((len(points), 3))
    for i, p in enumerate(points):
        q, n, _, _ = tree.find_nearest(tuple(p))
        normals[i] = n
        out[i] = (p - np.array(q)) @ normals[i]
    return out, normals


# ---------------------------------------------------------------------------
# Mesh building and a small deterministic GLB writer
# ---------------------------------------------------------------------------

class Mesh:
    def __init__(self):
        self.p, self.uv, self.t = [], [], []

    def add(self, p, uv, t):
        at = sum(map(len, self.p))
        self.p.append(np.asarray(p, float))
        self.uv.append(np.asarray(uv, float))
        self.t.append(np.asarray(t, int).reshape(-1, 3) + at)

    def grid(self, points, uv, closed=False, flip=False):
        """points and uv are (rows, columns, n). The first column repeats at the end if closed."""
        rows, cols = points.shape[:2]
        i = np.arange(rows * cols).reshape(rows, cols)
        a, b, c, d = i[:-1, :-1].ravel(), i[:-1, 1:].ravel(), i[1:, 1:].ravel(), i[1:, :-1].ravel()
        t = np.concatenate([np.c_[a, b, c], np.c_[a, c, d]])
        self.add(points.reshape(-1, 3), uv.reshape(-1, 2), t[:, ::-1] if flip else t)

    def tube(self, path, radius, uv_scale, sides=6, closed=False):
        """Sweep a circle along a path; radius may vary along it."""
        path = np.asarray(path, float)
        radius = np.broadcast_to(radius, len(path))
        tangent = np.roll(path, -1, 0) - np.roll(path, 1, 0) if closed else np.gradient(path, axis=0)
        tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
        side = np.cross(tangent, [0, 1, 0])
        weak = np.linalg.norm(side, axis=1) < .2
        side[weak] = np.cross(tangent[weak], [0, 0, 1])
        side /= np.linalg.norm(side, axis=1, keepdims=True)
        for k in range(1, len(side)):  # do not let the frame turn over
            if side[k] @ side[k - 1] < 0:
                side[k] *= -1
        up = np.cross(side, tangent)
        a = np.linspace(0, 2 * np.pi, sides + 1)
        ring = path[:, None] + radius[:, None, None] * (np.cos(a)[None, :, None] * side[:, None] + np.sin(a)[None, :, None] * up[:, None])
        length = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]
        uv = np.stack(np.broadcast_arrays(length[:, None] * uv_scale, (a / (2 * np.pi))[None]), axis=2)
        if closed:
            ring = np.concatenate([ring, ring[:1]])
            uv = np.concatenate([uv, uv[-1:] + [uv[1, 0, 0], 0]])
        self.grid(ring, uv)

    def arrays(self):
        return np.vstack(self.p), np.vstack(self.uv), np.vstack(self.t)


def smooth_normals(p, t):
    key = np.unique(np.round(p, 6), axis=0, return_inverse=True)[1].ravel()
    face = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
    n = np.zeros((key.max() + 1, 3))
    for k in range(3):
        np.add.at(n, key[t[:, k]], face)
    n = n[key]
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)


def png(rgba):
    h, w = rgba.shape[:2]
    raw = b"".join(b"\0" + row.tobytes() for row in rgba.astype(np.uint8))
    chunk = lambda k, d: struct.pack(">I", len(d)) + k + d + struct.pack(">I", zlib.crc32(k + d))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def write_glb(path, name, mesh, rest, image, normals_from, cutoff=None, skin=None):
    """One textured, double-sided primitive. `skin` is (bone names, bone heads, joints, weights)."""
    _, uv, t = mesh.arrays()
    area = np.linalg.norm(np.cross(normals_from[t[:, 1]] - normals_from[t[:, 0]],
                                   normals_from[t[:, 2]] - normals_from[t[:, 0]]), axis=1)
    t = t[area > 1e-10]
    if not np.isfinite(rest).all() or len(rest) > 65535:
        raise ValueError(f"{name}: bad geometry")
    chunks, views, accessors = [], [], []

    def view(data, **more):
        views.append({"buffer": 0, "byteOffset": sum(map(len, chunks)), "byteLength": len(data), **more})
        chunks.append(data + b"\0" * (-len(data) % 4))
        return len(views) - 1

    def accessor(a, kind, code, target=None, bounds=False):
        a = np.ascontiguousarray(a)
        accessors.append({"bufferView": view(a.tobytes(), **({"target": target} if target else {})),
                          "componentType": code, "count": len(a) if kind != "SCALAR" else a.size, "type": kind,
                          **({"min": a.min(0).tolist(), "max": a.max(0).tolist()} if bounds else {})})
        return len(accessors) - 1

    attributes = {
        "POSITION": accessor(rest.astype("<f4"), "VEC3", 5126, 34962, True),
        "NORMAL": accessor(smooth_normals(normals_from, t).astype("<f4"), "VEC3", 5126, 34962),
        "TEXCOORD_0": accessor(uv.astype("<f4"), "VEC2", 5126, 34962),
    }
    doc = {"asset": {"version": "2.0", "generator": "VPG build_highpoly_accessories"}, "scene": 0,
           "scenes": [{"nodes": [0]}], "nodes": [{"name": name, "mesh": 0}]}
    if skin:
        bones, heads, joints, weights = skin
        attributes["JOINTS_0"] = accessor(joints.astype("u1"), "VEC4", 5121, 34962)
        attributes["WEIGHTS_0"] = accessor(weights.astype("<f4"), "VEC4", 5126, 34962)
        inverse = np.tile(np.eye(4), (len(bones), 1, 1))
        inverse[:, :3, 3] = -heads
        doc["nodes"][0]["skin"] = 0
        doc["nodes"] += [{"name": b, "translation": h.tolist()} for b, h in zip(bones, heads)]
        doc["scenes"][0]["nodes"] += list(range(1, len(bones) + 1))
        doc["skins"] = [{"joints": list(range(1, len(bones) + 1)),
                         "inverseBindMatrices": accessor(inverse.transpose(0, 2, 1).astype("<f4"), "MAT4", 5126)}]
    index = accessor(t.astype("<u2").reshape(-1), "SCALAR", 5123, 34963)
    doc["meshes"] = [{"name": name, "primitives": [{"attributes": attributes, "indices": index, "material": 0}]}]
    doc["images"] = [{"bufferView": view(png(image)), "mimeType": "image/png"}]
    doc["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
    doc["textures"] = [{"source": 0, "sampler": 0}]
    doc["materials"] = [{"name": name, "doubleSided": True,
                         "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0, "roughnessFactor": .8},
                         **({"alphaMode": "MASK", "alphaCutoff": cutoff} if cutoff else {})}]
    blob = b"".join(chunks)
    doc["bufferViews"], doc["accessors"], doc["buffers"] = views, accessors, [{"byteLength": len(blob)}]
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    path.write_bytes(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(blob))
                     + struct.pack("<II", len(text), 0x4E4F534A) + text
                     + struct.pack("<II", len(blob), 0x004E4942) + blob)
    print(f"  wrote {path.relative_to(REPO)}: {len(rest)} verts, {len(t)} tris, {path.stat().st_size // 1024} KB")


# ---------------------------------------------------------------------------
# Tiling materials, neutral grey where the part is dyeable
# ---------------------------------------------------------------------------

def tiling_noise(size, seed, low, high, stretch=(1, 1)):
    """Band-limited noise with wrap-around edges, scaled to -1..1."""
    spectrum = np.fft.fft2(np.random.default_rng(seed).normal(size=(size, size)))
    fy, fx = np.meshgrid(np.fft.fftfreq(size) * size * stretch[0], np.fft.fftfreq(size) * size * stretch[1], indexing="ij")
    f = np.hypot(fx, fy)
    out = np.fft.ifft2(spectrum * ((f >= low) & (f <= high)) / np.maximum(f, 1) ** .6).real
    return out / np.abs(out).max()


def rgba(grey, tint=(1, 1, 1), alpha=None):
    out = np.empty((*grey.shape, 4))
    out[..., :3] = np.clip(grey[..., None] * np.array(tint), 0, 255)
    out[..., 3] = 255 if alpha is None else np.clip(alpha, 0, 1) * 255
    return np.rint(out)


def leather(seed, value=38, contrast=1.0, size=256):
    grain = tiling_noise(size, seed, 24, 90)
    crease = -np.abs(tiling_noise(size, seed + 1, 3, 14, (1, .55)))
    broad = tiling_noise(size, seed + 2, 1, 4)
    return rgba(value * (1 + contrast * (.26 * grain + .42 * crease + .16 * broad + .08)), (1, .985, .97))


def box_uv(p, t, scale):
    """Split faces and map each along its dominant axis, so no face of a glove stretches."""
    n = np.abs(np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])).argmax(1)
    key, inverse = np.unique(np.c_[t.reshape(-1), np.repeat(n, 3)], axis=0, return_inverse=True)
    pts = p[key[:, 0]]
    pick = np.array([[2, 1], [0, 2], [0, 1]])[key[:, 1]]
    return key[:, 0], np.take_along_axis(pts, pick, 1) * scale, inverse.reshape(-1, 3)


# ---------------------------------------------------------------------------
# Jeff Hardy
# ---------------------------------------------------------------------------

def hairline_points(w, count):
    """Hairline on the fitted head from one ear over the forehead to the other, matching the paint."""
    shape = HAIRLINES[w.slug]
    head = w.tree["head"]
    half = []
    for x in np.linspace(0, .062, 14):
        y = np.interp(x, *shape["front"]) - w.local[1]
        half.append(cast(head, (x, y, .4), (0, 0, -1))[0])
    lo, hi, reach = shape["side"]
    front_f = half[-1][2] + w.local[2]
    for f in np.linspace(front_f, -.012, 12)[1:]:
        s = np.clip(f / reach, 0, 1)
        y = lo + (hi - lo) * s * s * (3 - 2 * s) - w.local[1]
        half.append(cast(head, (.4, y, f - w.local[2]), (-1, 0, 0))[0])
    half = np.array(half)
    line = np.vstack([half[:0:-1] * [-1, 1, 1], half])
    length = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    u = np.linspace(0, length[-1], count)
    return np.stack([np.interp(u, length, line[:, k]) for k in range(3)], axis=1)


def front_hair_texture(size=512):
    """Left half: scalp layer. Right half: loose locks. v runs from root to tip."""
    v, u = np.mgrid[0:size, 0:size] / size
    strand = tiling_noise(size, 71, 20, 150, (12, 1))
    lock = tiling_noise(size, 72, 4, 22, (7, 1))
    grow = np.clip((v - .05) / .75, 0, 1)
    tone = (40 + 120 * grow ** 1.25) * (1 - .30 * smoothstep(.62, .95, v))
    tone = tone * (1 + .55 * strand + .45 * lock * (.4 + grow))
    ragged = .5 * strand + .5 * lock
    alpha = smoothstep(.0, .050, v + .055 * ragged - .012)
    alpha = alpha * (1 - smoothstep(.86, 1.0, v + .16 * ragged))
    right = u >= .5
    across = np.abs((u - .5) * 8 % 1 - .5) * 2  # four different locks side by side
    taper = .96 - .55 * smoothstep(.45, 1, v) - .25 * (1 - smoothstep(0, .12, v))
    edge = smoothstep(0, .22, taper - across + .35 * ragged)
    return rgba(np.clip(tone, 14, 235), (1, .985, .96), np.where(right, alpha * edge, alpha))


def front_hair(w):
    """Swept back from the painted hairline, over the front lip of the long hair."""
    hair, hair_t = w.scan("head_Top1", "head_Material")
    both = tree_of(np.vstack([w.pos["head"], hair]), np.vstack([w.tris["head"], hair_t + len(w.pos["head"])]))
    head = w.tree["head"]
    crown = w.pos["head"][:, 1].max()
    centre = np.array([0, crown - .105, -.005 - 0])
    columns, rows = 49, 15
    start = hairline_points(w, columns)
    s = np.linspace(-1, 1, columns)
    # Where each strand is heading: over the crown in the middle, behind the ears at the sides
    a = np.abs(s)
    end = np.stack([np.sign(s) * np.interp(a, [0, .45, 1], [0, .070, .098]),
                    np.interp(a, [0, .35, .7, 1], [crown, crown - .012, crown - .062, crown - .125]),
                    np.interp(a, [0, .5, 1], [-.050, -.062, -.060])], axis=1)

    def arc(a0, b0, t):
        a1, b1 = a0 - centre, b0 - centre
        a1, b1 = a1 / np.linalg.norm(a1), b1 / np.linalg.norm(b1)
        o = np.arccos(np.clip(a1 @ b1, -1, 1))
        return (np.sin((1 - t) * o) * a1 + np.sin(t * o) * b1) / np.sin(o)

    def radii(direction):
        """Distances from the centre to the scalp and to the long hair lying on it."""
        out = [cast(tree, centre + direction * .6, -direction)[2] for tree in (head, both)]
        return [.6 - d for d in out]

    mesh = Mesh()
    t = np.linspace(0, 1, rows) ** .85
    way = np.array([[arc(start[j], end[j], ti) for j in range(columns)] for ti in t])
    scalp, outer = np.moveaxis(np.array([[radii(d) for d in row] for row in way]), 2, 0)
    # The scan already supplies the long hair and rises just 5.5 mm above
    # the fitted skull. Fill the front up to that silhouette, letting the
    # original strands emerge through it instead of stacking two full caps.
    rest = np.clip(outer - scalp, 0, .0035) * smoothstep(.36, .7, t)[:, None] + .0008
    lifted = rest.copy()
    for _ in range(12):
        pad = np.pad(lifted, 1, mode="edge")
        mean = (pad[:-2, 1:-1] + pad[2:, 1:-1] + pad[1:-1, :-2] + pad[1:-1, 2:]) / 4
        lifted[1:] = np.maximum(.4 * lifted + .6 * mean, rest)[1:]
    volume = smoothstep(0, .42, t) * (1 - .92 * smoothstep(.55, 1, t))
    j = np.arange(columns)
    ridge = .00035 * np.sin(j * 1.9) + .00025 * np.sin(j * 4.3 + 1)
    r = scalp + lifted + (.0015 - .0006 * a[None] ** 2 + ridge[None]) * volume[:, None]
    points = centre + way * r[..., None]
    v, u = np.meshgrid(t, np.linspace(.01, .485, columns), indexing="ij")
    mesh.grid(points, np.stack([u, v], 2), flip=True)

    def on_layer(ti, column):
        """Direction and radius of the scalp layer at a fractional row and column."""
        i = np.interp(ti, t, np.arange(rows))
        i0, j0 = min(int(i), rows - 2), min(int(column), columns - 2)
        fi, fj = i - i0, column - j0
        q = ((points[i0, j0] * (1 - fj) + points[i0, j0 + 1] * fj) * (1 - fi)
             + (points[i0 + 1, j0] * (1 - fj) + points[i0 + 1, j0 + 1] * fj) * fi) - centre
        return q / np.linalg.norm(q), np.linalg.norm(q)

    rng = np.random.default_rng(2010)
    for k in range(34):
        c = -.94 + 1.88 * (k + .5) / 34 + rng.uniform(-.02, .02)
        column = (c + 1) / 2 * (columns - 1)
        width = rng.uniform(1.6, 2.7)
        t0, t1 = rng.uniform(0, .16), rng.uniform(.82, 1.0)
        high = rng.uniform(.0006, .0016)
        drift = rng.uniform(-1.3, 1.3)
        strip = np.empty((11, 4, 3))
        for i, x in enumerate(np.linspace(0, 1, 11)):
            for m in range(4):
                jj = np.clip(column + drift * x * x + (m - 1.5) / 3 * width, 0, columns - 1)
                bow = 1 - abs(m - 1.5) / 1.5 * .45
                direction, radius = on_layer(t0 + (t1 - t0) * x, jj)
                rise = np.sin(np.pi * x) ** .7 * (1 - .75 * smoothstep(.55, .95, x))
                strip[i, m] = centre + direction * (radius + .0003 + high * .75 * rise * bow)
        slot = .5 + (k % 4) * .125
        v, u = np.meshgrid(np.linspace(.03, .985, 11), slot + np.linspace(.006, .119, 4), indexing="ij")
        mesh.grid(strip, np.stack([u, v], 2), flip=True)
    p = mesh.arrays()[0]
    write_glb(UNIFIED / "hair/jeff_hardy_front_hair.glb", "jeff_hardy_front_hair", mesh,
              w.to_rest(p, "head", "front hair"), front_hair_texture(), p, cutoff=.38)


BEADS = {"wood": 0, "metal": 1, "cord": 2}


def jewellery_texture(size=128):
    """Three bands: brown wood, worn silver, dark cord. Taken from the scan's 32 px art."""
    v = np.arange(size)[:, None] / size
    noise = tiling_noise(size, 5, 6, 40)
    shine = .75 + .5 * np.abs(np.sin(np.pi * v * 3)) ** 3
    out = np.zeros((size, size, 4))
    band = (v * 3).astype(int).repeat(size, 1)
    for index, colour in enumerate([(104, 60, 38), (178, 174, 166), (30, 22, 19)]):
        layer = np.array(colour)[None, None] * (shine * (1 + .30 * noise))[..., None]
        out[..., :3] = np.where((band == index)[..., None], layer, out[..., :3])
    out[..., 3] = 255
    return np.rint(np.clip(out, 0, 255))


def in_band(mesh, first, kind):
    """Move the texture coordinates of the parts added since `first` into one band."""
    for uv in mesh.uv[first:]:
        uv[:, 1] = (BEADS[kind] + .08 + .84 * (uv[:, 1] % 1.0001)) / 3


def necklace(w):
    scan, _ = w.scan("body_acce1")
    band = scan[scan[:, 1] > np.percentile(scan[:, 1], 4)]
    # The strap of the scan, as one ring of points around the neck
    middle = np.array([0, 0, (scan[:, 2].min() + scan[:, 2].max()) / 2])
    angle = np.arctan2(band[:, 0] - middle[0], band[:, 2] - middle[2])
    count = 76
    turns = np.linspace(-np.pi, np.pi, count, endpoint=False) + np.pi / count
    ring = []
    for th in turns:
        near = np.abs((angle - th + np.pi) % (2 * np.pi) - np.pi)
        weight = np.exp(-(near / .13) ** 2)[:, None]
        ring.append((band * weight).sum(0) / weight.sum())
    ring = np.array(ring)
    for _ in range(3):
        ring = ring * .5 + (np.roll(ring, 1, 0) + np.roll(ring, -1, 0)) * .25
    ring = (ring + ring[::-1] * [-1, 1, 1]) / 2
    for _ in range(12):  # lie on the skin, keeping the curve even
        for i, p in enumerate(ring):
            q, n, _, _ = w.skin.find_nearest(tuple(p))
            n = np.array(n)
            ring[i] = p + n * (.0036 - (p - np.array(q)) @ n) * .8
        ring = ring * .7 + (np.roll(ring, 1, 0) + np.roll(ring, -1, 0)) * .15
    d, n = signed_distance(w.skin, ring)
    ring += n * np.maximum(0, .0032 - d)[:, None]
    mesh = Mesh()
    mesh.tube(ring, .0012, 60, 5, closed=True)
    in_band(mesh, 0, "cord")
    length = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.vstack([ring, ring[:1]]), axis=0), axis=1))]
    beads = int(length[-1] / .0074)
    loop = np.vstack([ring, ring[:1]])
    at = lambda s: np.stack([np.interp(s % length[-1], length, loop[:, k]) for k in range(3)], -1)
    for b in range(beads):
        s = (b + .5) / beads * length[-1]
        metal = b % 3 == 2
        half, fat = (.0016, .0029) if metal else (.0031, .0027)
        first = len(mesh.uv)
        mesh.tube(at(s + np.linspace(-half, half, 5)), fat * np.array([.45, .92, 1, .92, .45]), 90, 6)
        in_band(mesh, first, "metal" if metal else "wood")
    # Pendant: a ring with a cross and a hooked tail, hanging on the breastbone
    front = ring[np.argmax(ring[:, 2])]
    front = np.array([0, ring[np.abs(ring[:, 0]) < .012][:, 1].min(), front[2]])
    size = .0165
    a = np.linspace(.62 * np.pi, 2.36 * np.pi, 22)
    shapes = [np.c_[np.cos(a), np.sin(a)] * size * .86,
              np.array([[-.95, .16], [-.3, .10], [.35, .10], [1.02, .18]]) * size,
              np.array([[0, 1.15], [.02, .5], [0, -.2], [-.02, -1.05]]) * size,
              np.array([[.42, -.52], [.74, -.62], [1.05, -.50], [1.20, -.72]]) * size]
    drop = front + [0, -.0215, 0]
    rows = []
    for k, shape in enumerate(shapes):
        q = np.stack([shape[:, 0], shape[:, 1], np.zeros(len(shape))], 1) + drop
        for i, p in enumerate(q):
            hit, _, _ = cast(w.skin, (p[0], p[1], .5), (0, 0, -1))
            q[i, 2] = hit[2] + .0042
        rows.append(q)
    depth = max(r[:, 2].max() for r in rows)
    for k, q in enumerate(rows):
        q[:, 2] = q[:, 2] * .35 + depth * .65  # nearly flat, so it reads as cast metal
        first = len(mesh.uv)
        mesh.tube(q, np.interp(np.linspace(0, 1, len(q)), [0, .3, .7, 1], [.0011, .0021, .0021, .0012]), 70, 6)
        in_band(mesh, first, "metal")
    first = len(mesh.uv)
    mesh.tube([front + [0, .001, .001], [0, front[1] - .002, front[2] + .003], [0, rows[2][0][1], rows[2][0][2]]], .0015, 70, 6)
    in_band(mesh, first, "metal")
    p = mesh.arrays()[0]
    clear = signed_distance(w.skin, p)[0]
    print(f"  necklace: nearest point {clear.min()*1000:.2f} mm from the skin")
    write_glb(UNIFIED / "clothing_meshes/jeff_hardy_necklace.glb", "jeff_hardy_necklace", mesh,
              w.to_rest(p, "body", "necklace"), jewellery_texture(), p)


def earrings(w):
    scan, _ = w.scan("head_acce1")
    mesh = Mesh()
    pts = w.pos["head"]
    for side in (1, -1):
        quad = scan[scan[:, 0] * side > 0]
        # Lowest point of the fitted lobe nearest to the scan's earring
        ear = pts[(pts[:, 0] * side > .066) & (np.abs(pts[:, 2] - quad[:, 2].mean()) < .022)
                  & (np.abs(pts[:, 1] - quad[:, 1].max()) < .020)]
        outer = ear[ear[:, 0] * side > np.percentile(ear[:, 0] * side, 55)]
        lobe = outer[np.argmin(outer[:, 1])]
        radius = .0066
        centre = lobe + [0, -radius + .0048, 0]
        a = np.linspace(-1.18 * np.pi, .72 * np.pi, 26)
        out = np.array([side * .42, 0, .91])  # half turned to the front, as in the scan
        path = centre + radius * (np.cos(a)[:, None] * out + np.sin(a)[:, None] * [0, 1, 0])
        thick = np.interp(np.linspace(0, 1, 26), [0, .12, .5, .88, 1], [.0008, .0012, .0017, .0012, .0008])
        first = len(mesh.uv)
        mesh.tube(path, thick, 90, 8)
        in_band(mesh, first, "metal")
        for end in (0, -1):
            first = len(mesh.uv)
            ball = path[end] + np.linspace(-.0017, .0017, 5)[:, None] * [0, 1, 0]
            mesh.tube(ball, .0019 * np.array([.35, .88, 1, .88, .35]), 90, 7)
            in_band(mesh, first, "metal")
        print(f"  earring {side:+d}: lobe {np.round(lobe, 4)}, scan {np.round(quad.mean(0), 4)}")
    p = mesh.arrays()[0]
    write_glb(UNIFIED / "clothing_meshes/jeff_hardy_earrings.glb", "jeff_hardy_earrings", mesh,
              w.to_rest(p, "head", "earrings"), jewellery_texture(), p)


# ---------------------------------------------------------------------------
# Undertaker
# ---------------------------------------------------------------------------

def body_weights():
    """Per-vertex bone weights of base_body.glb as a dense (vertices, bones) table."""
    raw = (UNIFIED / "base_body.glb").read_bytes()
    size = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:20 + size])
    data = raw[28 + size:]

    def read(i):
        a = doc["accessors"][i]
        v = doc["bufferViews"][a["bufferView"]]
        kind = {5121: "u1", 5123: "<u2", 5126: "<f4"}[a["componentType"]]
        n = {"VEC4": 4, "MAT4": 16}[a["type"]]
        if v.get("byteStride", 0) not in (0, n * np.dtype(kind).itemsize):
            raise ValueError("Interleaved base body")
        return np.frombuffer(data, kind, a["count"] * n, v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, n)

    prim = doc["meshes"][0]["primitives"]
    if len(prim) != 1:
        raise ValueError("Expected one body primitive")
    names = [doc["nodes"][j]["name"] for j in doc["skins"][0]["joints"]]
    J, W = read(prim[0]["attributes"]["JOINTS_0"]), read(prim[0]["attributes"]["WEIGHTS_0"]).astype(float)
    if W.max() > 1.01:
        W = W / W.sum(1, keepdims=True)
    table = np.zeros((len(J), len(names)))
    np.add.at(table, (np.arange(len(J))[:, None], J), W)
    return names, table


def shell(points, tris, normals, keep, offset, rim=.0032):
    """Offset a patch of skin and turn its open edges in to the skin, so it reads as thick cloth."""
    faces = tris[keep]
    # Weld UV seams first, or every seam would grow its own rim
    welded, first, back = np.unique(np.round(points, 5), axis=0, return_index=True, return_inverse=True)
    faces = back.ravel()[faces]
    faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
    src = points[first]
    n = np.zeros_like(src)
    np.add.at(n, back.ravel(), normals)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    edges = np.sort(faces[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2), axis=1)
    directed = faces[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
    _, which, times = np.unique(edges, axis=0, return_inverse=True, return_counts=True)
    border = directed[times[which.ravel()] == 1]
    used = np.unique(faces)
    amount = np.broadcast_to(offset, len(points))[first]
    out = src + n * amount[:, None]
    # Straighten the cut line
    ring = {}
    for a, b in border:
        ring.setdefault(a, []).append(b)
        ring.setdefault(b, []).append(a)
    for _ in range(4):
        moved = {v: .5 * out[v] + .5 * out[near].mean(0) for v, near in ring.items() if len(near) == 2}
        for v, p in moved.items():
            out[v] = p
    inner = {v: len(src) + i for i, v in enumerate(ring)}
    lip = np.array([out[v] - n[v] * rim for v in ring])
    walls = [(b, a, inner[a]) for a, b in border] + [(b, inner[a], inner[b]) for a, b in border]
    p, t = np.vstack([out, lip]), np.vstack([faces, walls])
    remap = np.full(len(p), -1)
    used = np.unique(t)
    remap[used] = np.arange(len(used))
    return p[used], remap[t]


def gloves(w, name="undertaker_gloves_3d"):
    names, table = body_weights()
    dominant = np.array(names)[table.argmax(1)]
    p, t = w.pos["body"], w.tris["body"]
    centre = p[t].mean(1)
    # For a three-way tie use the first vertex, independent of the Python hash seed.
    face_bone = np.array([max(b, key=list(b).count) for b in dominant[t]])
    keep = np.zeros(len(t), bool)
    for side, sign in (("l", 1), ("r", -1)):
        j = w.joints
        on_hand = (centre[:, 0] * sign > j[f"hand_{side}"][0] * sign - .034)
        cut = np.zeros(len(t), bool)
        for finger in ("index", "middle", "ring", "pinky", "thumb"):
            # Cover the first phalanx and the knuckle; the thumb keeps one more joint
            base, end = ("02", "03") if finger == "thumb" else ("01", "02")
            a, b = j[f"{finger}_{base}_{side}"], j[f"{finger}_{end}_{side}"]
            axis = (b - a) / np.linalg.norm(b - a)
            mine = np.char.startswith(face_bone.astype(str), finger) & np.char.endswith(face_bone.astype(str), "_" + side)
            cut |= mine & ((centre - b) @ axis > .002)
        keep |= on_hand & ~cut
    cuff = np.minimum(np.abs(p[:, 0] - w.joints["hand_l"][0] + .022), np.abs(p[:, 0] + w.joints["hand_l"][0] - .022))
    offset = .0021 + .0013 * (1 - smoothstep(.007, .012, cuff))  # wrist strap
    q, f = shell(p, t, w.normals["body"], keep, offset)
    finish(w, name, q, f, leather(31, 36), 7.5, "body")


def finish(w, name, points, faces, image, scale, target, folder="clothing_meshes"):
    ids, uv, tris = box_uv(points, faces, scale)
    mesh = Mesh()
    mesh.add(points[ids], uv, tris)
    clear, _ = signed_distance(w.tree[target], points)
    print(f"  {name}: skin clearance p1 {np.percentile(clear, 1)*1000:.2f} mm, median {np.median(clear)*1000:.2f} mm")
    write_glb(UNIFIED / folder / f"{name}.glb", name, mesh, w.to_rest(points, target, name)[ids], image, points[ids])


def neighbours(t, count):
    e = np.unique(np.sort(t[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2), axis=1), axis=0)
    e = np.vstack([e, e[:, ::-1]])
    degree = np.maximum(np.bincount(e[:, 0], minlength=count), 1)

    def average(x):
        out = np.zeros_like(x)
        np.add.at(out, e[:, 0], x[e[:, 1]])
        return out / degree[:, None]
    return average


def enclose(points, tris, tree, skin, clearance, rounds=40, floor=False):
    """Move cloth out of the skin, and out of the way of skin that crosses its large triangles."""
    average = neighbours(tris, len(points))
    out = points.copy()
    for step in range(rounds):
        d, n = signed_distance(tree, out)
        push = n * np.clip(clearance - d, 0, .02)[:, None]
        cloth = tree_of(out, tris)
        extra, hits = np.zeros_like(out), np.zeros(len(out))
        for p in skin:
            q, m, face, dist = cloth.find_nearest(tuple(p), .03)
            if q is None:
                continue
            m = np.array(m)
            short = (p - np.array(q)) @ m + np.min(clearance) * .6
            if short > 0:
                extra[tris[face]] += m * short
                hits[tris[face]] += 1
        push += extra / np.maximum(hits, 1)[:, None]
        if step < rounds - 6:
            push = .5 * push + .5 * average(push)  # spread, to keep the leather smooth
        out += push * .8
        if floor:
            out[:, 1] = np.maximum(out[:, 1], 0)
        if np.linalg.norm(push, axis=1).max() < 1e-4:
            break
    cloth = tree_of(out, tris)
    left = 0
    for p in skin:
        q, m, _, _ = cloth.find_nearest(tuple(p), .03)
        if q is not None and (p - np.array(q)) @ np.array(m) > 0:
            left += 1
    print(f"  enclosed after {step + 1} rounds: {left} of {len(skin)} skin points still outside")
    return out


def elbow_pad(w):
    p, t = w.scan("body_elbow")
    p, t, _ = fit.weld_vertices(p, t)
    skin = w.pos["body"][(w.pos["body"][:, 0] > p[:, 0].min() + .004) & (w.pos["body"][:, 0] < p[:, 0].max() - .004)]
    # Leave room for the rolled edge (4.2 mm) and compression when the arm bends.
    p = enclose(p, t, w.tree["body"], skin, .0060)
    # Rounded rims
    edges = t[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
    _, which, times = np.unique(np.sort(edges, axis=1), axis=0, return_inverse=True, return_counts=True)
    border = edges[times[which.ravel()] == 1]
    ring = np.unique(border)
    _, n = signed_distance(w.tree["body"], p[ring])
    slot = {v: len(p) + i for i, v in enumerate(ring)}
    p = np.vstack([p, p[ring] - n * .0042])
    t = np.vstack([t, [(b, a, slot[a]) for a, b in border], [(b, slot[a], slot[b]) for a, b in border]])
    finish(w, "undertaker_elbow_pad_3d", p, t, leather(47, 34, .7), 6, "body")


def fit_boots(w, points, tris):
    """Scan boots around the fitted feet, used by build_highpoly_hair_and_gear.py."""
    top = points[:, 1].max()
    skin = w.pos["body"][w.pos["body"][:, 1] < top - .006]
    clearance = np.where(points[:, 1] < .10, .0045, .0060)
    return enclose(points, tris, w.tree["body"], skin, clearance, floor=True)


def hat(w):
    hair, _ = w.scan("head__b_hair2", "head__c_hair1")
    head = np.vstack([w.pos["head"], hair])
    eye = 1.7604 + w.ground[1]
    # The band sits level above the brow, slightly lower at the back
    band_y, tilt = eye + .057, .10
    def plane(z):
        return band_y + tilt * (z - .06)
    slab = head[np.abs(head[:, 1] - plane(head[:, 2])) < .012]
    slab = slab[np.abs(slab[:, 0]) < .125]
    front, back = slab[:, 2].max(), np.percentile(slab[:, 2], 4)
    half = np.percentile(np.abs(slab[:, 0]), 97)
    centre = np.array([0, 0, (front + back) / 2])
    rx, rz = half + .006, (front - back) / 2 + .006
    inside = head[head[:, 1] > plane(head[:, 2]) + .004]
    top = inside[:, 1].max()
    crown = max(.108, top - band_y + .012)
    print(f"  hat: band {rx*2000:.0f} x {rz*2000:.0f} mm at {band_y:.3f} m, crown {crown*1000:.0f} mm")
    # Profile from the top centre over the crown and band to the brim's edge and back underneath
    #   (radius relative to the band, extra radius in metres, height above the band)
    profile = [(.0, 0, crown - .013), (.30, 0, crown - .012), (.58, 0, crown - .006), (.76, 0, crown + .001),
               (.88, 0, crown - .003), (.95, 0, crown - .016), (.985, 0, crown * .62), (1.0, .001, .034),
               (1.0, .0035, .033), (1.0, .0040, .018), (1.0, .0035, .003), (1.0, .006, .000), (1.0, .030, -.001),
               (1.0, .060, .001), (1.0, .086, .005), (1.0, .0905, .0085), (1.0, .0915, .0065), (1.0, .086, .001),
               (1.0, .050, -.005), (1.0, .006, -.005), (.985, 0, .006), (.97, 0, .030)]
    a = np.linspace(0, 2 * np.pi, 57)
    rows, uv = [], []
    travelled, last = 0, None
    for scale, extra, y in profile:
        x = (rx * scale + extra) * np.sin(a)
        z = (rz * scale + extra * 1.02) * np.cos(a)
        rise = y + tilt * z * min(1, .4 + scale)
        if extra > .02:  # brim: dips front and back, lifts a little at the sides
            rise = rise + (extra / .09) ** 1.6 * (.010 * np.sin(a) ** 2 - .013 * np.cos(a) ** 2)
        elif y > crown * .6:  # soft pinch along the top
            rise = rise - .006 * np.exp(-(x / .022) ** 2) * smoothstep(-.02, .05, z)
        ring = np.stack([x, band_y + rise + tilt * (centre[2] - .06), z + centre[2]], 1)
        if last is not None:
            travelled += np.linalg.norm(ring - last, axis=1).mean()
        last = ring
        rows.append(ring)
        ribbon = .003 <= y <= .0335 and extra >= .0035
        uv.append(np.c_[a / (2 * np.pi) * 6 * .98, np.full(57, .80 if ribbon else travelled * 5.2 % 1 * .70 + .02)])
    # Keep every row's texture inside the felt or the ribbon area
    mesh = Mesh()
    mesh.grid(np.array(rows), np.array(uv))
    p, _, t = mesh.arrays()
    shell_tree = tree_of(p, t)
    out = 0
    for q in inside:
        hit = shell_tree.ray_cast(tuple(q), (0, 1, 0), 1)[0]
        out += hit is None
    print(f"  hat: {out} of {len(inside)} head and hair points above the band are not covered")
    size = 256
    felt = 33 * (1 + .16 * tiling_noise(size, 91, 30, 120) + .10 * tiling_noise(size, 92, 2, 8))
    v = np.arange(size)[:, None] / size
    satin = 17 * (1 + .35 * np.sin(v * 2 * np.pi * 40)) * np.ones((1, size))
    image = rgba(np.where(v > .75, satin, felt), (1, .985, .97))
    write_glb(UNIFIED / "clothing_meshes/undertaker_hat.glb", "undertaker_hat", mesh,
              w.to_rest(p, "head", "hat"), image, p)


def trench_coat(w):
    names, table = body_weights()
    body, tris = w.pos["body"], w.tris["body"]
    j = w.joints
    skin = w.skin
    origin = np.array([0, j["spine_03"][1] - .02, -.004])
    centre = body[tris].mean(1)
    armhole = .238
    columns = 45
    hem = .235
    neck_y = w.pos["body"][:, 1].max()

    def reach(start, d):
        """Distance to the skin along d. Stops at the arm hole, where the ray is inside the arm.
        Zero where there is no skin, as between the legs."""
        far = min(.8, armhole / max(abs(d[0]), 1e-6))
        hit, normal, dist = cast(skin, start + d * far, -d)
        if hit is None:
            return 0.0
        return far if normal @ d < 0 else far - dist

    def radial(y, th, lift=0.0):
        """Distance from the axis to the trunk at height y."""
        return reach(np.array([0, y, origin[2]]), np.array([np.sin(th), 0, np.cos(th)])) + lift

    # --- below the arms: straight drop from the chest, flaring into the skirt
    heights = np.r_[np.linspace(origin[1], .98, 11), np.linspace(.92, hem, 13)]
    th = np.linspace(-np.pi, np.pi, 121)
    chest = np.array([radial(origin[1], x, .019) for x in th])
    table_r = []
    for y in heights:
        r = np.array([radial(y, x, .021) for x in th]) if y > .80 else np.zeros(len(th))
        waist = np.interp(y, [.98, 1.10, 1.20, origin[1]], [.93, .89, .93, 1.0])
        r = np.maximum(r, chest * waist)
        r = r + .010 * np.exp(-((y - .87) / .07) ** 2)  # room for the hip of a lifted thigh
        if table_r and y < .98:
            fall = heights[len(table_r) - 1] - y
            r = np.maximum(table_r[-1] + fall * (.150 + .060 * np.cos(th) ** 2), r)
        for _ in range(3):
            r = .5 * r + .25 * (np.roll(r[:-1], 1)[np.r_[0:120, 0]] + np.roll(r[:-1], -1)[np.r_[0:120, 0]])
        table_r.append(r)
    table_r = np.array(table_r)

    def lower(row, angle):
        y = heights[row]
        t = np.clip((1.0 - y) / (1.0 - hem), 0, 1)
        r = np.interp(angle, th, table_r[row])
        r = r + t * (.013 * np.sin(angle * 7 + .6) + .008 * np.sin(angle * 12 + 2 * t))
        return np.array([r * np.sin(angle), y, origin[2] + r * np.cos(angle)])

    # --- shoulders: rays fan out upwards until they reach the neckline
    fans = 16
    up = np.radians(np.arange(0, 86, 1.0))

    def shoulder_profile(angle):
        pts = []
        for e in up:
            d = np.array([np.sin(angle) * np.cos(e), np.sin(e), np.cos(angle) * np.cos(e)])
            pts.append(origin + d * (reach(origin, d) + .021))
        pts = np.array(pts)
        rho = np.hypot(pts[:, 0], pts[:, 2] - origin[2])
        wanted = .094 + .012 * np.cos(angle) - .004 * np.cos(2 * angle)
        stop = np.flatnonzero(rho < wanted)
        stop = stop[0] if len(stop) else len(up) - 1
        length = np.r_[0, np.cumsum(np.linalg.norm(np.diff(pts[:stop + 1], axis=0), axis=1))]
        s = np.linspace(0, length[-1], fans + 1)[1:]
        return np.stack([np.interp(s, length, pts[:stop + 1, k]) for k in range(3)], 1)

    def opening(y):
        """Half width of the open front."""
        return np.interp(y, [hem, .60, .95, 1.15, 1.35, 1.52], [.125, .100, .074, .070, .080, .088])

    rows = len(heights) + fans
    points = np.empty((rows, columns, 3))
    side = np.linspace(0, 1, columns)
    for r in range(len(heights)):
        radius = np.interp(0, th, table_r[r])
        gap = np.arcsin(np.clip(opening(heights[r]) / radius, 0, .9))
        for c, u in enumerate(side):
            angle = gap + u * (2 * np.pi - 2 * gap)
            points[len(heights) - 1 - r, c] = lower(r, angle if angle <= np.pi else angle - 2 * np.pi)
    # points[0] is now the hem and points[len(heights)-1] the chest row
    y_top = 1.50
    for c, u in enumerate(side):
        gap = np.arcsin(np.clip(opening(1.40) / np.interp(0, th, table_r[0]), 0, .9))
        angle = gap + u * (2 * np.pi - 2 * gap)
        prof = shoulder_profile(angle if angle <= np.pi else angle - 2 * np.pi)
        points[len(heights):, c] = prof
    # Even out the cloth, keeping hem, neckline and front edges
    for _ in range(7):
        mid = points.copy()
        mid[1:-1, 1:-1] = .4 * points[1:-1, 1:-1] + .15 * (points[:-2, 1:-1] + points[2:, 1:-1] + points[1:-1, :-2] + points[1:-1, 2:])
        mid[1:-1, [0, -1]] = .5 * points[1:-1, [0, -1]] + .25 * (points[:-2, [0, -1]] + points[2:, [0, -1]])
        points = mid
    flat = points.reshape(-1, 3)
    upper = flat[:, 1] > .80
    for _ in range(3):
        d, m = signed_distance(skin, flat[upper])
        near = d > -.015  # deeper points are the arm hole, hidden in the sleeve
        flat[upper] += m * (np.clip(.015 - d, 0, .03) * near)[:, None]
    points = flat.reshape(points.shape)
    points = (points + points[:, ::-1] * [-1, 1, 1]) / 2

    mesh = Mesh()
    arc = np.r_[0, np.cumsum(np.linalg.norm(np.diff(points[len(heights) // 2], axis=0), axis=1))]
    down = np.r_[0, np.cumsum(np.linalg.norm(np.diff(points[:, columns // 2], axis=0), axis=1))]
    uv = np.stack(np.broadcast_arrays(arc[None, :] * 2.4, down[:, None] * 2.4), 2)
    mesh.grid(points, uv, flip=False)

    # --- hem and front edges folded in, which gives the leather its thickness
    inward = smooth_normals(*(lambda a: (a[0], a[2]))(mesh.arrays())).reshape(points.shape)
    if np.mean(np.sum(inward * (points - [0, 1, 0]) * [1, 0, 1], axis=2)) < 0:
        raise ValueError("Coat faces inwards")
    for line, normal, coords in ((points[0], inward[0], uv[0]), (points[:, 0], inward[:, 0], uv[:, 0]), (points[:, -1], inward[:, -1], uv[:, -1])):
        folded = np.stack([line, line - normal * .0045])
        mesh.grid(folded, np.stack([coords, coords + [0, .012]]))

    # --- lapels lying on the chest
    first, last = len(heights) - 6, rows - 1
    for mirrored in (False, True):
        grid = points[:, ::-1] if mirrored else points
        nrm = inward[:, ::-1] if mirrored else inward
        lapel = []
        for r in range(first, last + 1):
            t = (r - first) / (last - first)
            width = .092 * smoothstep(0, .62, t) * (1 - .30 * smoothstep(.80, .84, t)) + .003
            run = np.r_[0, np.cumsum(np.linalg.norm(np.diff(grid[r, :12], axis=0), axis=1))]
            line = []
            for k, x in enumerate(np.linspace(0, 1, 6)):
                q = np.array([np.interp(x * width, run, grid[r, :12, a]) for a in range(3)])
                nq = np.array([np.interp(x * width, run, nrm[r, :12, a]) for a in range(3)])
                line.append(q + nq * (.0035 + .0065 * np.sin(np.pi * min(x * .8 + .12, 1))))
            lapel.append(line)
        lapel = np.array(lapel)
        luv = np.stack(np.broadcast_arrays(np.linspace(0, .2, 6)[None], np.linspace(0, 1.1, len(lapel))[:, None]), 2)
        mesh.grid(lapel, luv, flip=mirrored)
        edge = np.stack([lapel[:, -1], lapel[:, -1] - nrm[first:last + 1, 4] * .006])
        mesh.grid(edge, np.stack([luv[:, -1], luv[:, -1] + [.02, 0]]))

    # --- standing collar, open at the front
    base = points[-1]
    radial_dir = base - [0, 0, origin[2]]
    radial_dir[:, 1] = 0
    radial_dir /= np.linalg.norm(radial_dir, axis=1, keepdims=True)
    back = smoothstep(0, .30, np.minimum(side, 1 - side))
    collar = []
    for t in np.linspace(0, 1, 5):
        lift = t * (.038 + .030 * back)
        out = .004 + .021 * t ** 1.5
        collar.append(base + radial_dir * out + np.stack([0 * lift, lift, 0 * lift], 1))
    collar = np.array(collar)
    outer = collar + 0
    inner = collar - radial_dir[None] * .005
    cuv = np.stack(np.broadcast_arrays(arc[None] * 2.4, np.linspace(0, .16, 5)[:, None]), 2)
    mesh.grid(outer, cuv)
    mesh.grid(np.concatenate([outer[-1:], inner[::-1]]), np.concatenate([cuv[-1:], cuv[::-1]]))

    # --- sleeves
    trunk_rows = sum(map(len, mesh.p))
    arm_tree = tree_of(body, tris[np.abs(centre[:, 0]) > .150])
    ring = np.linspace(0, 2 * np.pi, 19)
    for sign, tag in ((1, "l"), (-1, "r")):
        a, b, c = j[f"upperarm_{tag}"], j[f"lowerarm_{tag}"], j[f"hand_{tag}"]
        stations = np.linspace(.150, abs(c[0]) - .012, 19)
        sleeve = []
        for x in stations:
            axis = np.array([sign * x, np.interp(x, [abs(a[0]), abs(b[0]), abs(c[0])], [a[1], b[1], c[1]]),
                             np.interp(x, [abs(a[0]), abs(b[0]), abs(c[0])], [a[2], b[2], c[2]])])
            loop = []
            for g in ring:
                dvec = np.array([0, np.cos(g), np.sin(g)])
                hit, _, dist = cast(arm_tree, axis + dvec * .35, -dvec)
                r = .35 - dist if hit is not None else .06
                loop.append(min(r, np.interp(x, [.15, .20, .30], [.125, .112, .085])))
            loop = np.array(loop)
            loop = np.maximum(loop, loop.mean() * .86)
            for _ in range(2):
                core = loop[:-1]
                loop = (.5 * core + .25 * (np.roll(core, 1) + np.roll(core, -1)))[np.r_[0:18, 0]]
            loose = np.interp(x, [.17, .30, .50, .66, .73], [.013, .018, .024, .026, .029])
            wrinkle = .0030 * np.sin(x * 95 + 1.7 * np.cos(ring)) * smoothstep(.24, .34, x)
            r = loop + loose + wrinkle
            sleeve.append(axis + np.stack([0 * r, r * np.cos(ring), r * np.sin(ring)], 1))
        sleeve = np.array(sleeve)
        end = sleeve[-1]
        middle = end[:-1].mean(0)
        tuck = np.stack([middle + (end - middle) * .88, middle + (end - middle) * .84 - [sign * .03, 0, 0]])
        sleeve = np.concatenate([sleeve, tuck])
        suv = np.stack(np.broadcast_arrays(ring[None] / (2 * np.pi) * 1.0, np.r_[stations, stations[-1] + .01, stations[-1] + .04][:, None] * 2.4), 2)
        mesh.grid(sleeve, suv, flip=sign < 0)

    # --- lining: skin-tight under the arm holes and sleeves. It moves exactly with the
    # skin, so nothing bare shows where the sleeve and the back part in a pose
    sleeve_end = sum(map(len, mesh.p))
    across = np.abs(centre[:, 0])
    lined = (across > .105) & (across < abs(j["hand_l"][0]) - .040) & (centre[:, 1] > 1.10)
    # Thicker in the arm pits, where a lowered arm pinches the skin outwards
    pit = np.exp(-((np.abs(body[:, 0]) - .245) / .035) ** 2 - ((body[:, 1] - 1.415) / .035) ** 2)
    q, f = shell(body, tris, w.normals["body"], lined, .0120 + .0080 * pit)
    lined_skin, _ = shell(body, tris, w.normals["body"], lined, 0, 0)  # the skin under each lining vertex
    mesh.add(q, q[:, [0, 1]] * 2.4, f)

    p = mesh.arrays()[0]
    # --- weights: the skin underneath, except for the skirt, which hangs from the
    # hips and swings with both legs without tearing between them
    weights = np.zeros((len(p), len(names)))
    corners = body[tris]
    full = tree_of(body, tris)
    trunk_index = np.flatnonzero(np.abs(centre[:, 0]) < .25)
    trunk_only = tree_of(body, tris[trunk_index])
    arm_index = np.flatnonzero(np.abs(centre[:, 0]) > .150)
    for i, q in enumerate(p):
        if i >= sleeve_end:
            # Not the closest skin: in the arm pit that can be the other side of the fold
            q = lined_skin[i - sleeve_end]
            tree, index = full, np.arange(len(tris))
        elif i >= trunk_rows:
            tree, index = arm_tree, arm_index
        else:
            tree, index = trunk_only, trunk_index
        hit, _, face, _ = tree.find_nearest(tuple(q))
        tri = tris[index[face]]
        d = 1 / (np.linalg.norm(body[tri] - np.array(hit), axis=1) + 1e-5)
        weights[i] = (table[tri] * (d / d.sum())[:, None]).sum(0)
    col = {b: k for k, b in enumerate(names)}
    lower_part = np.arange(len(p)) < trunk_rows
    drop = np.where(lower_part, 1 - smoothstep(.86, 1.06, p[:, 1]), 0)
    left = smoothstep(-.09, .09, p[:, 0])
    # Lies on the thigh and hangs from the knee: a lifted thigh tilts, the shin below it
    # stays upright, so the lower skirt has to follow the shin and not the thigh
    leg = .95 * (1 - smoothstep(.76, 1.04, p[:, 1]))
    shin = 1 - smoothstep(.40, .66, p[:, 1])
    skirt = np.zeros_like(weights)
    skirt[:, col["pelvis"]] = 1 - leg
    for bone, share in (("l", left), ("r", 1 - left)):
        skirt[:, col[f"thigh_{bone}"]] = leg * share * (1 - shin)
        skirt[:, col[f"calf_{bone}"]] = leg * share * shin
    weights = weights * (1 - drop[:, None]) + skirt * drop[:, None]
    # Shoulder caps move with the clavicle and upper arm like the skin; smooth the trunk's own mix
    order = np.argsort(-weights, axis=1)[:, :4]
    top = np.take_along_axis(weights, order, 1)
    top /= top.sum(1, keepdims=True)
    order = np.where(top > 0, order, 0)
    heads = np.array([w.rest_joints[b] for b in names])
    write_glb(UNIFIED / "clothing_meshes/undertaker_trench_coat.glb", "undertaker_trench_coat", mesh,
              w.to_rest(p, "body", "trench coat", .012), leather(63, 34, 1.0, 512), p, skin=(names, heads, order, top))


BUILDERS = {
    "jeff_hardy": {"front_hair": front_hair, "necklace": necklace, "earrings": earrings},
    "undertaker": {"gloves": gloves, "elbow_pad": elbow_pad, "hat": hat, "trench_coat": trench_coat},
}


def main():
    only = sys.argv[sys.argv.index("--only") + 1].split(",") if "--only" in sys.argv else None
    for slug, parts in BUILDERS.items():
        chosen = {k: f for k, f in parts.items() if not only or k in only}
        if not chosen:
            continue
        w = Wrestler(slug)
        for name, build in chosen.items():
            print(f"{slug}: {name}")
            build(w)
    print("ACCESSORIES_DONE")


if __name__ == "__main__":
    main()
