#!/usr/bin/env python3
"""Build the HD Character Creator's sculpted women's heads, and hairstyles and a beard for every head.

The HD parts of build_hd_creator_parts.py follow the original game's heads: a smooth shell that
a face picture is painted on, with the hair modelled into it. This script adds heads with a
sculpted face, ears and eyes, taken from the three female bodies in models/, and hairstyles that
are pieces of their own and fit each of them as well as the ten original head shapes.

  1. Size and place. Every head gets the same distance from chin to crown and sits where the
     HD head does (PLACES below gives the source's chin, crown and depth).
  2. Neck. The head is cut off its body halfway down the neck. A new surface runs from there to
     the collar line that all HD women's bodies share, vertex for vertex, and takes on the
     body's slope and bone weights there. One head therefore fits every body and outfit.
  3. Head 02 has no skull or ears under her hair. She gets those of the superhero head, bent to
     her face (thin-plate spline) and sewn to its edge.
  4. Colours. Skin is divided by the source's own skin colour, so that all heads share the one in
     heads.json ("skin"). The mask picture tells the runtime what to recolour: red is skin, green
     is hair. Painted-on hair and the shadows of the source's own hairstyle are cleaned away.
  5. Hair. A hairstyle is moved from the head it was made for to the others by how far each head's
     skull reaches in every direction, then kept as far off the skin as it was. Fringes keep their
     height above the eyes and the beard keeps to the mouth. An original head wears it on the mesh
     of BARE, the hairstyle with the least hair modelled into it.

Reads   models/quarternius/base-characters/superhero-female.glb, models/quarternius/hairstyles/,
        models/generic/base-characters/vpg-female-01.glb and -02.glb,
        creator/hd-models.json and the HD parts it names (the collar)
Writes  creator/sculpted/: heads.json, <head>.glb (nodes: skin, details), <head>.png,
        <head>-mask.png, hair-<style>.glb (one node per head it fits) and hair-<style>.png

Usage (Python 3 with numpy and Pillow):  python3 scripts/build-sculpted-heads.py
"""

from __future__ import annotations

import io
import json
import os
import pathlib
import struct
from concurrent.futures import ProcessPoolExecutor

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")  # every process below keeps to one core

import numpy as np
from PIL import Image

REPO = pathlib.Path(__file__).resolve().parent.parent
MODELS = REPO / "public/assets/characters/models"
CREATOR = REPO / "public/assets/characters/creator"
OUT = CREATOR / "sculpted"

CHIN, CROWN = 1.505, 1.734
SKIN = np.array([222.0, 170.0, 140.0])  # the skin colour of every head picture
GREY = 128.0  # the middle shade of every hair picture
DTYPE = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


# -------------------------------------------------------------------------------- GLB


class Glb:
    def __init__(self, path):
        data = pathlib.Path(path).read_bytes()
        size = struct.unpack_from("<I", data, 12)[0]
        self.doc = json.loads(data[20 : 20 + size])
        self.bin = data[28 + size :]
        self.joints = [self.doc["nodes"][j]["name"] for j in self.doc["skins"][0]["joints"]]
        self.nodes = {n["name"]: n for n in self.doc["nodes"] if "mesh" in n}

    def view(self, i):
        v = self.doc["bufferViews"][i]
        start = v.get("byteOffset", 0)
        return self.bin[start : start + v["byteLength"]]

    def read(self, accessor):
        acc = self.doc["accessors"][accessor]
        view = self.doc["bufferViews"][acc["bufferView"]]
        width, dtype = WIDTH[acc["type"]], np.dtype(DTYPE[acc["componentType"]])
        stride = view.get("byteStride", width * dtype.itemsize)
        raw = np.frombuffer(self.view(acc["bufferView"]), np.uint8)[acc.get("byteOffset", 0) :]
        rows = np.lib.stride_tricks.as_strided(raw, (acc["count"], width * dtype.itemsize), (stride, 1))
        return np.ascontiguousarray(rows).view(dtype).reshape(acc["count"], width)

    def image(self, material):
        texture = self.doc["materials"][material]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
        image = self.doc["images"][self.doc["textures"][texture]["source"]]
        return np.asarray(Image.open(io.BytesIO(self.view(image["bufferView"]))).convert("RGBA")).astype(float)


class Surface:
    """Triangles on welded points. Every corner has its own place on one of the pictures."""

    def __init__(self, points, tris, uvs, pictures, weights, shading=None):
        self.points = points  # (n, 3)
        self.tris = tris  # (t, 3)
        self.uvs = uvs  # (t, 3, 2) pixels
        self.pictures = pictures  # (t,) index into the head's list of pictures
        self.weights = weights  # (n, joints)
        self.shading = shading  # (n, 3) the source's own normals, or None to compute them

    @staticmethod
    def load(glb, node, picture, joints, own_shading=False):
        prim = glb.doc["meshes"][glb.nodes[node]["mesh"]]["primitives"][0]
        a = {k: glb.read(v) for k, v in prim["attributes"].items()}
        tris = glb.read(prim["indices"]).reshape(-1, 3).astype(int)
        full = np.zeros((len(a["POSITION"]), len(joints)))
        to = np.array([joints.index(j) if j in joints else joints.index("spine_03") for j in glb.joints])
        for c in range(4):
            np.add.at(full, (np.arange(len(full)), to[a["JOINTS_0"][:, c]]), a["WEIGHTS_0"][:, c])
        same = np.concatenate([np.round(a["POSITION"], 5)] + ([np.round(a["NORMAL"], 2)] if own_shading else []), 1)
        _, first, weld = np.unique(same, axis=0, return_index=True, return_inverse=True)
        weld = weld.ravel()
        height, width = picture.shape[:2]
        uvs = a["TEXCOORD_0"][tris].astype(float)
        uvs -= np.floor(uvs.mean(1, keepdims=True))
        s = Surface(a["POSITION"][first].astype(float), weld[tris], uvs * [width, height], np.zeros(len(tris), int), full[first],
                    a["NORMAL"][first].astype(float) if own_shading else None)
        return s.kept(np.ones(len(tris), bool))

    def kept(self, faces):
        """The surface with only these triangles, without degenerate ones or unused points."""
        t = self.tris
        faces = faces & (t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 2] != t[:, 0])
        used, tris = np.unique(t[faces], return_inverse=True)
        return Surface(self.points[used], tris.reshape(-1, 3), self.uvs[faces], self.pictures[faces], self.weights[used],
                       None if self.shading is None else self.shading[used])

    def moved(self, points):
        return Surface(points, self.tris, self.uvs.copy(), self.pictures.copy(), self.weights, self.shading)

    def pieces(self):
        """A piece number for every triangle."""
        label = np.arange(len(self.points))
        while True:
            low = label[self.tris].min(1)
            new = label.copy()
            np.minimum.at(new, self.tris.ravel(), np.repeat(low, 3))
            new = new[new]
            if (new == label).all():
                return label[self.tris[:, 0]]
            label = new

    def normals(self):
        a, b, c = (self.points[self.tris[:, k]] for k in range(3))
        n = np.zeros_like(self.points)
        for k in range(3):
            np.add.at(n, self.tris[:, k], np.cross(b - a, c - a))
        return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)


