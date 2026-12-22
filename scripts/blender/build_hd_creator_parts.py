"""Build the HD Character Creator parts from the Quaternius base male.

The classic Character Creator draws wrestlers from 1,701 low-poly parts extracted from the
original game (public/assets/characters/creator/meshes/). Each part fills one of 28 slots
(pelvis, upper_body, left_hand, face, hat, extra_0 ...) and is textured by a composed slot
tile whose UVs are in the original texel units. This script makes an HD counterpart for every
one of those parts from public/assets/characters/models/quarternius/base-characters/
superhero-male.glb, so the HD creator draws the same wrestlers, with the same textures, on a
smooth five-finger, five-toe body that is skinned with real weights to VPG Rig 2.0.

How a part is made
  1. Skeleton fit. The Quaternius male is already on VPG Rig 2.0. Every deforming bone gets an
     affine map from its Quaternius rest segment onto the layout VpgCharacterRig builds for the
     creator skeleton (scripts/export-vpg-rig-layout.mjs); vertices follow by their weights.
  2. Regions. Each face of the fitted body is assigned to the slot whose original part (body
     set 0, head male-s0-h00, neck) is nearest, hands are split into hand and fingers by finger
     weights, and the face is the part of the head that sits behind the original face mask.
     Triangles are then cut along smooth iso-lines between slot scores, so region borders are
     clean curves rather than triangle staircases. Regions are fixed for every part, so any
     combination of parts meets along the same edges.
  3. Fitting. The vertices of a region move onto the original part's surface:
       body    torso and limbs: displacement to the nearest point, heavily smoothed over the
               mesh, so the build's silhouette is taken and the HD muscle detail is kept;
       attire  costume swaps: the same with light smoothing, so jackets and robes keep shape;
       shell   boots: exact projection then Taubin smoothing (the boot replaces the toes);
       head    head and face: radial projection onto the outer hull of the original head and
               face from the head centre, then Taubin smoothing, so painted eyes, hair lines
               and masks land exactly where the textures put them;
       keep    hands, fingers, neck and bare feet keep the Quaternius shape.
     Borders between groups that are chosen independently (body build, head, hands, feet) are
     pinned to the skeleton-fitted positions, with the fit ramping in over a few edge rings,
     so every build, head, glove and boot fits every other without cracks. A source file's
     slots (e.g. the pieces of one robe) are fitted together.
  4. UVs. The original part's UV islands are found, the region is cut again along iso-lines
     between islands, and every corner takes the UV of the closest point on its island. UVs
     stay in the original texel units, so the runtime maps them onto composed tiles exactly as
     it does for the classic parts.
  5. Hats and extras (slots 21 and 25-27) have no body region: the original mesh is put into
     the T-pose like the runtime does, given two levels of Catmull-Clark subdivision with
     preserved UV seams, and rigidly skinned to its bone.

Output
  public/assets/characters/creator/meshes-hd/<same path as the source GLB> with the same node
  names, each a skinned mesh on the 71-joint VPG Rig 2.0 in the default T-pose (soles at
  y = 0 for flat boots), plus public/assets/characters/creator/hd-models.json, which maps
  every manifest model id to its HD file and node. Only the files and nodes the manifest
  uses are written (the source GLBs repeat many parts); a full run removes any other file.

Usage (from the repository root):
  blender --background --factory-startup --python scripts/blender/build_hd_creator_parts.py
  blender ... --python scripts/blender/build_hd_creator_parts.py -- --only bodies/set-01.glb
      Rebuild only source files whose path contains one of the given strings; hd-models.json
      is rewritten from every file present.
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
import time

import numpy as np

try:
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
HANDS = (9, 10, 17, 18)
FEET = (8, 15)
HAND_SLOTS = {"l": (9, 10), "r": (17, 18)}  # (hand, fingers)
RIGID = (HAT, 25, 26, 27)
FINGER_PREFIX = ("index", "middle", "ring", "pinky")

BODY_SMOOTHING = (30, 15, 8)
ATTIRE_SMOOTHING = (10, 5, 2)
RAMP_RINGS = 6
HEAD_RAMP_RINGS = 3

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


def nearest(tree, points):
    out = np.empty((len(points), 3))
    dist = np.empty(len(points))
    face = np.empty(len(points), dtype=np.int64)
    for i, p in enumerate(points):
        loc, _, index, d = tree.find_nearest(Vector(p))
        out[i], dist[i], face[i] = loc, d, index
    return out, dist, face


def edges_of(faces):
    e = np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), axis=1)
    return np.unique(e, axis=0)


def neighbours(edges, n):
    lists = [[] for _ in range(n)]
    for a, b in edges:
        lists[a].append(b)
        lists[b].append(a)
    return lists


def smooth_field(values, edges, n, iterations, movable=None, lam=0.5):
    degree = np.bincount(edges.ravel(), minlength=n).astype(np.float64)
    degree[degree == 0] = 1
    values = values.copy()
    squeeze = values.ndim == 1
    if squeeze:
        values = values[:, None]
    for _ in range(iterations):
        acc = np.zeros_like(values)
        np.add.at(acc, edges[:, 0], values[edges[:, 1]])
        np.add.at(acc, edges[:, 1], values[edges[:, 0]])
        step = lam * (acc / degree[:, None] - values)
        if movable is not None:
            step[~movable] = 0
        values = values + step
    return values[:, 0] if squeeze else values


def taubin(positions, edges, n, iterations, movable):
    for _ in range(iterations):
        positions = smooth_field(positions, edges, n, 1, movable, 0.5)
        positions = smooth_field(positions, edges, n, 1, movable, -0.53)
    return positions


def vertex_normals(positions, faces):
    fn = np.cross(positions[faces[:, 1]] - positions[faces[:, 0]], positions[faces[:, 2]] - positions[faces[:, 0]])
    normals = np.zeros_like(positions)
    for k in range(3):
        np.add.at(normals, faces[:, k], fn)
    return normals / np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)


def ring_distance(edges, n, seeds, limit):
    lists = neighbours(edges, n)
    dist = np.full(n, float(limit))
    frontier = list(np.nonzero(seeds)[0])
    dist[frontier] = 0
    d = 0
    while frontier and d < limit:
        d += 1
        nxt = []
        for v in frontier:
            for w in lists[v]:
                if dist[w] > d:
                    dist[w] = d
                    nxt.append(w)
        frontier = nxt
    return dist


def barycentric(p, a, b, c):
    v0, v1, v2 = b - a, c - a, p - a
    d00, d01, d11, d20, d21 = v0 @ v0, v0 @ v1, v1 @ v1, v2 @ v0, v2 @ v1
    den = d00 * d11 - d01 * d01
    if abs(den) < 1e-20:
        return np.array([1.0, 0.0, 0.0])
    v = (d11 * d20 - d01 * d21) / den
    w = (d00 * d21 - d01 * d20) / den
    return np.array([1 - v - w, v, w])


def clean_labels(labels, edges, n, allowed=None, iterations=6):
    """Majority filter that removes specks; vertices outside `allowed` keep their label."""
    lists = neighbours(edges, n)
    for _ in range(iterations):
        new = labels.copy()
        for v in range(n):
            if allowed is not None and not allowed[v]:
                continue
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


def cut(faces, face_mask, labels, score, n):
    """Split the faces in `face_mask` along iso-lines between vertex labels.

    `labels` gives each vertex a label and `score(v, label)` its cost (lower wins). Returns the
    new faces and their labels for the masked faces, plus the new vertices as interpolation
    rows [(vertex, weight), ...] over existing vertices (index n, n+1, ...).
    """
    created = []
    on_edge = {}

    def crossing(u, v):
        key = (min(u, v), max(u, v))
        if key not in on_edge:
            a, b = labels[u], labels[v]
            gu = score(u, a) - score(u, b)
            gv = score(v, a) - score(v, b)
            t = gu / (gu - gv) if abs(gu - gv) > 1e-12 else 0.5
            t = min(max(t, 0.04), 0.96)
            created.append([(u, 1 - t), (v, t)])
            on_edge[key] = n + len(created) - 1
        return on_edge[key]

    out_faces, out_labels = [], []
    for f in faces[face_mask]:
        la, lb, lc = labels[f]
        if la == lb == lc:
            out_faces.append(tuple(f))
            out_labels.append(la)
            continue
        if la != lb and lb != lc and la != lc:
            a, b, c = f
            ab, bc, ca = crossing(a, b), crossing(b, c), crossing(c, a)
            created.append([(a, 1 / 3), (b, 1 / 3), (c, 1 / 3)])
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

# ---------------------------------------------------------------------------------- base body


class Body:
    """The Quaternius male welded, skeleton-fitted to the creator layout and cut into slot regions."""

    def __init__(self, rig, creator):
        self.rig = rig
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
        src_heads = np.array([np.linalg.inv(m.T)[:3, 3] for m in ibm])

        self.faces = inverse[F]
        self.weights = dense
        self.creator = creator
        self.positions = self.skeleton_fit(V, dense, src_heads)
        self.make_regions()

    # -- skeleton fit
    CHAIN = {"spine_01": "spine_02", "spine_02": "spine_03", "spine_03": "neck_01", "neck_01": "Head",
             "thigh_l": "calf_l", "calf_l": "foot_l", "thigh_r": "calf_r", "calf_r": "foot_r",
             "clavicle_l": "upperarm_l", "upperarm_l": "lowerarm_l", "lowerarm_l": "hand_l", "hand_l": "middle_01_l",
             "clavicle_r": "upperarm_r", "upperarm_r": "lowerarm_r", "lowerarm_r": "hand_r", "hand_r": "middle_01_r"}

    def skeleton_fit(self, V, dense, src):
        rig = self.rig
        chain = dict(self.CHAIN)
        for side in "lr":
            for finger in ("index", "middle", "ring", "pinky", "thumb"):
                for k in (1, 2, 3):
                    chain[f"{finger}_0{k}_{side}"] = f"{finger}_0{k + 1}_{side}" if k < 3 else f"{finger}_04_leaf_{side}"
        tgt = rig.heads.copy()
        affine = np.zeros((len(rig.bones), 3, 4))
        # The head is placed by bounding boxes: the original head joint sits at mouth level, so
        # moving the Quaternius head joint onto it would leave the chin far above the original's.
        head = rig.index["Head"]
        on_head = dense[:, head] > 0.5
        q_min, q_max = V[on_head].min(0), V[on_head].max(0)
        base = [p for rel in ("heads/male-s0-h00.glb",) for p in self.creator.parts(rel).values()]
        n_min = np.min([p["pos"].min(0) for p in base], axis=0)
        n_max = np.max([p["pos"].max(0) for p in base], axis=0)
        head_scale = np.diag((n_max - n_min) / (q_max - q_min))
        affine[head, :, :3] = head_scale
        affine[head, :, 3] = (n_min + n_max) / 2 - head_scale @ ((q_min + q_max) / 2)
        tgt[head] = affine[head] @ np.append(src[head], 1.0)
        for i, name in enumerate(rig.bones):
            if i == head:
                continue
            m = np.eye(3)
            child = chain.get(name)
            if child:
                c = rig.index[child]
                a_s, a_t = src[c] - src[i], tgt[c] - tgt[i]
                ls, lt = np.linalg.norm(a_s), np.linalg.norm(a_t)
                if ls > 1e-6 and lt > 1e-6:
                    u, w = a_s / ls, a_t / lt
                    v = np.cross(u, w)
                    cos = float(u @ w)
                    vx = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
                    rot = np.eye(3) + vx + vx @ vx / (1 + cos)
                    k = lt / ls
                    uniform = name.startswith(("hand_",) + FINGER_PREFIX + ("thumb",))
                    m = rot @ (np.eye(3) * k if uniform else np.eye(3) + (k - 1) * np.outer(u, u))
            affine[i, :, :3] = m
            affine[i, :, 3] = tgt[i] - m @ src[i]
        homog = np.concatenate([V, np.ones((len(V), 1))], 1)
        out = np.zeros_like(V)
        for j in np.nonzero(dense.sum(0) > 0)[0]:
            out += dense[:, j:j + 1] * (homog @ affine[j].T)
        return out

    # -- regions
    def make_regions(self):
        creator, rig = self.creator, self.rig
        base = {}
        for rel in ("bodies/set-00.glb", "heads/male-s0-h00.glb", "heads/neck.glb"):
            for part in creator.parts(rel).values():
                base[part["slot"]] = part
        V, F = self.positions, self.faces
        n = len(V)
        edges = edges_of(F)
        slots = np.array(sorted(base))
        col = {s: k for k, s in enumerate(slots)}
        scores = np.zeros((n, len(slots)))
        for s, part in base.items():
            _, scores[:, col[s]], _ = nearest(bvh(part["pos"], part["tris"]), V)
        scores = smooth_field(scores, edges, n, 12)
        # hands: finger weights decide hand vs fingers
        finger = smooth_field(self.weights[:, rig.finger].sum(1), edges, n, 3)
        for hand, fingers in HAND_SLOTS.values():
            g = np.minimum(scores[:, col[hand]], scores[:, col[fingers]])
            scores[:, col[hand]] = g + (finger - 0.5) * 0.05
            scores[:, col[fingers]] = g - (finger - 0.5) * 0.05
        # neck: the original is a flat card inside the neck, so the neck_01 weight decides
        neck = smooth_field(self.weights[:, rig.index["neck_01"]], edges, n, 3)
        # (only where the neck bone moves the skin: elsewhere a far N64 surface, such as the
        # crotch, must not lose to the neck)
        scores[:, col[NECK]] = np.where(neck > 0.05, (0.6 - neck) * 0.1, 1e3)
        # head vs face: what sits behind the face mask seen from the head centre
        centre = np.array(rig.layout["headCenter"])
        head_like = np.isin(slots[scores.argmin(1)], (HEAD, FACE))
        hit, hit_slot = radial_hull(V, centre, [base[HEAD], base[FACE]])
        d_head = nearest(bvh(base[HEAD]["pos"], base[HEAD]["tris"]), hit)[1]
        d_face = nearest(bvh(base[FACE]["pos"], base[FACE]["tris"]), hit)[1]
        g = np.minimum(scores[:, col[HEAD]], scores[:, col[FACE]])
        delta = smooth_field(np.where(hit_slot == FACE, -0.01, 0.01) + (d_face - d_head), edges, n, 4)
        scores[head_like, col[HEAD]] = g[head_like] - 0.5 * delta[head_like]
        scores[head_like, col[FACE]] = g[head_like] + 0.5 * delta[head_like]

        labels = clean_labels(slots[scores.argmin(1)], edges, n)
        new_faces, face_labels, created = cut(F, np.ones(len(F), bool), labels, lambda v, s: scores[v, col[s]], n)
        self.positions = extend(V, created)
        self.weights = extend(self.weights, created)
        self.faces = new_faces
        self.labels = face_labels
        self.n = len(self.positions)
        self.edges = edges_of(self.faces)
        self.owner = np.full(self.n, -1)
        for f, s in zip(self.faces, self.labels):
            self.owner[f] = s
        self.slot_vertices = {s: np.unique(self.faces[self.labels == s]) for s in np.unique(self.labels)}
        self.face_border = np.intersect1d(self.slot_vertices[HEAD], self.slot_vertices[FACE])

    def pinned_outside(self, group):
        """Vertices that touch a face outside `group`."""
        pin = np.zeros(self.n, bool)
        for f, s in zip(self.faces, self.labels):
            if s not in group:
                pin[f] = True
        return pin

    def mask(self, group, rings):
        pin = self.pinned_outside(group)
        mask = np.clip(ring_distance(self.edges, self.n, pin, rings) / rings, 0, 1)
        member = np.zeros(self.n, bool)
        for s in group:
            if s in self.slot_vertices:
                member[self.slot_vertices[s]] = True
        mask[~member] = 0
        return mask, member & ~pin


def radial_hull(points, centre, parts):
    """Outermost hit of the ray from `centre` through each point on the union of `parts`."""
    pos = np.concatenate([p["pos"] for p in parts])
    offsets = np.cumsum([0] + [len(p["pos"]) for p in parts])
    tris = np.concatenate([p["tris"] + offsets[i] for i, p in enumerate(parts)])
    owner = np.concatenate([[p["slot"]] * len(p["tris"]) for p in parts])
    tree = bvh(pos, tris)
    hits = np.empty_like(points)
    slots = np.full(len(points), -1)
    for i, p in enumerate(points):
        d = p - centre
        length = np.linalg.norm(d)
        if length < 1e-9:
            hits[i] = p
            continue
        d /= length
        origin = centre + d * 1.0
        loc, _, index, _ = tree.ray_cast(Vector(origin), Vector(-d), 1.0)
        if loc is None:
            loc, _, index, _ = tree.find_nearest(Vector(p))
        hits[i] = loc
        slots[i] = owner[index]
    return hits, slots

# ---------------------------------------------------------------------------------- fitting


def fit_surface(body, start, parts_by_slot, group, smoothing, rings=RAMP_RINGS):
    """Move `group` regions toward their parts: smoothed nearest-point displacement, pinned outside."""
    mask, movable = body.mask(group, rings)
    V = start.copy()
    trees = {s: bvh(p["pos"], p["tris"]) for s, p in parts_by_slot.items() if s in group}
    for iterations in smoothing:
        disp = np.zeros_like(V)
        for s, tree in trees.items():
            sel = (body.owner == s) & movable
            if sel.any():
                disp[sel] = nearest(tree, V[sel])[0] - V[sel]
        disp = smooth_field(disp, body.edges, body.n, iterations)
        V = V + disp * mask[:, None]
    return V


def fit_shell(body, start, parts_by_slot, group, passes=3, rings=RAMP_RINGS):
    """Exact projection onto the part, then Taubin smoothing: the part's shape, without facets."""
    mask, movable = body.mask(group, rings)
    V = start.copy()
    trees = {s: bvh(p["pos"], p["tris"]) for s, p in parts_by_slot.items() if s in group}
    for k in range(passes):
        for s, tree in trees.items():
            sel = (body.owner == s) & movable
            if sel.any():
                V[sel] = V[sel] + (nearest(tree, V[sel])[0] - V[sel]) * mask[sel, None]
        V = taubin(V, body.edges, body.n, 6 if k < passes - 1 else 4, movable)
    return V


