"""Build the HD Character Creator's additional women's bodies.

Every HD part a woman can wear is made from one body surface (build_hd_creator_parts.py), so a
new body does not need clothes of its own: it is enough to know where each point of that surface
goes. This script lays the surface of the default women's build over three other female bodies.
The runtime (src/render/character/hdSculptedBody.ts) then moves every dressed part along with it,
with its distance from the skin.

  1. Size and place. Each body is scaled so that its chin is where the HD heads have theirs, and
     keeps its own proportions below.
  2. First guess. Torso, arms and legs of the HD body are stretched along their axes to the other
     body's landmarks and joints, and given its width and depth.
  3. Fitting. Every point then moves to the closest place on the other body that faces the same
     way, in rounds that start stiff and end loose. Facets and small anatomical detail are
     smoothed away: the creator paints skin and clothes on this surface.
  4. Hands and feet keep the HD shape and take on the other body's size, so a low-poly body gets
     five fingers and five toes, and boots and gloves keep their shape.
  5. Neck. The collar line stays where it is, because all heads, original and sculpted, end there.
  6. Joints are the other body's own, the two breast bones included; those of hands, feet, neck
     and head follow the HD parts.

Reads   creator/hd-models.json and the HD parts of the default women's build,
        models/quarternius/base-characters/superhero-female.glb,
        models/generic/base-characters/vpg-female-01.glb and -02.glb
Writes  creator/sculpted/bodies.json and creator/sculpted/body-<name>.glb, whose nodes `from` and
        `to` are the same surface before and after, `to` with its weights on the female VPG rig

Usage (from the repository root):
  blender --background --factory-startup --python scripts/blender/build_sculpted_bodies.py
"""
import json
import os
import struct
import sys

import numpy as np
from mathutils.kdtree import KDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_hd_creator_parts import (  # noqa: E402
    CREATOR, REPO, bvh, edges_of, fill_field, glb_meshes, nearest, read_accessor, smooth_field, smoothstep, taubin,
    unfold, unit, vertex_normals)

MODELS = os.path.join(REPO, "public", "assets", "characters", "models")
OUT = os.path.join(CREATOR, "sculpted")
BASE_SET = 6  # the default women's build, the only one that has every costume piece
CHIN = 1.505  # of every HD head
BREASTS = ("breast_l", "breast_r")
# Chin height and shift in depth are those of the body's own head in build-sculpted-heads.py.
SOURCES = {
    "superhero-female": {"file": "quarternius/base-characters/superhero-female.glb", "nodes": ("superhero-female_body",),
                         "chin": 1.518, "shift": 0.0},
    # Her body is open under the bikini, which lies on the skin.
    "vpg-female-01": {"file": "generic/base-characters/vpg-female-01.glb", "nodes": ("vpg-female-01_body", "vpg-female-01_bikini"),
                      "chin": 1.428, "shift": -0.030},
    "vpg-female-02": {"file": "generic/base-characters/vpg-female-02.glb", "nodes": ("vpg-female-02_body",),
                      "chin": 1.425, "shift": 0.0},
}
LIMBS = ("torso", "arm_l", "arm_r", "leg_l", "leg_r")
FINGERS = ("hand", "thumb", "index", "middle", "ring", "pinky")


def limb_of(bone):
    side = bone[-2:]
    if bone.startswith(("upperarm", "lowerarm") + FINGERS):
        return "arm" + side
    if bone.startswith(("thigh", "calf", "foot", "ball")):
        return "leg" + side
    return "torso"


def welded(P, near=3e-4):
    """The first point of every place, and which of those each point is at. Rounding would split some places in two."""
    tree = KDTree(len(P))
    for i, p in enumerate(P):
        tree.insert(p, i)
    tree.balance()
    same = np.array([min(i for _, i, _ in tree.find_range(p, near)) for p in P])
    while (same[same] != same).any():
        same = same[same]
    return np.unique(same, return_inverse=True)