def join(*surfaces):
    points, tris, start = [], [], 0
    for s in surfaces:
        points.append(s.points)
        tris.append(s.tris + start)
        start += len(s.points)
    return Surface(
        np.concatenate(points), np.concatenate(tris), np.concatenate([s.uvs for s in surfaces]),
        np.concatenate([s.pictures for s in surfaces]), np.concatenate([s.weights for s in surfaces]),
        None if any(s.shading is None for s in surfaces) else np.concatenate([s.shading for s in surfaces]),
    )


def loops(tris):
    """Open edges as closed loops of point indices, running the way the triangles do, longest first."""
    edges = {(int(t[k]), int(t[(k + 1) % 3])) for t in tris for k in range(3)}
    following = {a: b for a, b in edges if (b, a) not in edges}
    out = []
    while following:
        start = at = next(iter(following))
        loop = []
        while at in following:
            loop.append(at)
            at = following.pop(at)
        if at == start and len(loop) > 2:
            out.append(np.array(loop))
    return sorted(out, key=len, reverse=True)


# -------------------------------------------------------------------------------- geometry


def nearest(points, surface, chunk=24):
    """Closest place on a surface: triangle, barycentric weights and the point itself."""
    # Neighbours go together, because only triangles near a whole chunk are looked at, and points
    # in the same place, as on edges between two triangles, are looked up once.
    _, once, same = np.unique(np.round(points, 9), axis=0, return_index=True, return_inverse=True)
    points = points[once]
    cells = np.floor((points - points.min(0)) / 0.006).astype(int)
    order = np.argsort(sum(((cells[:, k] >> bit) & 1) << (3 * bit + k) for bit in range(10) for k in range(3)))
    points = points[order]
    A, B, C = (surface.points[surface.tris[:, k]] for k in range(3))
    ab, ac = B - A, C - A
    centre, radius = (A + B + C) / 3, None
    radius = np.sqrt(np.maximum.reduce([((X - centre) ** 2).sum(1) for X in (A, B, C)]))
    d00, d01, d11 = (ab * ab).sum(1), (ab * ac).sum(1), (ac * ac).sum(1)
    det = np.maximum(d00 * d11 - d01 * d01, 1e-18)
    tri, bary, spot = np.zeros(len(points), int), np.zeros((len(points), 3)), np.zeros((len(points), 3))
    for at in range(0, len(points), chunk):
        p = points[at : at + chunk]
        far = np.sqrt(((p[:, None] - centre[None]) ** 2).sum(2))
        near = np.nonzero((far - radius <= (far + radius).min(1)[:, None]).any(0))[0]
        a, u, v = A[near], ab[near], ac[near]
        ap = p[:, None] - a[None]
        d0, d1 = (ap * u).sum(2), (ap * v).sum(2)
        s = (d11[near] * d0 - d01[near] * d1) / det[near]
        t = (d00[near] * d1 - d01[near] * d0) / det[near]
        # Outside the triangle: the closest of its three edges.
        choices = [(s, t, (s >= 0) & (t >= 0) & (s + t <= 1))]
        k = np.clip(d0 / np.maximum(d00[near], 1e-18), 0, 1)
        choices.append((k, np.zeros_like(k), True))
        k = np.clip(d1 / np.maximum(d11[near], 1e-18), 0, 1)
        choices.append((np.zeros_like(k), k, True))
        w = v - u
        k = np.clip(((ap - u) * w).sum(2) / np.maximum((w * w).sum(1), 1e-18), 0, 1)
        choices.append((1 - k, k, True))
        best = np.full(len(p), np.inf)
        rows = np.arange(len(p))
        for s, t, valid in choices:
            d = ((ap - s[..., None] * u - t[..., None] * v) ** 2).sum(2)
            d = np.where(valid, d, np.inf)
            j = d.argmin(1)
            better = d[rows, j] < best - 1e-15
            best = np.where(better, d[rows, j], best)
            r = rows[better]
            jj = j[better]
            tri[at + r] = near[jj]
            bary[at + r] = np.stack([1 - s[r, jj] - t[r, jj], s[r, jj], t[r, jj]], 1)
            spot[at + r] = a[jj] + s[r, jj, None] * u[jj] + t[r, jj, None] * v[jj]
    back = np.argsort(order)[same.ravel()]
    return tri[back], bary[back], spot[back]


def signed(points, surface):
    """Distance from the surface, negative inside, and the direction away from it."""
    tri, bary, spot = nearest(points, surface)
    out = np.einsum("nk,nkj->nj", bary, surface.normals()[surface.tris[tri]])
    out /= np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
    away = points - spot
    side = np.sign((away * out).sum(1))
    return np.linalg.norm(away, axis=1) * np.where(side == 0, 1, side), out


def spline(source, target, stiffness=0.0):
    """Thin-plate spline through the pairs source -> target."""
    n = len(source)
    K = np.linalg.norm(source[:, None] - source[None], axis=2)
    Q = np.concatenate([np.ones((n, 1)), source], 1)
    system = np.block([[K + np.eye(n) * stiffness, Q], [Q.T, np.zeros((4, 4))]])
    solved = np.linalg.solve(system, np.concatenate([target - source, np.zeros((4, 3))]))

    def bend(p):
        d = np.linalg.norm(p[:, None] - source[None], axis=2)
        return p + d @ solved[:n] + np.concatenate([np.ones((len(p), 1)), p], 1) @ solved[n:]

    return bend


def smooth(x, low, high):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def neighbours_mean(tris, count, values):
    edges = np.unique(np.sort(np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]), 1), axis=0)
    total, n = np.zeros((count, values.shape[1])), np.zeros(count)
    for a, b in ((0, 1), (1, 0)):
        np.add.at(total, edges[:, a], values[edges[:, b]])
        np.add.at(n, edges[:, a], 1)
    return total / np.maximum(n, 1)[:, None]


def subdivided(s):
    """One step of Loop subdivision; pictures stay where they are on the corners."""
    count, t = len(s.points), s.tris
    edges = np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), 1)
    unique, back, uses = np.unique(edges, axis=0, return_inverse=True, return_counts=True)
    back = back.ravel().reshape(3, -1).T  # edge of corners 01, 12, 20
    open_edge = uses != 2
    values = np.concatenate([s.points, s.weights], 1)
    ends = values[unique].sum(1)
    opposite = np.zeros((len(unique), values.shape[1]))
    for k in range(3):
        np.add.at(opposite, back[:, k], values[t[:, (k + 2) % 3]])
    middle = np.where(open_edge[:, None], ends / 2, ends * 3 / 8 + opposite / 8)
    n = np.bincount(unique.ravel(), minlength=count)
    ring = np.zeros((count, values.shape[1]))
    np.add.at(ring, unique[:, 0], values[unique[:, 1]])
    np.add.at(ring, unique[:, 1], values[unique[:, 0]])
    beta = np.where(n == 3, 3 / 16, 3 / (8 * np.maximum(n, 1)))[:, None]
    moved = values * (1 - n[:, None] * beta) + ring * beta
    rim = np.zeros((count, values.shape[1]))
    np.add.at(rim, unique[open_edge][:, 0], values[unique[open_edge][:, 1]])
    np.add.at(rim, unique[open_edge][:, 1], values[unique[open_edge][:, 0]])
    on_rim = np.isin(np.arange(count), unique[open_edge])
    moved[on_rim] = values[on_rim] * 3 / 4 + rim[on_rim] / 8
    m = back + count
    tris = np.concatenate([np.stack(c, 1) for c in (
        (t[:, 0], m[:, 0], m[:, 2]), (m[:, 0], t[:, 1], m[:, 1]), (m[:, 2], m[:, 1], t[:, 2]), (m[:, 0], m[:, 1], m[:, 2]))])
    u = s.uvs
    half = [(u[:, k] + u[:, (k + 1) % 3]) / 2 for k in range(3)]
    uvs = np.concatenate([np.stack(c, 1) for c in (
        (u[:, 0], half[0], half[2]), (half[0], u[:, 1], half[1]), (half[2], half[1], u[:, 2]), (half[0], half[1], half[2]))])
    new = np.concatenate([moved, middle])
    return Surface(new[:, :3], tris, uvs, np.tile(s.pictures, 4), new[:, 3:])


