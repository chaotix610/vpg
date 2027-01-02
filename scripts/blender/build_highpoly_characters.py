"""Build the *-highpoly.glb versions of the low-poly wrestlers in public/assets/characters/models/.

Each character is subdivided twice (16 triangles for every source triangle) and lightly smoothed,
the same treatment Undertaker-highpoly.glb and jeff-hardy-highpoly.glb were given by hand in
Blender. Those two are not in CHARACTERS, so this script never overwrites them.

Method:
  1. Weld every mesh part into one temporary surface, so the seams between parts (neck, wrists,
     hairline) move together and stay closed. Each part keeps its own UVs, weights and material.
  2. Split every triangle in four, twice. New edge midpoints are lifted onto the curve implied by
     the normals at both ends (as in PN triangles), which rounds the silhouette. Sharp folds, the
     flat caps that close sleeves and trouser legs, and eyelash cards are rounded on their own.
  3. One Laplacian smoothing pass. Open rims move along themselves only, and lips and eyelids are
     held almost still so mouths stay shut.
  4. Put back the order of stacked surfaces (hair over skin, coat over shirt) where rounding pushed
     one through the other, relax any triangle that folded over, and keep the soles on the floor.

Eyes, teeth and similar small parts are exported as they are. Skeleton, rest pose, textures and
materials do not change. Skin weights are interpolated and limited to four bones per vertex.

Usage (from the repository root; writes next to the sources unless --out-dir is given, and
replaces existing output):
  blender --background --factory-startup --python-exit-code 1 \\
      --python scripts/blender/build_highpoly_characters.py -- [NAME ...] [--out-dir DIR]

NAME is a key of CHARACTERS, such as `edge`; the default is all of them. To add a character, give
it an entry in CHARACTERS.
"""

import argparse
import json
import struct
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

REPO = Path(__file__).resolve().parents[2]
MODELS = REPO / "public/assets/characters/models"

# keep: endings of the object names that are exported untouched (eyes, teeth, piercings).
# head: head parts whose object name does not contain "_head_".
CHARACTERS = {
    "chris-jericho": {"keep": ("eye",)},
    "christian": {"keep": ("Material10", "ha2")},
    "edge": {"keep": ("eye4", "Ha3")},
    "hhh": {"keep": ("Eye", "tooth")},
    "jbl": {
        "keep": ("JBL_eye", "JBL_Ha"),
        "head": ("JBL_atama1", "JBL_atama2", "JBL__hair", "JBL_Face"),
    },
    "matt-hardy": {"keep": ("Eye", "Ha")},
    "stephanie-mcmahon": {"keep": ("head_eye", "pias")},
}

ROUNDS = 2

# Distances in metres.
SAME_POINT = 1e-5  # positions this close are the same point
WELD = 0.0005  # near-duplicate source points this close are merged
LAYER_REACH = 0.015  # surfaces this close in the source keep their order
LAYER_GAP = 0.0015  # the gap restored between them, at most

# Angles in degrees. Faces that turn more than this from each other do not share a normal.
CREASE = 120.0  # when rounding
CARD_CREASE = 50.0  # when rounding see-through hair and lash cards
SHADE_CREASE = 70.0  # when shading
FOLD = 150.0  # edges sharper than this are smoothed along the fold only
TURNED = 70.0  # a face turned this far from its source triangle has folded over

# Strengths, 0 to 1.
SOLID_ROUNDING = 1.0
CARD_ROUNDING = 0.5
SMOOTHING = 0.5
RIM_SMOOTHING = 0.05  # lips, eyelids and lashes

# Values of the per-face `group` array. Faces of different groups never share a normal.
GROUP_CAP = 1
GROUP_LASH = 2


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-15)


def cos_degrees(angle):
    return np.cos(np.radians(angle))


def triangle_cross(x, faces):
    return np.cross(x[faces[:, 1]] - x[faces[:, 0]], x[faces[:, 2]] - x[faces[:, 0]])


def face_normals(x, faces):
    return unit(triangle_cross(x, faces))


