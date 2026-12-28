"""Build high-poly HD Character Creator male body shapes from the HD_Characters meshes.

Fits each male HD body set's high-poly surface (meshes-hd/bodies/set-00, set-01, set-02)
onto the anatomical proportions of the corresponding HD_Characters wrestler:
  - hd-edge           (set 0, pack 0 / Skinny 1) -> Edge.glb
  - hd-hhh            (set 1, pack 2 / Medium 1) -> HHH.glb
  - hd-chris-jericho  (set 1, pack 3 / Medium 2) -> Chris_Jericho.glb
  - hd-undertaker     (set 2, pack 5 / Thick 2)  -> Undertaker.glb

Keeps the HD body's high polygon count, five-finger hands, five-toe bare feet, fixed collar
line (so all heads, hair and hats still fit), and 71-bone VPG Rig 2.0 skinning. Writes
`creator/sculpted/body-<name>.glb` (`from` and `to` surfaces for `BodyShape` in
`src/render/character/hdSculptedBody.ts`) and adds the `variants` entries to
`creator/sculpted/bodies.json`.

Usage (from the repository root):
  blender --background --factory-startup --python scripts/blender/build_hd_male_bodies.py
"""
import json
import os
import struct
import sys

import numpy as np
from mathutils.kdtree import KDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_hd_creator_parts import (  # noqa: E402
    CREATOR, REPO, bvh, edges_of, fill_field, glb_meshes, nearest, read_accessor, smooth_field,
    smoothstep, taubin, unfold, unit, vertex_normals,
)

MODELS = os.path.join(REPO, "public", "assets", "characters", "models")
OUT = os.path.join(CREATOR, "sculpted")
CHIN = 1.505  # HD male head chin height

MALE_SOURCES = {
    "hd-edge": {
        "file": "HD_Characters/Edge.glb",
        "set": 0,
        "packs": [0],
        "chin": 1.5895,
        "shift": 0.0,
    },
    "hd-hhh": {
        "file": "HD_Characters/HHH.glb",
        "set": 1,
        "packs": [2],
        "chin": 1.6155,
        "shift": 0.0,
    },
    "hd-chris-jericho": {
        "file": "HD_Characters/Chris_Jericho.glb",
        "set": 1,
        "packs": [3],
        "chin": 1.6194,
        "shift": 0.0,
    },
    "hd-undertaker": {
        "file": "HD_Characters/Undertaker.glb",
        "set": 2,
        "packs": [5],
        "chin": 1.6166,
        "shift": 0.0,
    },
    "hd-christian": {
        "file": "HD_Characters/Christian.glb",
        "set": 0,
        "packs": [],
        "chin": 1.6357,
        "shift": 0.0,
    },
    "hd-jbl": {
        "file": "HD_Characters/JBL.glb",
        "set": 2,
        "packs": [],
        "chin": 1.6000,
        "shift": 0.0,
        "nodes": ["JBL_Body", "JBL_Arm", "JBL_Hand", "JBL_Material", "JBL_momo", "JBL_sune", "JBL_hiza2", "JBL_shoes"],
    },
    "hd-jeff-hardy": {
        "file": "HD_Characters/Jeff_Hardy.glb",
        "set": 0,
        "packs": [],
        "chin": 1.6056,
        "shift": 0.0,
        "exclude": ("acce1", "Zubon_pocket1"),
    },
    "hd-matt-hardy": {
        "file": "HD_Characters/Matt_Hardy.glb",
        "set": 0,
        "packs": [],
        "chin": 1.6232,
        "shift": 0.0,
    },
}