def sew(points, a, b):
    """Triangles between two loops that run side by side, facing the way that keeps a's direction."""
    def along(loop):
        p = points[loop]
        step = np.linalg.norm(np.roll(p, -1, 0) - p, axis=1)
        return np.concatenate([[0], np.cumsum(step)]) / step.sum()

    start = np.linalg.norm(points[b] - points[a[0]], axis=1).argmin()
    b = np.roll(b, -start)
    ta, tb = along(a), along(b)
    tris, i, j = [], 0, 0
    while i < len(a) or j < len(b):
        pa, pb = a[i % len(a)], b[j % len(b)]
        na, nb = a[(i + 1) % len(a)], b[(j + 1) % len(b)]
        # Close loops differ in length around corners, so the shorter new edge decides, kept in step by the length walked.
        cost_a = np.linalg.norm(points[na] - points[pb]) + 0.05 * abs(ta[min(i + 1, len(a))] - tb[j])
        cost_b = np.linalg.norm(points[pa] - points[nb]) + 0.05 * abs(ta[i] - tb[min(j + 1, len(b))])
        if j >= len(b) or (i < len(a) and cost_a <= cost_b):
            tris.append((na, pa, pb))
            i += 1
        else:
            tris.append((pa, pb, nb))
            j += 1
    return np.array(tris)


def cut(s, normal, offset):
    """Keeps the side normal . p > offset, with a clean edge along the plane."""
    d = s.points @ normal - offset
    d = np.where(np.abs(d) < 2e-4, 0, d)
    points, weights, extra = list(s.points), list(s.weights), {}
    tris, uvs, pictures = [], [], []

    def crossing(a, b):
        key = (min(a, b), max(a, b))
        if key not in extra:
            k = d[key[0]] / (d[key[0]] - d[key[1]])
            extra[key] = len(points)
            points.append(points[key[0]] * (1 - k) + points[key[1]] * k)
            weights.append(weights[key[0]] * (1 - k) + weights[key[1]] * k)
        return extra[key], d[a] / (d[a] - d[b])

    for t, uv, picture in zip(s.tris, s.uvs, s.pictures):
        side = d[t]
        if (side <= 0).all():
            continue
        if (side >= 0).all():
            polygon, corners = list(t), list(uv)
        else:
            polygon, corners = [], []
            for k in range(3):
                a, b = t[k], t[(k + 1) % 3]
                if d[a] >= 0:
                    polygon.append(a)
                    corners.append(uv[k])
                if d[a] * d[b] < 0:
                    at, share = crossing(a, b)
                    polygon.append(at)
                    corners.append(uv[k] * (1 - share) + uv[(k + 1) % 3] * share)
        for k in range(1, len(polygon) - 1):
            tris.append((polygon[0], polygon[k], polygon[k + 1]))
            uvs.append((corners[0], corners[k], corners[k + 1]))
            pictures.append(picture)
    return Surface(np.array(points), np.array(tris), np.array(uvs), np.array(pictures), np.array(weights)).kept(
        np.ones(len(tris), bool))


# -------------------------------------------------------------------------------- pictures


def painted(surface, faces, values, size):
    """Interpolates one value per corner over the pictures' pixels: the values and where there are any."""
    height, width = size
    out, seen = np.zeros((height, width)), np.zeros((height, width), bool)
    for uv, v in zip(surface.uvs[faces], values):
        low = np.maximum(np.floor(uv.min(0) - 1).astype(int), 0)
        high = np.minimum(np.ceil(uv.max(0) + 1).astype(int), [width - 1, height - 1])
        if (high < low).any():
            continue
        x, y = np.meshgrid(np.arange(low[0], high[0] + 1) + 0.5, np.arange(low[1], high[1] + 1) + 0.5)
        (ax, ay), (bx, by), (cx, cy) = uv
        area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
        if abs(area) < 1e-9:
            continue
        b = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / area
        c = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / area
        a = 1 - b - c
        margin = 0.75 * (np.abs(uv - np.roll(uv, 1, 0)).max() / abs(area))
        inside = (a > -margin) & (b > -margin) & (c > -margin)
        a, b, c = (np.clip(k, 0, 1) for k in (a, b, c))
        value = (a * v[0] + b * v[1] + c * v[2]) / np.maximum(a + b + c, 1e-9)
        box = np.s_[low[1] : high[1] + 1, low[0] : high[0] + 1]
        out[box] = np.where(inside, value, out[box])
        seen[box] |= inside
    return out, seen


def grown(values, seen, steps):
    """Spreads values into the empty pixels around them, so filtering picks nothing foreign up."""
    values, seen = values.copy(), seen.copy()
    for _ in range(steps):
        total, n = np.zeros_like(values), np.zeros(seen.shape)
        for axis, step in ((0, 1), (0, -1), (1, 1), (1, -1)):
            near = np.roll(seen, step, axis)
            total += np.roll(values, step, axis) * near[..., None]
            n += near
        fill = ~seen & (n > 0)
        values[fill] = total[fill] / n[fill][:, None]
        seen |= fill
    return values, seen


def corner_colours(surface, picture, faces):
    """The picture's colour at the middle of each of these triangles."""
    middle = surface.uvs[faces].mean(1).astype(int)
    x = np.clip(middle[:, 0], 0, picture.shape[1] - 1)
    y = np.clip(middle[:, 1], 0, picture.shape[0] - 1)
    return picture[y, x, :3]


def skin_tone(surface, picture, faces, spread=0.024):
    """
    The colour of the lit skin around every point. Dividing by it evens out broad shading and tints,
    which differ between the sources, and leaves lips, blush and brows alone.
    """
    colours = corner_colours(surface, picture, faces)
    middle = surface.points[surface.tris[faces]].mean(1)
    cheeks = (middle[:, 1] > CHIN + 0.02) & (middle[:, 1] < CHIN + 0.08) & (np.abs(middle[:, 0]) > 0.02) & (middle[:, 2] > 0.03)
    main = np.median(colours[cheeks], axis=0)
    a, b, c = (surface.points[surface.tris[faces][:, k]] for k in range(3))
    size = np.linalg.norm(np.cross(b - a, c - a), axis=1)
    length = np.linalg.norm(colours, axis=1) + 1e-6
    alike = np.exp((colours @ main / (length * np.linalg.norm(main)) - 1) / 0.01)
    light = colours.mean(1) / main.mean()
    weight = size * alike * smooth(light, 0.35, 0.6)
    near = np.exp(-((surface.points[:, None] - middle[None]) ** 2).sum(2) / (2 * spread**2)) * weight
    total = near.sum(1, keepdims=True)
    few = 0.02 * np.median(total)
    local = (near @ colours + few * main) / (total + few)
    return local