def fit_head(body, start, head, face, border=None, rings=HEAD_RAMP_RINGS):
    """Radial projection of head and face onto the outer hull of the original head, then smoothing.

    `border` fixes the vertices between head and face (body.face_border) at given positions, so a
    head from one file meets a face from any other file of the same sex.
    """
    group = (HEAD, FACE)
    mask, movable = body.mask(group, rings)
    V = start.copy()
    if border is not None:
        V[body.face_border] = border
        pinned = np.zeros(body.n, bool)
        pinned[body.face_border] = True
        mask = np.minimum(mask, np.clip(ring_distance(body.edges, body.n, pinned, rings) / rings, 0, 1))
        movable = movable & ~pinned
    centre = np.array(body.rig.layout["headCenter"])
    sel = np.nonzero(movable)[0]
    for k in range(2):
        hits, _ = radial_hull(V[sel], centre, [head, face])
        V[sel] = V[sel] + (hits - V[sel]) * mask[sel, None]
        V = taubin(V, body.edges, body.n, 5, movable)
    return V

# ---------------------------------------------------------------------------------- UV transfer


def islands_of(tris, n):
    parent = list(range(n))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for t in tris:
        a = find(int(t[0]))
        for v in t[1:]:
            b = find(int(v))
            if a != b:
                parent[b] = a
    return np.array([find(int(t[0])) for t in tris])


