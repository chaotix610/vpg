"""Build the HD Character Creator parts from the Quaternius base male.

The classic Character Creator draws wrestlers from 1,701 low-poly parts extracted from the
original game (public/assets/characters/creator/meshes/). Each part fills one of 28 slots
(pelvis, upper_body, left_hand, face, hat, extra_0 ...) and is textured by a composed slot
tile whose UVs are in the original texel units. This script makes an HD counterpart for every
one of those parts from public/assets/characters/models/quarternius/base-characters/
superhero-male.glb, so the HD creator draws the same wrestlers, with the same textures, on a
smooth five-finger, five-toe body that is skinned with real weights to VPG Rig 2.0.

How a part is made
  1. Space. Everything is built where the classic parts are, so a wrestler has the original's
     size and outline. Hands, bare feet, arms and lower legs keep the Quaternius shape and are
     moved onto the original's shoulder and hip joints (fingers are shortened). Torso, neck and
     head lie on the classic surface itself. hd-models.json hands the joints to the runtime
     (rig.heads), which builds the HD skeleton from them.
  2. Regions. The welded body is cut into slot regions along the borders the classic parts show,
     plus level cuts at ankles, wrists and waist. The first cut is good enough to fit the body;
     the second one goes by where the skin then lies. Men and women differ in the border between
     pelvis and thighs only, so parts of any build meet along the same edges. The head region
     runs down the neck to the collar as in the original; the neck part is only the throat below
     the jaw.
  3. Fitting.
       body    rays from the torso's axis put every point on the build's classic surface, whose
               facets are then averaged away over about 3 cm of skin; the thighs pass into that
               shape towards the hips. Arms and legs take on the build's girth: a man's
               cross-sections are scaled by classic build / classic default build, a woman's
               skin moves to the classic shape by a smoothed distance;
       attire  stands off the body as far as the classic piece stands off its classic build;
               trouser legs have the classic outline from the knee down; layers modelled over a
               leg become a second layer that swings with the thigh;
       garment (skirts, robes, coats) the classic panels on the legs and the strips between them
               become one shell with the classic outline, seen from the body's axis, that swings
               with both legs; hips and legs under it are fitted as if it were not there;
       boot    the classic boot, subdivided, on a flat edged sole, its collar on the HD ankle
               (rig.bootShaft tells the runtime how far to widen the lower leg above it);
       head    the outer hull of the classic head and face, smoothed, from the crown to the
               original's neck opening; the lips, which would fold over, are spread out first;
       keep    hands, fingers and bare feet keep the Quaternius shape; the throat follows the jaw.
  4. UVs. A point of the torso or the hips looks up its texel where it is, along a ray from the
     torso's axis; one of an arm or a leg at the same place along the classic limb. Borders are
     matched to where one classic part covers the next (Builder.border_matched), and free ends
     are squeezed onto the classic part. Triangles are cut exactly along the classic UV seams, so
     none spans one. UVs stay in the original texel units. The throat is unwrapped over the neck
     tile, which the runtime paints.
  5. Hats and other extras (slots 21 and 25-27) have no body region: the original mesh gets two levels
     of Catmull-Clark subdivision, keeps its distance from the skin and is rigidly skinned.
     Hats keep the original's size, or the head would come through them.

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


def neighbour_sum(values, edges, n, pull=None):
    a, b = np.concatenate([edges[:, 0], edges[:, 1]]), np.concatenate([edges[:, 1], edges[:, 0]])
    weigh = 1.0 if pull is None else np.concatenate([pull, pull])
    return np.stack([np.bincount(a, weights=values[b, k] * weigh, minlength=n) for k in range(values.shape[1])], 1)


def closeness(positions, edges):
    """A pull per edge for smooth_field(): the shorter, the stronger.

    Where the regions were cut, edges of a millimetre lie next to edges of centimetres. A field
    that moves points has to be nearly the same at both ends of the short ones, or triangles flip.
    """
    return 1 / (np.linalg.norm(positions[edges[:, 0]] - positions[edges[:, 1]], axis=1) + 2e-4)


def smooth_field(values, edges, n, iterations, movable=None, lam=0.5, pull=None):
    degree = np.bincount(edges.ravel(), None if pull is None else np.repeat(pull, 2), minlength=n).astype(np.float64)[:, None]
    alone = degree[:, 0] == 0  # points that none of the edges reach keep their value
    degree[alone] = 1
    values = values.astype(np.float64)
    squeeze = values.ndim == 1
    if squeeze:
        values = values[:, None]
    for _ in range(iterations):
        step = lam * (neighbour_sum(values, edges, n, pull) / degree - values)
        step[alone] = 0
        if movable is not None:
            step[~movable] = 0
        values = values + step
    return values[:, 0] if squeeze else values


def unfold(positions, faces, n, movable, rounds=40):
    """Draws points of triangles that face into the body towards their neighbours until none does."""
    edges, V = edges_of(faces), positions.copy()
    for _ in range(rounds):
        normal = np.cross(V[faces[:, 1]] - V[faces[:, 0]], V[faces[:, 2]] - V[faces[:, 0]])
        around = np.stack([np.bincount(faces.T.ravel(), np.tile(normal[:, k], 3), minlength=n) for k in range(3)], 1)
        for _ in range(3):
            around = around + neighbour_sum(around, edges, n)
        folded = faces[(normal * around[faces].sum(1)).sum(1) < 0]
        touched = np.zeros(n, bool)
        touched[folded] = True
        touched &= movable
        if not touched.any():
            break
        V = smooth_field(V, edges, n, 1, touched, 0.7)
    return V


def untangled(directions, faces, movable, rounds=8):
    """Spreads the points around folds, like the lips, until every place is seen from the middle once.

    Points of unit length. The wider the fold, the more of its surroundings give way.
    """
    edges, n, out = edges_of(faces), len(directions), directions.copy()
    for rings in range(2, 2 + rounds):
        corners = out[faces]
        folded = np.einsum("ij,ij->i", np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), corners.sum(1)) <= 0
        if not folded.any():
            break
        region = np.zeros(n)
        region[faces[folded]] = 1
        for _ in range(rings):
            region += neighbour_sum(region[:, None], edges, n)[:, 0]
        out = unit(smooth_field(out, edges, n, 150, (region > 0) & movable))
    return out


def kernel(positions, faces, sel, reach):
    """Weights that average a field over the skin within about `reach` metres of each vertex of `sel`.

    Unlike smoothing along edges this does not depend on the mesh, which is much finer where the
    regions were cut.
    """
    area = np.linalg.norm(np.cross(positions[faces[:, 1]] - positions[faces[:, 0]], positions[faces[:, 2]] - positions[faces[:, 0]]), axis=1)
    share = np.zeros(len(positions))
    for k in range(3):
        share += np.bincount(faces[:, k], weights=area, minlength=len(positions))
    P = positions[sel]
    square = (P * P).sum(1)
    weights = np.exp(-np.maximum(square[:, None] + square[None] - 2 * P @ P.T, 0) / (2 * reach * reach)) * share[sel]
    return weights / weights.sum(1, keepdims=True)


def rounded(values, weights):
    """A field without the original's facets: averaged, with most of what that took off put back."""
    low = weights @ values
    return low + weights @ (values - low)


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


def section_bounds(pos, tris, axis, at):
    """Bounding box of a mesh's cross-section at coordinate `at` of `axis`."""
    e = edges_of(tris)
    a, b = pos[e[:, 0]], pos[e[:, 1]]
    cross = (a[:, axis] - at) * (b[:, axis] - at) < 0
    if not cross.any():
        return None
    a, b = a[cross], b[cross]
    q = a + (b - a) * ((at - a[:, axis]) / (b[:, axis] - a[:, axis]))[:, None]
    return q.min(0), q.max(0)


def section_centre(pos, tris, axis, at):
    box = section_bounds(pos, tris, axis, at)
    return None if box is None else (box[0] + box[1]) / 2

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


class Torso(Limb):
    """The classic crotch hangs lower than the Quaternius one; only the middle is moved."""
    SINK = 0.06

    def __init__(self, *args, hd_hips, classic_hips, **options):
        """The `hips` meshes are the torso with the thighs: between the legs it has no sides of its own."""
        super().__init__(*args, **options)
        # Half the width, the depth in front of the axis and the depth behind it, classic : HD.
        own = self.extents(hd_hips, self.at, self.hd_centre)
        self.stretch = self.extents(classic_hips, self.slide(self.at), self.classic_centre) / own

    def extents(self, mesh, at, centre):
        rows = []
        for t, c in zip(at, centre):
            lo, hi = section_bounds(mesh[0], mesh[1], 1, t)
            rows.append([(hi[0] - lo[0]) / 2, hi[2] - c[2], c[2] - lo[2]])
        rows = np.array(rows)
        for _ in range(6):
            rows[1:-1] = (rows[:-2] + 2 * rows[1:-1] + rows[2:]) / 4
        return rows

    @staticmethod
    def middle(points):
        """1 between the legs, fading out towards the hips and the waist."""
        return (1 - smoothstep(0.02, 0.13, np.abs(points[:, 0]))) * (1 - smoothstep(0.84, 1.0, points[:, 1]))

    def to_classic(self, points):
        """The same place across and through the body, not just the same direction from its axis."""
        out = super().to_classic(points)
        t = self.coordinate(points)
        wide, front, back = (np.interp(t, self.at, self.stretch[:, k]) for k in range(3))
        centre = self.centre(self.classic_centre, t)[:, 2]
        deep = out[:, 2] - centre
        out[:, 0] *= wide
        out[:, 2] = centre + deep * np.where(deep > 0, front, back)
        out[:, 1] -= self.SINK * self.middle(points)
        return out

    def texture_origin(self, classic_points):
        """Between the legs the texture is looked up straight from the front and the back: rays
        from the axis would hit the sides of the narrow classic crotch."""
        out = self.classic_origin(classic_points)
        out[:, 0] += (classic_points[:, 0] - out[:, 0]) * (1 - smoothstep(0.86, 0.98, classic_points[:, 1]))
        return out