FEMALE_SOURCES = {
    "hd-stephanie-mcmahon": {
        "file": "HD_Characters/Stephanie_McMahon.glb",
        "chin": 1.6295,
        "shift": 0.0,
        "exclude": ("Material11",),
    },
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
    tree = KDTree(len(P))
    for i, p in enumerate(P):
        tree.insert(p, i)
    tree.balance()
    same = np.array([min(i for _, i, _ in tree.find_range(p, near)) for p in P])
    while (same[same] != same).any():
        same = same[same]
    return np.unique(same, return_inverse=True)


def load(path, nodes, joints):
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
            np.add.at(
                own,
                (np.arange(len(own)), to[mesh["attrs"]["JOINTS_0"][:, c].astype(int)]),
                mesh["attrs"]["WEIGHTS_0"][:, c].astype(np.float64),
            )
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
    tri = P[F]
    crossed = (tri[:, :, axis].min(1) < at) & (tri[:, :, axis].max(1) > at)
    out = []
    for i, j in ((0, 1), (1, 2), (2, 0)):
        a, b = tri[crossed, i], tri[crossed, j]
        between = (a[:, axis] - at) * (b[:, axis] - at) < 0
        a, b = a[between], b[between]
        out.append(a + (b - a) * ((at - a[:, axis]) / (b[:, axis] - a[:, axis]))[:, None])
    return np.concatenate(out) if out else np.zeros((0, 3))


def limb_shares(weights, joints):
    limbs = np.array([limb_of(j) for j in joints])
    return np.stack([weights[:, limbs == limb].sum(1) for limb in LIMBS], 1)


def extents(P, F, shares, at):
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


def refined(P, F, W, rounds=2):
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
        F = np.concatenate([
            np.stack(t, 1)
            for t in ((F[:, 0], ab, ca), (F[:, 1], bc, ab), (F[:, 2], ca, bc), (ab, bc, ca))
        ])
    return P, F, W


class MaleBase:
    """One HD male body set with bare feet under the default male head."""

    def __init__(self, body_set):
        with open(os.path.join(CREATOR, "manifest.json")) as fh:
            tables = json.load(fh)["tables"]
        with open(os.path.join(CREATOR, "hd-models.json")) as fh:
            index = json.load(fh)
        self.body_set = body_set
        self.joints = list(index["rig"]["heads"])
        self.heads = {k: np.array(v) for k, v in index["rig"]["heads"].items()}
        boots = tables["boots"]
        feet = [index["models"][str(model)] for model in boots["models"][str(boots["kinds"][0])]["0"]]
        head = tables["head"]["lists"]["male"]["0"]["0"]
        files = {f"meshes-hd/bodies/set-{body_set:02d}.glb": None, "meshes-hd/heads/neck.glb": ["neck"]}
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
        self.fixed = np.zeros(self.n, bool)
        self.fixed[inverse[above]] = True
        body = np.zeros(self.n, bool)
        body[inverse[~above]] = True
        A, B = self.points[self.edges[self.fixed[self.edges].all(1)]].transpose(1, 0, 2)
        for i in np.nonzero(~self.fixed)[0]:
            along = np.clip(((self.points[i] - A) * (B - A)).sum(1) / ((B - A) ** 2).sum(1), 0, 1)
            self.fixed[i] = np.linalg.norm(A + (B - A) * along[:, None] - self.points[i], axis=1).min() < 3e-4
        self.collar = self.fixed & body
        self.limb_weights = limb_shares(self.weights, self.joints)
        self.limb_weights = smooth_field(self.limb_weights, self.edges, self.n, 6)


class MaleTarget:
    """One HD_Characters male body scaled so its chin aligns with the HD male heads."""

    def __init__(self, name, joints):
        spec = MALE_SOURCES[name]
        path = os.path.join(MODELS, spec["file"])
        _, _, meshes = glb_meshes(path)
        if "nodes" in spec:
            body_nodes = list(spec["nodes"])
        else:
            excl = spec.get("exclude", ())
            body_nodes = [n for n in meshes if "_body_" in n and not any(ex in n for ex in excl)]
        P, F, W, heads, _ = load(path, body_nodes, joints)
        scale = CHIN / spec["chin"]
        place = lambda p: p * scale + [0, 0, spec["shift"]]
        self.scale = scale
        self.heads = {k: place(v) for k, v in heads.items()}
        # Two rounds of normal-guided subdivision smoothly round out the Yukes polygons before fitting.
        self.points, self.faces, self.weights = refined(place(P), F, W, rounds=2)
        self.shares = limb_shares(self.weights, joints)
        self.normals = vertex_normals(self.points, self.faces)
        self.trees = []
        for k in range(len(LIMBS)):
            own = self.faces[(self.shares[self.faces, k].mean(1) > 0.12)]
            self.trees.append((bvh(self.points, own), own))

    def closest(self, points, normals, k):
        tree, faces = self.trees[k]
        spot, _, face = nearest(tree, points)
        corners = faces[face]
        facing = unit(self.normals[corners].mean(1))
        return spot, (facing * normals).sum(1) > 0.30


def chest_peak(P, shares):
    chest = (P[:, 0] > 0.04) & (P[:, 0] < 0.16) & (P[:, 1] > 1.15) & (P[:, 1] < 1.42) & (shares[:, 1] < 0.5)
    at = np.nonzero(chest)[0]
    return P[at[P[at, 2].argmax()]]


def hand_size(base, target, side):
    H, T = base.heads, target.heads
    length = lambda h: abs(h["middle_04_leaf" + side][0] - h["hand" + side][0])
    s = float(np.clip(length(T) / length(H), 0.90, 1.04))
    return np.array([s, s, s])


def foot_size(base, target):
    def box(P, weights, joints):
        own = weights[:, [joints.index(j) for j in ("foot_l", "ball_l")]].sum(1) > 0.6
        return np.ptp(P[own], axis=0)
    size = box(target.points, target.weights, base.joints) / box(base.points, base.weights, base.joints)
    length = float(np.clip(size[2], 0.94, 1.04))
    return np.array([float(np.clip(size[0], 0.94, 1.04)), length, length])


def first_guess(base, target):
    P, H, T = base.points, base.heads, target.heads
    x, y = P[:, 0], P[:, 1]
    own, other = chest_peak(P, base.limb_weights), chest_peak(target.points, target.shares)
    crotch = T["thigh_l"][1] - H["thigh_l"][1]
    marks = np.array([
        [0.70, 0.70 + crotch],
        [0.92, 0.92 + crotch],
        [1.10, 1.10 + 0.5 * (other[1] - own[1])],
        [own[1], other[1]],
        [1.40, 1.40 + 0.5 * (T["upperarm_l"][1] - H["upperarm_l"][1])],
        [1.50, 1.50],
    ])
    at = np.linspace(0.72, 1.44, 37)
    mine = extents(P, base.faces, base.limb_weights, at)
    theirs = extents(target.points, target.faces, target.shares, np.interp(at, *marks.T))
    a, b = (np.stack([np.interp(y, at, rows[:, k]) for k in range(3)], 1) for rows in (mine, theirs))
    torso = np.stack([
        x * b[:, 0] / np.maximum(a[:, 0], 1e-4),
        np.interp(y, *marks.T),
        b[:, 1] + (P[:, 2] - a[:, 1]) / np.maximum(a[:, 2] - a[:, 1], 1e-4) * (b[:, 2] - b[:, 1]),
    ], 1)
    out = [torso]
    for limb, chain, axis in (
        ("arm_l", ("upperarm", "lowerarm", "hand"), 0),
        ("arm_r", ("upperarm", "lowerarm", "hand"), 0),
        ("leg_l", ("thigh", "calf", "foot"), 1),
        ("leg_r", ("thigh", "calf", "foot"), 1),
    ):
        side = limb[-2:]
        mine_j = np.array([H[c + side] for c in chain])
        theirs_j = np.array([T[c + side] for c in chain])
        if limb in ("leg_l", "leg_r"):
            theirs_j[2, 1] = foot_size(base, target)[1] * mine_j[2, 1]
        order = np.argsort(mine_j[:, axis])
        t = P[:, axis]
        inside = np.clip(t, mine_j[:, axis].min(), mine_j[:, axis].max())
        shift = np.stack([np.interp(inside, mine_j[order, axis], (theirs_j - mine_j)[order, k]) for k in range(3)], 1)
        out.append(P + shift)
    shares = np.maximum(base.limb_weights, 0)
    shares = shares / shares.sum(1, keepdims=True)
    return sum(p * shares[:, k:k + 1] for k, p in enumerate(out))


def fitted(base, target):
    free = ~base.fixed
    inside = base.edges[free[base.edges].all(1)]
    V = first_guess(base, target)
    V[base.fixed] = base.points[base.fixed]
    shares = np.where(base.limb_weights > 0.06, base.limb_weights, 0)
    shares = shares / shares.sum(1, keepdims=True)
    faces = base.faces[free[base.faces].all(1)]
    for stiffness in (50, 40, 30, 22, 16, 12, 9, 7, 5, 4, 3, 2, 2):
        N = vertex_normals(V, faces)
        move, seen = np.zeros((base.n, 3)), np.zeros(base.n)
        for k in range(len(LIMBS)):
            at = np.nonzero(free & (shares[:, k] > 0))[0]
            spot, good = target.closest(V[at], N[at], k)
            good &= np.linalg.norm(spot - V[at], axis=1) < 0.16
            at, spot = at[good], spot[good]
            move[at] += (spot - V[at]) * shares[at, k:k + 1]
            seen[at] += shares[at, k]
        known = seen > 0.3
        move[known] /= seen[known, None]
        move = np.stack([fill_field(move[:, k], known, inside, base.n) for k in range(3)], 1)
        V = V + smooth_field(move, inside, base.n, stiffness, free)
    return V


def relief_off(V, base, rounds):
    free = ~base.fixed
    inside = base.edges[free[base.edges].all(1)]
    N = vertex_normals(V, base.faces)
    return V + N * ((taubin(V, inside, base.n, rounds, free) - V) * N).sum(1)[:, None]


def defold_local(V, faces, free, rounds=10):
    """Smooth only vertices touching folded triangles so zero triangles stay inverted."""
    V = V.copy()
    edges = edges_of(faces)
    for _ in range(rounds):
        a, b, c = V[faces[:, 0]], V[faces[:, 1]], V[faces[:, 2]]
        fn = np.cross(b - a, c - a)
        cn = np.zeros_like(V)
        for k in range(3):
            np.add.at(cn, faces[:, k], fn)
        bad_f = np.stack([(fn * cn[faces[:, k]]).sum(1) for k in range(3)], 1).max(1) < 0
        if not bad_f.any():
            break
        bad_v = np.zeros(len(V), dtype=bool)
        bad_v[faces[bad_f].ravel()] = True
        bad_v &= free
        if not bad_v.any():
            break
        nbr = np.zeros_like(V)
        cnt = np.zeros(len(V))
        np.add.at(nbr, edges[:, 0], V[edges[:, 1]])
        np.add.at(nbr, edges[:, 1], V[edges[:, 0]])
        np.add.at(cnt, edges[:, 0], 1)
        np.add.at(cnt, edges[:, 1], 1)
        mean = nbr / np.maximum(cnt, 1)[:, None]
        V[bad_v] = 0.4 * V[bad_v] + 0.6 * mean[bad_v]
    return V


def build(base, name, *, collar_rise=0.035, relief_rounds=4, groin_rounds=8):
    target = MaleTarget(name, base.joints)
    P, H = base.points, base.heads
    V = relief_off(fitted(base, target), base, relief_rounds)
    groin = np.linalg.norm((V - [0, target.heads["thigh_l"][1] - 0.08, 0.02]) * [1.0, 0.8, 0.6], axis=1)
    close = 1 - smoothstep(0.04, 0.11 if groin_rounds > 8 else 0.09, groin)
    V = V + (relief_off(V, base, groin_rounds) - V) * close[:, None]
    V = unfold(V, base.faces, base.n, ~base.fixed)
    V = unfold(V, base.faces, base.n, ~base.fixed)

    heads = {k: target.heads[k].copy() for k in base.joints if k in target.heads}
    ring = P[base.collar]
    distance = np.sqrt(((P[:, None] - ring[None]) ** 2).sum(2).min(1))
    rise = smoothstep(0.0, collar_rise, distance)
    V = P + (V - P) * rise[:, None]
    V[base.fixed] = P[base.fixed]
    V = unfold(V, base.faces, base.n, ~base.fixed)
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
        on_hand = smoothstep(abs(wrist[0]) - 0.025, abs(wrist[0]) + 0.008, along)[:, None]
        on_foot = ((1 - smoothstep(ankle[1] - 0.005, ankle[1] + 0.045, P[:, 1])) * (along > 0))[:, None]
        V = V + (as_hand(P) - V) * on_hand + (as_foot(P) - V) * on_foot
        for joint in base.joints:
            if joint.endswith(side) and joint.startswith(FINGERS) or joint == "ik_hand" + side:
                heads[joint] = as_hand(H[joint])
            elif joint.endswith(side) and joint.startswith(("foot", "ball")):
                heads[joint] = as_foot(H[joint])
        if side == "_r":
            heads["socket_offhand_grip"] = heads["ik_hand_l"].copy()
    for joint in ("neck_01", "Head", "root", "ik_hand_root", "ik_hand_gun", "socket_offhand"):
        heads[joint] = H[joint].copy()

    # Final unfold + targeted local defold pass after wrist/ankle blends so no seam triangle folds over.
    V = unfold(V, base.faces, base.n, ~base.fixed)
    V = defold_local(V, base.faces, ~base.fixed, rounds=12)
    V[base.fixed] = P[base.fixed]

    # Keep exact 71-bone HD skin weights (no breast bones on male builds).
    return V, base.weights, heads


def write(path, base, V, weights):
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
    after = {
        "POSITION": points(V),
        "JOINTS_0": accessor(order.astype(np.uint8), 5121, "VEC4"),
        "WEIGHTS_0": accessor(top.astype(np.uint8), 5121, "VEC4", normalized=True),
    }
    while len(binary) % 4:
        binary.append(0)
    doc = {
        "asset": {"version": "2.0", "generator": "VPG build_hd_male_bodies.py"},
        "scene": 0,
        "scenes": [{"nodes": [0, 1]}],
        "nodes": [{"name": "from", "mesh": 0}, {"name": "to", "mesh": 1}],
        "meshes": [
            {"name": name, "primitives": [{"attributes": a, "indices": tris}]}
            for name, a in (("from", before), ("to", after))
        ],
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{"byteLength": len(binary)}],
    }
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as out:
        out.write(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(binary)))
        out.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
        out.write(struct.pack("<II", len(binary), 0x004E4942) + bytes(binary))


