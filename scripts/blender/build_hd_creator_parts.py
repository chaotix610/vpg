"""Build the HD Character Creator parts from the Quaternius base male.

The classic Character Creator draws wrestlers from 1,701 low-poly parts extracted from the
original game (public/assets/characters/creator/meshes/). Each part fills one of 28 slots
(pelvis, upper_body, left_hand, face, hat, extra_0 ...) and is textured by a composed slot
tile whose UVs are in the original texel units. This script makes an HD counterpart for every
one of those parts from public/assets/characters/models/quarternius/base-characters/
superhero-male.glb, so the HD creator draws the same wrestlers, with the same textures, on a
smooth five-finger, five-toe body that is skinned with real weights to VPG Rig 2.0.

How a part is made
  1. Body. The Quaternius male keeps its own shape and its own joints; only the fingers are
     shortened. hd-models.json hands those joint positions to the runtime (rig.heads), which
     builds the HD skeleton from them.
  2. Regions. The welded body is cut once into slot regions along the borders the classic parts
     show, plus level cuts at ankles, wrists and waist. Regions are the same for every part, so
     any combination meets along the same edges. The head region runs down the neck to the
     collar as in the original; the neck part is only the throat below the jaw.
  3. Fitting.
       body    a male build scales each cross-section by classic build / classic default build,
               so build 0 is the Quaternius body itself; heavy builds go on to the classic
               girth, and female builds move to the classic shape by a smoothed distance;
       attire  stands off the body as far as the classic piece stands off its classic build;
               skirts modelled over a leg become a second layer that swings with the thigh;
       boot    the classic boot, subdivided, on a flat edged sole, its collar on the HD ankle
               (rig.bootShaft tells the runtime how far to widen the lower leg above it);
       head    the outer hull of the classic head and face, smoothed, flowing into the neck;
       keep    hands, fingers and bare feet keep the Quaternius shape; the throat follows the jaw.
  4. UVs. A limb or torso point looks up its texel with a ray from the limb's axis, at the same
     body landmark in the classic parts' space; region ends are squeezed onto the classic part.
     Triangles are cut exactly along the classic UV seams, so none spans one. UVs stay in the
     original texel units. The throat is unwrapped over the neck tile, which the runtime paints.
  5. Hats and extras (slots 21 and 25-27) have no body region: the original mesh gets two levels
     of Catmull-Clark subdivision, keeps its distance from the skin and is rigidly skinned.

Output
  public/assets/characters/creator/meshes-hd/<same path as the source GLB> with the same node
  names, each a skinned mesh on the 71-joint VPG Rig 2.0 in the HD body's T-pose (soles at
  y = 0 for flat boots), plus public/assets/characters/creator/hd-models.json, which maps
  every manifest model id to its HD file and node. Only the files and nodes the manifest
  uses are written (the source GLBs repeat many parts); a full run removes any other file.

Usage (from the repository root):
  blender --background --factory-startup --python scripts/blender/build_hd_creator_parts.py
  blender ... --python scripts/blender/build_hd_creator_parts.py -- --only bodies/set-01.glb
      Rebuild only source files whose path contains one of the given strings; hd-models.json
      is rewritten from every file present.
  -- --jobs N sets how many Blender processes share the files (default: half the cores, at most 6).
  The rig layout is read from `node --experimental-strip-types scripts/export-vpg-rig-layout.mjs`
  (Node 22.6+), or from --layout FILE.
"""
import argparse
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import time

import numpy as np

try:
    import bmesh
    import bpy
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    from mathutils.kdtree import KDTree
except ImportError:  # pragma: no cover - the script needs Blender's Python
    raise SystemExit("Run this script with Blender: blender --background --python " + __file__)


def _repo_root():
    here = globals().get("__file__")
    if here:
        root = os.path.abspath(os.path.join(os.path.dirname(here), "..", ".."))
        if os.path.isdir(os.path.join(root, "public", "assets", "characters")):
            return root
    return os.getcwd()


REPO = _repo_root()
CREATOR = os.path.join(REPO, "public", "assets", "characters", "creator")
QUATERNIUS_MALE = os.path.join(REPO, "public", "assets", "characters", "models", "quarternius",
                               "base-characters", "superhero-male.glb")
OUT_SUBDIR = "meshes-hd"
INDEX_FILE = "hd-models.json"
FORMAT_VERSION = 1

# Slots (manifest.slots.names): 1 pelvis, 2 lower_abdomen, 3 upper_body, 4 neck, 5 head,
# 6/13 lower legs, 7/14 upper legs, 8/15 feet, 9/17 hands, 10/18 fingers, 11/16 forearms,
# 12/19 upper arms, 20 face, 21 hat, 22-24 back halves of the torso, 25-27 extras.
NECK, HEAD, FACE, HAT = 4, 5, 20, 21
HEAD_GROUP = (NECK, HEAD, FACE)
FEMALE_THROAT = "neck_female"  # second node of heads/neck.glb: the throat under a female jaw
HANDS = (9, 10, 17, 18)
FEET = (8, 15)
HAND_SLOTS = {"l": (9, 10), "r": (17, 18)}  # (hand, fingers)
RIGID = (HAT, 25, 26, 27)
FINGER_PREFIX = ("index", "middle", "ring", "pinky")

# ---------------------------------------------------------------------------------- GLB I/O

COMPONENT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb(path):
    data = open(path, "rb").read()
    _, _, length = struct.unpack_from("<III", data, 0)
    offset, doc, binary = 12, None, b""
    while offset < length:
        size, kind = struct.unpack_from("<II", data, offset)
        offset += 8
        chunk = data[offset:offset + size]
        offset += size
        if kind == 0x4E4F534A:
            doc = json.loads(chunk)
        elif kind == 0x004E4942:
            binary = chunk
    return doc, binary


def read_accessor(doc, binary, index):
    acc = doc["accessors"][index]
    view = doc["bufferViews"][acc["bufferView"]]
    dtype = np.dtype(COMPONENT[acc["componentType"]])
    width = WIDTH[acc["type"]]
    start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = view.get("byteStride", 0) or dtype.itemsize * width
    raw = np.frombuffer(binary, dtype=np.uint8, count=stride * (acc["count"] - 1) + dtype.itemsize * width, offset=start)
    rows = np.lib.stride_tricks.as_strided(raw, shape=(acc["count"], dtype.itemsize * width), strides=(stride, 1))
    out = np.frombuffer(rows.copy().tobytes(), dtype=dtype).reshape(acc["count"], width)
    if acc.get("normalized"):
        out = out.astype(np.float64) / np.iinfo(dtype).max
    return out


def glb_meshes(path):
    """Mesh nodes of a GLB: name -> dict(extras, attributes, indices, skin)."""
    doc, binary = read_glb(path)
    out = {}
    for node in doc["nodes"]:
        if "mesh" not in node:
            continue
        prim = doc["meshes"][node["mesh"]]["primitives"][0]
        attrs = {k: read_accessor(doc, binary, v) for k, v in prim["attributes"].items()}
        indices = read_accessor(doc, binary, prim["indices"]).reshape(-1) if "indices" in prim else np.arange(len(attrs["POSITION"]))
        out[node["name"]] = {"extras": node.get("extras", {}), "attrs": attrs, "indices": indices.astype(np.int64),
                             "skin": node.get("skin")}
    return doc, binary, out


class GlbWriter:
    """Minimal glTF 2.0 binary writer for skinned VPG Rig 2.0 meshes."""

    def __init__(self, layout):
        self.layout = layout
        self.doc = {"asset": {"version": "2.0", "generator": "VPG build_hd_creator_parts.py"},
                    "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [], "skins": [],
                    "accessors": [], "bufferViews": [], "buffers": []}
        self.binary = bytearray()
        self._skeleton()

    def _view(self, data, target=None):
        while len(self.binary) % 4:
            self.binary += b"\0"
        view = {"buffer": 0, "byteOffset": len(self.binary), "byteLength": len(data)}
        if target:
            view["target"] = target
        self.binary += data
        self.doc["bufferViews"].append(view)
        return len(self.doc["bufferViews"]) - 1

    def _accessor(self, array, component, kind, target=None, normalized=False, bounds=False):
        array = np.ascontiguousarray(array)
        view = self._view(array.tobytes(), target)
        acc = {"bufferView": view, "componentType": component, "count": int(array.shape[0]), "type": kind}
        if normalized:
            acc["normalized"] = True
        if bounds:
            acc["min"] = [float(x) for x in array.min(0)]
            acc["max"] = [float(x) for x in array.max(0)]
        self.doc["accessors"].append(acc)
        return len(self.doc["accessors"]) - 1

    def _skeleton(self):
        bones = self.layout["bones"]
        first = len(self.doc["nodes"])
        for bone in bones:
            self.doc["nodes"].append({"name": bone["name"],
                                      "translation": [float(x) for x in bone["localTranslation"]],
                                      "rotation": [float(x) for x in bone["localRotation"]]})
        for bone in bones:
            if bone["parent"]:
                parent = next(b for b in bones if b["name"] == bone["parent"])
                self.doc["nodes"][first + parent["jointIndex"]].setdefault("children", []).append(first + bone["jointIndex"])
        armature = len(self.doc["nodes"])
        roots = [first + b["jointIndex"] for b in bones if not b["parent"]]
        self.doc["nodes"].append({"name": "Armature", "children": roots})
        self.doc["scenes"][0]["nodes"].append(armature)
        ibm = np.array(self.layout["inverseBindMatrices"], dtype=np.float32).reshape(-1, 16)
        self.doc["skins"].append({"joints": [first + b["jointIndex"] for b in bones],
                                  "inverseBindMatrices": self._accessor(ibm, 5126, "MAT4"),
                                  "skeleton": roots[0]})

    def add_mesh(self, name, part, extras):
        pos = part["positions"].astype(np.float32)
        weights = part["weights"]
        quantized = np.floor(weights * 255 + 0.5).astype(np.int64)
        quantized[np.arange(len(quantized)), quantized.argmax(1)] += 255 - quantized.sum(1)
        attributes = {
            "POSITION": self._accessor(pos, 5126, "VEC3", 34962, bounds=True),
            "NORMAL": self._accessor(part["normals"].astype(np.float32), 5126, "VEC3", 34962),
            "TEXCOORD_0": self._accessor(part["uvs"].astype(np.float32), 5126, "VEC2", 34962),
            "JOINTS_0": self._accessor(part["joints"].astype(np.uint8), 5121, "VEC4", 34962),
            "WEIGHTS_0": self._accessor(quantized.astype(np.uint8), 5121, "VEC4", 34962, normalized=True),
        }
        tris = part["tris"].reshape(-1)
        index_type = (np.uint16, 5123) if len(pos) < 65536 else (np.uint32, 5125)
        indices = self._accessor(tris.astype(index_type[0]).reshape(-1, 1), index_type[1], "SCALAR", 34963)
        self.doc["meshes"].append({"name": name, "primitives": [{"attributes": attributes, "indices": indices}]})
        self.doc["nodes"].append({"name": name, "mesh": len(self.doc["meshes"]) - 1, "skin": 0, "extras": extras})
        self.doc["scenes"][0]["nodes"].append(len(self.doc["nodes"]) - 1)

    def write(self, path):
        while len(self.binary) % 4:
            self.binary += b"\0"
        self.doc["buffers"] = [{"byteLength": len(self.binary)}]
        text = json.dumps(self.doc, separators=(",", ":")).encode()
        text += b" " * (-len(text) % 4)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as out:
            out.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(text) + 8 + len(self.binary)))
            out.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
            out.write(struct.pack("<II", len(self.binary), 0x004E4942) + bytes(self.binary))

# ---------------------------------------------------------------------------------- rig layout


def load_layout(path=None):
    if path:
        with open(path) as fh:
            layout = json.load(fh)
    else:
        script = os.path.join(REPO, "scripts", "export-vpg-rig-layout.mjs")
        text = subprocess.run(["node", "--experimental-strip-types", "--no-warnings", script],
                              check=True, capture_output=True, text=True, cwd=REPO).stdout
        layout = json.loads(text)
    layout["inverseBindMatrices"] = inverse_bind_matrices(layout["bones"])
    return layout