class HeadSpace:
    """The classic head, at its own size, a little higher so that some throat shows under the jaw.

    The neck is stretched for it; its lower end stays on the original's collar.
    """
    LIFT = 0.012
    # Quaternius height -> classic height of the same feature (neck base, chin, eyes, crown).
    MARKS = np.array([[1.40, 1.370], [1.515, 1.487], [1.625, 1.638], [1.737, 1.755]])
    # The Quaternius head is shallower and sits further back.
    DEPTH, SHIFT_Z = 0.92, -0.020

    def __init__(self, layout):
        self.origin = np.array(layout["headCenter"])

    def to_hd(self, points):
        out = points.copy()
        out[:, 1] += self.LIFT * np.maximum(smoothstep(1.507, 1.575, points[:, 1]), smoothstep(0.02, 0.06, points[:, 2]))
        return out

    def to_classic(self, points):
        """The place on the classic head for a point of the Quaternius one."""
        out = points.copy()
        out[:, 1] = np.interp(points[:, 1], self.MARKS[:, 0], self.MARKS[:, 1])
        out[:, 2] = (points[:, 2] - self.SHIFT_Z) / self.DEPTH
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
        """The middle of the skull; for the neck below it, a point further down its axis."""
        out = np.repeat(self.origin[None], len(classic_points), 0)
        y, z = classic_points[:, 1], classic_points[:, 2]
        out[:, 1] -= 0.8 * np.maximum(1.575 - y, 0) * (1 - smoothstep(0.01, 0.05, z))
        return out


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
    """The Quaternius male, welded, cut into slot regions and set on the original's joints.

    `source` holds the points of the Quaternius body itself, `positions` the same points on the
    undressed default build: arms and legs moved onto the original's shoulders and hips as they
    are, everything between and above them on the original's surface.
    """

    # HD coordinate -> classic coordinate of the same landmark (see Limb).
    TORSO_MARKS = ((0.80, 0.79), (0.932, 0.935), (1.062, 1.080), (1.15, 1.17), (1.295, 1.296), (1.40, 1.43), (1.47, 1.50), (1.50, 1.54))
    LEG_MARKS = ((0.0, 0.0), (0.10, 0.12), (0.30, 0.31), (0.50, 0.52), (0.75, 0.765), (0.95, 0.95))
    ARM_MARKS = ((0.203, 0.218), (0.444, 0.487), (0.678, 0.705), (0.79, 0.814))
    # Region borders with a fixed place on the HD body.
    ANKLE_Y = 0.105
    WRIST_X = 0.668
    WAIST_Y = 1.062
    CROTCH_Y = 0.862
    LEG_GAP = 0.03  # least distance of the inner thighs from the middle, if they were that far apart
    NECK_CENTRE_Z = -0.045
    LEG_FORWARD = 0.02
    # The neck opening of the original's torso, from the back to the front of the left side: the head
    # part starts there. Women's heads include more of the shoulders.
    COLLARS = {"male": ((0.0, 1.477, -0.098), (0.05, 1.477, -0.098), (0.089, 1.507, -0.028), (0.079, 1.507, 0.011), (0.04, 1.470, 0.081), (0.0, 1.458, 0.088)),
               "female": ((0.0, 1.487, -0.098), (0.05, 1.487, -0.088), (0.100, 1.462, -0.048), (0.095, 1.455, 0.011), (0.03, 1.440, 0.048), (0.0, 1.436, 0.052))}
    # The Quaternius fingers are long for the chunky classic builds: shortened with their joints.
    FINGER_LENGTH, FINGER_GIRTH, THUMB_LENGTH = 0.74, 1.08, 0.84

    def __init__(self, rig, creator, default_set=0):
        self.rig, self.creator, self.default_set = rig, creator, default_set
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
        self.source, self.heads = self.shorten_fingers(V, dense, heads)
        self.head_space = HeadSpace(rig.layout)
        self.uncut = self.source, self.faces, self.weights, self.heads
        own = self.make_limbs(default_set)
        self.limbs = self.make_limbs(0)
        self.make_regions(0)
        self.limbs = own
        self.place()

    def cut_again(self, positions):
        """Cuts the regions a second time, by where the skin lies on the default build (`positions`).

        The first cut only knows roughly where a point of the hips will end up; it is enough to fit
        the body, which does not depend on those borders.
        """
        self.source, self.faces, self.weights, self.heads = self.uncut
        self.make_regions(self.default_set, positions[:len(self.source)])
        self.place()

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

    def make_limbs(self, set_index):
        """The axes of torso, arms and legs, on the Quaternius body and on a classic build."""
        V, F, creator = self.source, self.faces, self.creator
        groups = np.array([bone_group(b) for b in self.rig.bones])
        names = ("torso", "leg_l", "leg_r", "arm_l", "arm_r", "hand_l", "hand_r", "neck", "head")
        self.group_names = names
        self.group_weights = np.stack([self.weights[:, groups == g].sum(1) for g in names], 1)
        main = self.group_weights.argmax(1)
        base = {p["slot"]: p for p in creator.parts(f"bodies/set-{set_index:02d}.glb").values()}

        def limb(cls, name, axis, slots, marks, span, **kw):
            faces = F[(main[F] == names.index(name)).all(1)]
            pos, tris, _ = merged([base[s] for s in slots])
            return cls(name, axis, slots, marks, span, (V, faces), (pos, tris), **kw)

        trunk = F[np.isin(main[F], [names.index(n) for n in ("torso", "leg_l", "leg_r")]).all(1)]
        hips = {"hd_hips": (V, trunk), "classic_hips": merged([base[s] for s in (1, 22, 2, 23, 3, 24, 7, 14)])[:2]}
        return [
            limb(Torso, "torso", 1, (1, 22, 2, 23, 3, 24), self.TORSO_MARKS, (0.86, 1.34), centred=True, **hips),
            limb(Limb, "leg_l", 1, (7, 6), self.LEG_MARKS, (0.12, 0.76)),
            limb(Limb, "leg_r", 1, (14, 13), self.LEG_MARKS, (0.12, 0.76)),
            limb(Limb, "arm_l", 0, (12, 11), self.ARM_MARKS, (0.23, 0.66)),
            limb(Limb, "arm_r", 0, (19, 16), self.ARM_MARKS, (0.23, 0.66), sign=-1.0),
        ]

    @property
    def limb_of(self):
        """Slot -> the limb it belongs to."""
        return {s: limb for limb in self.limbs for s in limb.slots}

    # -- regions
    def trap_height(self, P):
        """Height above the collar: the border between the neck and the torso."""
        return P[:, 1] - (1.505 - 0.35 * (P[:, 2] + 0.11))

    def make_regions(self, set_index, placed=None):
        """Cuts the body into slots, by the borders between the parts of a classic build.

        `placed` holds the points in the original's space, once they are known. Knees and elbows
        keep the borders of the first cut, which is the same for both sexes: some shorts exist in
        a man's size only, and have to meet a woman's calves.
        """
        creator, V, F = self.creator, self.source, self.faces
        n = len(V)
        edges = edges_of(F)
        base = {p["slot"]: p for rel in (f"bodies/set-{set_index:02d}.glb", "heads/male-s0-h00.glb", "heads/neck.glb") for p in creator.parts(rel).values()}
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
        matched = sum(limb_w[:, k:k + 1] * (limb.to_classic(V) if placed is None or limb.name.startswith("arm") else placed)
                      for k, limb in enumerate(self.limbs))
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
        sharp = smooth_field(scores[:, body_cols], edges, n, 2)
        scores[:, body_cols] = smooth_field(scores[:, body_cols], edges, n, 10)
        if placed is None:
            self.common = scores[:, body_cols]
        else:
            for s in (1, 22, 7, 14):  # the border at the front of the hips has corners
                scores[:, col[s]] = sharp[:, body_slots.index(s)]
            x, y = np.abs(V[:, 0]), V[:, 1]
            joint = np.maximum((1 - smoothstep(0.62, 0.70, y)), smoothstep(0.30, 0.36, x))[:, None]
            scores[:, body_cols] = scores[:, body_cols] * (1 - joint) + self.common * joint
        # The waistband is level. Between the legs the pelvis ends at the crotch, along a line that
        # rises to the front and falls to the back, instead of running down the inner thighs. In
        # front of it the original's own border counts: the strip between the thighs.
        P, B, A, C, L, R = (col[s] for s in (1, 22, 2, 23, 7, 14))
        x, y, z = V.T
        pelvis = scores[:, [P, B]].min(1)
        thigh = scores[:, [L, R]].min(1)
        line = self.CROTCH_Y + 0.4 * np.clip(np.abs(x) - 0.015, 0, 0.08) * (2 * smoothstep(-0.06, 0.03, z) - 1)
        inner = (1 - smoothstep(0.05, 0.10, np.abs(x))) * (1 - smoothstep(0.92, 0.96, y))
        lead, above = thigh - pelvis, 0.5 * (y - line)
        above += (np.minimum(lead, above) - above) * smoothstep(-0.03, 0.03, z)
        lead = (1 - inner) * lead + inner * above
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
        centre = np.repeat(self.head_space.origin[None], len(P), 0)
        on_hull, hit_slot = radial_hull(P, centre, [base[HEAD], base[FACE]])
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
        self.source, self.created = extend(V, created), created
        self.weights = extend(self.weights, created)
        self.limb_weights = extend(limb_w, created)
        self.off_throat = extend(-throat, created)  # how far a point is outside the throat
        self.n = len(self.source)
        self.edges = edges_of(self.faces)
        self.member = {s: np.zeros(self.n, bool) for s in slots}
        for s in slots:
            self.member[s][np.unique(self.faces[self.labels == s])] = True
        self.face_border = np.nonzero(self.member[HEAD] & self.member[FACE])[0]
        self.above_collar = self.member[HEAD] | self.member[FACE] | self.member[NECK]
        # Where head and neck meet the torso.
        self.collar = self.above_collar & np.any([m for s, m in self.member.items() if s not in HEAD_GROUP], axis=0)
        # The top of the torso, with the skin around it that shows which way is out there.
        self.shoulders = ~self.above_collar & (self.trap_height(self.source) > -0.075)
        self.around_collar = self.faces[~np.isin(self.labels, HEAD_GROUP) & self.shoulders[self.faces].any(1)]

    def place(self):
        """Sets the joints, and how every point finds its place in the original's space."""
        index, own, classic = self.rig.index, self.heads, self.rig.heads
        self.shift = {}
        for side in "lr":
            arm, leg = (classic[index[b + side]] - own[index[b + side]] for b in ("upperarm_", "thigh_"))
            # The original's legs are thicker in front of the joint than behind it.
            self.shift["arm_" + side], self.shift["leg_" + side] = arm, leg * [0, 0, 1] + [0, 0, self.LEG_FORWARD]
        torso = self.limbs[0]
        self.heads = own.copy()
        for i, name in enumerate(self.rig.bones):
            limb = bone_group(name).replace("hand", "arm")
            if limb in self.shift:
                self.heads[i] += self.shift[limb]
            elif abs(own[i, 0]) > 0.5:  # helpers in the hands
                self.heads[i] += self.shift["arm_l" if own[i, 0] > 0 else "arm_r"]
            elif name.startswith("spine"):
                self.heads[i] = [0, torso.slide(own[i, 1:2])[0], classic[i, 2]]
            elif name == "Head":  # the original nods about the middle of the skull
                self.heads[i] = [0, own[i, 1], classic[i, 2]]
            elif name == "neck_01" or name.startswith("clavicle"):
                self.heads[i] = classic[i]
        self.classic = {limb.name: limb.to_classic(self.source) for limb in self.limbs[1:]}
        # The torso is seen from its axis without the folds of the Quaternius muscles. The points
        # of the cuts follow their edges: smoothed themselves, their thin triangles would drift.
        n = len(self.uncut[0])
        moves = self.limb_weights[:n, 0] > 0.01
        inside = edges_of(self.uncut[1])
        inside = inside[moves[inside].all(1)]
        # Its shoulders reach the original's neck opening, which is not the same for women.
        points = torso.to_classic(self.source)
        smooth = extend(smooth_field(points[:n], inside, n, 8, moves), self.created)
        # no point crosses the level cut at the waist
        level = smoothstep(0.0, 0.05, np.abs(self.source[:, 1] - self.WAIST_Y))
        smooth[:, 1] = points[:, 1] + (smooth - points)[:, 1] * level
        self.trunk = {sex: self.seat_collar(smooth, sex, 0.17) for sex in self.COLLARS}
        self.reference, self.kernels = {}, {}
        y = self.source[:, 1]
        self.groin = np.nonzero((self.limb_weights[:, :3].sum(1) > 0.5) & (y > 0.60) & (y < 1.10))[0]
        self.groin_fade = (smoothstep(0.66, 0.76, y) * (1 - smoothstep(0.96, 1.04, y)))[self.groin]
        self.hip = smoothstep(0.46, 0.80, y)  # how far a leg takes on the original's shape
        self.crotch = np.linalg.norm(self.source - [0, self.CROTCH_Y, -0.02], axis=1) < 0.12
        self.groin_kernel = kernel(self.source, self.faces, self.groin, 0.036)
        # How far a build may move the skin: nothing at the shared wrists and ankles.
        P0 = self.source
        self.freedom = (smoothstep(self.ANKLE_Y, self.ANKLE_Y + 0.10, P0[:, 1]) *
                        (1 - smoothstep(self.WRIST_X - 0.10, self.WRIST_X, np.abs(P0[:, 0]))))
        self.below_collar = smoothstep(0.0, 0.09, -self.trap_height(P0))

    def classic_points(self, limb, sex):
        """Every point of the body at the matching place along a limb of the original."""
        return self.trunk[sex] if limb.name == "torso" else self.classic[limb.name]

    def seat_collar(self, positions, sex, reach=0.075):
        """Draws the top of a torso, down to `reach` below the collar, onto the original's neck opening."""
        half = np.array(self.COLLARS[sex])
        loop = np.concatenate([half, half[-2:0:-1] * [-1, 1, 1]])
        middle = np.array([0.0, 0.0, half[:, 2].mean()])
        around = lambda p: np.arctan2(p[:, 0] - middle[0], p[:, 2] - middle[2])
        at = np.linspace(-np.pi, np.pi, 72, endpoint=False)
        order = np.argsort(around(loop))
        rows = np.stack([np.interp(at, around(loop)[order], loop[order, k], period=2 * np.pi) for k in range(3)], 1)
        for _ in range(12):
            rows = (np.roll(rows, 1, 0) + 2 * rows + np.roll(rows, -1, 0)) / 4
        ring = np.nonzero(self.collar)[0]
        own = around(self.source[ring] - [0, 0, self.NECK_CENTRE_Z - middle[2]])
        move = np.zeros((self.n, 3))
        move[ring] = np.stack([np.interp(own, at, rows[:, k], period=2 * np.pi) for k in range(3)], 1) - positions[ring]
        near = ~self.above_collar & (self.trap_height(self.source) > -reach)
        inside = self.edges[(~self.above_collar | self.collar)[self.edges].all(1)]
        return positions + smooth_field(move, inside, self.n, 400, near, 0.9, closeness(self.source, inside))

    def eased_to_collar(self, V, near=0.006, reach=0.020):
        """Lays the skin right below the collar out from the collar's own line.

        Some of its points are only a millimetre away from that line on the Quaternius body. Moved like
        their surroundings they would end up on its other side, and their triangles would face inwards.
        """
        rim = self.edges[self.collar[self.edges].all(1)]
        used = np.concatenate([np.sort(self.faces[~np.isin(self.labels, HEAD_GROUP)][:, k], 1) for k in ([0, 1], [1, 2], [2, 0])])
        rim = rim[np.isin(rim @ [self.n, 1], used @ [self.n, 1])]
        sel = np.nonzero(~self.above_collar & (self.trap_height(self.source) > -0.06))[0]
        a, b = self.source[rim[:, 0]], self.source[rim[:, 1]]
        along = np.clip(((self.source[sel][:, None] - a) * (b - a)).sum(2) / ((b - a) ** 2).sum(1), 0, 1)
        away = np.linalg.norm(self.source[sel][:, None] - (a + (b - a) * along[..., None]), axis=2)
        nearest_rim = away.argmin(1)
        own = np.arange(len(sel))
        t, away = along[own, nearest_rim][:, None], away[own, nearest_rim]
        ends = rim[nearest_rim]
        foot = V[ends[:, 0]] * (1 - t) + V[ends[:, 1]] * t
        # the slope of the skin a little further out, averaged along the collar
        out = (away > reach / 2) & (away < 2 * reach)
        slope = (V[sel] - foot)[out] / away[out, None]
        share = np.exp(-(np.linalg.norm(foot[:, None] - foot[out][None], axis=2) / 0.012) ** 2 / 2)
        slope = share @ slope / share.sum(1)[:, None]
        blend = smoothstep(near, reach, away)[:, None]
        moved = V.copy()
        moved[sel] = V[sel] * blend + (foot + slope * away[:, None]) * (1 - blend)
        return moved

    def waist_level(self):
        return float(self.limbs[0].slide(np.array([self.WAIST_Y]))[0])

    def limb_rays(self, limb, sex="male"):
        """Per limb: the vertices it moves, their classic points, and the way out from its axis."""
        if (limb.name, sex) not in self.reference:
            k = self.limbs.index(limb)
            sel = np.nonzero(self.limb_weights[:, k] > 0.01)[0]
            P, classic = self.source[sel], self.classic_points(limb, sex)[sel]
            origin = limb.classic_origin(classic)
            if limb.name.startswith("leg"):  # the thigh's axis goes on up to the hip joint
                origin[:, 1] = np.clip(classic[:, 1], origin[:, 1], 0.93)
            own = P - limb.hd_origin(P)
            direction = unit(classic - origin)
            self.reference[limb.name, sex] = {"sel": sel, "classic": classic, "origin": origin, "outward": direction,
                                              "direction": direction if limb.name == "torso" else unit(own),
                                              "radius": np.linalg.norm(own, axis=1), "weight": self.limb_weights[sel, k],
                                              "edges": self.edges[np.isin(self.edges, sel).all(1)]}
        return self.reference[limb.name, sex]

    ROUNDING = 0.030  # metres: rounds the facets off, keeps the edge of the chest

    def limb_kernel(self, limb, sex):
        """What rounds off the original's facets on a limb."""
        if (limb.name, sex) not in self.kernels:
            self.kernels[limb.name, sex] = kernel(self.classic_points(limb, sex), self.faces, self.limb_rays(limb, sex)["sel"], self.ROUNDING)
        return self.kernels[limb.name, sex]

    def limb_radii(self, limb, parts, sex="male", also=()):
        """Classic radius of `parts` (slot -> part) around the limb at each of its vertices."""
        rays = self.limb_rays(limb, sex)
        tree = bvh(*merged([parts[s] for s in limb.slots + also if s in parts])[:2])
        hits, face = cast_inward(tree, rays["origin"], rays["outward"])
        return np.where(face >= 0, np.linalg.norm(hits - rays["origin"], axis=1), np.nan)

    def over_limb(self, limb, values, smoothing):
        """Smooths a field over a limb's vertices; nan entries take their neighbours' values."""
        rays = self.limb_rays(limb)
        full = np.zeros((self.n,) + values.shape[1:])
        full[rays["sel"]] = self.fill(rays["sel"], values) if values.ndim == 1 else values
        return smoothing(full, rays["edges"], self.n)[rays["sel"]]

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