def corner_normals(x, faces):
    """Face normal at each corner, weighted by the corner's angle."""
    normals = face_normals(x, faces)
    out = np.empty((len(faces), 3, 3))
    for k in range(3):
        u = unit(x[faces[:, (k + 1) % 3]] - x[faces[:, k]])
        v = unit(x[faces[:, (k + 2) % 3]] - x[faces[:, k]])
        out[:, k] = normals * np.arccos(np.clip((u * v).sum(1), -1, 1))[:, None]
    return out


def vertex_normals(x, faces):
    out = np.zeros_like(x)
    corners = corner_normals(x, faces)
    for k in range(3):
        np.add.at(out, faces[:, k], corners[:, k])
    return unit(out)


def crease_normals(x, faces, degrees, group):
    """Normal per face corner, averaged over the faces of the same group around that vertex that
    lie within `degrees` (one value, or one per face) of this face."""
    normals = face_normals(x, faces)
    flat = corner_normals(x, faces).reshape(-1, 3)
    limit = cos_degrees(np.broadcast_to(degrees, len(faces)).astype(float))
    corner_vertex = faces.ravel()
    order = np.argsort(corner_vertex, kind="stable")
    start = np.searchsorted(corner_vertex[order], np.arange(len(x) + 1))
    out = np.empty_like(flat)
    for i in range(len(x)):
        corners = order[start[i] : start[i + 1]]
        if not len(corners):
            continue
        f = corners // 3
        near = normals[f] @ normals[f].T >= np.maximum(limit[f][:, None], limit[f][None]) - 1e-9
        same = group[f][:, None] == group[f][None]
        out[corners] = (near & same).astype(float) @ flat[corners]
    return unit(out).reshape(-1, 3, 3)