def load(path, nodes, joints):
    """Some nodes of a GLB, welded: points, triangles, weights per joint and the joints' places."""
    doc, binary, meshes = glb_meshes(path)
    skin = doc["skins"][0]
    names = [doc["nodes"][j]["name"] for j in skin["joints"]]
    ibm = read_accessor(doc, binary, skin["inverseBindMatrices"]).reshape(-1, 4, 4).astype(np.float64)
    heads = {name: np.linalg.inv(m.T)[:3, 3] for name, m in zip(names, ibm)}
    to = np.array([joints.index(name) for name in names])
    points, tris, weights, owner = [], [], [], []
    for node in nodes:
        mesh = meshes[node]
        own = np.zeros((len(mesh["attrs"]["POSITION"]), len(joints)))
        for c in range(4):
            np.add.at(own, (np.arange(len(own)), to[mesh["attrs"]["JOINTS_0"][:, c].astype(int)]), mesh["attrs"]["WEIGHTS_0"][:, c].astype(np.float64))
        tris.append(mesh["indices"].reshape(-1, 3) + sum(map(len, points)))
        points.append(mesh["attrs"]["POSITION"].astype(np.float64))
        weights.append(own / own.sum(1, keepdims=True))
        owner.append(np.full(len(own), node))
    points = np.concatenate(points)
    first, inverse = welded(points)
    tris = inverse[np.concatenate(tris)]
    tris = tris[(tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 2] != tris[:, 0])]
    member = {node: np.unique(inverse[np.concatenate(owner) == node]) for node in nodes}
    return points[first], tris, np.concatenate(weights)[first], heads, member


def section(P, F, axis, at):
    """The points where the edges of a mesh cross a plane."""
    tri = P[F]
    crossed = (tri[:, :, axis].min(1) < at) & (tri[:, :, axis].max(1) > at)
    out = []
    for i, j in ((0, 1), (1, 2), (2, 0)):
        a, b = tri[crossed, i], tri[crossed, j]
        between = (a[:, axis] - at) * (b[:, axis] - at) < 0
        a, b = a[between], b[between]
        out.append(a + (b - a) * ((at - a[:, axis]) / (b[:, axis] - a[:, axis]))[:, None])
    return np.concatenate(out)


class Base:
    """The HD women's body: the default build with bare feet, under the default head."""

    def __init__(self):
        with open(os.path.join(CREATOR, "manifest.json")) as fh:
            tables = json.load(fh)["tables"]
        with open(os.path.join(CREATOR, "hd-models.json")) as fh:
            index = json.load(fh)
        self.joints = list(index["rig"]["heads"]) + list(BREASTS)
        self.heads = {k: np.array(v) for k, v in index["rig"]["heads"].items()}
        boots = tables["boots"]
        feet = [index["models"][str(model)] for model in boots["models"][str(boots["kinds"][0])]["0"]]
        head = tables["head"]["lists"]["female"]["7"]["22"]
        files = {f"meshes-hd/bodies/set-{BASE_SET:02d}.glb": None, "meshes-hd/heads/neck.glb": ["neck_female"]}
        for entry in feet + [index["models"][str(model)] for model in head]:
            files.setdefault(entry["src"], []).append(entry["node"])
        points, tris, weights, above = [], [], [], []
        for src, nodes in files.items():
            path = os.path.join(CREATOR, src)
            if nodes is None:
                nodes = [n for n in glb_meshes(path)[2] if not n.endswith("_foot")]
            P, F, W, _, _ = load(path, nodes, self.joints)
            tris.append(F + sum(map(len, points)))
            points.append(P)
            weights.append(W)
            above.append(np.full(len(P), "/heads/" in src))
        P, above = np.concatenate(points), np.concatenate(above)
        first, inverse = welded(P)
        self.points, self.weights = P[first], np.concatenate(weights)[first]
        F = inverse[np.concatenate(tris)]
        self.faces = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 2] != F[:, 0])]
        self.n = len(self.points)
        self.edges = edges_of(self.faces)
        self.fixed = np.zeros(self.n, bool)  # head, neck and the collar line
        self.fixed[inverse[above]] = True
        body = np.zeros(self.n, bool)
        body[inverse[~above]] = True
        # Some points of the body lie on the collar line between two points of the neck.
        A, B = self.points[self.edges[self.fixed[self.edges].all(1)]].transpose(1, 0, 2)
        for i in np.nonzero(~self.fixed)[0]:
            along = np.clip(((self.points[i] - A) * (B - A)).sum(1) / ((B - A) ** 2).sum(1), 0, 1)
            self.fixed[i] = np.linalg.norm(A + (B - A) * along[:, None] - self.points[i], axis=1).min() < 3e-4
        self.collar = self.fixed & body
        self.limb_weights = limb_shares(self.weights, self.joints)
        # The limbs blend over a hand's breadth, not over the few millimetres of a rigid weight.
        self.limb_weights = smooth_field(self.limb_weights, self.edges, self.n, 6)