def radial_hull(points, origin, parts):
    """Outermost hit of the ray from each point's `origin` through it on the union of `parts`."""
    pos, tris, owner = merged(parts)
    tree = bvh(pos, tris)
    hits, face = cast_inward(tree, origin, unit(points - origin), 1.0)
    missed = np.nonzero(face < 0)[0]
    if len(missed):
        hits[missed], _, face[missed] = nearest(tree, points[missed])
    return hits, owner[face]

# ---------------------------------------------------------------------------------- fitting

# The hips are the pelvis and the thighs together, whichever stands out further.
# The ends of the trunk's parts that no other part of the trunk joins (see Builder.border_matched).
TRUNK_ENDS = {1: (-1,), 22: (-1,), 2: (), 23: (), 3: (1,), 24: (1,)}
HIPS = {"torso": (7, 14), "leg_l": (22,), "leg_r": (1,)}
FEMALE_SMOOTHING, BUILD_SMOOTHING, ATTIRE_SMOOTHING = 24, 16, 5


def fit_build(body, parts, base, sex):
    """The body of one build, up to the collar.

    The torso lies on the classic build's own surface, rounded, so it has the original's size and
    outline. Arms and legs keep the Quaternius shape with the build's girth: a man's cross-sections
    are scaled by how much the classic build differs from the classic default build, a woman's skin
    moves by the smoothed distance to the classic shape. Towards the hips the thighs pass into the
    original's shape too.
    """
    V, total, female = np.zeros((body.n, 3)), np.zeros(body.n), sex == "female"
    for limb in body.limbs:
        rays = body.limb_rays(limb, sex)
        sel = rays["sel"]
        classic = body.limb_radii(limb, parts, sex)
        outline = body.limb_radii(limb, parts, sex, HIPS[limb.name]) if limb.name in HIPS else classic
        surface = rounded(body.fill(sel, outline), body.limb_kernel(limb, sex))
        surface = rays["origin"] + rays["outward"] * surface[:, None]
        if limb.name == "torso":
            at = surface
        else:
            if female:
                by = classic - np.linalg.norm(rays["classic"] - rays["origin"], axis=1)
            else:
                ratio = np.clip(classic / body.limb_radii(limb, base), 0.65, 1.8)
                by = (ratio - 1) * rays["radius"]
                # The classic default is itself thicker than the Quaternius body, so scaling alone
                # leaves the big men short of their classic girth.
                by += smoothstep(1.05, 1.35, ratio) * np.maximum(classic - rays["radius"] - by, 0)
            smoothing = FEMALE_SMOOTHING if female else BUILD_SMOOTHING
            by = body.over_limb(limb, by, lambda *f: smooth_field(*f, smoothing))
            at = body.source[sel] + body.shift[limb.name] + rays["direction"] * (by * body.freedom[sel])[:, None]
            if limb.name.startswith("leg"):
                y, hip = body.source[sel, 1], body.hip[sel, None]
                at = at * (1 - hip) + surface * hip
                at[:, 1] -= Torso.SINK * Torso.middle(body.source[sel]) * smoothstep(0.60, 0.86, y)
        weight = rays["weight"]
        if limb.name == "torso":  # the thighs begin below the hip bone, not in a fold along the groin
            x, y = np.abs(body.source[sel, 0]), body.source[sel, 1]
            weight = np.maximum(weight * (1 - smoothstep(0.02, 0.07, x) * (1 - smoothstep(0.84, 0.97, y))), 1e-4)
        V[sel] += at * weight[:, None]
        total[sel] += weight
    V /= np.maximum(total, 1e-9)[:, None]
    # no fold between belly and thighs
    groin = V[body.groin]
    V[body.groin] = groin + (rounded(groin, body.groin_kernel) - groin) * body.groin_fade[:, None]
    # The legs keep to their own side, as far apart at the crotch as they were: pressed together
    # there, the skin between them would tear open when they part.
    for sign in (1, -1):
        own = body.source[:, 0] * sign > 0
        V[own, 0] = sign * np.maximum(V[own, 0] * sign, np.minimum(body.source[own, 0] * sign, body.LEG_GAP))
    return unfold(V, body.faces, body.n, body.crotch)