def find_edges(faces):
    """Unique edges, the edge index of every face side (all sides 0-1, then 1-2, then 2-0), and
    the number of faces on each edge."""
    sides = np.sort(np.vstack([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), axis=1)
    edges, side_edge, count = np.unique(sides, axis=0, return_inverse=True, return_counts=True)
    return edges, side_edge.ravel(), count


def split_faces(faces, side_edge, vertex_count):
    """Each triangle as four, where edge e's midpoint is vertex `vertex_count + e`."""
    n = len(faces)
    a = vertex_count + side_edge[:n]
    b = vertex_count + side_edge[n : 2 * n]
    c = vertex_count + side_edge[2 * n :]
    quarters = ((faces[:, 0], a, c), (a, faces[:, 1], b), (c, b, faces[:, 2]), (a, b, c))
    return np.vstack([np.stack(t, 1) for t in quarters])


def find_hem_caps(x, faces, body):
    """Flat faces that close off a sleeve or trouser leg: body patches ringed entirely by sharp
    edges. Rounding these together with the cloth around them would balloon the cuff."""
    edges, side_edge, _ = find_edges(faces)
    normals = face_normals(x, faces)
    area = np.linalg.norm(triangle_cross(x, faces), axis=1) / 2
    n = len(faces)

    edge_faces = [[] for _ in edges]
    for k in range(3):
        for f in range(n):
            edge_faces[side_edge[k * n + f]].append(f)
    # (neighbour face, cosine of the angle to it); -1 where there is no single neighbour.
    neighbours = [[] for _ in faces]
    for around in edge_faces:
        if len(around) == 2:
            f, g = around
            cosine = float(normals[f] @ normals[g])
            neighbours[f].append((g, cosine))
            neighbours[g].append((f, cosine))
        else:
            for f in around:
                neighbours[f].append((-1, 1.0 if len(around) == 1 else 0.0))

    seen = np.zeros(n, bool)
    cap = np.zeros(n, bool)
    for first in range(n):
        if seen[first] or not body[first]:
            continue
        patch = [first]
        seen[first] = True
        ring = []
        for f in patch:  # grows while it is walked
            for g, cosine in neighbours[f]:
                if g >= 0 and cosine > 0.82:
                    if not seen[g]:
                        seen[g] = True
                        patch.append(g)
                else:
                    ring.append(cosine)
        points = x[faces[patch]]
        ringed = max(ring, default=1) < 0.35 and area[patch].sum() > 0.001
        sole = points[:, :, 2].min() <= 0.02
        fingertip = np.abs(points[:, :, 0]).max() >= 0.78
        if ringed and not sole and not fingertip:
            cap[patch] = True
            print(f"  hem cap: {len(patch)} faces at {points.mean((0, 1)).round(2)}")
    return cap


def rounded_midpoints(x, faces, edges, side_edge, card, group):
    """Edge midpoints lifted onto the curve given by the normals at both ends."""
    normals = crease_normals(x, faces, np.where(card, CARD_CREASE, CREASE), group)
    strength = np.where(card, CARD_ROUNDING, SOLID_ROUNDING)[:, None]
    lift = np.zeros((len(edges), 3))
    count = np.zeros(len(edges))
    n = len(faces)
    for k in range(3):
        j = (k + 1) % 3
        na, nb = normals[:, k], normals[:, j]
        d = x[faces[:, j]] - x[faces[:, k]]
        bend = -(d * na).sum(1, keepdims=True) * na + (d * nb).sum(1, keepdims=True) * nb
        side = side_edge[k * n : (k + 1) * n]
        np.add.at(lift, side, strength * bend)
        np.add.at(count, side, 1)
    return (x[edges[:, 0]] + x[edges[:, 1]]) / 2 + lift / count[:, None] / 8


def smooth(x, faces, amount, group):
    """One Laplacian pass, `amount` per vertex. Open rims, folds and group borders are smoothed
    along themselves only."""
    edges, side_edge, count = find_edges(faces)
    normals = face_normals(x, faces)
    side_face = np.tile(np.arange(len(faces)), 3)
    order = np.argsort(side_edge, kind="stable")
    start = np.searchsorted(side_edge[order], np.arange(len(edges)))
    two = count == 2
    f = side_face[order[start[two]]]
    g = side_face[order[start[two] + 1]]
    cosine = np.ones(len(edges))
    cosine[two] = (normals[f] * normals[g]).sum(1)
    hard = (count == 1) | (cosine < cos_degrees(FOLD))
    hard[two] |= group[f] != group[g]
    on_rim = np.zeros(len(x), bool)
    on_rim[edges[hard].ravel()] = True

    total = np.zeros_like(x)
    used = np.zeros(len(x))
    for a, b in (edges.T, edges[:, ::-1].T):
        inside = ~on_rim[a]
        np.add.at(total, a[inside], x[b[inside]])
        np.add.at(used, a[inside], 1)
    for a, b in (edges[hard].T, edges[hard][:, ::-1].T):
        np.add.at(total, a, x[b])
        np.add.at(used, a, 1)
    move = total / np.maximum(used, 1)[:, None] - x
    return x + amount[:, None] * move * (used > 0)[:, None]


def keep_layers(flat, x, faces, fixed, free, tuck, hair):
    """Keep each vertex on the side of a nearby surface that it was on in the source.

    `flat` is the subdivided surface before rounding and `fixed` the (vertices, faces) of the
    untouched parts. Vertices in `free` are kept clear of every surface, those in `tuck` only of
    `hair` faces. Returns the points and the number of crossings before and after."""
    fixed_points, fixed_faces = fixed
    n = len(x)
    source = np.vstack([flat, fixed_points])
    all_faces = np.vstack([faces, fixed_faces + n]) if len(fixed_faces) else faces
    tree = BVHTree.FromPolygons(source.tolist(), all_faces.tolist())

    # One row per vertex and nearby face: vertex, face, barycentric weights, signed distance.
    pairs = []
    for i in np.nonzero(free | tuck)[0]:
        p = flat[i]
        found = 0
        near = tree.find_nearest_range(p.tolist(), LAYER_REACH)
        for q, normal, f, distance in sorted(near, key=lambda hit: hit[3]):
            if distance < 2e-4 or i in all_faces[f]:
                continue
            if not free[i] and not (f < len(hair) and hair[f]):
                continue
            q = np.array(q)
            signed = float((p - q) @ np.array(normal))
            if abs(signed) < 0.95 * distance:  # beside the face, not in front of it or behind it
                continue
            corners = np.vstack([source[all_faces[f]].T, np.ones(3) * 1e-1])
            w = np.linalg.lstsq(corners, np.append(q, 1e-1), rcond=None)[0]
            w = np.clip(w, 0, 1)
            w /= w.sum()
            pairs.append((i, f, *w, signed))
            found += 1
            if found == 3:
                break
    if not pairs:
        return x, 0, 0

    pairs = np.array(pairs)
    vertex = pairs[:, 0].astype(int)
    triangle = all_faces[pairs[:, 1].astype(int)]
    weights = pairs[:, 2:5]
    side = np.sign(pairs[:, 5])
    goal = np.minimum(np.abs(pairs[:, 5]), LAYER_GAP)

    def measure():
        """Distance of each vertex on its own side of its face, and the direction it is along."""
        points = np.vstack([x, fixed_points])
        q = (points[triangle] * weights[:, :, None]).sum(1)
        shaded = vertex_normals(points, all_faces)
        normal = unit((shaded[triangle] * weights[:, :, None]).sum(1))
        true = face_normals(points, triangle)
        normal = np.where(((normal * true).sum(1) > 0.5)[:, None], normal, true)
        return ((x[vertex] - q) * normal).sum(1) * side, normal

    distance, normal = measure()
    before = int((distance < -1e-4).sum())
    for _ in range(12):
        need = np.clip(goal - distance, 0, 0.02)
        most = np.zeros(n)
        np.maximum.at(most, vertex, need)
        chosen = (need > 0) & (need >= most[vertex] - 1e-12)
        move = np.zeros_like(x)
        move[vertex[chosen]] = (normal * (side * need)[:, None])[chosen]
        x = x + 0.6 * move
        distance, normal = measure()
    return x, before, int((distance < -1e-4).sum())


def unfold(flat, x, faces):
    """Relax triangles that turned over back towards their source triangle. Returns the points and
    the number of folded triangles before and after."""
    source = face_normals(flat, faces)
    edges, _, _ = find_edges(faces)

    def folded():
        return (face_normals(x, faces) * source).sum(1) < cos_degrees(TURNED)

    bad = folded()
    before = int(bad.sum())
    for _ in range(12):
        if not bad.any():
            break
        pull = np.zeros(len(x))
        pull[faces[bad].ravel()] = 0.35
        around = np.zeros(len(x))
        np.maximum.at(around, edges[:, 0], pull[edges[:, 1]] * 0.4)
        np.maximum.at(around, edges[:, 1], pull[edges[:, 0]] * 0.4)
        x = x + np.maximum(pull, around)[:, None] * (flat - x)
        bad = folded()
    return x, before, int(bad.sum())


class Part:
    """One mesh object, as arrays in Blender world space."""

    def __init__(self, obj, extra_head):
        mesh = obj.data
        if len(mesh.materials) != 1 or any(len(p.vertices) != 3 for p in mesh.polygons):
            raise SystemExit(f"{obj.name}: expected triangles with one material")
        self.obj = obj
        self.head = "_head_" in obj.name or obj.name in extra_head
        self.card = mesh.materials[0].surface_render_method == "BLENDED"
        self.lash = "eyelash" in obj.name
        self.group_names = [g.name for g in obj.vertex_groups]
        self.matrix = np.array(obj.matrix_world)

        n = len(mesh.vertices)
        self.points = world_points(obj)
        faces = np.empty(len(mesh.polygons) * 3, int)
        mesh.polygons.foreach_get("vertices", faces)
        self.faces = faces.reshape(-1, 3)

        loop_uv = np.empty(len(mesh.loops) * 2)
        mesh.uv_layers[0].data.foreach_get("uv", loop_uv)
        loop_uv = loop_uv.reshape(-1, 2)
        self.uv = np.zeros((n, 2))
        self.uv[faces] = loop_uv
        if np.abs(self.uv[faces] - loop_uv).max() >= 1e-6:
            raise SystemExit(f"{obj.name}: a vertex has more than one UV")

        loop_normals = np.zeros(len(mesh.loops) * 3)
        mesh.corner_normals.foreach_get("vector", loop_normals)
        self.normals = np.zeros((n, 3))
        self.normals[faces] = loop_normals.reshape(-1, 3) @ self.matrix[:3, :3].T

        self.weights = np.zeros((n, len(obj.vertex_groups)))
        for v in mesh.vertices:
            for g in v.groups:
                self.weights[v.index, g.group] = g.weight

        self.welded = None  # index of each vertex in the welded surface

    def split(self, midpoint):
        """Split every triangle in four. `midpoint` maps a welded edge to its new welded vertex."""
        edges, side_edge, _ = find_edges(self.faces)
        a, b = edges.T
        ends = zip(self.welded[a].tolist(), self.welded[b].tolist())
        added = [midpoint[(min(i, j), max(i, j))] if i != j else i for i, j in ends]
        self.faces = split_faces(self.faces, side_edge, len(self.points))
        self.welded = np.concatenate([self.welded, added]).astype(int)
        for name in ("points", "uv", "weights", "normals"):
            values = getattr(self, name)
            setattr(self, name, np.vstack([values, (values[a] + values[b]) / 2]))

    def write(self, points, normals):
        """Replace the object's mesh, given world-space points and corner normals."""
        obj = self.obj
        old = obj.data
        name = old.name
        inverse = np.linalg.inv(self.matrix)
        local = points @ inverse[:3, :3].T + inverse[:3, 3]
        local_normals = unit(normals.reshape(-1, 3) @ self.matrix[:3, :3])

        mesh = bpy.data.meshes.new("highpoly")
        mesh.from_pydata(local.tolist(), [], self.faces.tolist())
        mesh.materials.append(old.materials[0])
        layer = mesh.uv_layers.new(name=old.uv_layers[0].name)
        loop_vertex = np.empty(len(mesh.loops), int)
        mesh.loops.foreach_get("vertex_index", loop_vertex)
        layer.data.foreach_set("uv", self.uv[loop_vertex].ravel())
        obj.data = mesh
        bpy.data.meshes.remove(old)
        mesh.name = name

        weights = self.weights
        if weights.shape[1] >= 4:
            fourth = np.sort(weights, axis=1)[:, -4][:, None]
            weights = np.where(weights >= fourth, weights, 0)
        weights = weights / weights.sum(1, keepdims=True)
        obj.vertex_groups.clear()
        for index, group_name in enumerate(self.group_names):
            group = obj.vertex_groups.new(name=group_name)
            for v in np.nonzero(weights[:, index])[0]:
                group.add([int(v)], float(weights[v, index]), "REPLACE")

        mesh.shade_smooth()
        mesh.normals_split_custom_set(local_normals.tolist())
        if mesh.validate(clean_customdata=False):
            raise SystemExit(f"{obj.name}: invalid mesh")


def world_points(obj):
    matrix = np.array(obj.matrix_world)
    local = np.empty(len(obj.data.vertices) * 3)
    obj.data.vertices.foreach_get("co", local)
    return local.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3]