def limb_shares(weights, joints):
    limbs = np.array([limb_of(j) for j in joints])
    return np.stack([weights[:, limbs == limb].sum(1) for limb in LIMBS], 1)


def extents(P, F, shares, at):
    """Half the width, back and front of a torso with its thighs at some heights."""
    trunk = F[(shares[:, 1] + shares[:, 2] < 0.35)[F].all(1)]
    rows = []
    for y in at:
        cut = section(P, trunk, 1, y)
        rows.append([np.abs(cut[:, 0]).max(), cut[:, 2].min(), cut[:, 2].max()] if len(cut) else [np.nan] * 3)
    rows = np.array(rows)
    for k in range(3):
        ok = ~np.isnan(rows[:, k])
        rows[:, k] = np.interp(at, at[ok], rows[ok, k])
    for _ in range(3):
        rows[1:-1] = (rows[:-2] + 2 * rows[1:-1] + rows[2:]) / 4
    return rows


class Target:
    """One of the other bodies, at the size and place of the HD body."""

    def __init__(self, name, joints):
        spec = SOURCES[name]
        P, F, W, heads, member = load(os.path.join(MODELS, spec["file"]), spec["nodes"], joints)
        if len(spec["nodes"]) > 1:  # of the bikini only the lower half
            body = np.zeros(len(P), bool)
            body[member[spec["nodes"][0]]] = True
            F = F[body[F].all(1) | (P[F][:, :, 1].max(1) < 1.0)]
        scale = CHIN / spec["chin"]
        place = lambda p: p * scale + [0, 0, spec["shift"]]
        self.scale = scale
        self.heads = {k: place(v) for k, v in heads.items()}
        self.points, self.faces, self.weights = refined(place(P), F, W)
        self.shares = limb_shares(self.weights, joints)
        self.normals = vertex_normals(self.points, self.faces)
        self.trees = []
        for k in range(len(LIMBS)):
            own = self.faces[(self.shares[self.faces, k].mean(1) > 0.12)]
            self.trees.append((bvh(self.points, own), own))

    def closest(self, points, normals, k):
        """The closest place on one limb for each point, and whether it faces the same way."""
        tree, faces = self.trees[k]
        spot, _, face = nearest(tree, points)
        corners = faces[face]
        facing = unit(self.normals[corners].mean(1))
        return spot, (facing * normals).sum(1) > 0.35


def refined(P, F, W, rounds=1):
    """A finer mesh through the same points: midpoints rounded out by the normals at their ends."""
    for _ in range(rounds):
        N = vertex_normals(P, F)
        edges = edges_of(F)
        number = {(int(a), int(b)): len(P) + i for i, (a, b) in enumerate(edges)}
        a, b = edges.T
        middle, along = (P[a] + P[b]) / 2, P[b] - P[a]
        middle = middle + (N[a] * -(N[a] * -along).sum(1)[:, None] + N[b] * -(N[b] * along).sum(1)[:, None]) / 8
        mid = lambda i, j: np.array([number[(min(x, y), max(x, y))] for x, y in zip(F[:, i].tolist(), F[:, j].tolist())])
        ab, bc, ca = mid(0, 1), mid(1, 2), mid(2, 0)
        P, W = np.concatenate([P, middle]), np.concatenate([W, (W[a] + W[b]) / 2])
        F = np.concatenate([np.stack(t, 1) for t in ((F[:, 0], ab, ca), (F[:, 1], bc, ab), (F[:, 2], ca, bc), (ab, bc, ca))])
    return P, F, W


def bust(P, shares):
    """The most forward point of the left half of the chest."""
    chest = (P[:, 0] > 0.03) & (P[:, 0] < 0.14) & (P[:, 1] > 1.15) & (P[:, 1] < 1.42) & (shares[:, 1] < 0.5)
    at = np.nonzero(chest)[0]
    return P[at[P[at, 2].argmax()]]