def open_ends(part, below):
    """Points along the edges of a part that no second triangle joins, under a height."""
    pos = np.round(part["pos"], 4)
    _, first, inverse = np.unique(pos, axis=0, return_index=True, return_inverse=True)
    F = inverse.reshape(-1)[part["tris"]]
    pairs, count = np.unique(np.sort(np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]), 1), axis=0, return_counts=True)
    ends = pos[first][pairs[count == 1]]
    ends = ends[(ends[..., 1] < below).all(1)]
    return np.concatenate([ends[:, 0] + (ends[:, 1] - ends[:, 0]) * t for t in np.linspace(0, 1, 9)]) if len(ends) else np.empty((0, 3))


def down_to_hem(points, limb, part, top=0.30):
    """Lower legs, in the original's space, drawn out over the boots to the hem of the trousers `part`."""
    hem = open_ends(part, 0.2)
    if not len(hem):
        return points
    low = float(limb.slide(np.array([Body.ANKLE_Y]))[0])
    angle = lambda p: np.arctan2(*((p - limb.classic_origin(p))[:, k] for k in (0, 2)))
    order = np.argsort(angle(hem))
    edge = np.interp(angle(points), angle(hem)[order], hem[order, 1], period=2 * np.pi) + 0.002
    out = points.copy()
    out[:, 1] = np.where(points[:, 1] < top, top + (points[:, 1] - top) * (top - np.minimum(edge, low)) / (top - low), points[:, 1])
    return out


def fit_attire(body, start, parts, build_parts, sex, trousers=False):
    """Lets costume pieces stand off the body as far as the classic pieces stand off its build.

    Differences of a few millimetres are ignored, so tights stay on the skin and meet the parts
    next to them; loose clothes keep their hems, which hang free over boots and hands. Tops and
    trousers come from different files; the runtime closes the waist between them.
    From the knee down `trousers` take the original's own outline, which hides the shape of the calf.
    """
    member = np.zeros(body.n, bool)
    for s in parts:
        member |= body.member[s]
    inside = body.edges[member[body.edges].all(1)]
    away = np.zeros((body.n, 3))
    for limb in body.limbs:
        if not any(s in parts for s in limb.slots):
            continue
        rays = body.limb_rays(limb, sex)
        dressed = {s: parts.get(s) or build_parts.get(s) for s in limb.slots}
        off = body.limb_radii(limb, {s: p for s, p in dressed.items() if p}, sex) - body.limb_radii(limb, build_parts, sex)
        off = np.clip(body.fill(rays["sel"], off), -0.012, 0.35)
        full = np.zeros(body.n)
        full[rays["sel"]] = off * smoothstep(0.004, 0.014, np.abs(off))
        full = smooth_field(full, inside, body.n, ATTIRE_SMOOTHING)
        away[rays["sel"]] += rays["direction"] * (full[rays["sel"]] * rays["weight"])[:, None]
    away *= (member * smoothstep(0.0, 0.05, -body.trap_height(body.source)))[:, None]
    V = start + away
    # Loose cloth does not show the muscles under it. It is smoothed along the way it stands
    # off only, because a point that slid along the surface would take its texture with it.
    stand = np.linalg.norm(away, axis=1)
    direction = away / np.maximum(stand, 1e-9)[:, None]
    relief = ((taubin(V, inside, body.n, 14, member) - V) * direction).sum(1)
    V = V + direction * (relief * smoothstep(0.004, 0.016, stand))[:, None]
    for limb in body.limbs if trousers else ():
        if not limb.name.startswith("leg"):
            continue
        rays = body.limb_rays(limb, sex)
        sel, lower = rays["sel"], parts[limb.slots[1]]
        classic = down_to_hem(rays["classic"], limb, lower)
        origin = limb.classic_origin(classic)
        origin[:, 1] = classic[:, 1]
        outward = unit((classic - origin) * [1, 0, 1])
        hits, face = cast_inward(bvh(*merged([parts[s] for s in limb.slots])[:2]), origin, outward)
        radius = np.where(face >= 0, np.linalg.norm(hits - origin, axis=1), np.nan)
        radius = rounded(body.fill(sel, radius), body.limb_kernel(limb, sex))
        loose = (1 - smoothstep(0.48, 0.70, body.source[sel, 1])) * member[sel] * rays["weight"]
        V[sel] += (origin + outward * radius[:, None] - V[sel]) * loose[:, None]
    return V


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


def hanging_ends(part, limb):
    """Separates the ends of a sash from the trouser leg they hang over: (leg, ends)."""
    P, T = part["pos"], part["tris"]
    tree, middle = bvh(P, T), P[T].mean(1)
    axis = limb.classic_origin(middle)
    axis[:, 1] = middle[:, 1]
    depth = np.linalg.norm(axis - middle, axis=1) - 0.004
    inward = unit(axis - middle)
    over = np.array([tree.ray_cast(Vector(m + d * 0.004), Vector(d), max(far, 0))[0] is not None
                     for m, d, far in zip(middle, inward, depth)])
    return {**part, "tris": T[~over]}, {**part, "tris": T[over]}


CHIN_EDGE = 0.025  # metres above the throat over which a face runs into the edge that all faces share
HAIR_EDGE = 0.008
HAIR_FRONT = 0.02  # metres beside the throat over which hair rises from the neck


def fit_head(body, collar, head, face, default, shared=None, female=False):
    """Head, face and the neck's sides and back on the outer hull of the classic head, smoothed.

    `collar` holds the torso's points: the neck ends on them, up to `HAIR_EDGE` outside where this
    head's hair is thicker than the default one's. `shared` is the same fit of the sex's default head: it
    fixes the border between head and face, so any head meets any face of that sex, and the neck
    along the throat. Returns the points on the HD body and on the classic head (for the texture).
    """
    space, S = body.head_space, body.source
    movable = body.member[HEAD] | body.member[FACE]
    sel = np.nonzero(movable)[0]
    inside = body.edges[movable[body.edges].all(1)]
    ring = movable & body.collar
    start = space.to_classic(S)
    if female:
        start = space.on_female(start)
    # the neck reaches down to the collar
    move = np.zeros((body.n, 3))
    move[ring] = collar[ring] - start[ring]
    free = movable & ~ring & ~body.member[FACE] & (S[:, 1] < 1.58)
    start += smooth_field(move, inside, body.n, 200, free, 0.9, closeness(S, inside))
    # The lips of the Quaternius face fold over; the original's face has no mouth.
    skull = space.classic_origin(start)
    far = np.linalg.norm(start - skull, axis=1, keepdims=True)
    at_face = body.member[FACE] & ~body.member[HEAD] & ~body.member[NECK]
    spread = untangled(unit(start - skull), body.faces[body.labels == FACE], at_face)
    start = np.where(at_face[:, None], skull + spread * far, start)
    # hair thicker than the default head's
    origin = space.classic_origin(start[sel])
    direction = unit(start[sel] - origin)
    grow = np.full((2, len(sel)), np.nan)
    for k, parts in enumerate(((head, face), default)):
        hits, tri = cast_inward(bvh(*merged(parts)[:2]), origin, direction, 1.0)
        grow[k, tri >= 0] = np.linalg.norm(hits - origin, axis=1)[tri >= 0]
    extra = np.zeros(body.n)
    extra[sel] = np.clip(body.fill(sel, grow[0] - grow[1]), 0, 0.12)
    extra = smooth_field(extra * smoothstep(0.003, 0.012, extra), inside, body.n, 6)
    beside_throat = smoothstep(0.0, 0.055, body.off_throat)
    flat = np.zeros((body.n, 3))
    flat[sel] = direction * [1, 0.25, 1]
    seat = start + unit(flat) * (np.minimum(extra, HAIR_EDGE) * beside_throat)[:, None]
    V = start.copy()
    pinned = ring.copy()
    if shared is not None:
        pinned[body.face_border] = True
    for iterations in (6, 5):
        V[sel] = radial_hull(V[sel], space.classic_origin(V[sel]), [head, face])[0]
        V[ring] = seat[ring]
        if shared is not None:
            V[body.face_border] = shared[body.face_border]
        V = taubin(V, inside, body.n, iterations, movable & ~pinned)  # the throat is not in place yet
    if shared is not None:
        jaw = shared[body.member[FACE] & body.member[NECK]]
        off_jaw = np.full(body.n, np.inf)
        off_jaw[body.member[FACE]] = np.linalg.norm(shared[body.member[FACE]][:, None] - jaw[None], axis=2).min(1)
        own = np.where(body.member[FACE], smoothstep(0.0, CHIN_EDGE, off_jaw), smoothstep(0.0, HAIR_FRONT, body.off_throat))
        own[body.member[NECK]] = 0  # exactly: the throat is the same under every head
        own = smooth_field(own, inside, body.n, 6, movable & ~body.member[FACE] & ~body.member[NECK])[:, None]
        V = np.where(movable[:, None], shared * (1 - own) + V * own, V)
    loose = body.member[HEAD] & ~ring & ~body.member[FACE]
    V = np.where(movable[:, None], V, collar)
    V = unfold(V, np.concatenate([body.faces[body.labels == HEAD], body.around_collar]), body.n,
               loose if shared is None else loose & ~body.member[NECK])
    V = unfold(V, body.faces[body.labels == FACE], body.n, at_face)
    return np.where(movable[:, None], space.to_hd(V), collar), V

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


def cut_along(F, H, seams, outward, in_sight=None):
    """Splits triangles along seam segments that lie on the surface the points `H` are on.

    A seam may be the edge of a layer in front of another, as on an open jacket. Triangles then
    reach from one layer to the other, so for seams that are `in_sight` from outside the step
    between the two (up to `STEP`) does not count as distance from the seam.
    Returns the new triangles, the new vertices as (u, v, t) rows and all points on the surface.
    Cracks cannot open: an edge is split once, for both of its triangles.
    """
    STEP = 0.07
    created = []
    for number, (a, b) in enumerate(seams):
        ab = b - a
        length2 = ab @ ab
        out = outward((a + b)[None] / 2)[0]
        normal = np.cross(ab, out)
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
        apart = q - (a + along[:, None] * ab)
        if in_sight is not None and in_sight[number]:
            depth = apart @ out
            apart = apart - np.where(np.abs(depth) < STEP, depth, 0)[:, None] * out
        close = np.linalg.norm(apart, axis=1) < 0.004 + 0.3 * gap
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