def textured_region(positions, normals, weights, faces, part):
    """Cut a region along the part's UV islands and give every corner its texel UV."""
    used = np.unique(faces)
    local = -np.ones(int(faces.max()) + 1, dtype=np.int64)
    local[used] = np.arange(len(used))
    F = local[faces]
    P, N, W = positions[used], normals[used], weights[used]
    n = len(P)
    island = islands_of(part["tris"], len(part["pos"]))
    ids = np.unique(island)
    trees = {i: (bvh(part["pos"], part["tris"][island == i]), np.nonzero(island == i)[0]) for i in ids}
    if len(ids) > 1:
        edges = edges_of(F)
        scores = np.zeros((n, len(ids)))
        for k, i in enumerate(ids):
            scores[:, k] = nearest(trees[i][0], P)[1]
        scores = smooth_field(scores, edges, n, 2)
        col = {i: k for k, i in enumerate(ids)}
        labels = clean_labels(ids[scores.argmin(1)], edges, n, iterations=3)
        F, face_island, created = cut(F, np.ones(len(F), bool), labels, lambda v, i: scores[v, col[i]], n)
        P, N, W = extend(P, created), extend(N, created), extend(W, created)
    else:
        face_island = np.full(len(F), ids[0])
    # one output vertex per (vertex, island)
    key = F * (int(ids.max()) + 1) + face_island[:, None]
    uniq, inverse = np.unique(key.reshape(-1), return_inverse=True)
    vert = uniq // (int(ids.max()) + 1)
    isl = uniq % (int(ids.max()) + 1)
    uvs = np.zeros((len(uniq), 2))
    for k, (v, i) in enumerate(zip(vert, isl)):
        tree, tri_ids = trees[i]
        loc, _, index, _ = tree.find_nearest(Vector(P[v]))
        t = part["tris"][tri_ids[index]]
        bary = barycentric(np.array(loc), *part["pos"][t])
        uvs[k] = bary @ part["uv"][t]
    normals = N[vert]
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    joints, wts = top4(W[vert])
    return {"positions": P[vert], "normals": normals, "uvs": uvs, "joints": joints, "weights": wts,
            "tris": inverse.reshape(-1, 3)}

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
        print(f"base body: {self.body.n} vertices, {len(self.body.faces)} faces ({time.time() - t:.1f}s)")
        self.base_positions = self.body.positions
        self.sets = {}
        self.borders = {}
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

    def set_geometry(self, set_index):
        if set_index not in self.sets:
            body = self.body
            parts = {p["slot"]: p for p in self.creator.parts(f"bodies/set-{set_index:02d}.glb").values()}
            torso_limbs = tuple(s for s in parts if s not in HEAD_GROUP + HANDS + FEET)
            V = fit_surface(body, self.base_positions, parts, torso_limbs, BODY_SMOOTHING)
            V = fit_shell(body, V, parts, FEET)
            self.sets[set_index] = V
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
        V = self.set_geometry(set_index)
        by_slot = {p["slot"]: p for p in parts.values() if p["slot"] not in RIGID}
        slots = set(by_slot)
        if rel.startswith("bodies/"):
            return V
        # keep-mode slots start from the skeleton-fitted body
        keep = {s for s in slots if s in HANDS + (NECK,) or (s in FEET and by_slot[s]["model"] in self.barefoot)}
        if keep:
            sel = np.isin(body.owner, list(keep))
            V = V.copy()
            V[sel] = self.base_positions[sel]
        if HEAD in slots or FACE in slots:
            sex = self.sex_of(rel, by_slot)
            head = by_slot.get(HEAD) or self.default_head(sex)["head"]
            face = by_slot.get(FACE) or self.default_head(sex)["face"]
            V = fit_head(body, V, head, face, self.border(sex))
        feet = tuple(s for s in slots if s in FEET and s not in keep)
        if feet:
            V = fit_shell(body, V, by_slot, feet)
        attire = tuple(s for s in slots if s not in HEAD_GROUP + HANDS + FEET)
        if attire:
            V = fit_surface(body, V, by_slot, attire, ATTIRE_SMOOTHING)
        return V

    DEFAULT_HEADS = {"male": "heads/male-s0-h00.glb", "female": "heads/female-s7-h22.glb"}

    def default_head(self, sex):
        return {p["name"]: p for p in self.creator.parts(self.DEFAULT_HEADS[sex]).values()}

    def border(self, sex):
        """Head/face border of the sex's default head: shared by every head of that sex."""
        if sex not in self.borders:
            head = self.default_head(sex)
            V = fit_head(self.body, self.base_positions, head["head"], head["face"])
            self.borders[sex] = V[self.body.face_border]
        return self.borders[sex]

    def sex_of(self, rel, by_slot):
        if rel.startswith("heads/"):
            return "female" if os.path.basename(rel).startswith("female") else "male"
        if FACE in by_slot:
            return self.face_sex.get(by_slot[FACE]["model"], "male")
        return "female" if self.file_set(rel) >= self.manifest["tables"]["femaleFromSet"] else "male"

    def face_sexes(self):
        sexes = {}
        for rel in source_files():
            if rel.startswith("heads/") and rel != "heads/neck.glb":
                sex = "female" if os.path.basename(rel).startswith("female") else "male"
                for part in self.creator.parts(rel).values():
                    if part["slot"] == FACE:
                        sexes.setdefault(part["model"], sex)
        return sexes

    def build_file(self, rel, names):
        """Writes the HD versions of the named nodes of meshes/<rel>.

        The fit uses every slot of the file, so pieces that come together (a robe, a head with
        its face) are fitted together even when another file is the one the manifest uses.
        """
        parts = self.creator.parts(rel)
        writer = GlbWriter(self.layout)
        body = self.body
        fitted = None
        for name, part in parts.items():
            if name not in names:
                continue
            slot = part["slot"]
            if slot in RIGID:
                mesh = subdivided_rigid(part)
                mode = "rigid"
            else:
                if fitted is None:
                    fitted = self.geometry_for(rel, parts)
                    normals = vertex_normals(fitted, body.faces)
                faces = body.faces[body.labels == slot]
                mesh = textured_region(fitted, normals, body.weights, faces, part)
                mode = self.mode_of(rel, part)
            writer.add_mesh(name, mesh, {"slot": slot, "partId": part["model"], "uv": "texels", "mode": mode,
                                         "source": f"meshes/{rel}"})
        out = os.path.join(CREATOR, OUT_SUBDIR, rel)
        writer.write(out)
        return {p["model"]: {"src": f"{OUT_SUBDIR}/{rel}", "node": name} for name, p in parts.items()}

    def mode_of(self, rel, part):
        s = part["slot"]
        if s in HANDS or s == NECK or (s in FEET and part["model"] in self.barefoot):
            return "keep"
        if s in (HEAD, FACE):
            return "head"
        if s in FEET:
            return "shell"
        return "body" if rel.startswith("bodies/") else "attire"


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
            if "partId" in extras:
                models[str(extras["partId"])] = {"src": f"{OUT_SUBDIR}/{rel}", "node": node["name"], "mode": extras["mode"]}
    missing = sorted(set(builder.manifest["models"]) - set(models), key=int)
    index = {
        "version": FORMAT_VERSION,
        "kind": "hd",
        "notes": "HD Character Creator parts built from the Quaternius base male by "
                 "scripts/blender/build_hd_creator_parts.py; do not hand-edit.",
        "base": "assets/characters/models/quarternius/base-characters/superhero-male.glb",
        "rig": {"soleY": builder.layout["soleY"], "scale": builder.layout["scale"]},
        "models": dict(sorted(models.items(), key=lambda kv: int(kv[0]))),
    }
    with open(os.path.join(CREATOR, INDEX_FILE), "w") as fh:
        json.dump(index, fh, indent=1)
        fh.write("\n")
    print(f"{INDEX_FILE}: {len(models)} models, {len(missing)} without an HD part")
    return missing


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", nargs="*", default=None, help="rebuild source files whose path contains one of these")
    parser.add_argument("--layout", default=None, help="rig layout JSON (default: run export-vpg-rig-layout.mjs)")
    args = parser.parse_args(argv)
    builder = Builder(args.layout)
    refs = referenced_nodes(builder.manifest)
    files = list(refs)
    if args.only:
        files = [f for f in files if any(o in f for o in args.only)]
    else:
        stale = os.path.join(CREATOR, OUT_SUBDIR)
        for folder, _, names in os.walk(stale):
            for name in names:
                rel = os.path.relpath(os.path.join(folder, name), stale).replace(os.sep, "/")
                if rel not in refs:
                    os.remove(os.path.join(folder, name))
    started = time.time()
    for k, rel in enumerate(files):
        t = time.time()
        builder.build_file(rel, refs[rel])
        print(f"[{k + 1}/{len(files)}] {rel} ({time.time() - t:.1f}s)", flush=True)
    write_index(builder)
    print(f"done in {time.time() - started:.0f}s")


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