def first_guess(base, target):
    """The HD body stretched to the other body's landmarks."""
    P, H, T = base.points, base.heads, target.heads
    x, y = P[:, 0], P[:, 1]
    own, other = bust(P, base.limb_weights), bust(target.points, target.shares)
    crotch = T["thigh_l"][1] - H["thigh_l"][1]
    marks = np.array([[0.70, 0.70 + crotch], [0.92, 0.92 + crotch], [1.10, 1.10 + 0.5 * (other[1] - own[1]) + 0.015],
                      [own[1], other[1]], [1.40, 1.40 + 0.5 * (T["upperarm_l"][1] - H["upperarm_l"][1])], [1.50, 1.50]])
    at = np.linspace(0.72, 1.44, 37)
    mine, theirs = extents(P, base.faces, base.limb_weights, at), extents(target.points, target.faces, target.shares, np.interp(at, *marks.T))
    a, b = (np.stack([np.interp(y, at, rows[:, k]) for k in range(3)], 1) for rows in (mine, theirs))
    torso = np.stack([x * b[:, 0] / a[:, 0], np.interp(y, *marks.T),
                      b[:, 1] + (P[:, 2] - a[:, 1]) / (a[:, 2] - a[:, 1]) * (b[:, 2] - b[:, 1])], 1)
    out = [torso]
    for limb, chain, axis in (("arm_l", ("upperarm", "lowerarm", "hand"), 0), ("arm_r", ("upperarm", "lowerarm", "hand"), 0),
                              ("leg_l", ("thigh", "calf", "foot"), 1), ("leg_r", ("thigh", "calf", "foot"), 1)):
        side = limb[-2:]
        mine, theirs = np.array([H[c + side] for c in chain]), np.array([T[c + side] for c in chain])
        if limb == "leg_l" or limb == "leg_r":
            theirs[2, 1] = foot_size(base, target)[1] * mine[2, 1]
        order = np.argsort(mine[:, axis])
        t = P[:, axis]
        inside = np.clip(t, mine[:, axis].min(), mine[:, axis].max())
        shift = np.stack([np.interp(inside, mine[order, axis], (theirs - mine)[order, k]) for k in range(3)], 1)
        # The same share of the girth everywhere; the fitting does the rest.
        centre = np.stack([np.interp(inside, mine[order, axis], mine[order, k]) for k in range(3)], 1)
        across = (P - centre) * -0.12
        across[:, axis] = 0
        out.append(P + shift + across)
    shares = np.maximum(base.limb_weights, 0)
    shares = shares / shares.sum(1, keepdims=True)
    return sum(p * shares[:, k:k + 1] for k, p in enumerate(out))


def hand_size(base, target, side):
    """Length, thickness and width of the hand as shares of the HD hand's."""
    H, T = base.heads, target.heads
    length = lambda h: abs(h["middle_04_leaf" + side][0] - h["hand" + side][0])
    width = lambda h: abs(h["index_01" + side][2] - h["pinky_01" + side][2])

    def thickness(P, F, h):
        cut = section(P, F, 0, h["hand" + side][0] * 0.35 + h["middle_01" + side][0] * 0.65)
        return np.ptp(cut[:, 1]) if len(cut) else np.nan
    size = np.array([length(T) / length(H),
                     thickness(target.points, target.faces, T) / thickness(base.points, base.faces, H),
                     width(T) / width(H)])
    return np.clip(size, [0.82, 0.80, 0.78], [0.95, 0.95, 0.95])


def foot_size(base, target):
    """Width, height and length of the foot as shares of the HD foot's."""
    def box(P, weights, joints):
        own = weights[:, [joints.index(j) for j in ("foot_l", "ball_l")]].sum(1) > 0.6
        return np.ptp(P[own], axis=0)
    size = box(target.points, target.weights, base.joints) / box(base.points, base.weights, base.joints)
    length = float(np.clip(size[2], 0.86, 0.94))
    return np.array([np.clip(size[0], 0.88, 0.98), length, length])