def within_part(points, halves, limb, covers=(), ends=(1, -1), sectors=48, margin=0.002):
    """Squeezes the ends of a region onto the classic part along the limb.

    Where a region reaches past the end of its part (an inner thigh above the classic crotch, a
    belly below the classic hem) no texel belongs to it, and the last row would be smeared.
    `halves` is the part, with its other half if it has one, so the seam between them is no end.
    `covers` are parts that lie over this one's end: what they hide in the original stays unused.
    `ends` are the ends to look at, 1 for the far one along the limb and -1 for the near one.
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
    for end in ends:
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


def textured_region(positions, normals, weights, matched, faces, part, space, rays=True, halves=(), covers=(), ends=(1, -1)):
    """Gives a region the texture coordinates of the classic part at the matching places.

    `matched` holds the vertices' places in the classic parts' space. They come from the
    undressed default build, so a texel stays put on the body whatever the build. The region is
    cut along the part's texture seams, so no triangle spans one.
    """
    used, F = np.unique(faces, return_inverse=True)
    F = F.reshape(-1, 3)
    P, N, W = positions[used], normals[used], weights[used]
    C = within_part(matched[used], halves or [part], space, covers, ends) if isinstance(space, Limb) else matched[used]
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
    seams = uv_seams(part)
    in_sight = None
    if rays and seams and isinstance(space, Torso):
        middles = np.array([(a + b) / 2 for a, b in seams])
        in_sight = np.linalg.norm(on_part(middles)[0] - middles, axis=1) < 0.002
    F, created, H = cut_along(F, H, seams, lambda p: unit(p - origin_of(p)), in_sight)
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


def throat_region(body, positions, normals, faces, rim=0.02):
    """The throat: unwrapped onto the whole 8x8 neck tile, which the runtime paints to match.

    Its upper and side edges go on under the jaw and the hair, so heads of every shape cover them.
    """
    used, F = np.unique(faces, return_inverse=True)
    F = F.reshape(-1, 3)
    P, N, W, B = positions[used], normals[used], body.weights[used], body.source[used]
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
    # Up behind the jaw, which is not the same for every face. Beside the neck, which is, that would
    # come through the skin: there the edge turns towards the neck's axis.
    jaw = body.member[FACE][used][ring][:, None]
    inward = np.where(jaw, unit(np.array([0.0, 1.62, 0.02]) - P[ring]), unit(P[ring] * [0, 1, 0] + [0, 0.015, -0.01] - P[ring]))
    P = np.concatenate([P, P[ring] + inward * rim])
    extra = [t for a, b in rim_edges.tolist() for t in ((a, b, index[b]), (a, index[b], index[a]))]
    F = np.concatenate([F, np.array(extra, dtype=np.int64).reshape(-1, 3)])
    N, W = np.concatenate([N, N[ring]]), np.concatenate([W, W[ring]])
    uvs = np.stack([4 + 3 * np.clip(around, -1, 1), 1 + 5 * height], 1)
    uvs = np.concatenate([uvs, uvs[ring] + [0, 1.0]])
    joints, wts = top4(W)
    return {"positions": P, "normals": N, "uvs": uvs, "joints": joints, "weights": wts, "tris": F}

# ---------------------------------------------------------------------------------- rigid parts


WIDE_BRIM = "hats/hat-5-"  # the files of the hat whose brim continues in the face's mesh
BRIM_ROWS = 20  # of the face's picture, from the top


def closed_brim(hat, face):
    """A hat with the sides of its brim that belong to the face's mesh: the HD face cannot follow such a thin shelf.

    Those triangles show the brim, have two corners on the hat and lie wholly beside the face. The third
    corner takes the texel of one of them.
    """
    def key(point):
        return tuple(np.round(point, 4))
    own = {key(p): i for i, p in enumerate(hat["pos"])}
    added = {name: [] for name in ("pos", "uv", "joints")}
    tris = []
    middle = hat["pos"][:, 0].mean()
    for tri in face["tris"]:
        points = face["pos"][tri]
        there = [own.get(key(p)) for p in points]
        side = points[:, 0] - middle
        painted = face["uv"][tri][:, 1].max() < BRIM_ROWS
        if not painted or sum(i is not None for i in there) != 2 or side.min() * side.max() <= 0 or np.abs(side).min() < 0.02:
            continue
        like = next(i for i in there if i is not None)
        for k, i in enumerate(there):
            if i is None:
                there[k] = len(hat["pos"]) + len(added["pos"])
                for name, value in (("pos", points[k]), ("uv", hat["uv"][like]), ("joints", hat["joints"][like])):
                    added[name].append(value)
        tris.append(there)
    if not tris:
        return hat
    return {**hat, "tris": np.concatenate([hat["tris"], tris]),
            **{name: np.concatenate([hat[name], np.array(values, dtype=hat[name].dtype)]) for name, values in added.items()}}


FOLD = (40, 80)  # degrees between two faces of a stiff hat: rounded off up to the first, a sharp edge from the second
SOFT_HATS = ("hats/hat-0-", "hats/hat-1-", "hats/hat-6-")  # a bandana and two caps


def subdivided_rigid(part, levels=2, keep_size=False, soft=False):
    """Catmull-Clark subdivision of a T-posed original part, UV seams preserved, rigidly skinned.

    The subdivided surface lies inside the original's corners. With `keep_size` it goes through them,
    its open rim stays on the original's, where it meets a painted brim, and folds stay firm (FOLD)
    unless it is `soft`.
    """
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
    if keep_size:
        firm = np.zeros(len(mesh.edges))
        rim = np.zeros(len(welded))
        ways = {}
        for polygon in mesh.polygons:
            for key in polygon.edge_keys:
                ways.setdefault(key, []).append(polygon.normal.copy())
        for edge in mesh.edges:
            normals = ways[tuple(sorted(edge.vertices))]
            if len(normals) == 1:
                rim[list(edge.vertices)] = 1
            elif len(normals) == 2 and not soft:
                fold = np.degrees(normals[0].angle(normals[1], 0.0))
                firm[edge.index] = np.clip((fold - FOLD[0]) / (FOLD[1] - FOLD[0]), 0, 1)
        for name, domain, values in (("crease_edge", "EDGE", firm), ("crease_vert", "POINT", rim)):
            mesh.attributes.new(name, "FLOAT", domain).data.foreach_set("value", values.astype(np.float32))
        mesh.update()
        depsgraph.update()
        cage = welded.copy()
        for _ in range(4):
            smooth = obj.evaluated_get(depsgraph).to_mesh()  # the original's corners come first
            cage += welded - np.array([v.co[:] for v in smooth.vertices[:len(welded)]])
            obj.to_mesh_clear()
            mesh.vertices.foreach_set("co", cage.reshape(-1).astype(np.float32))
            mesh.update()
            depsgraph.update()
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
    _, first_loop, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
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

# ---------------------------------------------------------------------------------- garments

# Skirts, robes and coats. In the original each is a shell round both legs: panels that belong to the
# legs, and the strips between them, which are extras. Leg file -> file of the strips, for each build.
GARMENTS = {"swaps/entrance-k1-": "extras/extras-g6-",    # coats, open in front
            "swaps/entrance-k2-": "extras/extras-g7-",    # robes
            "swaps/entrance-k3-": "extras/extras-g8-",
            "swaps/ring-k4-": "extras/extras-g1-",        # skirts to the knee
            "swaps/ring-k9-": "extras/extras-g9-",
            "swaps/ring-k10-": "extras/extras-g10-",      # miniskirts
            "swaps/ring-k12-": "extras/extras-g11-"}
COAT = "swaps/entrance-k1-"
ROBES = ("swaps/entrance-k2-", "swaps/entrance-k3-")
TROUSERS = tuple(f"swaps/ring-k{kind}-" for kind in (2, 3, 6, 7, 8))  # loose below the knee
SASHES = ("swaps/ring-k6-", "swaps/ring-k7-")  # trousers with the ends of a sash hanging over them
# Pieces that fit another build than the file's name says, to a fifth of a millimetre.
MADE_FOR = {"swaps/ring-k10-set0.glb": 7, "swaps/ring-k12-set0.glb": 7,
            "extras/extras-g10-set0.glb": 7, "extras/extras-g11-set0.glb": 7}
LEGS = (7, 14, 6, 13)


def garment_of(rel):
    """The files of the garment `rel` belongs to: (hips and legs, strips), or None."""
    for legs, strips in GARMENTS.items():
        for start in (legs, strips):
            if rel.startswith(start):
                return legs + rel[len(start):], strips + rel[len(start):]
    return None


def picked(part, keep):
    return {**part, "tris": part["tris"][keep]}


def evenly_split(part, pieces=8):
    """The part with every triangle cut into `pieces` squared, flat: positions, texels and triangles."""
    steps = [(i, j) for i in range(pieces + 1) for j in range(pieces + 1 - i)]
    at = {s: k for k, s in enumerate(steps)}
    small = [(at[i, j], at[i + 1, j], at[i, j + 1]) for i, j in steps if i + j < pieces]
    small += [(at[i + 1, j], at[i + 1, j + 1], at[i, j + 1]) for i, j in steps if i + j < pieces - 1]
    share = np.array([(pieces - i - j, i, j) for i, j in steps]) / pieces
    pos, uv = (np.einsum("sk,tkc->tsc", share, part[k][part["tris"]]).reshape(-1, part[k].shape[1]) for k in ("pos", "uv"))
    tris = (np.array(small)[None] + np.arange(len(part["tris"]))[:, None, None] * len(steps)).reshape(-1, 3)
    _, first, inverse = np.unique(np.round(np.concatenate([pos * 1e5, uv * 64], 1)), axis=0, return_index=True, return_inverse=True)
    return pos[first], uv[first], inverse.reshape(-1)[tris]


def level_cut(pos, uv, tris, level):
    """Cuts off what is above a height: positions, texels and triangles."""
    pos, uv, out = [*pos], [*uv], []
    made = {}

    def crossing(i, j):
        key = (min(i, j), max(i, j))
        if key not in made:
            t = (level - pos[i][1]) / (pos[j][1] - pos[i][1])
            made[key] = len(pos)
            pos.append(np.array([*(pos[i] + (pos[j] - pos[i]) * t)]) * [1, 0, 1] + [0, level, 0])
            uv.append(uv[i] + (uv[j] - uv[i]) * t)
        return made[key]

    for tri in tris.tolist():
        corners = []
        for i, j in zip(tri, tri[1:] + tri[:1]):
            if pos[i][1] <= level:
                corners.append(i)
            if (pos[i][1] - level) * (pos[j][1] - level) < 0:
                corners.append(crossing(i, j))
        out += [(corners[0], corners[k], corners[k + 1]) for k in range(1, len(corners) - 1)]
    used, tris = np.unique(np.array(out), return_inverse=True)
    return np.array(pos)[used], np.array(uv)[used], tris.reshape(-1, 3)


class Garment:
    """A skirt, robe or coat as one shell from the waist to the hem, over ordinary HD hips and legs.

    The shell has the original's outline. It is seen from the body's axis: a radius for every
    direction and height. All its pieces are rounded by the same field and swing with the same blend
    of both legs, so the seams between them stay shut.
    """

    SECTORS, ROW = 120, 0.005
    ROUNDING = 0.030      # metres over which the original's facets are averaged
    SWING = 0.045         # and the pull of the two legs
    ROOM = 0.008          # between the shell and the skin, less at the waist
    WAIST_ROOM = 0.002
    OFF_BODY = 0.008      # a coat's cloth stands off the body by more than this
    LID = 0.025           # under a hem the original closes the skirt with triangles no higher than this
    FACET = 0.025         # rounding moves the cloth by less than this; more is the step to what lies behind it
    LINING = 0.003        # the inner side of cloth that has one is this far behind the outer side

    def __init__(self, builder, legs, strips):
        self.builder, body = builder, builder.body
        self.set_index, creator = builder.file_set(legs), builder.creator
        self.by_slot = {p["slot"]: p for p in creator.parts(legs).values()}
        self.worn = {s: self.by_slot[s] for s in (1, 22) + LEGS if s in self.by_slot}
        self.bare = builder.set_parts(self.set_index)
        self.waist = body.waist_level()
        self.hem = None  # of a skirt: the height down to which it covers the legs all round
        self.under, self.cloth, self.lining = {}, {}, {}  # model -> what is painted on the skin, and the cloth over it
        self.split(legs, list(creator.parts(strips).values()))
        dressed = {s: p for s, p in self.by_slot.items() if s in body.limb_of and s not in self.worn}
        V = self.fitted = builder.set_geometry(self.set_index)
        if dressed:
            self.fitted = fit_attire(body, V, dressed, self.bare, builder.sex_of_set(self.set_index))
        self.skin = V, body.faces[np.isin(body.labels, (1, 22) + LEGS)]
        self.labels = self.hips_covered(V)

        low = min(p["pos"][p["tris"], 1].min() for p in self.cloth.values())
        self.heights = np.arange(low - 2 * self.ROW, 1.13, self.ROW)
        angles = np.arange(self.SECTORS) * 2 * np.pi / self.SECTORS
        self.outward = np.stack([np.sin(angles), 0 * angles, np.cos(angles)], 1)
        skin = np.nan_to_num(self.outline(*self.skin))
        for model, part in self.cloth.items():  # walls between a panel and the leg lie inside the leg here
            middle = part["pos"][part["tris"]].mean(1)
            radius = np.linalg.norm(middle - self.builder.torso_axis(middle), axis=1)
            self.cloth[model] = picked(part, radius > 0.75 * self.at(skin, middle))
        shape = self.outline(*merged(list(self.cloth.values()))[:2])
        smooth = self.averaged(shape, self.ROUNDING)
        smooth = self.filled(np.where(np.isnan(shape), np.nan, smooth + self.averaged(shape - smooth, self.ROUNDING)))
        self.room = skin + self.WAIST_ROOM
        self.room += (self.ROOM - self.WAIST_ROOM) * smoothstep(0.01, 0.08, self.waist - self.heights)[:, None]
        # Where the HD body is thicker the cloth goes round it; a robe falls straight past a calf.
        push = np.maximum(self.room - smooth, 0)
        push = self.averaged(self.widened(push, 24), 0.05) if legs.startswith(ROBES) else self.averaged(self.widened(push), 0.02)
        facets = smooth - np.nan_to_num(shape)
        self.move = self.filled(np.where(np.isnan(shape) | (np.abs(facets) > self.FACET), np.nan, facets)) + push
        self.pull = self.swing(smooth + push)
        self.edge = self.open_edge() if legs.startswith(COAT) else None

    # -- which triangles are cloth
    def split(self, legs, strips):
        """Cloth ends where the strips end, in front and behind. Under a skirt's hem there is a leg."""
        axis_of = self.builder.torso_axis
        points = np.concatenate([p["pos"] for p in strips])
        ahead = points[:, 2] > axis_of(points)[:, 2]
        hems = [points[side, 1].min() if side.any() else None for side in (ahead, ~ahead)]
        front, back = (h if h is not None else hems[1 - i] for i, h in enumerate(hems))
        if not legs.startswith((COAT,) + ROBES):
            self.hem = max(front, back)
        tree = bvh(*merged([self.bare[s] for s in (1, 22) + LEGS])[:2])
        for slot, part in self.worn.items():
            model, P, T = part["model"], part["pos"], part["tris"]
            self.under[model] = self.cloth[model] = part
            if legs.startswith(ROBES) or (slot in (1, 22) and not legs.startswith(COAT)):
                continue
            middle = P[T].mean(1)
            hem = np.where(middle[:, 2] > axis_of(middle)[:, 2], front, back)
            low, high = P[T][..., 1].min(1), P[T][..., 1].max(1)
            lid = (low > hem - 0.012) & (high < hem + self.LID)
            cloth = (low > hem - 0.012) & ~lid
            if legs.startswith(COAT):
                cloth &= nearest(tree, P)[1][T].max(1) > self.OFF_BODY
            self.under[model], self.cloth[model] = picked(part, ~cloth & ~lid), picked(part, cloth)
        for part in strips:
            P, T = part["pos"], part["tris"]
            sides = [tuple(sorted(map(tuple, k))) for k in np.round(P[T], 4).tolist()]
            normal, middle = unit(np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]])), P[T].mean(1)
            lid = np.abs(normal[:, 1]) > 0.7  # between the front strip and the back one
            inner = np.array([sides.count(k) > 1 for k in sides]) & ((normal * (middle - axis_of(middle))).sum(1) < 0)
            self.cloth[part["model"]] = picked(part, ~inner & ~lid)
            if inner.any():
                self.lining[part["model"]] = picked(part, inner)

    def hips_covered(self, V):
        """The body's areas, with the buttocks that show under a short skirt counted as thighs: hips have its colour."""
        labels = self.builder.body.labels.copy()
        if self.hem:
            corners = V[self.builder.body.faces]
            middle = corners.mean(1)
            behind = middle[:, 2] < self.builder.torso_axis(middle)[:, 2]
            out = np.isin(labels, (1, 22)) & (corners[..., 1].min(1) < self.hem + 0.004) & behind
            labels[out] = np.where(middle[out, 0] > 0, 7, 14)
        return labels

    def below_hem(self, points):
        """Where a leg looks up its texture: not in the row of the skirt's own colour at its upper end."""
        out = points.copy()
        if self.hem:
            out[:, 1] = np.minimum(points[:, 1], self.hem - 0.035)
        return out

    # -- fields over direction and height
    def outline(self, pos, tris):
        """The outermost radius of a mesh in every direction and at every height."""
        origins = np.repeat(self.axis(), self.SECTORS, 0)
        hits, face = cast_inward(bvh(pos, tris), origins, np.tile(self.outward, (len(self.heights), 1)))
        return np.where(face >= 0, np.linalg.norm(hits - origins, axis=1), np.nan).reshape(len(self.heights), -1)

    def axis(self):
        return self.builder.torso_axis(np.stack([0 * self.heights, self.heights, 0 * self.heights], 1))

    def averaged(self, field, reach):
        """A field averaged over about `reach` metres of cloth, leaving out what is unknown."""
        def blur(values):
            for axis, cell in ((0, self.ROW), (1, 0.17 * 2 * np.pi / self.SECTORS)):
                n = values.shape[axis]
                away = np.abs(np.arange(n)[:, None] - np.arange(n)[None])
                if axis == 1:
                    away = np.minimum(away, n - away)
                weights = np.exp(-(away * cell) ** 2 / (2 * reach * reach))
                values = np.moveaxis(np.tensordot(weights, values, (1, axis)), 0, axis)
            return values
        known = ~np.isnan(field)
        return blur(np.where(known, field, 0.0)) / np.maximum(blur(known * 1.0), 1e-12)

    def filled(self, field):
        """Unknown places take the values of the nearest known ones: up and down past a hem, then sideways."""
        out = field.copy()
        for step in range(1, 9):
            above, below = (np.full_like(field, np.nan) for _ in range(2))
            above[step:], below[:-step] = field[:-step], field[step:]
            out = np.where(np.isnan(out), np.where(np.isnan(above), below, above), out)
        field = out.copy()
        for step in range(1, self.SECTORS // 2 + 1):
            for way in (step, -step):
                out = np.where(np.isnan(out), np.roll(field, way, 1), out)
        rows = np.nonzero(~np.isnan(out[:, 0]))[0]
        return out[rows[np.abs(np.arange(len(out))[:, None] - rows[None]).argmin(1)]]

    @staticmethod
    def widened(field, cells=3, sideways=3):
        """Every place takes the largest value around it."""
        out = np.max([np.roll(field, k, 1) for k in range(-sideways, sideways + 1)], 0)
        padded = np.pad(out, ((cells, cells), (0, 0)), mode="edge")
        return np.max([padded[k:k + len(out)] for k in range(2 * cells + 1)], 0)

    def at(self, field, points):
        """Reads a field at places between its cells."""
        away = points - self.builder.torso_axis(points)
        s = (np.arctan2(away[:, 0], away[:, 2]) / (2 * np.pi) * self.SECTORS) % self.SECTORS
        r = np.clip((points[:, 1] - self.heights[0]) / self.ROW, 0, len(self.heights) - 1.001)
        i, j = np.floor(r).astype(int), np.floor(s).astype(int) % self.SECTORS
        k, f, g = (j + 1) % self.SECTORS, r - i, s - np.floor(s)
        if field.ndim == 3:
            f, g = f[:, None], g[:, None]
        return (field[i, j] * (1 - g) + field[i, k] * g) * (1 - f) + (field[i + 1, j] * (1 - g) + field[i + 1, k] * g) * f

    # -- the shell
    def swing(self, shell):
        """The bones that move every place of the shell: those of the skin under it, blended across the gap between the legs."""
        body, index = self.builder.body, self.builder.rig.index
        places = (self.axis()[:, None] + self.outward[None] * shell[..., None]).reshape(-1, 3)
        weights = self.weights_at(places)
        for side in "lr":  # a hem does not hang from the foot
            for bone in ("foot_", "ball_"):
                weights[:, index["calf_" + side]] += weights[:, index[bone + side]]
                weights[:, index[bone + side]] = 0
        weights = weights.reshape(shell.shape + (-1,))
        for k in np.nonzero(weights.max((0, 1)) > 1e-3)[0]:
            weights[..., k] = self.averaged(weights[..., k], self.SWING)
        return weights

    def weights_at(self, places):
        """The weights of the nearest skin."""
        V, faces = self.skin
        points, _, face = nearest(bvh(V, faces), places)
        corners = faces[face]
        share = np.clip(barycentric(points, *(V[corners[:, k]] for k in range(3))), 0, 1)
        return (self.builder.body.weights[corners] * share[..., None]).sum(1)

    def rounded(self, points):
        """Places on the original's cloth, on the shell."""
        axis = self.builder.torso_axis(points)
        away = points - axis
        radius = np.maximum(np.linalg.norm(away, axis=1), 1e-9)
        return axis + away * ((radius + self.at(self.move, points)) / radius)[:, None]

    def open_edge(self):
        """Where a coat's cloth joins what is painted on the body: the points, and their way to the HD skin."""
        def corners(parts):
            return {tuple(q) for p in parts for q in np.round(p["pos"][np.unique(p["tris"])], 4).tolist()}
        shared = corners(self.under.values()) & corners([self.cloth[m] for m in self.under])
        points = []
        for model in self.under:
            pos, T = self.cloth[model]["pos"], self.cloth[model]["tris"]
            for a, b in pos[np.unique(np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), 1), axis=0)]:
                if tuple(np.round(a, 4).tolist()) in shared and tuple(np.round(b, 4).tolist()) in shared:
                    points += [a + (b - a) * t for t in np.linspace(0, 1, 9)]
        moved, (V, faces) = self.rounded(np.array(points)), self.skin
        on_skin, _, face = nearest(bvh(V, faces), moved)
        normal = unit(np.cross(V[faces[face, 1]] - V[faces[face, 0]], V[faces[face, 2]] - V[faces[face, 0]]))
        return moved, on_skin + normal * 0.0015 - moved

    def drawn_to_skin(self, points, reach=0.05):
        """An open coat's cloth comes to lie on the HD skin where it joins what is painted there."""
        ends, by = self.edge
        away = np.linalg.norm(points[:, None] - ends[None], axis=2)
        near = np.maximum(away, 1e-4) ** -3
        pull = (near[..., None] * by[None]).sum(1) / near.sum(1)[:, None]
        return points + pull * (1 - smoothstep(0, reach, away.min(1)))[:, None]

    def on_waist(self, points):
        """Cloth of the hips at the height it has below the HD waist (see Builder.border_matched)."""
        if not {2, 23} & set(self.by_slot):
            above = {s: self.bare[s] for s in (2, 23)}
        else:
            above = {s: self.by_slot[s] for s in (2, 23)}
        angles, edge = self.builder.waist_edge({**above, 1: self.by_slot[1], 22: self.by_slot[22]})
        away = points - self.builder.torso_axis(points)
        edge = np.interp(np.arctan2(away[:, 0], away[:, 2]), angles, edge)
        low, out = self.waist - 0.15, points.copy()
        out[:, 1] = np.where(points[:, 1] > low, low + (points[:, 1] - low) * (self.waist - low) / (edge - low), points[:, 1])
        return out

    def side(self, part, hips, inset=0.0):
        pos, uv, tris = evenly_split(part)
        P = self.rounded(pos)
        if hips:
            P, uv, tris = level_cut(self.on_waist(P), uv, tris, self.waist)
        if self.edge:
            P = self.drawn_to_skin(P)
        if inset:
            P = P - unit((P - self.builder.torso_axis(P)) * [1, 0, 1]) * inset
        weights = self.at(self.pull, P)
        high = smoothstep(self.waist - 0.05, self.waist - 0.01, P[:, 1])[:, None]
        if high.any():  # like the skin at the waist, where the cloth meets another part
            weights = weights * (1 - high) + self.weights_at(P) * high
        joints, weights = top4(weights)
        _, first, inverse = np.unique(np.round(P, 5), axis=0, return_index=True, return_inverse=True)
        inverse = inverse.reshape(-1)
        return {"positions": P, "normals": vertex_normals(P[first], inverse[tris])[inverse], "uvs": uv, "joints": joints, "weights": weights, "tris": tris}

    def mesh(self, part):
        """The HD cloth of one of the original's parts."""
        model, hips = part["model"], part["slot"] in (1, 22)
        out = self.side(self.cloth[model], hips)
        return joined(out, self.side(self.lining[model], hips, self.LINING)) if model in self.lining else out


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
    """Builds the files of one sex: the borders between pelvis and thighs are not the same for both."""

    def __init__(self, layout_path=None, sex="male"):
        with open(os.path.join(CREATOR, "manifest.json")) as fh:
            manifest = json.load(fh)
        self.manifest = manifest
        self.layout = load_layout(layout_path)
        self.rig = Rig(self.layout, manifest)
        self.creator = Creator(self.rig)
        t = time.time()
        own = self.default_set(sex)
        self.body = Body(self.rig, self.creator, own)
        self.torsos, self.sets, self.borders = {}, {}, {}
        self.body.cut_again(self.set_geometry(own))
        self.torsos, self.sets, self.borders = {}, {}, {}
        self.body.positions = self.set_geometry(0)
        self.hd_layout = hd_layout(self.layout, self.body.heads)
        self.boots = BootMaker(self.body)
        print(f"base body: {self.body.n} vertices, {len(self.body.faces)} faces ({time.time() - t:.1f}s)")
        self.surfaces, self.garments, self.source_files = {}, {}, set(source_files())
        self.edges = {}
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

    def sex_of_set(self, set_index):
        return "female" if set_index >= self.manifest["tables"]["femaleFromSet"] else "male"

    def default_set(self, sex):
        """The build whose collar and neck every build of that sex shares."""
        return self.manifest["tables"]["femaleFromSet"] if sex == "female" else 0

    def torso(self, set_index):
        """A build up to the collar."""
        if set_index not in self.torsos:
            body, sex = self.body, self.sex_of_set(set_index)
            V = body.seat_collar(fit_build(body, self.set_parts(set_index), self.set_parts(0), sex), sex)
            V = body.eased_to_collar(V)
            if set_index != self.default_set(sex):
                shared = self.torso(self.default_set(sex))
                V = shared + (V - shared) * body.below_collar[:, None]
            self.torsos[set_index] = V
        return self.torsos[set_index]

    def set_geometry(self, set_index):
        """A whole undressed build under its sex's default head."""
        if set_index not in self.sets:
            above = self.throat_geometry(self.sex_of_set(set_index))
            self.sets[set_index] = np.where((self.body.above_collar & ~self.body.collar)[:, None], above, self.torso(set_index))
        return self.sets[set_index]

    def texture_points(self, limb, set_index):
        """Where every point of the body finds its limb's texture in the original's space.

        Torso and hips lie on the original's surface, so that is simply where they are; arms and
        legs, which keep the Quaternius shape, are laid along the original's.
        """
        if limb.name == "torso":
            return self.set_geometry(set_index)
        own = self.body.classic_points(limb, self.sex_of_set(set_index))
        if limb.name.startswith("arm"):
            return own
        return own + (self.set_geometry(set_index) - own) * self.body.hip[:, None]

    def file_set(self, rel):
        return file_set(rel, self.manifest)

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
            fitted, self.head_points = fit_head(body, self.torso(self.default_set(sex)), head, face, self.hull_reference(sex),
                                                self.default_fit(sex)[1], sex == "female")
            on_head = body.member[HEAD] | body.member[FACE]
            V = np.where(on_head[:, None], fitted, V)
            # the throat itself for the shading along the jaw, its edge so that no gap opens
            V = np.where((body.member[NECK] & ~body.member[FACE])[:, None], self.throat_geometry(sex), V)
        attire = {s: p for s, p in by_slot.items() if s in body.limb_of}
        garment = self.garment(rel)
        if garment:
            V = np.where((body.above_collar & ~body.collar)[:, None], V, garment.fitted)
        elif attire:
            V = fit_attire(body, V, attire, self.set_parts(set_index), self.sex_of_set(set_index), rel.startswith(TROUSERS))
        return V

    def garment(self, rel):
        """The skirt, robe or coat a file belongs to, if any."""
        files = garment_of(rel)
        if files and files[1] not in self.source_files:  # sleeves alone, for a build that shares its robe
            return None
        if files and files not in self.garments:
            self.garments[files] = Garment(self, *files)
        return self.garments.get(files)

    DEFAULT_HEADS = {"male": "heads/male-s0-h00.glb", "female": "heads/female-s7-h22.glb"}

    def default_head(self, sex):
        return {p["name"]: p for p in self.creator.parts(self.DEFAULT_HEADS[sex]).values()}

    def hull_reference(self, sex):
        head = self.default_head(sex)
        return head["head"], head["face"]

    def default_fit(self, sex):
        """The sex's default head on the HD body, the same in classic space, and with its throat."""
        if sex not in self.borders:
            body, parts = self.body, self.hull_reference(sex)
            fitted, classic = fit_head(body, self.torso(self.default_set(sex)), *parts, parts, None, sex == "female")
            on_head = body.member[HEAD] | body.member[FACE]
            # Where neck, throat and collar meet, the border itself has to give way too.
            loose = (body.member[HEAD] | body.member[NECK]) & ~body.member[FACE] & ~body.collar
            skin = np.concatenate([body.faces[np.isin(body.labels, (HEAD, NECK))], body.around_collar])
            whole = unfold(self.neck_smoothed(self.with_throat(fitted)), skin, body.n, loose)
            moved = np.where(on_head[:, None], whole - fitted, 0.0)
            self.borders[sex] = fitted + moved, classic + moved, whole
        return self.borders[sex]

    def with_throat(self, head):
        """Draws the Quaternius throat between the jaw, the neck and the collar of a fitted head."""
        body = self.body
        throat = body.member[NECK]
        fixed = throat & (body.member[HEAD] | body.member[FACE] | body.collar)
        move = np.where(fixed[:, None], head - body.source, 0.0)
        inside = body.edges[throat[body.edges].all(1)]
        move = smooth_field(move, inside, body.n, 200, throat & ~fixed, 0.9, closeness(body.source, inside))
        # The original's neck is short: at that height the Quaternius sinews would be ridges.
        head = np.where((throat & ~fixed)[:, None], body.source + move, head)
        return smooth_field(head, inside, body.n, 12, throat & ~fixed)

    def neck_smoothed(self, head):
        """Evens out the seam between the neck's sides and the throat, up to the corner of the jaw."""
        body, S = self.body, self.body.source
        away = lambda points: np.linalg.norm(S[:, None] - S[points][None], axis=2).min(1)
        seam = body.member[HEAD] & body.member[NECK]
        along = (body.member[HEAD] | body.member[NECK]) & ~body.member[FACE] & (away(seam) < 0.030)
        corner = body.above_collar & (away(seam & body.member[FACE]) < 0.015)
        inside = body.edges[body.above_collar[body.edges].all(1)]
        return taubin(head, inside, body.n, 40, (along | corner) & ~body.collar)  # as thick as it was

    def throat_geometry(self, sex):
        """The sex's default head with its throat, over the torso every build of that sex shares."""
        return self.default_fit(sex)[2]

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
        pos = part["pos"]
        bone = self.rig.bones[int(np.bincount(part["joints"]).argmax())]
        if part["slot"] == HAT or bone in ("Head", "neck_01"):
            return pos + [0, HeadSpace.LIFT, 0]
        hd_tree, classic_tree = self.surfaces_of(self.file_set(rel))
        origin = self.torso_axis(pos)
        out = (pos - origin) * [1, 0, 1]
        direction = unit(out)
        a, fa = cast_inward(hd_tree, origin, direction)
        b, fb = cast_inward(classic_tree, origin, direction)
        grow = np.linalg.norm(a - origin, axis=1) - np.linalg.norm(b - origin, axis=1)
        known = (fa >= 0) & (fb >= 0)
        grow[~known] = np.median(grow[known]) if known.any() else 0.0
        moved = pos + direction * grow[:, None]
        top = pos[:, 1].max()
        if 1.05 < top < 1.10:  # a shirt tail or sash tucks up under the hem at the waist
            moved[:, 1] += 0.014 * smoothstep(top - 0.03, top, pos[:, 1])
        return moved

    def torso_axis(self, points):
        """The point of the torso's axis at each point's height."""
        limb = self.body.limb_of[1]
        out = limb.classic_origin(points)
        out[:, 1] = points[:, 1]
        return out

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
        origin = limb.centre(limb.hd_centre, t) + body.shift[limb.name]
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

    def lower_edge(self, worn, over, angles, own):
        """How far down the parts `over` cover the others of `worn` in every direction; `own` where they do not end."""
        limb = self.body.limb_of[2]
        pos, tris, _ = merged(list(worn.values()))
        tree, first = bvh(pos, tris), sum(len(worn[s]["tris"]) for s in over)
        heights = np.arange(own.min() - 0.09, own.max() + 0.09, 0.003)
        edge = np.full(len(angles), np.nan)
        for i, a in enumerate(angles):
            start = limb.classic_origin(np.stack([0 * heights, heights, 0 * heights], 1))
            start[:, 1] = heights
            _, face = cast_inward(tree, start, np.repeat([[np.sin(a), 0.0, np.cos(a)]], len(heights), 0))
            covered = (face >= 0) & (face < first)
            if covered.any() and not covered.all():
                edge[i] = heights[covered].min()
        ok = ~np.isnan(edge)
        return np.interp(angles, angles[ok], edge[ok]) if ok.any() else own

    def waist_edge(self, worn):
        """The original's border between abdomen and pelvis: angles around the body, and heights."""
        angles = np.linspace(-np.pi, np.pi, 61)
        return angles, self.lower_edge(worn, (2, 23), angles, np.full(len(angles), self.body.waist_level()))

    def border_matched(self, rel, parts, matched, over, under, band):
        """Moves the matched points near a border around the trunk so it falls on the classic one.

        In the original a part covers the next one down to its own lower edge, and where that edge
        runs depends on the build and on what is worn: abdomens hang low on heavy men, jackets
        reach further down in front. There the HD part `over` ends and `under` begins. `band` is
        how far below and above the border the points move with it.
        """
        body, limb, bare = self.body, self.body.limb_of[2], self.set_parts(self.file_set(rel))
        worn = {s: parts.get(s) or bare[s] for s in over + under}
        key = tuple(worn[s]["model"] for s in worn)
        angles = np.linspace(-np.pi, np.pi, 61)
        both = np.any([body.member[s] for s in over], 0) & np.any([body.member[s] for s in under], 0)
        origin = limb.classic_origin(matched)
        angle = np.arctan2(matched[:, 0] - origin[:, 0], matched[:, 2] - origin[:, 2])
        order = np.nonzero(both)[0][np.argsort(angle[both])]
        own = np.interp(angles, angle[order], matched[order, 1], period=2 * np.pi)
        if key not in self.edges:
            self.edges[key] = self.lower_edge(worn, over, angles, own)
        level, border = (np.interp(angle, angles, values) for values in (own, self.edges[key]))
        low, high, y = level - band[0], level + band[1], matched[:, 1]
        moved = np.where(y < level, low + (y - low) * (border - low) / (level - low), high - (high - y) * (high - border) / (high - level))
        out = matched.copy()
        out[:, 1] = np.where((y > low) & (y < high), moved, y)
        return out

    def keep_clear(self, rel, positions, gap=0.006):
        """Pushes a belt or skirt out wherever the skin would come through it."""
        origin = self.torso_axis(positions)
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
        parts, skirts, garment = dict(self.creator.parts(rel)), {}, self.garment(rel)
        if rel.startswith(SASHES):
            for name, part in parts.items():
                if part["slot"] in (7, 14):
                    parts[name], skirts[name] = hanging_ends(part, self.body.limb_of[part["slot"]])
        elif rel.startswith("swaps/") and not garment:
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
            if garment and slot in RIGID and slot != HAT:
                mesh = garment.mesh(part)
            elif mode == "rigid":
                if slot == HAT and rel.startswith(WIDE_BRIM):
                    part = closed_brim(part, next(p for p in parts.values() if p["slot"] == FACE))
                mesh = subdivided_rigid({**part, "pos": self.place_rigid(rel, part)}, keep_size=slot == HAT, soft=rel.startswith(SOFT_HATS))
                if slot != HAT and self.rig.bones[int(np.bincount(part["joints"]).argmax())] in ("pelvis", "spine_01", "spine_02"):
                    mesh["positions"] = self.keep_clear(rel, mesh["positions"])
            elif mode == "boot":
                mesh = self.boots.build(part)
            else:
                if fitted is None:
                    fitted = self.geometry_for(rel, parts)
                    normals = vertex_normals(fitted, body.faces)
                faces = body.faces[(garment.labels if garment else body.labels) == slot]
                if slot == NECK:
                    mesh = throat_region(body, fitted, normals, faces)
                    female = self.throat_geometry("female")
                    writer.add_mesh(FEMALE_THROAT, throat_region(body, female, vertex_normals(female, body.faces), faces),
                                    {"slot": slot, "partId": part["model"], "uv": "texels", "mode": mode, "source": f"meshes/{rel}"})
                else:
                    space, rays = self.space_of(slot, part)
                    if slot in body.limb_of:
                        matched = self.texture_points(space, self.file_set(rel))
                    elif slot in (HEAD, FACE):
                        matched = self.head_points
                    else:
                        matched = space.to_classic(body.positions if slot in FEET else body.source)
                    if slot in (6, 13) and rel.startswith(TROUSERS):
                        matched = down_to_hem(matched, space, part)
                    if garment and slot in (7, 14):
                        matched = garment.below_hem(matched)
                    by_slot = {p["slot"]: p for p in parts.values()}
                    twin = by_slot.get({1: 22, 22: 1, 2: 23, 23: 2, 3: 24, 24: 3}.get(slot))
                    halves = [part, twin] if twin else [part]
                    covers = ()
                    if slot in (1, 22, 2, 23):
                        matched = self.border_matched(rel, by_slot, matched, (2, 23), (1, 22), (0.15, 0.12))
                    if slot in (2, 23, 3, 24):
                        matched = self.border_matched(rel, by_slot, matched, (3, 24), (2, 23), (0.11, 0.11))
                    if slot in (7, 14):
                        covers = [by_slot.get(s) or self.set_parts(self.file_set(rel))[s] for s in (1, 22)]
                    dressed = garment and slot in garment.worn
                    # Hips look like the cloth over them: bent far, they may touch it from inside.
                    painted = garment.under[part["model"]] if dressed and slot in LEGS else part
                    mesh = textured_region(fitted, normals, body.weights, matched, faces, painted, space, rays, halves, covers,
                                           TRUNK_ENDS.get(slot, (1, -1)))
                    if dressed:
                        mesh = joined(mesh, garment.mesh(part))
            if skirts.get(name) is not None:
                mesh = joined(mesh, self.place_skirt(rel, skirts[name]))
            writer.add_mesh(name, mesh, {"slot": slot, "partId": part["model"], "uv": "texels", "mode": mode,
                                         "source": f"meshes/{rel}"})
        writer.write(os.path.join(CREATOR, OUT_SUBDIR, rel))

    def mode_of(self, rel, part):
        s = part["slot"]
        if s in RIGID and (s == HAT or not garment_of(rel)):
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