def weld(parts):
    """Number the vertices of all parts as one surface, in each part's `welded`. Returns its
    points."""
    points = np.vstack([p.points for p in parts])
    cells = np.round(points / SAME_POINT).astype(np.int64)
    _, index = np.unique(cells, axis=0, return_inverse=True)
    index = index.ravel()
    x = np.zeros((index.max() + 1, 3))
    x[index] = points

    tree = KDTree(len(x))
    for i, p in enumerate(x.tolist()):
        tree.insert(p, i)
    tree.balance()
    target = np.arange(len(x))
    for i in range(len(x)):
        for _, other, _ in tree.find_range(x[i].tolist(), WELD):
            if other < i:
                target[i] = target[other]
                break
    merged = int((target != np.arange(len(x))).sum())
    print(f"  near-duplicate points welded: {merged}")

    _, index = np.unique(target[index], return_inverse=True)
    index = index.ravel()
    x = np.zeros((index.max() + 1, 3))
    x[index] = points
    offset = 0
    for p in parts:
        p.welded = index[offset : offset + len(p.points)]
        offset += len(p.points)
    return x


def welded_faces(parts):
    """The triangles of the welded surface, without repeated or collapsed ones, and the part
    number of each."""
    faces = np.vstack([p.welded[p.faces] for p in parts])
    owner = np.concatenate([np.full(len(p.faces), i) for i, p in enumerate(parts)])
    _, first = np.unique(np.sort(faces, axis=1), axis=0, return_index=True)
    first = np.sort(first)
    faces, owner = faces[first], owner[first]
    a, b, c = faces.T
    whole = (a != b) & (b != c) & (a != c)
    return faces[whole], owner[whole]