def fitted(base, target):
    """Every point of the HD body on the other body, but for hands, feet and neck."""
    free = ~base.fixed
    inside = base.edges[free[base.edges].all(1)]
    V = first_guess(base, target)
    V[base.fixed] = base.points[base.fixed]
    shares = np.where(base.limb_weights > 0.06, base.limb_weights, 0)
    shares = shares / shares.sum(1, keepdims=True)
    faces = base.faces[free[base.faces].all(1)]
    for stiffness in (60, 50, 40, 32, 26, 20, 16, 12, 10, 8, 6, 5, 4, 4, 3, 3):
        N = vertex_normals(V, faces)
        move, seen = np.zeros((base.n, 3)), np.zeros(base.n)
        for k in range(len(LIMBS)):
            at = np.nonzero(free & (shares[:, k] > 0))[0]
            spot, good = target.closest(V[at], N[at], k)
            good &= np.linalg.norm(spot - V[at], axis=1) < 0.09
            at, spot = at[good], spot[good]
            move[at] += (spot - V[at]) * shares[at, k:k + 1]
            seen[at] += shares[at, k]
        known = seen > 0.3
        move[known] /= seen[known, None]
        move = np.stack([fill_field(move[:, k], known, inside, base.n) for k in range(3)], 1)
        V = V + smooth_field(move, inside, base.n, stiffness, free)
    return V


def relief_off(V, base, rounds):
    """Smooths in and out of the skin only: points that slid along it would take the texture with them."""
    free = ~base.fixed
    inside = base.edges[free[base.edges].all(1)]
    N = vertex_normals(V, base.faces)
    return V + N * ((taubin(V, inside, base.n, rounds, free) - V) * N).sum(1)[:, None]


def soft(V, base, target):
    """The fitted body without facets and small detail."""
    V = relief_off(V, base, 6)
    tips = np.array([bust(target.points, target.shares)])
    tips = np.concatenate([tips, tips * [-1, 1, 1]])
    near = np.linalg.norm(V[:, None] - tips[None], axis=2).min(1)
    groin = np.linalg.norm((V - [0, target.heads["thigh_l"][1] - 0.08, 0.02]) * [1.0, 0.8, 0.6], axis=1)
    # Both keep their volume: only what is smaller than two or three centimetres goes.
    for close, rounds in ((1 - smoothstep(0.02, 0.05, near), 12), (1 - smoothstep(0.05, 0.11, groin), 20)):
        V = V + (relief_off(V, base, rounds) - V) * close[:, None]
    return unfold(V, base.faces, base.n, ~base.fixed)


def build(base, name):
    target = Target(name, base.joints)
    P, H = base.points, base.heads
    V = soft(fitted(base, target), base, target)
    heads = {k: target.heads[k].copy() for k in base.joints if k in target.heads}
    # The collar stays; the shoulders pass into it.
    ring = P[base.collar]
    distance = np.sqrt(((P[:, None] - ring[None]) ** 2).sum(2).min(1))
    rise = smoothstep(0.0, 0.075, distance)
    V = P + (V - P) * rise[:, None]
    V[base.fixed] = P[base.fixed]
    V = unfold(V, base.faces, base.n, ~base.fixed)

    foot = foot_size(base, target)
    for side, sign in (("_l", 1), ("_r", -1)):
        hand = hand_size(base, target, side)
        wrist, ankle = H["hand" + side], H["foot" + side]
        there = target.heads["hand" + side]
        ground = target.heads["foot" + side] * [1, 0, 1] + [0, ankle[1] * foot[1], 0]
        as_hand = lambda p: there + (p - wrist) * hand
        as_foot = lambda p: ground + (p - ankle) * foot
        along = P[:, 0] * sign
        on_hand = smoothstep(abs(wrist[0]) - 0.055, abs(wrist[0]) + 0.005, along)[:, None]
        on_foot = ((1 - smoothstep(ankle[1] - 0.01, ankle[1] + 0.07, P[:, 1])) * (along > 0))[:, None]
        V = V + (as_hand(P) - V) * on_hand + (as_foot(P) - V) * on_foot
        for joint in base.joints:
            if joint.endswith(side) and joint.startswith(FINGERS) or joint == "ik_hand" + side:
                heads[joint] = as_hand(H[joint])
            elif joint.endswith(side) and joint.startswith(("foot", "ball")):
                heads[joint] = as_foot(H[joint])
        if side == "_r":
            for joint in ("socket_offhand_grip",):
                heads[joint] = heads["ik_hand_l"].copy()
    for joint in ("neck_01", "Head"):
        heads[joint] = H[joint].copy()
    for joint in ("root", "ik_hand_root", "ik_hand_gun", "socket_offhand"):
        heads[joint] = H[joint].copy()

    # Breast weights from the closest place on the other body.
    tree, faces = target.trees[0]
    spot, distance, face = nearest(tree, V)
    corners = faces[face]
    far = np.stack([np.linalg.norm(target.points[corners[:, k]] - spot, axis=1) for k in range(3)], 1)
    share = 1 / np.maximum(far, 1e-6)
    share /= share.sum(1, keepdims=True)
    breast = np.stack([(target.weights[corners, base.joints.index(j)] * share).sum(1) for j in BREASTS], 1)
    breast *= (~base.fixed & (distance < 0.03))[:, None] * rise[:, None]
    breast = smooth_field(breast, base.edges, base.n, 3)
    weights = base.weights * (1 - breast.sum(1, keepdims=True))
    weights[:, [base.joints.index(j) for j in BREASTS]] = breast
    return V, weights, heads, target