def file_set(rel, manifest):
    """The build a source file is made for, 0 if it does not name one."""
    if rel in MADE_FOR:
        return MADE_FOR[rel]
    m = re.search(r"set-?(\d+)", rel)
    if m:
        return int(m.group(1))
    m = re.search(r"(boots|gloves)-k\d+-column(\d+)", rel)
    if m:
        column_of = manifest["tables"][m.group(1)]["column"]
        return min(int(s) for s, c in column_of.items() if c == int(m.group(2)))
    return 0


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
            "head": {"scale": [1.0, 1.0, 1.0],
                     "offset": [0.0, HeadSpace.LIFT, 0.0]},
            "bootShaft": builder.boots.shaft(),
            "waistY": round(builder.body.waist_level(), 6),
        },
        "models": dict(sorted(models.items(), key=lambda kv: int(kv[0]))),
    }
    with open(os.path.join(CREATOR, INDEX_FILE), "w") as fh:
        json.dump(index, fh, indent=1)
        fh.write("\n")
    print(f"{INDEX_FILE}: {len(models)} models, {len(missing)} without an HD part")
    return missing


def sex_of_file(rel, manifest):
    """The body a file is built on. What both sexes can wear (heads, hats) has no build: the male one."""
    return "female" if file_set(rel, manifest) >= manifest["tables"]["femaleFromSet"] else "male"