def quat_matrix(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                     [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                     [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])


def inverse_bind_matrices(bones):
    """Column-major inverse bind matrices, as vpgRig.ts writes them."""
    out = []
    for bone in bones:
        r = quat_matrix(bone["worldRotation"]).T
        t = -r @ np.array(bone["worldHead"], dtype=np.float64)
        m = np.eye(4)
        m[:3, :3] = r
        m[:3, 3] = t
        out.extend(m.T.reshape(-1).tolist())
    return out


class Rig:
    def __init__(self, layout, manifest):
        self.layout = layout
        self.manifest = manifest
        self.bones = [b["name"] for b in layout["bones"]]
        self.index = {n: i for i, n in enumerate(self.bones)}
        self.heads = np.array([b["worldHead"] for b in layout["bones"]], dtype=np.float64)
        self.finger = np.array([n.startswith(FINGER_PREFIX) for n in self.bones])

    def tpose(self, positions, part_bone, influence):
        """Port of transformModularMeshToVpg: original AKI part -> VPG T-pose meters + joint per vertex."""
        seams = self.manifest["skeleton"]["seams"]
        runs = seams.get(str(part_bone), [part_bone, part_bone])
        first, second = influence >> 4, influence & 15
        idx = np.arange(len(positions))
        aki = np.where(idx < first, runs[0], np.where(idx < first + second, runs[1], part_bone))
        out = np.empty((len(positions), 3))
        lay = self.layout
        for i, (px, py, pz) in enumerate(positions):
            pose = lay["akiTpose"][aki[i]]
            if pose["rotZ"] == 0:
                tx, ty = px, py
            else:
                dx, dy = px - pose["origJoint"][0], py - pose["origJoint"][1]
                tx = pose["posedJoint"][0] + dx * pose["cosZ"] - dy * pose["sinZ"]
                ty = pose["posedJoint"][1] + dx * pose["sinZ"] + dy * pose["cosZ"]
            out[i] = (tx * lay["scale"] + lay["hipOffset"][0], ty * lay["scale"] + lay["hipOffset"][1],
                      pz * lay["scale"] + lay["hipOffset"][2])
        joints = np.array([lay["akiToVpgJoint"][a] for a in aki], dtype=np.int64)
        return out, joints

# ---------------------------------------------------------------------------------- creator data


class Creator:
    def __init__(self, rig):
        self.rig = rig
        self.manifest = rig.manifest
        self.cache = {}
        self.extras_code = {}
        tables = self.manifest["tables"]["extras"]
        for group, by_set in tables["models"].items():
            codes = tables["codes"][group]
            for models in by_set.values():
                for i, model in enumerate(models):
                    if model:
                        self.extras_code[model] = codes[i]

    def part_bone(self, slot, model):
        slots = self.manifest["slots"]
        if slot < slots["extrasFirst"]:
            return slots["bones"][slot]
        code = self.extras_code[model]
        return slots["bones"][self.manifest["tables"]["extras"]["slots"][code & 15]]

    def parts(self, rel):
        """Original parts of meshes/<rel>, T-posed: name -> part dict."""
        if rel in self.cache:
            return self.cache[rel]
        _, _, nodes = glb_meshes(os.path.join(CREATOR, "meshes", rel))
        parts = {}
        for name, node in nodes.items():
            extras = node["extras"]
            slot, model = extras["slot"], extras["partId"]
            pos, joints = self.rig.tpose(node["attrs"]["POSITION"].astype(np.float64), self.part_bone(slot, model),
                                         extras["influence"])
            parts[name] = {"name": name, "slot": slot, "model": model, "pos": pos, "joints": joints,
                           "uv": node["attrs"]["TEXCOORD_0"].astype(np.float64),
                           "tris": node["indices"].reshape(-1, 3), "influence": extras["influence"]}
        self.cache[rel] = parts
        return parts

# ---------------------------------------------------------------------------------- geometry utils


def bvh(pos, tris):
    return BVHTree.FromPolygons([Vector(v) for v in pos], [tuple(int(i) for i in t) for t in tris], all_triangles=True)


def merged(parts):
    """The union of several parts: positions, triangles and the slot of every triangle."""
    offsets = np.cumsum([0] + [len(p["pos"]) for p in parts])
    return (np.concatenate([p["pos"] for p in parts]),
            np.concatenate([p["tris"] + offsets[i] for i, p in enumerate(parts)]),
            np.concatenate([[p["slot"]] * len(p["tris"]) for p in parts]))


def nearest(tree, points):
    out = np.empty((len(points), 3))
    dist = np.empty(len(points))
    face = np.empty(len(points), dtype=np.int64)
    for i, p in enumerate(points):
        loc, _, index, d = tree.find_nearest(Vector(p))
        out[i], dist[i], face[i] = loc, d, index
    return out, dist, face


def cast_inward(tree, origins, directions, reach=0.7):
    """Outermost surface along each ray from `origins`: hit points and faces (-1 where it misses)."""
    hits = np.zeros((len(origins), 3))
    face = np.full(len(origins), -1, dtype=np.int64)
    for i, (o, d) in enumerate(zip(origins, directions)):
        loc, _, index, _ = tree.ray_cast(Vector(o + d * reach), Vector(-d), reach)
        if loc is not None:
            hits[i], face[i] = loc, index
    return hits, face


def smoothstep(lo, hi, x):
    t = np.clip((np.asarray(x, dtype=np.float64) - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def edges_of(faces):
    e = np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), axis=1)
    return np.unique(e, axis=0)


def neighbours(edges, n):
    lists = [[] for _ in range(n)]
    for a, b in edges:
        lists[a].append(b)
        lists[b].append(a)
    return lists


def neighbour_sum(values, edges, n):
    a, b = np.concatenate([edges[:, 0], edges[:, 1]]), np.concatenate([edges[:, 1], edges[:, 0]])
    return np.stack([np.bincount(a, weights=values[b, k], minlength=n) for k in range(values.shape[1])], 1)


def smooth_field(values, edges, n, iterations, movable=None, lam=0.5):
    degree = np.maximum(np.bincount(edges.ravel(), minlength=n), 1).astype(np.float64)[:, None]
    values = values.astype(np.float64)
    squeeze = values.ndim == 1
    if squeeze:
        values = values[:, None]
    for _ in range(iterations):
        step = lam * (neighbour_sum(values, edges, n) / degree - values)
        if movable is not None:
            step[~movable] = 0
        values = values + step
    return values[:, 0] if squeeze else values


def fill_field(values, valid, edges, n, iterations=60):
    """Spreads the valid values of a vertex field over the vertices that have none."""
    values = np.where(valid, values, 0.0)[:, None]
    weight = valid.astype(np.float64)[:, None]
    for _ in range(iterations):
        if weight.min() > 0:
            break
        near, count = neighbour_sum(values * (weight > 0), edges, n), neighbour_sum((weight > 0) * 1.0, edges, n)
        new = (weight == 0) & (count > 0)
        values[new], weight[new] = (near[new] / count[new]), 1.0
    return values[:, 0]


def taubin(positions, edges, n, iterations, movable):
    for _ in range(iterations):
        positions = smooth_field(positions, edges, n, 1, movable, 0.5)
        positions = smooth_field(positions, edges, n, 1, movable, -0.53)
    return positions


def vertex_normals(positions, faces):
    fn = np.cross(positions[faces[:, 1]] - positions[faces[:, 0]], positions[faces[:, 2]] - positions[faces[:, 0]])
    normals = np.zeros_like(positions)
    for k in range(3):
        for c in range(3):
            normals[:, c] += np.bincount(faces[:, k], weights=fn[:, c], minlength=len(positions))
    return unit(normals)


def barycentric(p, a, b, c):
    """Barycentric coordinates of the points p in the triangles (a, b, c), unclamped."""
    v0, v1, v2 = b - a, c - a, p - a
    d00, d01, d11 = (v0 * v0).sum(-1), (v0 * v1).sum(-1), (v1 * v1).sum(-1)
    d20, d21 = (v2 * v0).sum(-1), (v2 * v1).sum(-1)
    den = d00 * d11 - d01 * d01
    flat = np.abs(den) < 1e-18
    den = np.where(flat, 1.0, den)
    v = np.where(flat, 0.0, (d11 * d20 - d01 * d21) / den)
    w = np.where(flat, 0.0, (d00 * d21 - d01 * d20) / den)
    return np.stack([1 - v - w, v, w], -1)


def clean_labels(labels, edges, n, iterations=6):
    """Majority filter that removes specks."""
    labels = labels.copy()
    lists = neighbours(edges, n)
    for _ in range(iterations):
        new = labels.copy()
        for v in range(n):
            nb = labels[lists[v]]
            if not len(nb):
                continue
            vals, cnt = np.unique(nb, return_counts=True)
            own = cnt[vals == labels[v]]
            own = own[0] if len(own) else 0
            if own * 2 < len(nb) - 1:
                new[v] = vals[cnt.argmax()]
        labels = new
    return labels


def cut(faces, labels, score, n, halves=()):
    """Split faces along iso-lines between vertex labels.

    `halves` lists pairs of labels that are one area split in two: seen from any other label, a
    pair costs what its cheaper half does, so the split does not bend the pair's outline.

    `labels` gives each vertex a label and `score(v, label)` its cost (lower wins). Returns the
    new faces and their labels, plus the new vertices as interpolation rows
    [(vertex, weight), ...] over existing vertices (index n, n+1, ...).
    """
    created = []
    on_edge = {}
    twin = {a: b for pair in halves for a, b in (pair, pair[::-1])}

    def lead(v, a, b):
        """How much label `a` costs more than `b` at a vertex."""
        def cost(own, other):
            pair = twin.get(own)
            return score(v, own) if pair is None or pair == other else min(score(v, own), score(v, pair))
        return cost(a, b) - cost(b, a)

    def crossing(u, v):
        key = (min(u, v), max(u, v))
        if key not in on_edge:
            a, b = labels[u], labels[v]
            gu, gv = lead(u, a, b), lead(v, a, b)
            t = gu / (gu - gv) if abs(gu - gv) > 1e-12 else 0.5
            t = min(max(t, 0.04), 0.96)
            created.append([(u, 1 - t), (v, t)])
            on_edge[key] = n + len(created) - 1
        return on_edge[key]

    out_faces, out_labels = [], []
    for f in faces:
        la, lb, lc = labels[f]
        if la == lb == lc:
            out_faces.append(tuple(f))
            out_labels.append(la)
            continue
        if la != lb and lb != lc and la != lc:
            a, b, c = f
            ab, bc, ca = crossing(a, b), crossing(b, c), crossing(c, a)
            # the point where the three labels tie
            system = np.array([[lead(v, la, lb) for v in f], [lead(v, la, lc) for v in f], [1.0] * 3])
            tie = np.linalg.solve(system, [0, 0, 1]) if abs(np.linalg.det(system)) > 1e-14 else np.full(3, 1 / 3)
            tie = np.clip(tie, 0.04, 1)
            tie /= tie.sum()
            created.append([(a, tie[0]), (b, tie[1]), (c, tie[2])])
            m = n + len(created) - 1
            out_faces += [(a, ab, m), (a, m, ca), (b, bc, m), (b, m, ab), (c, ca, m), (c, m, bc)]
            out_labels += [la, la, lb, lb, lc, lc]
            continue
        f = tuple(f)
        for _ in range(3):
            if labels[f[1]] == labels[f[2]] and labels[f[0]] != labels[f[1]]:
                break
            f = (f[1], f[2], f[0])
        a, b, c = f
        ab, ca = crossing(a, b), crossing(c, a)
        out_faces += [(a, ab, ca), (ab, b, c), (ab, c, ca)]
        out_labels += [labels[a], labels[b], labels[b]]
    return np.array(out_faces, dtype=np.int64).reshape(-1, 3), np.array(out_labels), created


def extend(values, created):
    """Append interpolated rows for vertices made by cut()."""
    if not created:
        return values
    rows = [sum(values[v] * w for v, w in row) for row in created]
    return np.concatenate([values, np.array(rows, dtype=values.dtype)])


def top4(dense):
    joints = np.argsort(-dense, axis=1)[:, :4]
    weights = np.take_along_axis(dense, joints, axis=1)
    weights = weights / np.maximum(weights.sum(1, keepdims=True), 1e-12)
    joints[weights == 0] = 0
    return joints, weights


def section_centre(pos, tris, axis, at):
    """Middle of the bounding box of a mesh's cross-section at coordinate `at` of `axis`."""
    e = edges_of(tris)
    a, b = pos[e[:, 0]], pos[e[:, 1]]
    cross = (a[:, axis] - at) * (b[:, axis] - at) < 0
    if not cross.any():
        return None
    a, b = a[cross], b[cross]
    q = a + (b - a) * ((at - a[:, axis]) / (b[:, axis] - a[:, axis]))[:, None]
    return (q.min(0) + q.max(0)) / 2

# ---------------------------------------------------------------------------------- limb frames


class Limb:
    """A torso, leg or arm seen from its axis, in HD space and in the classic parts' space.

    `to_classic` slides an HD point along the axis by `marks` (HD coordinate -> classic
    coordinate of the same body landmark) and moves the HD cross-section's centre onto the
    classic one. A ray from the classic axis through the result finds the classic surface, and
    its texture, that belongs to the point. Unlike the nearest point, that mapping neither
    bunches up at the low-poly parts' edges nor falls into the ends of overlapping tubes.
    """

    def __init__(self, name, axis, slots, marks, span, hd_mesh, classic_mesh, sign=1.0, centred=False):
        self.name, self.axis, self.slots, self.sign = name, axis, slots, sign
        self.others = [k for k in range(3) if k != axis]
        self.hd_marks, self.classic_marks = np.array(marks, dtype=np.float64).T
        self.lo, self.hi = span
        self.at = np.linspace(self.lo, self.hi, 24)
        hd = self.table(hd_mesh, self.at)
        classic = self.table(classic_mesh, np.interp(self.at, self.hd_marks, self.classic_marks))
        if centred:
            hd[:, self.others[0]] = classic[:, self.others[0]] = 0.0
        self.hd_centre, self.classic_centre = hd, classic

    def table(self, mesh, at):
        rows = np.full((len(at), 3), np.nan)
        for i, t in enumerate(at):
            c = section_centre(mesh[0], mesh[1], self.axis, t * self.sign)
            if c is not None:
                rows[i] = c
        for k in self.others:
            ok = ~np.isnan(rows[:, k])
            rows[:, k] = np.interp(at, at[ok], rows[ok, k])
            for _ in range(6):  # a steady axis, not one that follows every bump
                rows[1:-1, k] = (rows[:-2, k] + 2 * rows[1:-1, k] + rows[2:, k]) / 4
        return rows

    def centre(self, table, t):
        t = np.clip(t, self.lo, self.hi)
        out = np.empty((len(t), 3))
        for k in self.others:
            out[:, k] = np.interp(t, self.at, table[:, k])
        out[:, self.axis] = t * self.sign
        return out

    def coordinate(self, points):
        return points[:, self.axis] * self.sign

    def hd_origin(self, points):
        return self.centre(self.hd_centre, self.coordinate(points))

    def slide(self, t):
        marks, classic = self.hd_marks, self.classic_marks
        return np.where(t < marks[0], classic[0] + t - marks[0],
                        np.where(t > marks[-1], classic[-1] + t - marks[-1], np.interp(t, marks, classic)))

    def slide_back(self, t):
        marks, classic = self.hd_marks, self.classic_marks
        return np.where(t < classic[0], marks[0] + t - classic[0],
                        np.where(t > classic[-1], marks[-1] + t - classic[-1], np.interp(t, classic, marks)))

    def to_classic(self, points):
        t = self.coordinate(points)
        out = points + self.centre(self.classic_centre, t) - self.centre(self.hd_centre, t)
        out[:, self.axis] = self.slide(t) * self.sign
        return out

    def classic_origin(self, classic_points):
        t = self.slide_back(self.coordinate(classic_points))
        out = self.centre(self.classic_centre, t)
        out[:, self.axis] = self.slide(np.clip(t, self.lo, self.hi)) * self.sign
        return out

    def texture_origin(self, classic_points):
        """Where the ray that finds a point's texel starts."""
        return self.classic_origin(classic_points)

    def radii(self, tree, classic_points):
        """Distance of a classic surface from the axis along each point's ray (nan: no surface)."""
        origin = self.classic_origin(classic_points)
        hits, face = cast_inward(tree, origin, unit(classic_points - origin))
        return np.where(face >= 0, np.linalg.norm(hits - origin, axis=1), np.nan), face


class Torso(Limb):
    """The classic crotch hangs about 11 cm below the Quaternius one; only the middle is moved."""
    DROP = 0.11

    def to_classic(self, points):
        out = super().to_classic(points)
        out[:, 1] -= self.DROP * (1 - smoothstep(0.02, 0.13, np.abs(points[:, 0]))) * (1 - smoothstep(0.84, 1.0, points[:, 1]))
        return out

    def texture_origin(self, classic_points):
        """Between the legs the texture is looked up straight from the front and the back: rays
        from the axis would hit the sides of the narrow classic crotch."""
        out = self.classic_origin(classic_points)
        out[:, 0] += (classic_points[:, 0] - out[:, 0]) * (1 - smoothstep(0.86, 0.98, classic_points[:, 1]))
        return out


class HeadSpace:
    """The classic head on the Quaternius neck: 10% shorter and 8% shallower, chin on chin."""
    SCALE = np.array([1.0, 0.90, 0.92])
    CHIN_HD, CHIN_CLASSIC = 1.515, 1.487
    SHIFT_Z = -0.020
    # Quaternius height -> classic height of the same feature (neck base, chin, eyes, crown).
    MARKS = np.array([[1.40, 1.370], [1.515, 1.487], [1.625, 1.638], [1.737, 1.755]])

    def __init__(self, layout):
        self.origin = np.array(layout["headCenter"])

    def to_hd(self, points):
        out = points * self.SCALE
        out[:, 1] = self.CHIN_HD + (points[:, 1] - self.CHIN_CLASSIC) * self.SCALE[1]
        out[:, 2] += self.SHIFT_Z
        return out

    def to_classic(self, points):
        out = points.copy()
        out[:, 1] = np.interp(points[:, 1], self.MARKS[:, 0], self.MARKS[:, 1])
        out[:, 2] = (points[:, 2] - self.SHIFT_Z) / self.SCALE[2]
        return out

    @staticmethod
    def on_female(classic_points):
        """The place on the smaller classic female face (chin, nose, brow, hair line) for one on the male."""
        out = classic_points.copy()
        y, z = classic_points[:, 1], classic_points[:, 2]
        out[:, 1] = np.interp(y, [1.42, 1.487, 1.577, 1.626, 1.735, 1.90], [1.42, 1.477, 1.557, 1.596, 1.686, 1.85])
        out[:, 2] = z - 0.04 * smoothstep(0.0, 0.08, z) * smoothstep(1.44, 1.49, y)
        return out

    def classic_origin(self, classic_points):
        return np.repeat(self.origin[None], len(classic_points), 0)


class FootSpace:
    """The Quaternius foot laid over the classic one, seen from a line between heel and ball."""

    def __init__(self, hd_points, part, sign):
        self.sign = sign
        self.hd = hd_points.min(0), hd_points.max(0)
        self.classic = part["pos"].min(0), part["pos"].max(0)

    def to_classic(self, points):
        lo, hi = self.hd
        return self.classic[0] + (points - lo) / (hi - lo) * (self.classic[1] - self.classic[0])

    def classic_origin(self, classic_points):
        lo, hi = self.classic
        size = hi - lo
        out = np.empty_like(classic_points)
        out[:, 0] = (lo[0] + hi[0]) / 2
        out[:, 1] = lo[1] + 0.36 * size[1]
        out[:, 2] = np.clip(classic_points[:, 2], lo[2] + 0.22 * size[2], lo[2] + 0.80 * size[2])
        return out

# ---------------------------------------------------------------------------------- base body


def bone_group(name):
    if name == "Head":
        return "head"
    if name == "neck_01":
        return "neck"
    side = name[-2:]
    if name.startswith(("thigh", "calf", "foot", "ball")):
        return "leg" + side
    if name.startswith(("upperarm", "lowerarm")):
        return "arm" + side
    if name.startswith(("hand", "thumb") + FINGER_PREFIX):
        return "hand" + side
    return "torso"


class Body:
    """The Quaternius male on its own joints, welded and cut into slot regions."""

    # HD coordinate -> classic coordinate of the same landmark (see Limb).
    TORSO_MARKS = ((0.80, 0.79), (0.932, 0.935), (1.062, 1.080), (1.15, 1.17), (1.295, 1.296), (1.40, 1.43), (1.47, 1.50), (1.50, 1.54))
    LEG_MARKS = ((0.0, 0.0), (0.10, 0.12), (0.30, 0.31), (0.50, 0.52), (0.75, 0.765), (0.95, 0.95))
    ARM_MARKS = ((0.203, 0.218), (0.444, 0.487), (0.678, 0.705), (0.79, 0.814))
    # Region borders with a fixed place on the HD body.
    ANKLE_Y = 0.105
    WRIST_X = 0.668
    WAIST_Y = 1.062
    CROTCH_Y = 0.862
    NECK_CENTRE_Z = -0.045
    # The Quaternius fingers are long for the chunky classic builds: shortened with their joints.
    FINGER_LENGTH, FINGER_GIRTH, THUMB_LENGTH = 0.74, 1.08, 0.84

    def __init__(self, rig, creator):
        self.rig, self.creator = rig, creator
        doc, binary, nodes = glb_meshes(QUATERNIUS_MALE)
        body = next(v for k, v in nodes.items() if k.endswith("_body"))
        P = body["attrs"]["POSITION"].astype(np.float64)
        F = body["indices"].reshape(-1, 3)
        J = body["attrs"]["JOINTS_0"].astype(np.int64)
        W = body["attrs"]["WEIGHTS_0"].astype(np.float64)
        _, first, inverse = np.unique(np.round(P, 6), axis=0, return_index=True, return_inverse=True)
        inverse = inverse.reshape(-1)
        V = P[first]
        dense = np.zeros((len(V), len(rig.bones)))
        np.add.at(dense, (np.repeat(np.arange(len(V)), 4), J[first].reshape(-1)), W[first].reshape(-1))
        dense /= dense.sum(1, keepdims=True)
        skin = doc["skins"][body["skin"]]
        ibm = read_accessor(doc, binary, skin["inverseBindMatrices"]).reshape(-1, 4, 4)
        joint_names = [doc["nodes"][j]["name"] for j in skin["joints"]]
        assert joint_names == rig.bones, "superhero-male.glb must be on VPG Rig 2.0 in template joint order"
        heads = np.array([np.linalg.inv(m.T)[:3, 3] for m in ibm])

        self.faces = inverse[F]
        self.weights = dense
        self.positions, self.heads = self.shorten_fingers(V, dense, heads)
        self.head_space = HeadSpace(rig.layout)
        self.make_limbs()
        self.make_regions()

    def shorten_fingers(self, V, dense, heads):
        rig = self.rig
        new = heads.copy()
        out = V.copy()
        for side in "lr":
            for finger in FINGER_PREFIX + ("thumb",):
                length = self.THUMB_LENGTH if finger == "thumb" else self.FINGER_LENGTH
                chain = [rig.index[f"{finger}_0{k}_{side}"] for k in (1, 2, 3)] + [rig.index[f"{finger}_04_leaf_{side}"]]
                for a, b in zip(chain, chain[1:]):
                    axis = unit(heads[b] - heads[a])
                    scale = np.eye(3) * self.FINGER_GIRTH + (length - self.FINGER_GIRTH) * np.outer(axis, axis)
                    moved = new[a] + (V - heads[a]) @ scale.T
                    out += dense[:, a:a + 1] * (moved - V)
                    new[b] = new[a] + (heads[b] - heads[a]) * length
        return out, new

    def make_limbs(self):
        V, F, creator = self.positions, self.faces, self.creator
        groups = np.array([bone_group(b) for b in self.rig.bones])
        names = ("torso", "leg_l", "leg_r", "arm_l", "arm_r", "hand_l", "hand_r", "neck", "head")
        self.group_names = names
        self.group_weights = np.stack([self.weights[:, groups == g].sum(1) for g in names], 1)
        main = self.group_weights.argmax(1)
        base = {p["slot"]: p for p in creator.parts("bodies/set-00.glb").values()}

        def limb(cls, name, axis, slots, marks, span, **kw):
            faces = F[(main[F] == names.index(name)).all(1)]
            pos, tris, _ = merged([base[s] for s in slots])
            return cls(name, axis, slots, marks, span, (V, faces), (pos, tris), **kw)

        self.limbs = [
            limb(Torso, "torso", 1, (1, 22, 2, 23, 3, 24), self.TORSO_MARKS, (0.86, 1.34), centred=True),
            limb(Limb, "leg_l", 1, (7, 6), self.LEG_MARKS, (0.12, 0.76)),
            limb(Limb, "leg_r", 1, (14, 13), self.LEG_MARKS, (0.12, 0.76)),
            limb(Limb, "arm_l", 0, (12, 11), self.ARM_MARKS, (0.23, 0.66)),
            limb(Limb, "arm_r", 0, (19, 16), self.ARM_MARKS, (0.23, 0.66), sign=-1.0),
        ]
        self.limb_of = {s: limb for limb in self.limbs for s in limb.slots}

    # -- regions
    def trap_height(self, P):
        """Height above the collar: the border between the neck and the torso."""
        return P[:, 1] - (1.505 - 0.35 * (P[:, 2] + 0.11))

    def make_regions(self):
        creator, V, F = self.creator, self.positions, self.faces
        n = len(V)
        edges = edges_of(F)
        base = {p["slot"]: p for rel in ("bodies/set-00.glb", "heads/male-s0-h00.glb", "heads/neck.glb") for p in creator.parts(rel).values()}
        slots = np.array(sorted(base))
        col = {s: k for k, s in enumerate(slots)}
        FAR = 10.0

        # torso and limbs: the classic part that is visible at the matching place
        gw = self.group_weights
        limb_w = np.stack([gw[:, self.group_names.index(limb.name)] for limb in self.limbs], 1)
        for k, side in enumerate("lr"):
            limb_w[:, 3 + k] += gw[:, self.group_names.index("hand_" + side)]
        limb_w[:, 0] += gw[:, self.group_names.index("neck")] + gw[:, self.group_names.index("head")]
        limb_w /= limb_w.sum(1, keepdims=True)
        matched = sum(limb_w[:, k:k + 1] * limb.to_classic(V) for k, limb in enumerate(self.limbs))
        body_slots = [s for limb in self.limbs for s in limb.slots]
        union = bvh(*merged([base[s] for s in body_slots])[:2])
        scores = np.full((n, len(slots)), FAR)
        for limb in self.limbs:
            for s in limb.slots:
                samples = visible_samples(base[s], limb, union)
                tree = KDTree(len(samples))
                for i, p in enumerate(samples):
                    tree.insert(Vector(p), i)
                tree.balance()
                scores[:, col[s]] = [tree.find(Vector(p))[2] for p in matched]
        body_cols = [col[s] for s in body_slots]
        scores[:, body_cols] = smooth_field(scores[:, body_cols], edges, n, 10)
        # The waistband is level. Between the legs the pelvis ends at the crotch, along a line that
        # rises to the front and falls to the back, instead of running down the inner thighs.
        P, B, A, C, L, R = (col[s] for s in (1, 22, 2, 23, 7, 14))
        x, y, z = V.T
        pelvis = scores[:, [P, B]].min(1)
        thigh = scores[:, [L, R]].min(1)
        line = self.CROTCH_Y + 0.4 * np.clip(np.abs(x) - 0.015, 0, 0.08) * (2 * smoothstep(-0.06, 0.03, z) - 1)
        inner = (1 - smoothstep(0.05, 0.10, np.abs(x))) * (1 - smoothstep(0.92, 0.96, y))
        lead = (1 - inner) * (thigh - pelvis) + inner * 0.5 * (y - line)
        low = y < 0.96
        best = np.minimum(pelvis, thigh)
        pelvis = np.where(low, best + np.maximum(-lead, 0), pelvis)
        for k, across in ((L, -x), (R, x)):
            scores[low, k] = (best + np.maximum(lead, 0) + np.maximum(across, 0))[low]
        trunk = np.minimum(pelvis, scores[:, [A, C]].min(1))
        over = (y - self.WAIST_Y) * 0.5
        front = (scores[:, A] - scores[:, C]) * 0.5
        near_waist = np.abs(y - self.WAIST_Y) < 0.10
        pelvis = np.where(near_waist, trunk + np.maximum(over, 0), pelvis)
        for k, across in ((P, x), (B, -x)):
            scores[:, k] = pelvis + np.maximum(across, 0) * 0.5
        scores[near_waist, A] = (trunk + np.maximum(-over, 0) + np.maximum(front, 0))[near_waist]
        scores[near_waist, C] = (trunk + np.maximum(-over, 0) + np.maximum(-front, 0))[near_waist]
        g = scores[:, body_cols].min(1)

        # feet and hands: plain cross-sections of the ankle and the wrist
        left = V[:, 0] > 0
        for foot, side in ((8, left), (15, ~left)):
            scores[side, col[foot]] = (g + (V[:, 1] - self.ANKLE_Y) * 0.5)[side]
        finger = smooth_field(self.weights[:, self.rig.finger].sum(1), edges, n, 2)
        for (hand, fingers), side in ((HAND_SLOTS["l"], left), (HAND_SLOTS["r"], ~left)):
            wrist = g + (self.WRIST_X - np.abs(V[:, 0])) * 0.5
            scores[side, col[hand]] = (wrist + np.maximum(finger - 0.5, 0) * 0.05)[side]
            scores[side, col[fingers]] = (wrist - np.minimum(finger - 0.5, 0) * 0.05)[side]

        # neck and head: everything above the collar. The classic head part includes the neck's
        # sides and back; only the throat, below the jaw, belongs to the neck part.
        up = g - self.trap_height(V) * 0.5
        P = self.head_space.to_classic(V)
        centre = self.head_space.origin
        _, hit_slot = radial_hull(P, centre, [base[HEAD], base[FACE]])
        on_hull = radial_hull(P, centre, [base[HEAD], base[FACE]])[0]
        d_head = nearest(bvh(base[HEAD]["pos"], base[HEAD]["tris"]), on_hull)[1]
        d_face = nearest(bvh(base[FACE]["pos"], base[FACE]["tris"]), on_hull)[1]
        face = -smooth_field(np.where(hit_slot == FACE, -0.01, 0.01) + (d_face - d_head), edges, n, 4)
        jaw = 1.522 + (0.07 - V[:, 2]) * 0.45 - V[:, 1]
        front = (V[:, 2] - self.NECK_CENTRE_Z) - 0.27 * np.abs(V[:, 0])
        round_off = 0.02
        corner = np.maximum(round_off - np.abs(jaw - front), 0)
        throat = smooth_field(np.minimum(jaw, front) - corner ** 2 / (4 * round_off), edges, n, 2)
        near_head = V[:, 1] > 1.40
        on_skull = up + 0.5 * np.maximum(throat, 0)
        scores[near_head, col[HEAD]] = (on_skull + 0.5 * np.maximum(face, 0))[near_head]
        scores[near_head, col[FACE]] = (on_skull + 0.5 * np.maximum(-face, 0))[near_head]
        scores[near_head, col[NECK]] = (up + 0.5 * np.maximum(-throat, 0))[near_head]

        # The two halves of the pelvis and of the abdomen count as one area here.
        labels = slots[scores.argmin(1)]
        labels = clean_labels(np.where(labels == 22, 1, np.where(labels == 23, 2, labels)), edges, n)
        labels = np.where((labels == 1) & (scores[:, col[22]] < scores[:, col[1]]), 22, labels)
        labels = np.where((labels == 2) & (scores[:, col[23]] < scores[:, col[2]]), 23, labels)
        self.faces, self.labels, created = cut(F, labels, lambda v, s: scores[v, col[s]], n, ((1, 22), (2, 23)))
        self.positions = extend(V, created)
        self.weights = extend(self.weights, created)
        self.limb_weights = extend(limb_w, created)
        self.off_throat = extend(-throat, created)  # how far a point is outside the throat
        self.n = len(self.positions)
        self.edges = edges_of(self.faces)
        self.member = {s: np.zeros(self.n, bool) for s in slots}
        for s in slots:
            self.member[s][np.unique(self.faces[self.labels == s])] = True
        self.face_border = np.nonzero(self.member[HEAD] & self.member[FACE])[0]
        self.reference = {}
        P0 = self.positions
        # How far a build may move the skin: nothing at the shared collar, wrists and ankles.
        self.freedom = (smoothstep(self.ANKLE_Y, self.ANKLE_Y + 0.10, P0[:, 1]) *
                        (1 - smoothstep(self.WRIST_X - 0.10, self.WRIST_X, np.abs(P0[:, 0]))) *
                        smoothstep(0.0, 0.09, -self.trap_height(P0)))

    def limb_rays(self, limb):
        """Per limb: the vertices it moves, their classic points and their HD directions."""
        if limb.name not in self.reference:
            k = self.limbs.index(limb)
            sel = np.nonzero(self.limb_weights[:, k] > 0.01)[0]
            P = self.positions[sel]
            origin = limb.hd_origin(P)
            out = P - origin
            self.reference[limb.name] = {"sel": sel, "classic": limb.to_classic(P), "direction": unit(out),
                                         "radius": np.linalg.norm(out, axis=1), "weight": self.limb_weights[sel, k]}
        return self.reference[limb.name]

    def limb_radii(self, limb, parts):
        """Classic radius of `parts` (slot -> part) around the limb at each of its vertices."""
        rays = self.limb_rays(limb)
        tree = bvh(*merged([parts[s] for s in limb.slots if s in parts])[:2])
        radius, _ = limb.radii(tree, rays["classic"])
        return radius

    def fill(self, sel, values):
        """Fills nan entries of a field over the vertices `sel` from their neighbours."""
        full = np.zeros(self.n)
        valid = np.zeros(self.n, bool)
        ok = ~np.isnan(values)
        full[sel[ok]], valid[sel[ok]] = values[ok], True
        return fill_field(full, valid, self.edges, self.n)[sel]


def visible_samples(part, limb, union, grid=7):
    """Points on a classic part that no other classic part covers from outside."""
    a, b, c = (part["pos"][part["tris"][:, k]] for k in range(3))
    points = [a + (b - a) * (i + 0.33) / grid + (c - a) * (j + 0.33) / grid for i in range(grid) for j in range(grid - i)]
    points = np.concatenate(points)
    direction = unit(points - limb.classic_origin(points))
    seen = [union.ray_cast(Vector(p + d * 0.0015), Vector(d), 0.05)[0] is None for p, d in zip(points, direction)]
    return points[seen] if any(seen) else points


def radial_hull(points, centre, parts):
    """Outermost hit of the ray from `centre` through each point on the union of `parts`."""
    pos, tris, owner = merged(parts)
    tree = bvh(pos, tris)
    direction = unit(points - centre)
    hits, face = cast_inward(tree, np.repeat(centre[None], len(points), 0), direction, 1.0)
    missed = np.nonzero(face < 0)[0]
    if len(missed):
        hits[missed], _, face[missed] = nearest(tree, points[missed])
    return hits, owner[face]

# ---------------------------------------------------------------------------------- fitting

FEMALE_SMOOTHING, BUILD_SMOOTHING, ATTIRE_SMOOTHING = 24, 16, 5


def fit_build(body, parts, base, female):
    """The Quaternius body with a build's girth.

    A male build scales every cross-section by how much the classic build differs from the
    classic default build, smoothed over the skin, so all the Quaternius anatomy survives and
    build 0 is the Quaternius body itself. A female build differs too much for that: there the
    skin moves by the smoothed distance to the classic shape.
    """
    move = np.zeros((body.n, 3))
    for limb in body.limbs:
        rays = body.limb_rays(limb)
        classic = body.limb_radii(limb, parts)
        if female:
            origin = limb.classic_origin(rays["classic"])
            by = classic - np.linalg.norm(rays["classic"] - origin, axis=1)
        else:
            ratio = np.clip(classic / body.limb_radii(limb, base), 0.65, 1.8)
            by = (ratio - 1) * rays["radius"]
            # The classic default is itself thicker than the Quaternius body, so scaling alone
            # leaves the big men short of their classic girth.
            by += smoothstep(1.05, 1.35, ratio) * np.maximum(classic - rays["radius"] - by, 0)
        by = body.fill(rays["sel"], by)
        move[rays["sel"]] += rays["direction"] * (by * rays["weight"])[:, None]
    move = smooth_field(move, body.edges, body.n, FEMALE_SMOOTHING if female else BUILD_SMOOTHING)
    V = body.positions + move * body.freedom[:, None]
    # The legs keep to their own side.
    for sign in (1, -1):
        own = body.positions[:, 0] * sign > 0.002
        V[own, 0] = sign * np.maximum(V[own, 0] * sign, 0.002)
    return V


def fit_attire(body, start, parts, build_parts):
    """Lets costume pieces stand off the body as far as the classic pieces stand off its build.

    Differences of a few millimetres are ignored, so tights stay on the skin and meet the parts
    next to them; loose clothes keep their hems, which hang free over boots and hands. Tops and
    trousers come from different files; the runtime closes the waist between them.
    """
    member = np.zeros(body.n, bool)
    for s in parts:
        member |= body.member[s]
    inside = body.edges[member[body.edges].all(1)]
    away = np.zeros((body.n, 3))
    for limb in body.limbs:
        if not any(s in parts for s in limb.slots):
            continue
        rays = body.limb_rays(limb)
        dressed = {s: parts.get(s) or build_parts.get(s) for s in limb.slots}
        off = body.limb_radii(limb, {s: p for s, p in dressed.items() if p}) - body.limb_radii(limb, build_parts)
        off = np.clip(body.fill(rays["sel"], off), -0.012, 0.35)
        full = np.zeros(body.n)
        full[rays["sel"]] = off * smoothstep(0.004, 0.014, np.abs(off))
        full = smooth_field(full, inside, body.n, ATTIRE_SMOOTHING)
        away[rays["sel"]] += rays["direction"] * (full[rays["sel"]] * rays["weight"])[:, None]
    away *= (member * smoothstep(0.0, 0.05, -body.trap_height(body.positions)))[:, None]
    V = start + away
    # Loose cloth does not show the muscles under it. It is smoothed along the way it stands
    # off only, because a point that slid along the surface would take its texture with it.
    stand = np.linalg.norm(away, axis=1)
    direction = away / np.maximum(stand, 1e-9)[:, None]
    relief = ((taubin(V, inside, body.n, 14, member) - V) * direction).sum(1)
    return V + direction * (relief * smoothstep(0.004, 0.016, stand))[:, None]


def split_layers(part, bare):
    """Separates a skirt from the leg it hangs over: (leg, skirt), or (part, None).

    Such classic parts are the bare part of the same build with the skirt's triangles added.
    """
    def keys(p):
        return [tuple(sorted(map(tuple, np.round(p["pos"][t], 3).tolist()))) for t in p["tris"]]
    own = set(keys(bare))
    same = np.array([k in own for k in keys(part)])
    if same.sum() < 0.9 * len(own) or (~same).sum() < 10:
        return part, None
    return {**part, "tris": part["tris"][same]}, {**part, "tris": part["tris"][~same]}


def fit_head(body, head, face, default, border=None, female=False):
    """Head and face on the outer hull of the classic head, flowing into the Quaternius neck.

    The skull is the classic one (painted eyes, hair lines and masks only fit there), smoothed.
    Below the jaw and the hairline it blends into the Quaternius neck, which is thickened only
    where this head is bulkier than the default one, i.e. by long hair. `border` fixes the
    vertices between head and face, so any head meets any face of the same sex. Also returns
    the points of the classic surface the result shows, for its texture.
    """
    space, P0 = body.head_space, body.positions
    movable = body.member[HEAD] | body.member[FACE]
    sel = np.nonzero(movable)[0]
    start = space.to_classic(P0)
    if female:
        start = space.on_female(start)
    V = start.copy()
    pinned = np.zeros(body.n, bool)
    if border is not None:
        pinned[body.face_border] = True
    for iterations in (6, 5):
        V[sel] = radial_hull(V[sel], space.origin, [head, face])[0]
        if border is not None:
            V[body.face_border] = border
        V = taubin(V, body.edges, body.n, iterations, movable & ~pinned)
    skull = space.to_hd(V)
    # hair thicker than the default head's, over the neck
    origin = np.repeat(space.origin[None], len(sel), 0)
    direction = unit(start[sel] - space.origin)
    grow = np.full((2, len(sel)), np.nan)
    for k, parts in enumerate(((head, face), default)):
        hits, tri = cast_inward(bvh(*merged(parts)[:2]), origin, direction, 1.0)
        grow[k, tri >= 0] = np.linalg.norm(hits - origin, axis=1)[tri >= 0]
    extra = np.zeros(body.n)
    extra[sel] = np.clip(body.fill(sel, grow[0] - grow[1]), 0, 0.12)
    extra *= smoothstep(0.003, 0.012, extra)
    inside = body.edges[movable[body.edges].all(1)]
    extra = smooth_field(extra, inside, body.n, 6)
    flat = np.zeros((body.n, 3))
    flat[sel] = direction
    flat[:, 1] *= 0.25
    neck = P0 + unit(flat) * extra[:, None]
    # The skull starts at the throat's edge, so the head does not flare out over the neck.
    blend = smoothstep(1.535, 1.600, P0[:, 1]) * smoothstep(0.0, 0.055, body.off_throat)
    blend[body.member[FACE]] = 1.0
    blend = smooth_field(blend, inside, body.n, 30, movable & ~body.member[FACE])[:, None]
    out, classic = P0.copy(), start.copy()
    out[sel] = (neck * (1 - blend) + skull * blend)[sel]
    classic[sel] = (start * (1 - blend) + V * blend)[sel]
    return out, classic, V[body.face_border]

# ---------------------------------------------------------------------------------- UV transfer


def uv_seams(part):
    """Edges where the part's surface goes on but its texture coordinates jump."""
    pos = np.round(part["pos"], 5)
    found = {}
    for t in part["tris"]:
        for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            key = tuple(sorted((tuple(pos[a]), tuple(pos[b]))))
            found.setdefault(key, set()).add(tuple(sorted((int(a), int(b)))))
    return [(np.array(a), np.array(b)) for (a, b), edges in found.items() if len(edges) > 1 and a != b]


def cut_along(F, H, seams, outward):
    """Splits triangles along seam segments that lie on the surface the points `H` are on.

    Returns the new triangles, the new vertices as (u, v, t) rows and all points on the surface.
    Cracks cannot open: an edge is split once, for both of its triangles.
    """
    created = []
    for a, b in seams:
        ab = b - a
        length2 = ab @ ab
        normal = np.cross(ab, outward((a + b)[None] / 2)[0])
        size = np.linalg.norm(normal)
        if length2 < 1e-10 or size < 1e-9:
            continue
        side = (H - a) @ (normal / size)
        side[np.abs(side) < 2e-4] = 0
        E = edges_of(F)
        E = E[side[E[:, 0]] * side[E[:, 1]] < 0]
        if not len(E):
            continue
        u, v = E[:, 0], E[:, 1]
        t = side[u] / (side[u] - side[v])
        q = H[u] + (H[v] - H[u]) * t[:, None]
        along = (q - a) @ ab / length2
        gap = np.linalg.norm(H[v] - H[u], axis=1)
        close = np.linalg.norm(q - (a + along[:, None] * ab), axis=1) < 0.004 + 0.3 * gap
        ok = (along > -0.03) & (along < 1.03) & close & (gap < 0.12)
        if not ok.any():
            continue
        first = len(H)
        split = {}
        for i in np.nonzero(ok)[0]:
            split[(int(u[i]), int(v[i]))] = first + len(split)
            created.append((int(u[i]), int(v[i]), float(np.clip(t[i], 0.02, 0.98))))
        H = np.concatenate([H, a + np.clip(along[ok], 0, 1)[:, None] * ab])
        touched = np.zeros(len(F), bool)
        marks = np.zeros((len(F), 3), dtype=np.int64) - 1
        for k in range(3):
            pair = np.sort(F[:, [k, (k + 1) % 3]], axis=1)
            for i in np.nonzero(np.isin(pair[:, 0], u[ok]) & np.isin(pair[:, 1], v[ok]))[0]:
                m = split.get((int(pair[i, 0]), int(pair[i, 1])))
                if m is not None:
                    marks[i, k], touched[i] = m, True
        new = [F[~touched]]
        for f, m in zip(F[touched], marks[touched]):
            count = int((m >= 0).sum())
            if count == 1:
                k = int(np.nonzero(m >= 0)[0][0])
                x, y, z = f[k], f[(k + 1) % 3], f[(k + 2) % 3]
                new.append([(x, m[k], z), (m[k], y, z)])
            elif count == 2:
                k = int(np.nonzero(m < 0)[0][0])  # the edge x-y is whole, z is cut off
                x, y, z = f[k], f[(k + 1) % 3], f[(k + 2) % 3]
                yz, zx = m[(k + 1) % 3], m[(k + 2) % 3]
                new.append([(x, y, yz), (x, yz, zx), (zx, yz, z)])
            else:
                x, y, z = f
                xy, yz, zx = m
                new.append([(x, xy, zx), (xy, y, yz), (zx, yz, z), (xy, yz, zx)])
        F = np.concatenate([np.asarray(x, dtype=np.int64).reshape(-1, 3) for x in new])
    return F, created, H


def within_part(points, halves, limb, covers=(), sectors=48, margin=0.002):
    """Squeezes the ends of a region onto the classic part along the limb.

    Where a region reaches past the end of its part (an inner thigh above the classic crotch, a
    belly below the classic hem) no texel belongs to it, and the last row would be smeared.
    `halves` is the part, with its other half if it has one, so the seam between them is no end.
    `covers` are parts that lie over this one's end: what they hide in the original stays unused.
    """
    axis, (p, q), sign = limb.axis, limb.others, limb.sign
    pos, tris, _ = merged(halves)
    tree = bvh(pos, tris)
    along = pos[:, axis] * sign
    steps = np.linspace(along.min(), along.max(), 49)
    angles = (np.arange(sectors) + 0.5) / sectors * 2 * np.pi - np.pi
    grid_t, grid_a = (g.reshape(-1) for g in np.meshgrid(steps, angles))
    probe = np.zeros((len(grid_t), 3))
    probe[:, axis] = grid_t * sign
    origin = limb.classic_origin(probe)
    origin[:, axis] = probe[:, axis]
    ray = np.zeros_like(probe)
    ray[:, p], ray[:, q] = np.sin(grid_a), np.cos(grid_a)
    surface, face = cast_inward(tree, origin, ray)
    shown = face >= 0
    if covers:
        over, over_face = cast_inward(bvh(*merged(covers)[:2]), origin, ray)
        lift = np.linalg.norm(over - origin, axis=1) - np.linalg.norm(surface - origin, axis=1)
        shown &= ~((over_face >= 0) & (lift > 0) & (lift < 0.035))
    hit = shown.reshape(sectors, -1)
    seen = hit.any(1)
    if not seen.any():
        return points
    centre = limb.classic_origin(points)
    angle = np.arctan2(points[:, p] - centre[:, p], points[:, q] - centre[:, q])
    t = points[:, axis] * sign
    sector = np.clip(((angle + np.pi) / (2 * np.pi) * sectors).astype(int), 0, sectors - 1)

    def around(values, known):
        """A value per sector, read at each point's angle."""
        at = np.concatenate([angles[known] - 2 * np.pi, angles[known], angles[known] + 2 * np.pi])
        return np.interp(angle, at, np.tile(values[known], 3))

    out = t.copy()
    present = np.isin(np.arange(sectors), sector)
    for end in (1, -1):
        part_end = np.array([(steps[h] * end).max() if h.any() else 0.0 for h in hit]) - margin
        part_end = np.minimum(part_end, np.minimum(np.where(np.roll(seen, 1), np.roll(part_end, 1), np.inf),
                                                   np.where(np.roll(seen, -1), np.roll(part_end, -1), np.inf)))
        region_end = np.array([(t[sector == k] * end).max() if present[k] else 0.0 for k in range(sectors)])
        limit, reach = around(part_end, seen), around(region_end, present)
        excess = np.maximum(reach - limit, 0)
        # A little too long is squeezed gently. Far too long (inner thighs) keeps the hems and
        # pads near the end where they are and draws out only the last centimetre.
        start = limit - 0.012 - 1.5 * excess * np.clip(1 - excess / 0.06, 0, 1)
        s = out * end
        squeezed = start + (s - start) * (limit - start) / np.maximum(reach - start, 1e-6)
        out = np.where((excess > 0) & (s > start), np.minimum(squeezed, limit), s) * end
    moved = points.copy()
    moved[:, axis] = out * sign
    # stay in the same direction from the axis, whose centre changes along the limb
    centre_moved = limb.classic_origin(moved)
    for k in (p, q):
        moved[:, k] += centre_moved[:, k] - centre[:, k]
    return moved


def textured_region(positions, normals, weights, matched, faces, part, space, rays=True, halves=(), covers=()):
    """Gives a region the texture coordinates of the classic part at the matching places.

    `matched` holds the vertices' places in the classic parts' space. They come from the
    undressed default build, so a texel stays put on the body whatever the build. The region is
    cut along the part's texture seams, so no triangle spans one.
    """
    used, F = np.unique(faces, return_inverse=True)
    F = F.reshape(-1, 3)
    P, N, W = positions[used], normals[used], weights[used]
    C = within_part(matched[used], halves or [part], space, covers) if isinstance(space, Limb) else matched[used]
    tris, pos, uv = part["tris"], part["pos"], part["uv"]
    tree = bvh(pos, tris)
    origin_of = space.texture_origin if isinstance(space, Limb) else space.classic_origin

    def on_part(points):
        hits, face = np.zeros((len(points), 3)), np.full(len(points), -1, dtype=np.int64)
        if rays:
            origin = origin_of(points)
            hits, face = cast_inward(tree, origin, unit(points - origin))
        missed = np.nonzero(face < 0)[0]
        if len(missed):
            hits[missed], _, face[missed] = nearest(tree, points[missed])
        return hits, face

    H, hit = on_part(C)
    F, created, H = cut_along(F, H, uv_seams(part), lambda p: unit(p - origin_of(p)))
    if created:
        for u, v, t in created:
            P = np.concatenate([P, (P[u] * (1 - t) + P[v] * t)[None]])
            N = np.concatenate([N, (N[u] * (1 - t) + N[v] * t)[None]])
            W = np.concatenate([W, (W[u] * (1 - t) + W[v] * t)[None]])
            C = np.concatenate([C, (C[u] * (1 - t) + C[v] * t)[None]])
        first = len(hit)
        hit = np.concatenate([hit, nearest(tree, H[first:])[2]])
    # A corner takes its own classic triangle when that joins the one under the middle of the
    # face; across a seam it extends the middle's triangle instead.
    _, middle = on_part((H if not rays else C)[F].mean(1))
    share = np.zeros((len(tris), len(tris)), bool)
    for i, t in enumerate(tris):
        share[i] = np.isin(tris, t).any(1)
    corner = hit[F]
    joined = share[middle[:, None], corner]
    tri = np.where(joined, corner, middle[:, None]).reshape(-1)
    points = H[F.reshape(-1)]
    bary = barycentric(points, pos[tris[tri, 0]], pos[tris[tri, 1]], pos[tris[tri, 2]])
    bary = np.clip(bary, -0.6, 1.6)
    bary /= bary.sum(1, keepdims=True)
    corner_uv = (uv[tris[tri]] * bary[..., None]).sum(1)
    key = np.concatenate([F.reshape(-1, 1).astype(np.float64), np.round(corner_uv * 8)], 1)
    _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
    vert = F.reshape(-1)[first]
    out = inverse.reshape(-1, 3)
    out = out[(out[:, 0] != out[:, 1]) & (out[:, 1] != out[:, 2]) & (out[:, 0] != out[:, 2])]
    joints, wts = top4(W[vert])
    return {"positions": P[vert], "normals": unit(N[vert]), "uvs": corner_uv[first], "joints": joints, "weights": wts, "tris": out}


class HandSpace:
    """The open Quaternius hand laid over the classic half-closed one; matched by nearest point."""

    def __init__(self, sign):
        self.sign = sign

    def to_classic(self, points):
        out = points.copy()
        out[:, 0] = np.interp(np.abs(points[:, 0]), (0.60, 0.678, 0.79, 0.88), (0.627, 0.705, 0.800, 0.852)) * self.sign
        out[:, 1] += 0.034
        out[:, 2] += 0.055
        return out

    def classic_origin(self, classic_points):
        out = classic_points.copy()
        out[:, 1], out[:, 2] = 1.432, 0.008
        return out


def throat_region(body, positions, normals, faces, rim=0.022):
    """The throat: unwrapped onto the whole 8x8 neck tile, which the runtime paints to match.

    Its upper and side edges go on under the jaw and the hair, so heads of every shape cover them.
    """
    used, F = np.unique(faces, return_inverse=True)
    F = F.reshape(-1, 3)
    P, N, W, B = positions[used], normals[used], body.weights[used], body.positions[used]
    n = len(used)
    edges = edges_of(F)
    collar = np.zeros(n, bool)
    for s, member in body.member.items():
        if s not in HEAD_GROUP:
            collar |= member[used]
    covered = (body.member[HEAD] | body.member[FACE])[used] & ~collar
    # height: 0 at the collar, 1 at the jaw, spread evenly between
    height = np.where(covered, 1.0, 0.0)
    height = smooth_field(height, edges, n, 400, ~(collar | covered), 0.9)
    around = np.arctan2(B[:, 0], B[:, 2] - body.NECK_CENTRE_Z) / np.radians(100)
    pairs, count = np.unique(np.sort(np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]), 1), axis=0, return_counts=True)
    rim_edges = pairs[(count == 1) & covered[pairs].all(1)]
    ring = np.unique(rim_edges)
    index = {int(v): n + i for i, v in enumerate(ring)}
    inward = unit(np.array([0.0, 0.10, body.NECK_CENTRE_Z + 0.02]) + np.array([0, 1.52, 0]) - P[ring])
    P = np.concatenate([P, P[ring] + inward * rim])
    extra = [t for a, b in rim_edges.tolist() for t in ((a, b, index[b]), (a, index[b], index[a]))]
    F = np.concatenate([F, np.array(extra, dtype=np.int64).reshape(-1, 3)])
    N, W = np.concatenate([N, N[ring]]), np.concatenate([W, W[ring]])
    uvs = np.stack([4 + 3 * np.clip(around, -1, 1), 1 + 5 * height], 1)
    uvs = np.concatenate([uvs, uvs[ring] + [0, 1.0]])
    joints, wts = top4(W)
    return {"positions": P, "normals": N, "uvs": uvs, "joints": joints, "weights": wts, "tris": F}