def hair_join(parts, faces, count):
    """1 where hair is welded to the head, fading to 0 within about one source triangle."""
    on_solid = np.zeros(count)
    on_card = np.zeros(count)
    for p in parts:
        (on_card if p.card else on_solid)[p.welded] = 1
    join = on_solid * on_card
    edges, _, _ = find_edges(faces)
    for _ in range(4):
        wider = join.copy()
        np.maximum.at(wider, edges[:, 0], join[edges[:, 1]] - 0.25)
        np.maximum.at(wider, edges[:, 1], join[edges[:, 0]] - 0.25)
        join = wider
    return join


def part_normals(part, x, faces, shading, join):
    """Corner normals for one part, read from the welded surface so that seams do not show."""
    corners = part.welded[part.faces]
    own = face_normals(x[part.welded], part.faces)
    welded = face_normals(x, faces)
    face_index = {tuple(sorted(face)): f for f, face in enumerate(faces.tolist())}
    out = np.empty((len(corners), 3, 3))
    for i, corner in enumerate(corners.tolist()):
        f = face_index.get(tuple(sorted(corner)))
        if f is None:
            out[i] = own[i]
            continue
        flip = 1 if own[i] @ welded[f] >= 0 else -1
        vertices = faces[f].tolist()
        for k in range(3):
            out[i, k] = flip * shading[f, vertices.index(corner[k])]
    if part.card:
        # Hair keeps its source shading, easing into the computed one where it meets the head.
        source = unit(part.normals[part.faces])
        t = join[corners][:, :, None]
        facing = np.where((out * source).sum(2, keepdims=True) < 0, -out, out)
        out = unit(source * (1 - t) + facing * t)
    return out