def shares(files, jobs):
    """Deals the files out to the workers: (sex, files) each, as every worker makes one body."""
    with open(os.path.join(CREATOR, "manifest.json")) as fh:
        manifest = json.load(fh)
    by_sex = {}
    for rel in files:
        by_sex.setdefault(sex_of_file(rel, manifest), []).append(rel)
    out = []
    for sex, own in by_sex.items():
        workers = min(len(own), max(1, round(jobs * len(own) / len(files))))
        out += [(sex, own[k::workers]) for k in range(workers)]
    return out


def run_workers(files, jobs, layout):
    """Builds `files` in several Blender processes at once; raises if any of them fails."""
    with tempfile.TemporaryDirectory(prefix="vpg-hd-parts-") as folder:
        workers = []
        for k, share in enumerate(shares(files, jobs)):
            listing = os.path.join(folder, f"files-{k}.json")
            with open(listing, "w") as fh:
                json.dump(share, fh)
            command = [bpy.app.binary_path, "--background", "--factory-startup", "--python-exit-code", "1",
                       "--python", os.path.abspath(__file__), "--", "--files-from", listing]
            workers.append(subprocess.Popen(command + (["--layout", layout] if layout else [])))
        failed = [w.returncode for w in workers if w.wait() != 0]
    if failed:
        raise SystemExit(f"{len(failed)} of {len(workers)} workers failed; hd-models.json was not rewritten")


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
            sex, files = json.load(fh)
        builder = Builder(args.layout, sex)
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