# ---------------------------------------------------------------------------------- rigid parts


def subdivided_rigid(part, levels=2):
    """Catmull-Clark subdivision of a T-posed original part, UV seams preserved, rigidly skinned."""
    pos = part["pos"]
    _, first, inverse = np.unique(np.round(pos, 7), axis=0, return_index=True, return_inverse=True)
    inverse = inverse.reshape(-1)
    welded = pos[first]
    faces = inverse[part["tris"]]
    keep = (faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])
    corner_uv = part["uv"][part["tris"]][keep]
    faces = faces[keep]
    mesh = bpy.data.meshes.new("hd_rigid")
    mesh.from_pydata(welded.tolist(), [], faces.tolist())
    uv_layer = mesh.uv_layers.new(name="UVMap")
    uv_layer.data.foreach_set("uv", corner_uv.reshape(-1).astype(np.float32))
    mesh.update()
    obj = bpy.data.objects.new("hd_rigid", mesh)
    bpy.context.scene.collection.objects.link(obj)
    mod = obj.modifiers.new("subsurf", "SUBSURF")
    mod.levels = mod.render_levels = levels
    mod.uv_smooth = "PRESERVE_BOUNDARIES"
    mod.boundary_smooth = "PRESERVE_CORNERS"
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(depsgraph).to_mesh()
    evaluated.calc_loop_triangles()
    verts = np.array([v.co[:] for v in evaluated.vertices])
    tris = np.array([t.loops[:] for t in evaluated.loop_triangles], dtype=np.int64)
    loop_vertex = np.array([l.vertex_index for l in evaluated.loops], dtype=np.int64)
    loop_uv = np.zeros((len(evaluated.loops), 2), dtype=np.float32)
    evaluated.uv_layers.active.data.foreach_get("uv", loop_uv.reshape(-1))
    obj.to_mesh_clear()
    bpy.data.objects.remove(obj)
    bpy.data.meshes.remove(mesh)
    # split per (vertex, uv)
    key = np.concatenate([loop_vertex[:, None].astype(np.float64), np.round(loop_uv, 5)], 1)
    uniq, first_loop, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inverse = inverse.reshape(-1)
    out_vertex = loop_vertex[first_loop]
    positions = verts[out_vertex]
    tri_out = inverse[tris]
    normals = vertex_normals(positions, tri_out)
    # weld normals across uv splits
    acc = np.zeros((len(verts), 3))
    np.add.at(acc, out_vertex, normals)
    normals = acc[out_vertex]
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    tree = KDTree(len(pos))
    for i, p in enumerate(pos):
        tree.insert(Vector(p), i)
    tree.balance()
    joints = np.zeros((len(positions), 4), dtype=np.int64)
    for i, p in enumerate(positions):
        joints[i, 0] = part["joints"][tree.find(Vector(p))[1]]
    weights = np.zeros((len(positions), 4))
    weights[:, 0] = 1
    return {"positions": positions, "normals": normals, "uvs": loop_uv[first_loop].astype(np.float64),
            "joints": joints, "weights": weights, "tris": tri_out}