def packed(surfaces, pictures, masks, width):
    """Packs the used parts of several pictures into one, moving every surface's corners along."""
    everything = join(*surfaces)
    boxes = []
    for p in range(len(pictures)):
        faces = np.nonzero(everything.pictures == p)[0]
        if not len(faces):
            continue
        corner = everything.uvs[faces].reshape(-1, 2)
        _, ids = np.unique(np.round(corner, 2), axis=0, return_inverse=True)
        flat = Surface(np.zeros((ids.max() + 1, 3)), ids.reshape(-1, 3), None, None, None)
        label = flat.pieces()
        found = []
        for piece in np.unique(label):
            uv = everything.uvs[faces[label == piece]].reshape(-1, 2)
            found.append([*np.floor(uv.min(0)).astype(int) - 3, *np.ceil(uv.max(0)).astype(int) + 3])
        merged = True
        while merged:  # overlapping boxes move together
            merged = False
            for i in range(len(found)):
                for j in range(i + 1, len(found)):
                    a, b = found[i], found[j]
                    if a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]:
                        found[i] = [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]
                        del found[j]
                        merged = True
                        break
                if merged:
                    break
        boxes += [(p, b) for b in found]
    # Shelves, tallest boxes first.
    boxes.sort(key=lambda e: e[1][1] - e[1][3])
    x = y = shelf = 0
    places = []
    for p, (x0, y0, x1, y1) in boxes:
        w, h = x1 - x0, y1 - y0
        if w > width:
            raise SystemExit(f"a part of a picture is wider ({w}) than the atlas ({width})")
        if x + w > width:
            x, y, shelf = 0, y + shelf, 0
        places.append((p, (x0, y0, x1, y1), (x, y)))
        x, shelf = x + w, max(shelf, h)
    height = -(-(y + shelf) // 64) * 64
    atlas, mask = np.zeros((height, width, 4)), np.zeros((height, width, 3))
    for p, (x0, y0, x1, y1), (x, y) in places:
        rows = np.clip(np.arange(y0, y1), 0, pictures[p].shape[0] - 1)
        columns = np.clip(np.arange(x0, x1), 0, pictures[p].shape[1] - 1)
        atlas[y : y + y1 - y0, x : x + x1 - x0] = pictures[p][np.ix_(rows, columns)]
        mask[y : y + y1 - y0, x : x + x1 - x0] = masks[p][np.ix_(rows, columns)]
    for s in surfaces:
        middle = s.uvs.mean(1)
        for p, (x0, y0, x1, y1), (x, y) in places:
            inside = (s.pictures == p) & (middle[:, 0] >= x0) & (middle[:, 0] <= x1) & (middle[:, 1] >= y0) & (middle[:, 1] <= y1)
            s.uvs[inside] += np.array([x - x0, y - y0]) + 1e6  # marks it as moved
        s.uvs = (s.uvs - 1e6) / [width, height]
        if len(s.uvs) and (s.uvs.min() < -0.01 or s.uvs.max() > 1.01):
            raise SystemExit("a triangle was left out of the atlas")
    return atlas, mask


def save(picture, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.clip(np.round(picture), 0, 255).astype(np.uint8)).save(path, optimize=True)


# -------------------------------------------------------------------------------- the collar


class Collar:
    """The line where the head meets every HD women's body, and how the body runs on from it."""

    def __init__(self):
        index = json.loads((CREATOR / "hd-models.json").read_text())
        tables = json.loads((CREATOR / "manifest.json").read_text())["tables"]
        self.heads = index["rig"]["heads"]

        def part(model):
            entry = index["models"][str(model)]
            glb = Glb(CREATOR / entry["src"])
            self.joints = glb.joints
            return Surface.load(glb, entry["node"], np.zeros((1, 1, 4)), glb.joints)

        body = tables["bodySets"][str(tables["femaleFromSet"])]
        body = self.weld(join(*(part(model) for model in body if model)))
        near = [loop for loop in loops(body.tris) if body.points[loop][:, 1].min() > 1.40 and np.ptp(body.points[loop][:, 0]) > 0.15]
        rim = min(near, key=lambda loop: np.abs(body.points[loop][:, 0]).max())
        points = body.points[rim]
        if np.cross(points - points.mean(0), np.roll(points, -1, 0) - points.mean(0))[:, 1].sum() < 0:
            rim, points = rim[::-1], points[::-1]
        front = np.where(np.abs(points[:, 0]) < 0.03, points[:, 2], -1).argmax()
        self.points, self.weights = np.roll(points, -front, 0), np.roll(body.weights[rim], -front, 0)
        self.slope = inward(body, np.roll(rim, -front))
        print(f"collar: {len(rim)} points, y {points[:, 1].min():.3f} to {points[:, 1].max():.3f}")

    @staticmethod
    def weld(s):
        _, first, back = np.unique(np.round(s.points, 4), axis=0, return_index=True, return_inverse=True)
        s = Surface(s.points[first], back.ravel()[s.tris], s.uvs, s.pictures, s.weights[first])
        return s.kept(np.ones(len(s.tris), bool))


def inward(surface, loop):
    """For every point of an edge loop: the way the surface runs away from it."""
    middle = surface.points[surface.tris].mean(1)
    out = np.zeros((len(loop), 3))
    for k, v in enumerate(loop):
        faces = (surface.tris == v).any(1)
        out[k] = (middle[faces] - surface.points[v]).sum(0)
    points = surface.points[loop]
    line = np.roll(points, -1, 0) - np.roll(points, 1, 0)
    line /= np.linalg.norm(line, axis=1, keepdims=True)
    for _ in range(3):
        out -= (out * line).sum(1, keepdims=True) * line
        out /= np.linalg.norm(out, axis=1, keepdims=True)
        out = np.roll(out, 1, 0) + 2 * out + np.roll(out, -1, 0)
    return out / np.linalg.norm(out, axis=1, keepdims=True)


def with_neck(head, rim, collar, patch, rows=7):
    """Runs a new skin from the head's lower edge to the collar."""
    points = head.points[rim]
    down = -inward(head, rim)

    def turn(p):
        return np.unwrap(np.arctan2(p[:, 0], p[:, 2] - (p[:, 2].min() + p[:, 2].max()) / 2))

    if np.ptp(turn(points)) and np.sign(turn(points)[-1] - turn(points)[0]) != np.sign(turn(collar.points)[-1] - turn(collar.points)[0]):
        rim, points, down = rim[::-1], points[::-1], down[::-1]
        flipped = True
    else:
        flipped = False
    a, b = np.mod(turn(points), 2 * np.pi), np.mod(turn(collar.points), 2 * np.pi)
    order = np.argsort(a)

    def at(values):
        return np.stack([np.interp(b, a[order], values[order, c], period=2 * np.pi) for c in range(values.shape[1])], 1)

    start, tangent, weights = at(points), at(down), at(head.weights[rim])
    tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    reach = np.linalg.norm(collar.points - start, axis=1, keepdims=True)
    new_points, new_weights = [], []
    for row in range(1, rows + 1):
        t = row / rows
        h = (2 * t**3 - 3 * t**2 + 1, t**3 - 2 * t**2 + t, -2 * t**3 + 3 * t**2, t**3 - t**2)
        new_points.append(h[0] * start + h[1] * reach * tangent + h[2] * collar.points + h[3] * reach * collar.slope)
        new_weights.append(weights * (1 - t) + collar.weights * t)
    new_points[-1], new_weights[-1] = collar.points, collar.weights
    count, m = len(head.points), len(collar.points)
    everything = np.concatenate([head.points, *new_points])
    ring = np.arange(m)
    after = np.roll(ring, -1)
    tris = [sew(everything, rim, count + ring)]
    for row in range(rows - 1):
        u, v = count + row * m, count + (row + 1) * m
        tris += [np.stack([u + after, u + ring, v + ring], 1), np.stack([u + after, v + ring, v + after], 1)]
    tris = np.concatenate(tris)
    # Face outwards: away from the middle of the neck.
    middle = everything[tris].mean(1)
    normal = np.cross(everything[tris[:, 1]] - everything[tris[:, 0]], everything[tris[:, 2]] - everything[tris[:, 0]])
    if (normal * (middle - [0, middle[:, 1].mean(), middle[:, 2].mean()])).sum() < 0:
        tris = tris[:, ::-1]
    neck = Surface(everything, tris, np.tile(np.array(patch[1], float), (len(tris), 3, 1)), np.full(len(tris), patch[0]),
                   np.concatenate([head.weights, *new_weights]))
    return Surface(everything, np.concatenate([head.tris, neck.tris]), np.concatenate([head.uvs, neck.uvs]),
                   np.concatenate([head.pictures, neck.pictures]), neck.weights)


# -------------------------------------------------------------------------------- the heads

BODIES = {
    "superhero-female": MODELS / "quarternius/base-characters/superhero-female.glb",
    "superhero-male": MODELS / "quarternius/base-characters/superhero-male.glb",
    "vpg-female-01": MODELS / "generic/base-characters/vpg-female-01.glb",
    "vpg-female-02": MODELS / "generic/base-characters/vpg-female-02.glb",
}
# Heights of chin, crown and eyes in the body's file, and how far the head moves forward once scaled.
PLACES = {
    "superhero-female": (1.518, 1.745, 1.635, 0.0),
    "superhero-male": (1.517, 1.741, 1.635, 0.0),
    "vpg-female-01": (1.428, 1.631, 1.520, -0.030),
    "vpg-female-02": (1.425, 1.647, 1.531, 0.0),
}
NECK_CUT = (np.array([0.0, 1.0, 0.35]), 1.490)  # keeps the side where normal . p is larger
FLAT = np.full((8, 8, 4), 255.0)
FLAT[..., :3] = SKIN
LASHES = np.full((8, 8, 4), 255.0)
LASHES[..., :3] = (38, 28, 26)


def eye_height(body):
    chin, crown, eyes, _ = PLACES[body]
    return CHIN + (eyes - chin) * (CROWN - CHIN) / (crown - chin)


def placed(s, body):
    chin, crown, _, shift = PLACES[body]
    scale = (CROWN - CHIN) / (crown - chin)
    return s.moved((s.points - [0, chin, 0]) * scale + [0, CHIN, shift])


def biggest(s):
    label = s.pieces()
    names, sizes = np.unique(label, return_counts=True)
    return s.kept(label == names[sizes.argmax()])


def distance_to(points, loop_points):
    """Distance to a closed line."""
    a, b = loop_points, np.roll(loop_points, -1, 0)
    ab = b - a
    k = np.clip(((points[:, None] - a) * ab).sum(2) / np.maximum((ab * ab).sum(1), 1e-18), 0, 1)
    return np.linalg.norm(points[:, None] - (a + k[..., None] * ab), axis=2).min(1)


class Head:
    """One head in the making: surfaces whose corners point into `pictures`, with a mask for each."""

    def __init__(self, name, joints):
        self.name, self.joints = name, joints
        self.glb = Glb(BODIES[name])
        self.pictures, self.masks = [], []

    def add_picture(self, picture, skin=False, hair=False, opaque=True):
        picture = picture.copy()
        if opaque:
            picture[..., 3] = 255
        mask = np.zeros((*picture.shape[:2], 3))
        mask[..., 0], mask[..., 1] = 255 * skin, 255 * hair
        self.pictures.append(picture)
        self.masks.append(mask)
        return len(self.pictures) - 1

    def surface(self, node, own_shading=False, **kind):
        prim = self.glb.doc["meshes"][self.glb.nodes[node]["mesh"]]["primitives"][0]
        picture = self.glb.image(prim["material"])
        s = placed(Surface.load(self.glb, node, picture, self.joints, own_shading), self.name)
        s.pictures[:] = self.add_picture(picture, **kind)
        return s

    def bare(self, s, faces, tone, fade, keep=0.0):
        """
        Divides a picture's skin by its tone and lets it run out to plain skin where `fade` is 0
        (both per point), except for the pixels to `keep`.
        """
        p = s.pictures[faces][0]
        size = self.pictures[p].shape[:2]
        maps = [painted(s, faces, v[s.tris[faces]], size) for v in (*tone.T, fade)]
        maps, near = grown(np.stack([m for m, _ in maps], 2), maps[0][1], 6)
        kept = np.maximum(maps[..., 3], keep)[..., None]
        even = self.pictures[p][..., :3] * (SKIN / np.maximum(maps[..., :3], 1))
        even = SKIN + (even - SKIN) * kept
        self.pictures[p][..., :3] = np.where(near[..., None], even, self.pictures[p][..., :3])


def lower_and_upper(s):
    """The open edges of a head: the neck, and the hole under the hair where there is one."""
    wide = [loop for loop in loops(s.tris) if np.ptp(s.points[loop][:, 0]) > 0.06]
    wide.sort(key=lambda loop: s.points[loop][:, 1].mean())
    return wide[0], (wide[-1] if len(wide) > 1 else None)


def with_skull(face, edge, donor, patch):
    """Gives a face without a skull the skull and ears of another head."""
    line = face.points[edge]
    meets = nearest(line, donor)[2]
    back = donor.points[(donor.points[:, 2] < -0.05) & (donor.points[:, 1] > 1.60) | (donor.points[:, 1] > CROWN - 0.012)]
    still = back[:: max(1, len(back) // 40)]
    skull = donor.moved(spline(np.concatenate([meets, still]), np.concatenate([line, still]), 1e-3)(donor.points))
    spot = nearest(skull.points, face)[2]
    free = (distance_to(spot, line) < 1e-4) & (distance_to(skull.points, line) > 0.008)
    skull = biggest(skull.kept(free[skull.tris].all(1)))
    rim = loops(skull.tris)[0]
    both = join(face, skull)
    strip = sew(both.points, edge, (rim + len(face.points))[::-1])
    normal = np.cross(both.points[strip[:, 1]] - both.points[strip[:, 0]], both.points[strip[:, 2]] - both.points[strip[:, 0]])
    if (normal * (both.points[strip].mean(1) - [0, 1.62, -0.01])).sum() < 0:
        strip = strip[:, ::-1]
    out = Surface(both.points, np.concatenate([both.tris, strip]),
                  np.concatenate([both.uvs, np.tile(np.array(patch[1], float), (len(strip), 3, 1))]),
                  np.concatenate([both.pictures, np.full(len(strip), patch[0])]), both.weights)
    # Let the new skin settle around the seam, further into the forehead than into the cheeks.
    own = np.arange(len(out.points)) < len(face.points)
    seam = distance_to(out.points, line)
    forehead = smooth(out.points[:, 1], eye_height("vpg-female-02") + 0.030, eye_height("vpg-female-02") + 0.045)
    give = np.where(own, (0.5 + 0.5 * forehead) * (1 - smooth(seam, 0.0, 0.014 + 0.026 * forehead)), 1 - smooth(seam, 0.0, 0.035))
    for _ in range(40):
        out.points = out.points + 0.5 * give[:, None] * (neighbours_mean(out.tris, len(out.points), out.points) - out.points)
    return out, line


def build_head(name, collar):
    head = Head(name, collar.joints)
    flat = (head.add_picture(FLAT, skin=True), (4.0, 4.0))
    extras, details, scalp = [], [], None
    if name == "superhero-female":
        skin = biggest(cut(head.surface("superhero-female_body", skin=True), *NECK_CUT))
        brows = head.surface("superhero-female_eyebrows", hair=True)
        picture = head.pictures[brows.pictures[0]]
        picture[..., :3] = shades(picture, brows, 1.0)[..., None] * 0.7  # eyebrows are darker than hair
        # The same mesh holds the eyelashes, which stay dark whatever the hair colour.
        label = brows.pieces()
        heights = {n: brows.points[brows.tris[label == n]][..., 1].mean() for n in np.unique(label)}
        lash = np.isin(label, [n for n, y in heights.items() if y < eye_height(name) + 0.012])
        brows.pictures[lash] = head.add_picture(LASHES)
        brows.uvs[lash] = 4.0
        extras = [head.surface("superhero-female_eyes"), brows]
    elif name == "vpg-female-01":
        skin = head.surface("vpg-female-01_face", skin=True)
        extras = [head.surface("vpg-female-01_eyes")]
        details = [head.surface(f"vpg-female-01_{n}", opaque=False) for n in ("eyeshadow", "eyelashes-upper", "eyelashes-lower")]
        scalp = head.surface("vpg-female-01_scalp")
    else:
        body = head.surface("vpg-female-02_body", skin=True)
        label = body.pieces()
        pieces = sorted((body.kept(label == n) for n in np.unique(label)), key=lambda s: -len(s.tris))
        skin = biggest(cut(subdivided(pieces[0]), *NECK_CUT))
        extras = [subdivided(s) for s in pieces[2:]]
        for s in extras:
            s.pictures[:] = head.add_picture(head.glb.image(0))

    lower, upper = lower_and_upper(skin)
    keep = 0.0
    fade = smooth(distance_to(skin.points, skin.points[lower]), 0.002, 0.03)
    faces = np.arange(len(skin.tris))
    picture = head.pictures[skin.pictures[0]]
    if scalp is not None:
        # The scalp is painted with hair: under the scalp piece, and where it is dark near it, becomes plain skin.
        gap = np.linalg.norm(nearest(skin.points, scalp)[2] - skin.points, axis=1)
        under, around = (painted(skin, faces, (1 - smooth(gap, *span))[skin.tris], picture.shape[:2])[0] for span in ((0.004, 0.012), (0.014, 0.034)))
        colour = np.median(corner_colours(skin, picture, faces), axis=0)
        dark = 1 - smooth(picture[..., :3].mean(2) / colour.mean(), 0.86, 1.02)
        clean = np.maximum(under, around * dark)[..., None]
        picture[..., :3] = picture[..., :3] * (1 - clean) + colour * clean
    tone = skin_tone(skin, picture, faces)
    if upper is not None:
        # Her own hairstyle left a dark shadow all around the face. Eyes and the black brows stay as painted.
        eyes = np.concatenate([[q.points.mean(0)] for q in extras])
        away = skin.points[:, None] - eyes[None]
        far = np.linalg.norm(away, axis=2)
        above = away[np.arange(len(away)), far.argmin(1), 1]
        spare = 1 - smooth(far.min(1), 0.016, 0.028)
        browed = (1 - smooth(far.min(1), 0.040, 0.048)) * smooth(above, 0.008, 0.012)
        black = 1 - smooth(picture[..., :3].mean(2) / np.median(corner_colours(skin, picture, faces)), 0.10, 0.20)
        keep = painted(skin, faces, browed[skin.tris], picture.shape[:2])[0] * black
        fade = np.minimum(fade, np.maximum(smooth(distance_to(skin.points, skin.points[upper]), 0.012, 0.055), spare))
    head.bare(skin, faces, tone, fade, keep)

    if upper is not None:
        donor = Head("superhero-female", collar.joints)
        skull = biggest(cut(donor.surface("superhero-female_body", skin=True), *NECK_CUT))
        everywhere = np.arange(len(skull.tris))
        donor.bare(skull, everywhere, skin_tone(skull, donor.pictures[0], everywhere), np.ones(len(skull.points)))
        skull.pictures[:] = head.add_picture(donor.pictures[0], skin=True)
        skin, line = with_skull(skin, upper, skull, flat)
        borrowed = np.nonzero(skin.pictures == skull.pictures[0])[0]
        head.bare(skin, borrowed, np.tile(SKIN, (len(skin.points), 1)), smooth(distance_to(skin.points, line), 0.010, 0.045))
        lower = lower_and_upper(skin)[0]
    skin = with_neck(skin, lower, collar, flat)
    return head, skin, extras, details


# -------------------------------------------------------------------------------- hair


def shades(picture, s, power):
    """A hair picture as light and dark around GREY, whatever colour it was painted in."""
    light = picture[..., :3] @ [0.299, 0.587, 0.114]
    _, seen = painted(s, np.arange(len(s.tris)), np.ones((len(s.tris), 3)), light.shape)
    weight = seen * picture[..., 3]
    mean = (light * weight).sum() / max(weight.sum(), 1)
    return GREY * (light / max(mean, 1)) ** power


# Style: the head it was made for, its GLB (None for the head's own file), its nodes, and the contrast of its strands.
HAIR = {
    "bob-fringe": ("vpg-female-01", None, ("vpg-female-01_scalp", "vpg-female-01_hair"), 0.6),
    "bob-parted": ("vpg-female-02", None, ("vpg-female-02_body",), 0.7),
    "long": ("superhero-female", "hair-long.glb", ("hair-long_mesh",), 1.3),
    "buns": ("superhero-female", "hair-buns.glb", ("hair-buns_mesh",), 1.3),
    "parted": ("superhero-male", "hair-simple-parted.glb", ("hair-simple-parted_mesh",), 1.3),
    "buzzed": ("superhero-female", "hair-buzzed-female.glb", ("hair-buzzed-female_mesh",), 1.0),
    "beard": ("superhero-male", "hair-beard.glb", ("hair-beard_mesh",), 1.3),
}
BEARDS = {"beard"}
BEARD_MOUTH = 1.547  # the middle of the beard's mouth, once placed
# Original heads: the hairstyle whose mesh is the barest, and the rows of the face picture with the eyes and the mouth.
BARE = {"male": ("0", 31, 51), "female": ("22", 29, 46)}
CENTRE = np.array([0.0, 1.640, -0.012])  # the middle of every placed skull


def hair_piece(style, joints):
    home, file, nodes, power = HAIR[style]
    made = Head(home, joints)
    if file:
        made.glb = Glb(MODELS / "quarternius/hairstyles" / file)
    parts = []
    for node in nodes:
        s = made.surface(node, own_shading=style != "bob-parted", hair=True, opaque=bool(file) or style == "bob-parted")
        if style == "bob-parted":
            label = s.pieces()
            pieces = sorted((s.kept(label == n) for n in np.unique(label)), key=lambda q: -len(q.tris))
            s = subdivided(pieces[1])
        picture = made.pictures[s.pictures[0]]
        picture[..., :3] = shades(picture, s, power)[..., None]
        if file:  # broad painted strands, on pictures twice as large as they need
            half = Image.fromarray(np.clip(picture, 0, 255).astype(np.uint8)).resize((picture.shape[1] // 2, picture.shape[0] // 2), Image.LANCZOS)
            made.pictures[s.pictures[0]] = np.asarray(half).astype(float)
            made.masks[s.pictures[0]] = made.masks[s.pictures[0]][::2, ::2]
            s.uvs /= 2
        parts.append(s)
    s = join(*parts)
    s.weights = np.zeros_like(s.weights)
    s.weights[:, joints.index("Head")] = 1
    return home, s, made


def reach(s, directions):
    """How far a skull's skin is from the centre in each direction, evened out over about 10 degrees."""
    away = s.points - CENTRE
    far = np.linalg.norm(away, axis=1)
    a, b, c = (s.points[s.tris[:, k]] for k in range(3))
    size = np.zeros(len(s.points))
    for k in range(3):
        np.add.at(size, s.tris[:, k], np.linalg.norm(np.cross(b - a, c - a), axis=1))
    near = np.exp((directions @ (away / far[:, None]).T - 1) / 0.03) * size
    return (near @ far) / near.sum(1)


def girth(s, points):
    """How far a face stands out from the upright axis of the head at the height and side of every point."""
    front = s.points[:, 2] > -0.03
    area = np.zeros(len(s.points))
    a, b, c = (s.points[s.tris[:, k]] for k in range(3))
    for k in range(3):
        np.add.at(area, s.tris[:, k], np.linalg.norm(np.cross(b - a, c - a), axis=1))
    skin, area = s.points[front] - CENTRE, area[front]
    around = points - CENTRE
    # What hangs below the chin goes by the chin.
    height = np.maximum(around[:, 1], CHIN + 0.012 - CENTRE[1])
    turn = np.arctan2(around[:, 0], around[:, 2])[:, None] - np.arctan2(skin[:, 0], skin[:, 2])[None]
    near = np.exp(-(((height[:, None] - skin[:, 1]) / 0.010) ** 2 + (turn / 0.18) ** 2) / 2) * area + 1e-12
    return (near @ np.hypot(skin[:, 0], skin[:, 2])) / near.sum(1)


def fitted(style, hair, home, head, lift):
    """
    Moves a hairstyle from one head to another whose eyes, or mouth for a beard, are `lift` higher.
    No lift at all means the same head.
    """
    if lift is None:
        return hair.moved(hair.points.copy())
    points = hair.points.copy()
    if style in BEARDS:
        points[:, 1] += lift * smooth(points[:, 1], BEARD_MOUTH - 0.055, BEARD_MOUTH - 0.015)
        points[:, [0, 2]] = CENTRE[[0, 2]] + (points - CENTRE)[:, [0, 2]] * (girth(head, points) / girth(home, hair.points))[:, None]
    else:
        away = points - CENTRE
        far = np.linalg.norm(away, axis=1, keepdims=True)
        # Original heads run on into the neck, which is not part of the skull to go by.
        skull = biggest(cut(head, *NECK_CUT)) if head.points[:, 1].min() < CHIN - 0.02 else head
        points = CENTRE + away * (reach(skull, away / far) / reach(home, away / far))[:, None]
        # Fringes end where they did above the eyes.
        points[:, 1] += lift * smooth(points[:, 2], 0.0, 0.07) * (1 - smooth(points[:, 1], 1.66, 1.725))
    # Hair that lay on the skin does so again, and none comes nearer than it was. The large triangles of a buzz cut lie so close to it
    # that corners of the skin come through them, so there it also counts between the points.
    off = signed(hair.points, home)[0]
    for _ in range(3 if style not in BEARDS else 0):
        now, out = signed(points, head)
        points = points - (np.maximum(now - off - 0.002, 0) * (1 - smooth(off, 0.006, 0.016)))[:, None] * out
    if style == "buzzed":
        mixes = np.array([(i, j, 4 - i - j) for i in range(5) for j in range(5 - i)]) / 4
        owner, share = hair.tris.repeat(len(mixes), 0), np.tile(mixes, (len(hair.tris), 1))
    else:
        owner, share = np.arange(len(points))[:, None], np.ones((len(points), 1))
    spots = lambda p: (p[owner] * share[..., None]).sum(1)
    before = np.minimum(signed(spots(hair.points), home)[0], 0.003 if style == "buzzed" else 0.012)
    for _ in range(4):
        now, out = signed(spots(points), head)
        push = np.maximum(before - now, 0)
        count, move = np.zeros(len(points)), np.zeros_like(points)
        most = np.zeros(len(points))
        for k in range(share.shape[1]):
            np.maximum.at(most, owner[:, k], push * (share[:, k] > 0))
            weight = push * share[:, k]
            np.add.at(count, owner[:, k], weight)
            np.add.at(move, owner[:, k], weight[:, None] * out)
        points = points + move / np.maximum(count, 1e-12)[:, None] * most[:, None]
    return hair.moved(points)


# -------------------------------------------------------------------------------- output


def write_glb(path, nodes, collar):
    """One skinned mesh per node on the 71-joint rig, at the HD body's joints."""
    template = Glb(MODELS / "mannequin-blue.glb")
    doc = {"asset": {"version": "2.0", "generator": "VPG build-sculpted-heads.py"}, "scene": 0, "accessors": [], "bufferViews": [],
           "nodes": [], "meshes": [], "skins": []}
    chunks, offset = [], 0

    known = {}

    def add(values, component, kind, bounds=False):
        """An accessor. Nodes that have some values in common, such as the UVs of one hairstyle, share it."""
        nonlocal offset
        values = np.ascontiguousarray(values, DTYPE[component])
        data = values.tobytes()
        if (kind, component, data) in known:
            return known[kind, component, data]
        known[kind, component, data] = len(doc["accessors"])
        doc["bufferViews"].append({"buffer": 0, "byteOffset": offset, "byteLength": len(data)})
        acc = {"bufferView": len(doc["bufferViews"]) - 1, "componentType": component, "count": len(values), "type": kind}
        if bounds:
            acc |= {"min": values.min(0).tolist(), "max": values.max(0).tolist()}
        chunks.append(data + b"\0" * (-len(data) % 4))
        offset += len(chunks[-1])
        doc["accessors"].append(acc)
        return len(doc["accessors"]) - 1

    source = {n.get("name"): n for n in template.doc["nodes"]}
    parent = {template.doc["nodes"][c]["name"]: n["name"] for n in template.doc["nodes"] for c in n.get("children", [])}
    order = {j: i for i, j in enumerate(collar.joints)}
    turns = {}
    for j in collar.joints:
        x, y, z, w = source[j].get("rotation", [0, 0, 0, 1])
        own = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
        up = parent.get(j)
        turns[j] = turns.get(up, np.eye(3)) @ own
        place = turns.get(up, np.eye(3)).T @ (np.array(collar.heads[j]) - np.array(collar.heads.get(up, [0, 0, 0])))
        node = {"name": j, "rotation": source[j].get("rotation", [0, 0, 0, 1]), "translation": place.tolist()}
        children = [order[c] for c in collar.joints if parent.get(c) == j]
        doc["nodes"].append(node | ({"children": children} if children else {}))
    inverse = []
    for j in collar.joints:
        m = np.eye(4)
        m[:3, :3] = turns[j].T
        m[:3, 3] = -turns[j].T @ np.array(collar.heads[j])
        inverse.append(m.T.ravel())
    doc["skins"] = [{"joints": list(range(len(order))), "inverseBindMatrices": add(np.array(inverse), 5126, "MAT4")}]

    for name, s in nodes.items():
        corner = np.concatenate([s.tris.reshape(-1, 1), np.round(s.uvs.reshape(-1, 2) * 65535)], 1)
        _, first, index = np.unique(corner, axis=0, return_index=True, return_inverse=True)
        at = s.tris.reshape(-1)[first]
        shading = s.normals() if s.shading is None else s.shading
        best = np.argsort(-s.weights[at], axis=1, kind="stable")[:, :4]
        weights = np.take_along_axis(s.weights[at], best, 1)
        weights /= weights.sum(1, keepdims=True)
        attributes = {
            "POSITION": add(s.points[at], 5126, "VEC3", True), "NORMAL": add(shading[at], 5126, "VEC3"),
            "TEXCOORD_0": add(s.uvs.reshape(-1, 2)[first], 5126, "VEC2"),
            "JOINTS_0": add(np.where(weights > 0, best, 0), 5121, "VEC4"), "WEIGHTS_0": add(weights, 5126, "VEC4"),
        }
        doc["meshes"].append({"name": name, "primitives": [{"attributes": attributes, "indices": add(index.reshape(-1), 5123, "SCALAR")}]})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1, "skin": 0})
    doc["scenes"] = [{"nodes": [order["root"], *range(len(order), len(doc["nodes"]))]}]
    doc["buffers"] = [{"byteLength": offset}]
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + offset) + struct.pack("<I4s", len(text), b"JSON") + text
                     + struct.pack("<I4s", offset, b"BIN\0") + b"".join(chunks))


def finished_head(name, collar):
    """Builds one head and saves its pictures; also returns the bare skull that hair is fitted to."""
    head, skin, extras, details = build_head(name, collar)
    skull = skin.moved(skin.points)
    shown = join(skin, *extras)
    fine = join(*details) if details else None
    atlas, mask = packed([shown, *([fine] if fine else [])], head.pictures, head.masks, 1024)
    save(atlas, OUT / f"{name}.png")
    save(mask, OUT / f"{name}-mask.png")
    print(f"{name}: {len(shown.tris) + (len(fine.tris) if fine else 0)} triangles, picture {atlas.shape[1]} x {atlas.shape[0]}, "
          f"z {shown.points[:, 2].min():.3f} to {shown.points[:, 2].max():.3f}", flush=True)
    return skull, {"skin": shown, **({"details": fine} if fine else {})}


def finished_hair(style, joints):
    home, hair, made = hair_piece(style, joints)
    atlas, _ = packed([hair], made.pictures, made.masks, 1024)
    # Empty pixels take the shade beside them, so strands do not get dark edges.
    atlas[..., :3] = np.where(atlas[..., 3:] > 4, atlas[..., :3], grown(atlas[..., :3], atlas[..., 3] > 4, 12)[0])
    save(atlas, OUT / f"hair-{style}.png")
    print(f"hair {style}: {len(hair.tris)} triangles, picture {atlas.shape[1]} x {atlas.shape[0]}", flush=True)
    return home, hair


def male_skull(joints):
    return biggest(cut(Head("superhero-male", joints).surface("superhero-male_body"), *NECK_CUT))


def original_head(sex, shape, joints):
    """An original head without hair as it is in the HD creator, and the heights of its eyes and mouth."""
    index = json.loads((CREATOR / "hd-models.json").read_text())["models"]
    lists = json.loads((CREATOR / "manifest.json").read_text())["tables"]["head"]["lists"]
    bare, *rows = BARE[sex]
    found = [(Glb(CREATOR / index[str(m)]["src"]), index[str(m)]["node"]) for m in lists[sex][shape][bare]]
    skull, face = (Surface.load(glb, node, np.zeros((1, 1, 4)), joints) for glb, node in found)
    glb, node = found[1]
    attributes = glb.doc["meshes"][glb.nodes[node]["mesh"]]["primitives"][0]["attributes"]
    x, y, z = glb.read(attributes["POSITION"]).astype(float).T
    v = glb.read(attributes["TEXCOORD_0"])[:, 1]  # in texels
    front = (np.abs(np.abs(x) - 0.03) < 0.012) & (z > 0.03)
    order = np.argsort(v[front])
    eyes, mouth = (float(np.interp(row, v[front][order], y[front][order])) for row in rows)
    return join(skull, face), eyes, mouth


def main():
    collar = Collar()
    shapes = [(sex, shape) for sex, found in
              json.loads((CREATOR / "manifest.json").read_text())["tables"]["head"]["lists"].items() for shape in found]
    index = {"version": 1, "kind": "sculpted-heads", "notes": "Written by scripts/build-sculpted-heads.py; do not hand-edit.",
             "skin": "#" + "".join(f"{int(c):02x}" for c in SKIN), "grey": int(GREY), "heads": {}, "hair": {}, "beards": {}}
    names = ("superhero-female", "vpg-female-01", "vpg-female-02")
    with ProcessPoolExecutor(max(1, (os.cpu_count() or 2) * 3 // 4)) as pool:
        male = pool.submit(male_skull, collar.joints)
        heads = {name: pool.submit(finished_head, name, collar) for name in names}
        hairs = {style: pool.submit(finished_hair, style, collar.joints) for style in HAIR}
        originals = {f"original-{shape}": pool.submit(original_head, sex, shape, collar.joints) for sex, shape in shapes}
        skulls = {name: job.result()[0] for name, job in heads.items()} | {"superhero-male": male.result()}
        eyes = {name: eye_height(name) for name in skulls}
        mouths = {"superhero-male": BEARD_MOUTH}
        for name, job in originals.items():
            skulls[name], eyes[name], mouths[name] = job.result()
            print(f"{name}: eyes at {eyes[name]:.3f}, mouth at {mouths[name]:.3f}", flush=True)
        fits = {}
        for style, job in hairs.items():
            home, hair = job.result()
            beard = style in BEARDS
            level = mouths if beard else eyes
            worn_by = [*originals] if beard else [*names, *originals]
            index["beards" if beard else "hair"][style] = {
                "src": f"sculpted/hair-{style}.glb", "texture": f"sculpted/hair-{style}.png", "heads": worn_by}
            fits[style] = {name: pool.submit(fitted, style, hair, skulls[home], skulls[name],
                                             None if home == name else level[name] - level[home]) for name in worn_by}
        for style, found in fits.items():
            write_glb(OUT / f"hair-{style}.glb", {name: job.result() for name, job in found.items()}, collar)
        for name in names:
            nodes = heads[name].result()[1]
            write_glb(OUT / f"{name}.glb", nodes, collar)
            index["heads"][name] = {
                "src": f"sculpted/{name}.glb", "texture": f"sculpted/{name}.png", "mask": f"sculpted/{name}-mask.png",
                "skin": "skin", **({"details": "details"} if "details" in nodes else {}),
            }
    (OUT / "heads.json").write_text(json.dumps(index, indent=2) + "\n")


if __name__ == "__main__":
    main()