def write(path, base, V, weights):
    """A GLB with the surface before and after. Both nodes share the triangles."""
    binary, views, accessors = bytearray(), [], []

    def accessor(array, component, kind, **extra):
        while len(binary) % 4:
            binary.append(0)
        data = np.ascontiguousarray(array).tobytes()
        views.append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(data)})
        binary.extend(data)
        accessors.append({"bufferView": len(views) - 1, "componentType": component, "count": len(array), "type": kind, **extra})
        return len(accessors) - 1

    def points(p):
        p = p.astype(np.float32)
        return accessor(p, 5126, "VEC3", min=p.min(0).tolist(), max=p.max(0).tolist())
    order = np.argsort(-weights, axis=1, kind="stable")[:, :4]
    top = np.take_along_axis(weights, order, 1)
    top = np.floor(top / top.sum(1, keepdims=True) * 255 + 0.5).astype(np.int64)
    top[:, 0] += 255 - top.sum(1)
    tris = accessor(base.faces.reshape(-1).astype(np.uint16), 5123, "SCALAR")
    before = {"POSITION": points(base.points)}
    after = {"POSITION": points(V), "JOINTS_0": accessor(order.astype(np.uint8), 5121, "VEC4"),
             "WEIGHTS_0": accessor(top.astype(np.uint8), 5121, "VEC4", normalized=True)}
    while len(binary) % 4:
        binary.append(0)
    doc = {"asset": {"version": "2.0", "generator": "VPG build_sculpted_bodies.py"}, "scene": 0, "scenes": [{"nodes": [0, 1]}],
           "nodes": [{"name": "from", "mesh": 0}, {"name": "to", "mesh": 1}],
           "meshes": [{"name": name, "primitives": [{"attributes": a, "indices": tris}]} for name, a in (("from", before), ("to", after))],
           "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(binary)}]}
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as out:
        out.write(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(binary)))
        out.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
        out.write(struct.pack("<II", len(binary), 0x004E4942) + bytes(binary))


def main():
    base = Base()
    index = {"version": 1, "kind": "sculpted-bodies",
             "notes": "Women's bodies for the HD Character Creator, written by scripts/blender/build_sculpted_bodies.py; do not hand-edit.",
             "set": BASE_SET, "bodies": {}}
    for name in SOURCES:
        V, weights, heads, _ = build(base, name)
        file = f"body-{name}.glb"
        write(os.path.join(OUT, file), base, V, weights)
        index["bodies"][name] = {"src": f"sculpted/{file}",
                                 "heads": {j: [round(float(c), 6) + 0.0 for c in heads[j]] for j in base.joints}}
        print(f"{name}: {base.n} points, moved {np.linalg.norm(V - base.points, axis=1).mean() * 100:.1f} cm on average", flush=True)
    with open(os.path.join(OUT, "bodies.json"), "w") as fh:
        json.dump(index, fh, indent=2)
        fh.write("\n")


if __name__ == "__main__":
    main()