def joined(a, b):
    """Two meshes as one part."""
    out = {k: np.concatenate([a[k], b[k]]) for k in ("positions", "normals", "uvs", "joints", "weights")}
    out["tris"] = np.concatenate([a["tris"], b["tris"] + len(a["positions"])])
    return out

# ---------------------------------------------------------------------------------- boots


class BootMaker:
    """Boots and shoes from the classic boot meshes: rounded uppers on a flat, edged sole.

    A boot is not made from the bare foot, whose toes would show through. The classic boot is
    subdivided with its sole edge kept sharp, narrowed to the Quaternius foot, given a sole that
    stands out from the upper and an instep, and its collar is moved onto the ankle of the
    booted leg. The runtime thickens the lower leg above it by the same `SHAFT` (see hd-models.json).
    """
    WIDTH = 0.76
    SOLE, WELT, INSTEP = 0.019, 0.0035, 0.007
    SHAFT_SCALE, SHAFT_TOP = 1.16, 0.30

    def __init__(self, body):
        self.body = body
        self.sides = {}
        for foot, leg in ((8, 6), (15, 13)):
            loop = np.nonzero(body.member[foot] & body.member[leg])[0]
            near = np.nonzero(body.member[foot] | (body.member[leg] & (body.positions[:, 1] < 0.2)))[0]
            tree = KDTree(len(near))
            for i, v in enumerate(near):
                tree.insert(Vector(body.positions[v]), i)
            tree.balance()
            P = body.positions[loop]
            centre = (P.min(0) + P.max(0)) / 2
            order = np.argsort(np.arctan2(P[:, 0] - centre[0], P[:, 2] - centre[2]))
            around = P[order] - centre
            foot_points = body.positions[body.member[foot]]
            self.sides[foot] = {"centre": centre, "angle": np.arctan2(around[:, 0], around[:, 2]),
                                "radius": np.hypot(around[:, 0], around[:, 2]) * self.SHAFT_SCALE, "tree": tree, "near": near,
                                "middle": (foot_points[:, 0].min() + foot_points[:, 0].max()) / 2,
                                "heel": foot_points[:, 2].min(), "toe": foot_points[:, 2].max()}

    def shaft(self):
        c = self.sides[8]["centre"]
        return {"centre": [round(float(c[0]), 5), round(float(c[2]), 5)], "from": self.body.ANKLE_Y, "to": self.SHAFT_TOP, "scale": self.SHAFT_SCALE}

    def collar(self, side, points):
        """Points moved horizontally onto the booted ankle."""
        a = np.arctan2(points[:, 0] - side["centre"][0], points[:, 2] - side["centre"][2])
        r = np.interp(a, side["angle"], side["radius"], period=2 * np.pi)
        return np.stack([side["centre"][0] + np.sin(a) * r, np.full(len(a), self.body.ANKLE_Y), side["centre"][2] + np.cos(a) * r], 1)

    def build(self, part):
        side = self.sides[part["slot"]]
        pos = part["pos"]
        lo, hi = pos.min(0), pos.max(0)
        heeled = lo[1] < -0.02
        length = max((hi[2] - lo[2]) * 1.0, 0.262)
        width = np.clip((hi[0] - lo[0]) * self.WIDTH, 0.100, 0.130)

        def to_hd(p):
            out = np.empty_like(p)
            out[:, 0] = side["middle"] + (p[:, 0] - (lo[0] + hi[0]) / 2) * width / (hi[0] - lo[0])
            out[:, 1] = np.where(p[:, 1] > 0, p[:, 1] * self.body.ANKLE_Y / hi[1], p[:, 1])
            out[:, 2] = side["heel"] - 0.008 + (p[:, 2] - lo[2]) * length / (hi[2] - lo[2])
            return out

        verts, faces, corner_uv, open_edges = self.subdivide(to_hd(pos), part, 2)
        floor = verts[:, 1].min()
        normals = vertex_normals(verts, faces)
        flat = unit(normals * [1, 0, 1])
        if not heeled:
            sole = verts[:, 1] < floor + self.SOLE
            verts[sole] += flat[sole] * self.WELT * smoothstep(0.1, 0.5, np.linalg.norm(normals[sole] * [1, 0, 1], axis=1))[:, None]
            z = (verts[:, 2] - side["heel"]) / length
            arch = smoothstep(0.26, 0.34, z) * (1 - smoothstep(0.44, 0.60, z))
            verts[:, 1] += self.INSTEP * arch * (1 - smoothstep(0.004, 0.012, verts[:, 1] - floor))
        # collar
        loop = np.unique(open_edges)
        loop = loop[verts[loop, 1] > floor + 0.05]
        shift = self.collar(side, verts[loop]) - verts[loop]
        d = np.linalg.norm(verts[:, None] - verts[loop][None], axis=2)
        w = 1 / np.maximum(d, 1e-4) ** 3
        verts = verts + (w @ shift) / w.sum(1, keepdims=True) * (1 - smoothstep(0.0, 0.055, d.min(1)))[:, None]
        # the collar goes on inside the trouser leg or boot shaft
        ring = open_edges[np.isin(open_edges, loop).all(1)]
        index = {int(v): len(verts) + i for i, v in enumerate(loop)}
        rim = verts[loop] + (np.array([side["centre"][0], 0, side["centre"][2]]) - verts[loop]) * [0.07, 0, 0.07] + [0, 0.012, 0]
        verts = np.concatenate([verts, rim])
        uv_of = {int(v): uv for f, uvs in zip(faces, corner_uv) for v, uv in zip(f, uvs)}
        for a, b in ring.tolist():
            for tri in ((a, b, index[b]), (a, index[b], index[a])):
                faces = np.concatenate([faces, [tri]])
                corner_uv = np.concatenate([corner_uv, [[uv_of[a if v == index[a] else b if v == index[b] else v] for v in tri]]])
        weights = np.zeros((len(verts), self.body.weights.shape[1]))
        for i, p in enumerate(verts):
            for _, j, dist in side["tree"].find_n(Vector(p), 6):
                weights[i] += self.body.weights[side["near"][j]] / (dist + 0.004) ** 2
        weights /= weights.sum(1, keepdims=True)
        weights = smooth_field(weights, edges_of(faces), len(verts), 4)
        return self.sharp_mesh(verts, faces, corner_uv, weights)

    @staticmethod
    def subdivide(positions, part, levels):
        """Catmull-Clark with the sole's edge creased and two loops cut in above the sole."""
        _, first, inverse = np.unique(np.round(part["pos"], 6), axis=0, return_index=True, return_inverse=True)
        inverse = inverse.reshape(-1)
        faces = inverse[part["tris"]]
        keep = (faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])
        mesh = bpy.data.meshes.new("hd_boot")
        mesh.from_pydata(positions[first].tolist(), [], faces[keep].tolist())
        mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", part["uv"][part["tris"]][keep].reshape(-1).astype(np.float32))
        mesh.update()
        bm = bmesh.new()
        bm.from_mesh(mesh)
        crease = bm.edges.layers.float.get("crease_edge") or bm.edges.layers.float.new("crease_edge")
        floor = min(v.co.y for v in bm.verts)
        for e in bm.edges:
            low = all(v.co.y < floor + 0.012 for v in e.verts)
            if len(e.link_faces) == 2 and low and e.calc_face_angle(0) > 0.7:
                e[crease] = 1.0
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new("hd_boot", mesh)
        bpy.context.scene.collection.objects.link(obj)
        mod = obj.modifiers.new("subsurf", "SUBSURF")
        mod.levels = mod.render_levels = levels
        mod.uv_smooth = "PRESERVE_BOUNDARIES"
        mod.boundary_smooth = "ALL"
        evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
        bm = bmesh.new()
        bm.from_mesh(evaluated)
        obj.to_mesh_clear()
        bpy.data.objects.remove(obj)
        bpy.data.meshes.remove(mesh)
        floor = min(v.co.y for v in bm.verts)
        for height in (BootMaker.SOLE - 0.0012, BootMaker.SOLE + 0.0012):
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=1e-5,
                                   plane_co=(0, floor + height, 0), plane_no=(0, 1, 0))
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bm.verts.index_update()
        layer = bm.loops.layers.uv.active
        verts = np.array([v.co[:] for v in bm.verts], dtype=np.float64)
        tris = np.array([[l.vert.index for l in f.loops] for f in bm.faces], dtype=np.int64)
        uvs = np.array([[l[layer].uv[:] for l in f.loops] for f in bm.faces], dtype=np.float64)
        open_edges = np.array([[v.index for v in e.verts] for e in bm.edges if len(e.link_faces) == 1], dtype=np.int64).reshape(-1, 2)
        bm.free()
        return verts, tris, uvs, open_edges

    @staticmethod
    def sharp_mesh(verts, faces, corner_uv, weights, angle=0.85):
        """Splits vertices where the texture or the shading (edges sharper than `angle`) breaks."""
        area = np.cross(verts[faces[:, 1]] - verts[faces[:, 0]], verts[faces[:, 2]] - verts[faces[:, 0]])
        ok = np.linalg.norm(area, axis=1) > 1e-12
        faces, corner_uv, area = faces[ok], corner_uv[ok], area[ok]
        fn = unit(area)
        around = [[] for _ in verts]
        for i, f in enumerate(faces):
            for v in f:
                around[v].append(i)
        limit = np.cos(angle)
        normals = np.empty((len(faces), 3, 3))
        for i, f in enumerate(faces):
            for k, v in enumerate(f):
                near = np.array(around[v])
                normals[i, k] = area[near[fn[near] @ fn[i] > limit]].sum(0)
        normals = unit(normals)
        key = np.concatenate([faces.reshape(-1, 1), np.round(corner_uv.reshape(-1, 2) * 32), np.round(normals.reshape(-1, 3) * 24)], 1)
        _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
        vert = faces.reshape(-1)[first]
        joints, wts = top4(weights[vert])
        return {"positions": verts[vert], "normals": normals.reshape(-1, 3)[first], "uvs": corner_uv.reshape(-1, 2)[first],
                "joints": joints, "weights": wts, "tris": inverse.reshape(-1, 3)}