def main():
    bodies_path = os.path.join(OUT, "bodies.json")
    with open(bodies_path) as fh:
        index = json.load(fh)
    bases = {}
    variants = {}
    for name, spec in MALE_SOURCES.items():
        body_set = spec["set"]
        if body_set not in bases:
            bases[body_set] = MaleBase(body_set)
        base = bases[body_set]
        V, weights, heads = build(base, name)
        file = f"body-{name}.glb"
        write(os.path.join(OUT, file), base, V, weights)
        variants[name] = {
            "set": body_set,
            "packs": spec["packs"],
            "src": f"sculpted/{file}",
            "heads": {j: [round(float(c), 6) + 0.0 for c in heads[j]] for j in base.joints},
        }
        avg_cm = np.linalg.norm(V - base.points, axis=1).mean() * 100
        max_cm = np.linalg.norm(V - base.points, axis=1).max() * 100
        print(f"{name:18s} (set {body_set}, packs {spec['packs']}): {base.n} pts, avg move {avg_cm:.1f} cm, max {max_cm:.1f} cm", flush=True)
    index["variants"] = variants

    # Build female HD_Characters bodies (73-bone female rig on set 6)
    import build_sculpted_bodies as bsb
    f_base = bsb.Base()
    for fname, fspec in FEMALE_SOURCES.items():
        # Reuse MaleTarget's multi-node loader with build_sculpted_bodies's exact female fitter & soft pass
        MALE_SOURCES[fname] = {"file": fspec["file"], "set": 6, "packs": [], "chin": fspec["chin"], "shift": fspec["shift"], "exclude": fspec.get("exclude", ())}
        # Exclude Stephanie's loose overhanging blazer hem flaps (uwagi2 below y=1.02 in source) where leg2 already defines her hips
        uwagi_verts = set()
        _, _, sm = glb_meshes(os.path.join(MODELS, fspec["file"]))
        # Simply clip target faces on the open front blazer flap (y_scaled in [0.76, 0.94] and z > 0.095)
        target = MaleTarget(fname, f_base.joints)
        # Filter loose front blazer-hem triangles out of torso BVH so hips flow smoothly into thighs
        tf = target.trees[0][1]
        tc = target.points[tf].mean(1)
        keep_tf = ~((tc[:, 1] < 0.95) & (tc[:, 2] > 0.085) & (np.abs(tc[:, 0]) < 0.14))
        target.trees[0] = (bvh(target.points, tf[keep_tf]), tf[keep_tf])
        V = bsb.soft(bsb.fitted(f_base, target), f_base, target)
        # Gentle Laplacian blend on displacement around y=0.72..0.88 so hanging robes never crease
        hem = np.exp(-((f_base.points[:, 1] - 0.80) / 0.07) ** 2) * (~f_base.fixed)
        d_smooth = smooth_field(V - f_base.points, f_base.edges, f_base.n, 24, ~f_base.fixed)
        V = V + (f_base.points + d_smooth - V) * hem[:, None]
        P, H = f_base.points, f_base.heads
        heads = {k: target.heads[k].copy() for k in f_base.joints if k in target.heads}
        ring = P[f_base.collar]
        distance_c = np.sqrt(((P[:, None] - ring[None]) ** 2).sum(2).min(1))
        rise = smoothstep(0.0, 0.095, distance_c)
        V = P + (V - P) * rise[:, None]
        V[f_base.fixed] = P[f_base.fixed]
        V = unfold(V, f_base.faces, f_base.n, ~f_base.fixed)
        foot = bsb.foot_size(f_base, target)
        for side, sign in (("_l", 1), ("_r", -1)):
            hand = bsb.hand_size(f_base, target, side)
            wrist, ankle = H["hand" + side], H["foot" + side]
            there = target.heads["hand" + side]
            ground = target.heads["foot" + side] * [1, 0, 1] + [0, ankle[1] * foot[1], 0]
            as_hand = lambda p: there + (p - wrist) * hand
            as_foot = lambda p: ground + (p - ankle) * foot
            along = P[:, 0] * sign
            on_hand = smoothstep(abs(wrist[0]) - 0.055, abs(wrist[0]) + 0.005, along)[:, None]
            on_foot = ((1 - smoothstep(ankle[1] - 0.01, ankle[1] + 0.07, P[:, 1])) * (along > 0))[:, None]
            V = V + (as_hand(P) - V) * on_hand + (as_foot(P) - V) * on_foot
            for joint in f_base.joints:
                if joint.endswith(side) and joint.startswith(FINGERS) or joint == "ik_hand" + side:
                    heads[joint] = as_hand(H[joint])
                elif joint.endswith(side) and joint.startswith(("foot", "ball")):
                    heads[joint] = as_foot(H[joint])
            if side == "_r":
                heads["socket_offhand_grip"] = heads["ik_hand_l"].copy()
        for joint in ("neck_01", "Head", "root", "ik_hand_root", "ik_hand_gun", "socket_offhand"):
            heads[joint] = H[joint].copy()
        V = unfold(V, f_base.faces, f_base.n, ~f_base.fixed)
        # Transfer breast weights from Stephanie's 73-bone rig
        tree, faces = target.trees[0]
        spot, dist, face = nearest(tree, V)
        corners = faces[face]
        far = np.stack([np.linalg.norm(target.points[corners[:, k]] - spot, axis=1) for k in range(3)], 1)
        share = 1 / np.maximum(far, 1e-6)
        share /= share.sum(1, keepdims=True)
        breast = np.stack([(target.weights[corners, f_base.joints.index(j)] * share).sum(1) for j in bsb.BREASTS], 1)
        breast *= (~f_base.fixed & (dist < 0.035))[:, None] * rise[:, None]
        breast = smooth_field(breast, f_base.edges, f_base.n, 3)
        weights = f_base.weights * (1 - breast.sum(1, keepdims=True))
        weights[:, [f_base.joints.index(j) for j in bsb.BREASTS]] = breast
        del MALE_SOURCES[fname]

        file = f"body-{fname}.glb"
        write(os.path.join(OUT, file), f_base, V, weights)
        index["bodies"][fname] = {
            "src": f"sculpted/{file}",
            "heads": {j: [round(float(c), 6) + 0.0 for c in heads[j]] for j in f_base.joints},
        }
        avg_cm = np.linalg.norm(V - f_base.points, axis=1).mean() * 100
        max_cm = np.linalg.norm(V - f_base.points, axis=1).max() * 100
        print(f"{fname:18s} (female set 6): {f_base.n} pts, avg move {avg_cm:.1f} cm, max {max_cm:.1f} cm", flush=True)

    with open(bodies_path, "w") as fh:
        json.dump(index, fh, indent=2)
        fh.write("\n")


if __name__ == "__main__":
    main()