def read_glb(path):
    """The JSON document and the binary chunk of a GLB."""
    raw = path.read_bytes()
    size = struct.unpack_from("<I", raw, 12)[0]
    return json.loads(raw[20 : 20 + size]), bytearray(raw[20 + size + 8 :])


def joint_names(doc):
    return [doc["nodes"][j]["name"] for j in doc["skins"][0]["joints"]]


def restore_joint_order(path, names):
    """List the skin's joints in the order of `names`. Blender exports them parent by parent, which
    moves the breast bones of the female rig away from the end of the list."""
    doc, binary = read_glb(path)
    exported = joint_names(doc)
    if exported == names:
        return
    if sorted(exported) != sorted(names) or len(doc["skins"]) != 1:
        raise SystemExit(f"{path}: the exported skeleton differs from the source")

    def values(accessor_index, dtype, width):
        accessor = doc["accessors"][accessor_index]
        view = doc["bufferViews"][accessor["bufferView"]]
        if "byteStride" in view:
            raise SystemExit(f"{path}: interleaved buffers are not supported")
        start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        count = accessor["count"] * width
        return np.frombuffer(binary, dtype, count, start).reshape(-1, width)

    skin = doc["skins"][0]
    order = [exported.index(name) for name in names]
    moved = np.argsort(order)  # exported joint number -> restored joint number
    skin["joints"] = [skin["joints"][i] for i in order]
    matrices = values(skin["inverseBindMatrices"], "<f4", 16)
    matrices[:] = matrices[order]
    primitives = [p for mesh in doc["meshes"] for p in mesh["primitives"]]
    for index in {p["attributes"]["JOINTS_0"] for p in primitives}:
        dtype = {5121: "u1", 5123: "<u2"}[doc["accessors"][index]["componentType"]]
        joints = values(index, dtype, 4)
        joints[:] = moved[joints]

    text = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode()
    text += b" " * (-len(text) % 4)
    with path.open("wb") as out:
        out.write(struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(text) + 8 + len(binary)))
        out.write(struct.pack("<I4s", len(text), b"JSON") + text)
        out.write(struct.pack("<I4s", len(binary), b"BIN\0") + binary)