# ---------------------------------------------------------------------------------- jobs


class Builder:
    def __init__(self, layout_path=None):
        with open(os.path.join(CREATOR, "manifest.json")) as fh:
            manifest = json.load(fh)
        self.manifest = manifest
        self.layout = load_layout(layout_path)
        self.rig = Rig(self.layout, manifest)
        self.creator = Creator(self.rig)
        t = time.time()
        self.body = Body(self.rig, self.creator)
        self.hd_layout = hd_layout(self.layout, self.body.heads)
        self.boots = BootMaker(self.body)
        print(f"base body: {self.body.n} vertices, {len(self.body.faces)} faces ({time.time() - t:.1f}s)")
        self.sets = {}
        self.borders = {}
        self.surfaces = {}
        self.waists = {}
        self.head_points = None  # classic points of the head fitted last
        self.barefoot = self.barefoot_models()
        self.face_sex = self.face_sexes()

    def barefoot_models(self):
        """Feet of boots style 0, which draws no boot texture: the original's bare feet."""
        boots = self.manifest["tables"]["boots"]
        kind = boots["kinds"][0]
        models = set()
        for column in boots["models"].get(str(kind), {}).values():
            models.update(m for m in column if m)
        return models

    def set_parts(self, set_index):
        return {p["slot"]: p for p in self.creator.parts(f"bodies/set-{set_index:02d}.glb").values()}

    def set_geometry(self, set_index):
        if set_index not in self.sets:
            female = set_index >= self.manifest["tables"]["femaleFromSet"]
            self.sets[set_index] = self.body.positions if set_index == 0 else \
                fit_build(self.body, self.set_parts(set_index), self.set_parts(0), female)
        return self.sets[set_index]

    def file_set(self, rel):
        m = re.search(r"set-?(\d+)", rel)
        if m:
            return int(m.group(1))
        m = re.search(r"(boots|gloves)-k\d+-column(\d+)", rel)
        if m:
            column_of = self.manifest["tables"][m.group(1)]["column"]
            return min(int(s) for s, c in column_of.items() if c == int(m.group(2)))
        return 0

    def geometry_for(self, rel, parts):
        """Fitted body positions for every region a source file fills."""
        body = self.body
        set_index = self.file_set(rel)
        by_slot = {p["slot"]: p for p in parts.values() if p["slot"] not in RIGID}
        V = self.set_geometry(set_index)
        if rel.startswith("bodies/"):
            return V
        if rel == "heads/neck.glb":
            return self.throat_geometry("male")
        if HEAD in by_slot or FACE in by_slot:
            sex = self.sex_of(rel, by_slot)
            default = self.default_head(sex)
            head, face = by_slot.get(HEAD) or default["head"], by_slot.get(FACE) or default["face"]
            fitted, self.head_points, _ = fit_head(body, head, face, self.hull_reference(), self.border(sex), sex == "female")
            on_head = body.member[HEAD] | body.member[FACE]
            V = np.where(on_head[:, None], fitted, V)
            only_throat = body.member[NECK] & ~on_head  # for the shading along the jaw
            V = np.where(only_throat[:, None], self.throat_geometry(sex), V)
        attire = {s: p for s, p in by_slot.items() if s in body.limb_of}
        if attire:
            V = fit_attire(body, V, attire, self.set_parts(set_index))
        return V

    DEFAULT_HEADS = {"male": "heads/male-s0-h00.glb", "female": "heads/female-s7-h22.glb"}

    def default_head(self, sex):
        return {p["name"]: p for p in self.creator.parts(self.DEFAULT_HEADS[sex]).values()}

    def hull_reference(self):
        head = self.default_head("male")
        return head["head"], head["face"]

    def default_fit(self, sex):
        if sex not in self.borders:
            head = self.default_head(sex)
            self.borders[sex] = fit_head(self.body, head["head"], head["face"], self.hull_reference(), None, sex == "female")
        return self.borders[sex]

    def border(self, sex):
        """Head/face border of the sex's default head (classic space): shared by every head of that sex."""
        return self.default_fit(sex)[2]

    def throat_geometry(self, sex):
        """The Quaternius throat, its upper edge on the jaw all heads of that sex share."""
        body = self.body
        head = self.default_fit(sex)[0]
        throat = body.member[NECK]
        edge = throat & (body.member[HEAD] | body.member[FACE])
        fixed = edge.copy()
        for s, member in body.member.items():
            if s not in HEAD_GROUP:
                fixed |= throat & member
        move = np.where(edge[:, None], head - body.positions, 0.0)
        inside = body.edges[throat[body.edges].all(1)]
        move = smooth_field(move, inside, body.n, 200, throat & ~fixed, 0.9)
        on_head = body.member[HEAD] | body.member[FACE]
        return np.where((on_head & ~throat)[:, None], head, body.positions + move)

    def sex_of(self, rel, by_slot):
        if rel.startswith("heads/"):
            return "female" if os.path.basename(rel).startswith("female") else "male"
        if FACE in by_slot:
            return self.face_sex.get(by_slot[FACE]["model"], "male")
        return "female" if self.file_set(rel) >= self.manifest["tables"]["femaleFromSet"] else "male"

    def face_sexes(self):
        """Model -> sex of every face. Hat files do not name it: their faces have the jaw of one sex."""
        def jaw(face):
            return face["pos"][face["pos"][:, 1] < 1.56]
        jaws = {sex: jaw(self.default_head(sex)["face"]) for sex in self.DEFAULT_HEADS}
        sexes = {}
        for rel in source_files():
            if rel.startswith("hats/"):
                for part in self.creator.parts(rel).values():
                    if part["slot"] == FACE:
                        off = {sex: np.linalg.norm(jaw(part)[:, None] - known[None], axis=2).min(1).mean()
                               for sex, known in jaws.items()}
                        sexes.setdefault(part["model"], min(off, key=off.get))
            if rel.startswith("heads/") and rel != "heads/neck.glb":
                sex = "female" if os.path.basename(rel).startswith("female") else "male"
                for part in self.creator.parts(rel).values():
                    if part["slot"] == FACE:
                        sexes.setdefault(part["model"], sex)
        return sexes

    def space_of(self, slot, part):
        """How a slot's HD points find their place on the classic part."""
        body = self.body
        if slot in body.limb_of:
            return body.limb_of[slot], True
        if slot in (HEAD, FACE):
            return body.head_space, True
        if slot in FEET:
            return FootSpace(body.positions[body.member[slot]], part, 1 if slot == 8 else -1), True
        return HandSpace(1 if slot in HAND_SLOTS["l"] else -1), False

    def place_rigid(self, rel, part):
        """Moves a hat or extra (classic positions) to the same place on the HD body.

        Belts, tails and cloths keep their distance from the skin: they move by the difference
        between the classic and the HD body surface under them.
        """
        body, pos = self.body, part["pos"]
        bone = self.rig.bones[int(np.bincount(part["joints"]).argmax())]
        if part["slot"] == HAT or bone in ("Head", "neck_01"):
            return body.head_space.to_hd(pos)
        hd_tree, classic_tree = self.surfaces_of(self.file_set(rel))
        limb = body.limb_of[1]
        t = np.clip(limb.slide_back(pos[:, 1]), 0.45, limb.hi)
        origin = limb.centre(limb.hd_centre, t)
        origin[:, 1] = t
        classic = limb.centre(limb.classic_centre, t)
        classic[:, 1] = limb.slide(t)
        out = (pos - classic) * [1, 0, 1]
        direction = unit(out)
        a, fa = cast_inward(hd_tree, origin, direction)
        b, fb = cast_inward(classic_tree, classic, direction)
        grow = np.linalg.norm(a - origin, axis=1) - np.linalg.norm(b - classic, axis=1)
        known = (fa >= 0) & (fb >= 0)
        grow[~known] = np.median(grow[known]) if known.any() else 0.0
        moved = origin + out + direction * grow[:, None]
        moved[:, 1] = limb.slide_back(pos[:, 1])
        top = pos[:, 1].max()
        if 1.05 < top < 1.10:  # a shirt tail or sash tucks up under the hem at the waist
            moved[:, 1] += 0.014 * smoothstep(top - 0.03, top, pos[:, 1])
        return moved

    def surfaces_of(self, set_index):
        """Hips, belly, chest and thighs of a build: the HD surface and the classic one."""
        if set_index not in self.surfaces:
            slots = self.body.limb_of[1].slots + (7, 14)
            faces = self.body.faces[np.isin(self.body.labels, slots)]
            parts = self.set_parts(set_index)
            self.surfaces[set_index] = (bvh(self.set_geometry(set_index), faces), bvh(*merged([parts[s] for s in slots])[:2]))
        return self.surfaces[set_index]

    def place_skirt(self, rel, skirt):
        """A skirt panel over the HD thigh: as far from the skin as in the original, swinging with it."""
        body, set_index, slot = self.body, self.file_set(rel), skirt["slot"]
        limb = body.limb_of[slot]
        used, tris = np.unique(skirt["tris"], return_inverse=True)
        pos = skirt["pos"][used]
        mesh = subdivided_rigid({**skirt, "pos": pos, "uv": skirt["uv"][used], "joints": skirt["joints"][used],
                                 "tris": tris.reshape(-1, 3)})
        P = mesh["positions"]
        classic = limb.classic_origin(P)
        out = (P - classic) * [1, 0, 1]
        direction = unit(out)
        t = limb.slide_back(P[:, 1])
        origin = limb.centre(limb.hd_centre, t)
        origin[:, 1] = classic[:, 1] = t
        lifted = P.copy()
        lifted[:, 1] = np.clip(P[:, 1], limb.slide(limb.lo), limb.slide(limb.hi))
        classic[:, 1] = lifted[:, 1]
        parts = self.set_parts(set_index)
        slots = (slot, 1, 22)
        skin = body.faces[np.isin(body.labels, slots)]
        V = self.set_geometry(set_index)
        a, fa = cast_inward(bvh(V, skin), origin, direction)
        b, fb = cast_inward(bvh(*merged([parts[s] for s in slots])[:2]), classic, direction)
        grow = np.linalg.norm(a - origin, axis=1) - np.linalg.norm(b - classic, axis=1)
        known = (fa >= 0) & (fb >= 0)
        grow[~known] = np.median(grow[known]) if known.any() else 0.0
        reach = np.linalg.norm(out, axis=1) + grow
        reach = np.where(fa >= 0, np.maximum(reach, np.linalg.norm(a - origin, axis=1) + 0.005), reach)
        positions = origin + direction * reach[:, None]
        tree = bvh(V, skin)
        _, _, face = nearest(tree, positions)
        joints, weights = top4(body.weights[skin[face]].mean(1))
        return {**mesh, "positions": positions, "joints": joints, "weights": weights}

    def waist_matched(self, rel, parts, matched):
        """Moves the matched points near the waist so the HD border falls on the classic one.

        In the original the abdomen covers the pelvis down to its own lower edge, which hangs
        lower on heavy builds. That edge is where the HD pelvis begins and the abdomen ends.
        """
        limb = self.body.limb_of[2]
        bare = self.set_parts(self.file_set(rel))
        key = tuple((parts if s in parts else bare)[s]["model"] for s in (2, 23))
        if key not in self.waists:
            tree = bvh(*merged([(parts if s in parts else bare)[s] for s in (2, 23)])[:2])
            heights = np.arange(1.00, 1.11, 0.003)
            angles = np.linspace(-np.pi, np.pi, 49)
            edge = np.full(len(angles), np.nan)
            for i, a in enumerate(angles):
                origin = limb.classic_origin(np.stack([0 * heights, heights, 0 * heights], 1))
                origin[:, 1] = heights
                ray = np.repeat([[np.sin(a), 0.0, np.cos(a)]], len(heights), 0)
                _, face = cast_inward(tree, origin, ray)
                if (face >= 0).any():
                    edge[i] = heights[face >= 0].min()
            ok = ~np.isnan(edge)
            self.waists[key] = (angles, np.interp(angles, angles[ok], edge[ok]) if ok.any() else np.full(len(angles), 1.08))
        angles, edge = self.waists[key]
        out = matched.copy()
        origin = limb.classic_origin(matched)
        border = np.interp(np.arctan2(matched[:, 0] - origin[:, 0], matched[:, 2] - origin[:, 2]), angles, edge)
        level = limb.slide(np.array([Body.WAIST_Y]))[0]
        y = matched[:, 1]
        low, high = 0.93, 1.20
        out[:, 1] = np.where(y < level, low + (y - low) * (border - low) / (level - low), high - (high - y) * (high - border) / (high - level))
        out[:, 1] = np.where((y > low) & (y < high), out[:, 1], y)
        return out

    def keep_clear(self, rel, positions, gap=0.006):
        """Pushes a belt or skirt out wherever the skin would come through it."""
        limb = self.body.limb_of[1]
        t = np.clip(positions[:, 1], 0.45, limb.hi)
        origin = limb.centre(limb.hd_centre, t)
        origin[:, 1] = positions[:, 1]
        out = positions - origin
        direction = unit(out)
        skin, face = cast_inward(self.surfaces_of(self.file_set(rel))[0], origin, direction)
        reach = np.where(face >= 0, np.linalg.norm(skin - origin, axis=1) + gap, 0.0)
        return origin + direction * np.maximum(np.linalg.norm(out, axis=1), reach)[:, None]

    def build_file(self, rel, names):
        """Writes the HD versions of the named nodes of meshes/<rel>.

        The fit uses every slot of the file, so pieces that come together (a robe, a head with
        its face) are fitted together even when another file is the one the manifest uses.
        """
        parts, skirts = dict(self.creator.parts(rel)), {}
        if rel.startswith("swaps/"):
            bare = self.set_parts(self.file_set(rel))
            for name, part in parts.items():
                if part["slot"] in (7, 14):
                    parts[name], skirts[name] = split_layers(part, bare[part["slot"]])
        writer = GlbWriter(self.hd_layout)
        body = self.body
        fitted = None
        for name, part in parts.items():
            if name not in names:
                continue
            slot = part["slot"]
            mode = self.mode_of(rel, part)
            if mode == "rigid":
                mesh = subdivided_rigid({**part, "pos": self.place_rigid(rel, part)})
                if slot != HAT and self.rig.bones[int(np.bincount(part["joints"]).argmax())] in ("pelvis", "spine_01", "spine_02"):
                    mesh["positions"] = self.keep_clear(rel, mesh["positions"])
            elif mode == "boot":
                mesh = self.boots.build(part)
            else:
                if fitted is None:
                    fitted = self.geometry_for(rel, parts)
                    normals = vertex_normals(fitted, body.faces)
                faces = body.faces[body.labels == slot]
                if slot == NECK:
                    mesh = throat_region(body, fitted, normals, faces)
                    female = self.throat_geometry("female")
                    writer.add_mesh(FEMALE_THROAT, throat_region(body, female, vertex_normals(female, body.faces), faces),
                                    {"slot": slot, "partId": part["model"], "uv": "texels", "mode": mode, "source": f"meshes/{rel}"})
                else:
                    space, rays = self.space_of(slot, part)
                    matched = self.head_points if slot in (HEAD, FACE) else space.to_classic(body.positions)
                    by_slot = {p["slot"]: p for p in parts.values()}
                    twin = by_slot.get({1: 22, 22: 1, 2: 23, 23: 2, 3: 24, 24: 3}.get(slot))
                    halves = [part, twin] if twin else [part]
                    covers = ()
                    if slot in (1, 22, 2, 23):
                        matched = self.waist_matched(rel, by_slot, matched)
                    elif slot in (7, 14):
                        covers = [by_slot.get(s) or self.set_parts(self.file_set(rel))[s] for s in (1, 22)]
                    mesh = textured_region(fitted, normals, body.weights, matched, faces, part, space, rays, halves, covers)
            if skirts.get(name) is not None:
                mesh = joined(mesh, self.place_skirt(rel, skirts[name]))
            writer.add_mesh(name, mesh, {"slot": slot, "partId": part["model"], "uv": "texels", "mode": mode,
                                         "source": f"meshes/{rel}"})
        writer.write(os.path.join(CREATOR, OUT_SUBDIR, rel))

    def mode_of(self, rel, part):
        s = part["slot"]
        if s in RIGID:
            return "rigid"
        if s in HANDS or s == NECK or (s in FEET and part["model"] in self.barefoot):
            return "keep"
        if s in (HEAD, FACE):
            return "head"
        if s in FEET:
            return "boot"
        return "body" if rel.startswith("bodies/") else "attire"


def hd_layout(layout, heads):
    """The classic layout's bones (names, order, rest rotations) with the HD body's joints."""
    bones = []
    for bone, head in zip(layout["bones"], heads):
        parent = next((b for b in bones if b["name"] == bone["parent"]), None)
        local = head if parent is None else quat_matrix(parent["worldRotation"]).T @ (head - np.array(parent["worldHead"]))
        bones.append({**bone, "worldHead": [float(x) for x in head], "localTranslation": [float(x) for x in local]})
    return {**layout, "bones": bones, "inverseBindMatrices": inverse_bind_matrices(bones)}



def source_files():
    root = os.path.join(CREATOR, "meshes")
    out = []
    for folder in sorted(os.listdir(root)):
        for name in sorted(os.listdir(os.path.join(root, folder))):
            if name.endswith(".glb"):
                out.append(f"{folder}/{name}")
    return out


def referenced_nodes(manifest):
    """Source file -> node names the manifest uses (other nodes repeat parts found elsewhere)."""
    refs = {}
    for entry in manifest["models"].values():
        rel = entry["src"].split("/", 1)[1]
        refs.setdefault(rel, set()).add(entry["node"])
    return dict(sorted(refs.items()))


def write_index(builder):
    """hd-models.json: model id -> HD file and node, read back from every HD file present."""
    models = {}
    for rel in referenced_nodes(builder.manifest):
        path = os.path.join(CREATOR, OUT_SUBDIR, rel)
        if not os.path.isfile(path):
            continue
        doc, _ = read_glb(path)
        for node in doc["nodes"]:
            extras = node.get("extras") or {}
            if "partId" not in extras or node["name"] == FEMALE_THROAT:
                continue
            entry = {"src": f"{OUT_SUBDIR}/{rel}", "node": node["name"], "mode": extras["mode"]}
            if extras["slot"] == NECK:
                entry["femaleNode"] = FEMALE_THROAT
            elif extras["slot"] == FACE and builder.face_sex.get(extras["partId"]) == "female":
                entry["female"] = True
            models[str(extras["partId"])] = entry
    missing = sorted(set(builder.manifest["models"]) - set(models), key=int)
    index = {
        "version": FORMAT_VERSION,
        "kind": "hd",
        "notes": "HD Character Creator parts built from the Quaternius base male by "
                 "scripts/blender/build_hd_creator_parts.py; do not hand-edit.",
        "base": "assets/characters/models/quarternius/base-characters/superhero-male.glb",
        "rig": {
            "soleY": builder.layout["soleY"],
            "scale": builder.layout["scale"],
            # World position of every bone head (T-pose, metres): the HD body's own joints.
            "heads": {b["name"]: [round(x, 6) for x in b["worldHead"]] for b in builder.hd_layout["bones"]},
            # Classic T-pose position -> HD position of anything worn on the head: p * scale + offset.
            "head": {"scale": HeadSpace.SCALE.tolist(),
                     "offset": [round(float(x), 6) for x in builder.body.head_space.to_hd(np.zeros((1, 3)))[0]]},
            "bootShaft": builder.boots.shaft(),
            "waistY": Body.WAIST_Y,
        },
        "models": dict(sorted(models.items(), key=lambda kv: int(kv[0]))),
    }
    with open(os.path.join(CREATOR, INDEX_FILE), "w") as fh:
        json.dump(index, fh, indent=1)
        fh.write("\n")
    print(f"{INDEX_FILE}: {len(models)} models, {len(missing)} without an HD part")
    return missing