def build(name, out_path):
    spec = CHARACTERS[name]
    source = MODELS / f"{name}.glb"
    print(f"{name}:")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(source))
    objects = [o for o in bpy.data.objects if o.type == "MESH" and o.vertex_groups]
    objects.sort(key=lambda o: o.name)

    parts = []
    fixed_points, fixed_faces, offset = [np.zeros((0, 3))], [np.zeros((0, 3), int)], 0
    for obj in objects:
        if obj.name.endswith(spec["keep"]):
            print(f"  untouched: {obj.name}, {len(obj.data.polygons)} faces")
            fixed_points.append(world_points(obj))
            fixed_faces.append(np.array([p.vertices[:] for p in obj.data.polygons]) + offset)
            offset += len(obj.data.vertices)
        else:
            parts.append(Part(obj, spec.get("head", ())))
    fixed = np.vstack(fixed_points), np.vstack(fixed_faces)

    x = weld(parts)
    faces, owner = welded_faces(parts)
    card = np.array([p.card for p in parts])[owner]
    lash = np.array([p.lash for p in parts])[owner]
    body = np.array([not p.head and not p.card for p in parts])[owner]
    group = GROUP_CAP * find_hem_caps(x, faces, body) + GROUP_LASH * lash

    flat = x.copy()  # the same triangles without any rounding, to compare with
    for _ in range(ROUNDS):
        edges, side_edge, _ = find_edges(faces)
        a, b = edges.T
        added = rounded_midpoints(x, faces, edges, side_edge, card, group)
        midpoint = {(int(i), int(j)): len(x) + e for e, (i, j) in enumerate(edges)}
        for p in parts:
            p.split(midpoint)
        faces = split_faces(faces, side_edge, len(x))
        card, lash, group = np.tile(card, 4), np.tile(lash, 4), np.tile(group, 4)
        x = np.vstack([x, added])
        flat = np.vstack([flat, (flat[a] + flat[b]) / 2])

    edges, _, count = find_edges(faces)
    on_rim = np.zeros(len(x), bool)
    on_rim[edges[count == 1].ravel()] = True
    on_face = np.zeros(len(x), bool)
    for p in parts:
        if p.head and not p.card:
            on_face[p.welded] = True
    on_lash = np.zeros(len(x), bool)
    on_lash[faces[lash].ravel()] = True
    amount = np.where((on_rim & on_face) | on_lash, RIM_SMOOTHING, SMOOTHING)

    floor = flat[:, 2].min()
    x = smooth(x, faces, amount, group)
    x[:, 2] = np.maximum(x[:, 2], floor)
    # Faces keep their sculpted lips and eyelids: they may only tuck under hair.
    x, crossed, crossing = keep_layers(
        flat, x, faces, fixed, ~on_face, on_face & ~on_rim, card & ~lash
    )
    x, folded, folds = unfold(flat, x, faces)
    x[:, 2] = np.maximum(x[:, 2], floor)
    print(f"  layer crossings: {crossed} -> {crossing}, folded faces: {folded} -> {folds}")

    shading = crease_normals(x, faces, SHADE_CREASE, group)
    join = hair_join(parts, faces, len(x))
    for p in parts:
        p.write(x[p.welded], part_normals(p, x, faces, shading, join))

    bpy.ops.export_scene.gltf(
        filepath=str(out_path), export_format="GLB", export_animations=False, export_yup=True
    )
    restore_joint_order(out_path, joint_names(read_glb(source)[0]))
    triangles = sum(len(o.data.polygons) for o in objects)
    print(f"  wrote {out_path}: {triangles} triangles, {out_path.stat().st_size} bytes")


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(prog="build_highpoly_characters.py")
    parser.add_argument("names", nargs="*", metavar="NAME", help="default: every character")
    parser.add_argument("--out-dir", type=Path, default=MODELS)
    args = parser.parse_args(argv)
    unknown = sorted(set(args.names) - set(CHARACTERS))
    if unknown:
        parser.error(f"not in CHARACTERS: {', '.join(unknown)} (known: {', '.join(CHARACTERS)})")
    out_dir = args.out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    for name in args.names or CHARACTERS:
        build(name, out_dir / f"{name}-highpoly.glb")


if __name__ == "__main__":
    main()