def run_workers(files, jobs, layout):
    """Builds `files` in several Blender processes at once; raises if any of them fails."""
    with tempfile.TemporaryDirectory(prefix="vpg-hd-parts-") as folder:
        workers = []
        for k in range(jobs):
            listing = os.path.join(folder, f"files-{k}.json")
            with open(listing, "w") as fh:
                json.dump(files[k::jobs], fh)
            command = [bpy.app.binary_path, "--background", "--factory-startup", "--python-exit-code", "1",
                       "--python", os.path.abspath(__file__), "--", "--files-from", listing]
            workers.append(subprocess.Popen(command + (["--layout", layout] if layout else [])))
        failed = [w.returncode for w in workers if w.wait() != 0]
    if failed:
        raise SystemExit(f"{len(failed)} of {jobs} workers failed; hd-models.json was not rewritten")


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", nargs="*", default=None, help="rebuild source files whose path contains one of these")
    parser.add_argument("--layout", default=None, help="rig layout JSON (default: run export-vpg-rig-layout.mjs)")
    parser.add_argument("--jobs", type=int, default=max(1, min(6, (os.cpu_count() or 2) // 2)),
                        help="Blender processes to build with (default: half the cores, at most 6)")
    parser.add_argument("--files-from", default=None, help=argparse.SUPPRESS)  # what run_workers() gives a worker
    args = parser.parse_args(argv)
    started = time.time()
    if args.files_from:
        with open(args.files_from) as fh:
            files = json.load(fh)
        builder = Builder(args.layout)
        refs = referenced_nodes(builder.manifest)
        for rel in files:
            t = time.time()
            builder.build_file(rel, refs[rel])
            print(f"{rel} ({time.time() - t:.1f}s)", flush=True)
        return
    with open(os.path.join(CREATOR, "manifest.json")) as fh:
        refs = referenced_nodes(json.load(fh))
    files = [f for f in refs if args.only is None or any(o in f for o in args.only)]
    if args.only is None:
        stale = os.path.join(CREATOR, OUT_SUBDIR)
        for folder, _, names in os.walk(stale):
            for name in names:
                rel = os.path.relpath(os.path.join(folder, name), stale).replace(os.sep, "/")
                if rel not in refs:
                    os.remove(os.path.join(folder, name))
    if files:
        run_workers(files, max(1, min(args.jobs, len(files))), args.layout)
    write_index(Builder(args.layout))
    print(f"{len(files)} files in {time.time() - started:.0f}s")


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
