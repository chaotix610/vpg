#!/usr/bin/env python3
"""Convert a character on an Auto-Rig Pro export rig to VPG Rig 2.0.

Made for the generic female bodies, whose rig has Auto-Rig Pro's bone names without dots
(`rootx`, `spine_01x`, `thigh_stretchl`, `arm_twistr` ...), an A-pose, a scale of about 250
units, and a character that faces -X. The result is an ordinary 71-bone VPG character: the
template's bone names, order and rest rotations (mannequin-blue.glb), a T-pose, metres, soles
on the floor, facing +Z.

  1. Turn and scale. As for the Quaternius bodies, the hips end up as high as the template's,
     measured with the legs straight down, because clips move the pelvis by absolute amounts.
  2. Fold the bones VPG does not have into the ones it has: twist bones into their limb, palm
     bones into the hand, breast bones into the chest (scripts/add-breast-bones.mjs paints new
     ones). A spine with another number of bones is shared out by height.
  3. Work out how each VPG bone turns from the A-pose into the template's pose. Feet only turn
     to point forward, so the soles stay flat; spine, neck and head keep their posture.
  4. Reshape the mesh for the T-pose, backwards: every vertex goes where ordinary skinning
     brings it back to exactly where it was modelled once the limbs return to the A-pose.
     Shoulders and hips therefore look as sculpted with the arms down, which is where clips
     have them, and not only in a pose nobody holds.
  5. Write the GLB with one mesh node per material. Images and UVs are copied as they are. The
     flat grey the source multiplies its textures by is dropped.

Usage (Python 3 with numpy):
  python3 scripts/convert-autorig-to-vpg.py SOURCE.glb OUT.glb
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import struct
import sys

import numpy as np

REPO = pathlib.Path(__file__).resolve().parent.parent
TEMPLATE = REPO / "public/assets/characters/models/mannequin-blue.glb"

# Mesh node names by source material; others keep the material's name.
PARTS = {
    "_4_body_1_0_0": "body",
    "_4_+bracelet_bracelet_1_0_0": "bikini",
    "_4_face_0_6_1_1": "face",
    "_4_eyeball_5_1_1": "eyes",
    "_5_eyelashes1_1_1_1": "eyelashes-upper",
    "_5_eyelashes2_1_1_1": "eyelashes-lower",
    "_5_eyeshadow_1_1_1": "eyeshadow",
    "_5_+Short_Hair_Clean_hair_1_0_0": "hair",
    "_5_+Short_Hair_Clean_scalp_1_0_0": "scalp",
    "TexMap": "body",
}

SPINE = ("spine_01", "spine_02", "spine_03")
FINGERS = ("index", "middle", "ring", "pinky")
HELPERS_AT_ORIGIN = ("root", "ik_hand_root", "ik_hand_gun", "socket_offhand")
DTYPE = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


# -------------------------------------------------------------------------------- GLB


class Glb:
    def __init__(self, path):
        data = pathlib.Path(path).read_bytes()
        if data[:4] != b"glTF":
            raise SystemExit(f"{path} is not a GLB file")
        size = struct.unpack_from("<I", data, 12)[0]
        self.doc = json.loads(data[20 : 20 + size])
        start = 28 + size
        self.views = [
            data[start + v.get("byteOffset", 0) : start + v.get("byteOffset", 0) + v["byteLength"]]
            for v in self.doc["bufferViews"]
        ]
        self.nodes = self.doc["nodes"]
        self.parent = {c: i for i, n in enumerate(self.nodes) for c in n.get("children", [])}
        self.index = {n.get("name"): i for i, n in enumerate(self.nodes)}

    def read(self, accessor):
        acc = self.doc["accessors"][accessor]
        width, dtype = WIDTH[acc["type"]], np.dtype(DTYPE[acc["componentType"]])
        stride = self.doc["bufferViews"][acc["bufferView"]].get("byteStride", width * dtype.itemsize)
        raw = np.frombuffer(self.views[acc["bufferView"]], np.uint8)[acc.get("byteOffset", 0) :]
        rows = np.lib.stride_tricks.as_strided(raw, (acc["count"], width * dtype.itemsize), (stride, 1))
        return np.ascontiguousarray(rows).view(dtype).reshape(acc["count"], width)

    def world(self, i):
        n = self.nodes[i]
        m = np.eye(4)
        m[:3, :3] = quat_matrix(n.get("rotation", (0, 0, 0, 1))) * np.array(n.get("scale", (1, 1, 1)))
        m[:3, 3] = n.get("translation", (0, 0, 0))
        return self.world(self.parent[i]) @ m if i in self.parent else m


def write_glb(path, doc, views):
    chunks, offset = [], 0
    for view, data in zip(doc["bufferViews"], views, strict=True):
        view["buffer"], view["byteOffset"], view["byteLength"] = 0, offset, len(data)
        chunks.append(data + b"\0" * (-len(data) % 4))
        offset += len(chunks[-1])
    doc["buffers"] = [{"byteLength": offset}]
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    pathlib.Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as out:
        out.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + offset))
        out.write(struct.pack("<I4s", len(text), b"JSON") + text)
        out.write(struct.pack("<I4s", offset, b"BIN\0") + b"".join(chunks))


# -------------------------------------------------------------------------------- rotations


def quat_matrix(q):
    x, y, z, w = np.asarray(q, float) / np.linalg.norm(q)
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


def unit(v):
    return v / np.linalg.norm(v)


def turn(a, b):
    """The shortest rotation that takes direction a to direction b."""
    a, b = unit(a), unit(b)
    v, c = np.cross(a, b), float(a @ b)
    if c < -0.9999:
        raise SystemExit("two bones point in opposite directions")
    k = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + k + k @ k / (1 + c)


def frame(along, across):
    """Axes along the hand, across the knuckles, and out of the back of the hand."""
    x = unit(along)
    y = unit(across - x * (across @ x))
    return np.column_stack([x, y, np.cross(x, y)])


# -------------------------------------------------------------------------------- the two rigs


def source_names(joints):
    """VPG bone -> source joint, for the bones both rigs have."""
    names = {"pelvis": "rootx", "neck_01": "neckx", "Head": "headx"}
    for s in "lr":
        names |= {
            f"clavicle_{s}": f"shoulder{s}", f"upperarm_{s}": f"arm_stretch{s}", f"lowerarm_{s}": f"forearm_stretch{s}",
            f"hand_{s}": f"hand{s}", f"thigh_{s}": f"thigh_stretch{s}", f"calf_{s}": f"leg_stretch{s}",
            f"foot_{s}": f"foot{s}", f"ball_{s}": f"toes_01{s}",
        }
        for f in FINGERS:
            names |= {f"{f}_01_{s}": f"{f}1_base{s}", f"{f}_02_{s}": f"{f}1{s}", f"{f}_03_{s}": f"{f}2{s}"}
        for k in (1, 2, 3):
            names[f"thumb_0{k}_{s}"] = f"thumb{k}{s}"
    missing = sorted(set(names.values()) - set(joints))
    if missing:
        raise SystemExit(f"not an Auto-Rig Pro export rig this script knows; missing {', '.join(missing)}")
    return names


def fold_table(glb, joints, names, heads, template_heads):
    """Source joint -> [(VPG bone, share)]."""
    table = {src: [(vpg, 1.0)] for vpg, src in names.items()}
    spine = sorted((j for j in joints if re.fullmatch(r"spine_\d+x", j)))
    # Spine bones by the height of their middle, as a share of the way from the pelvis to the neck.
    def middles(ys):
        return [(a + b) / 2 for a, b in zip(ys, ys[1:])]

    def shares(ys):
        return (np.array(ys) - ys[0]) / (ys[-1] - ys[0])

    ours = middles(shares([heads["rootx"][1], *(heads[j][1] for j in spine), heads["neckx"][1]]))[1:]
    theirs = middles(shares([template_heads[b][1] for b in ("pelvis", *SPINE, "neck_01")]))
    chain = ("pelvis", *SPINE)
    for joint, at in zip(spine, ours):
        if len(spine) == len(SPINE):
            table[joint] = [(SPINE[spine.index(joint)], 1.0)]
            continue
        weights = [float(np.interp(at, theirs, np.eye(len(chain))[k])) for k in range(len(chain))]
        table[joint] = [(bone, w) for bone, w in zip(chain, weights) if w > 1e-6]
    for joint in joints:  # everything else follows the bone it hangs from
        up = joint
        while up not in table:
            up = glb.nodes[glb.parent[glb.index[up]]]["name"]
        table[joint] = table[up]
    return table


def pose(P, T):
    """Per VPG bone: rotation from the A-pose to the template's pose, and its head in the new pose."""
    R, N = {}, {}
    for b in ("pelvis", *SPINE, "neck_01", "Head", "clavicle_l", "clavicle_r"):
        R[b], N[b] = np.eye(3), P[b]

    def follow(bone, parent):
        N[bone] = N[parent] + R[parent] @ (P[bone] - P[parent])

    def aim(bone, parent, tip):
        """Turns on from the parent until the bone points the way the template's does."""
        follow(bone, parent)
        R[bone] = turn(R[parent] @ (P[tip] - P[bone]), T[tip] - T[bone]) @ R[parent]

    for s in "lr":
        aim(f"upperarm_{s}", f"clavicle_{s}", f"lowerarm_{s}")
        aim(f"lowerarm_{s}", f"upperarm_{s}", f"hand_{s}")
        hand = f"hand_{s}"
        follow(hand, f"lowerarm_{s}")
        axes = lambda H: frame(H[f"middle_01_{s}"] - H[hand], H[f"pinky_01_{s}"] - H[f"index_01_{s}"])
        R[hand] = axes(T) @ axes(P).T
        for f in (*FINGERS, "thumb"):
            a, b, c = (f"{f}_0{k}_{s}" for k in (1, 2, 3))
            aim(a, hand, b)
            aim(b, a, c)
            follow(c, b)
            # The source has no bone after the last joint, so it straightens along with the one before it.
            R[c] = turn(R[b] @ (P[c] - P[b]), T[f"{f}_04_leaf_{s}"] - T[c]) @ R[b]
        aim(f"thigh_{s}", "pelvis", f"calf_{s}")
        aim(f"calf_{s}", f"thigh_{s}", f"foot_{s}")
        foot, ball = f"foot_{s}", f"ball_{s}"
        follow(foot, f"calf_{s}")
        flat = np.array([1, 0, 1])
        R[foot] = turn((P[ball] - P[foot]) * flat, (T[ball] - T[foot]) * flat)
        follow(ball, foot)
        R[ball] = R[foot]
    return R, N


def finish_heads(N, T):
    """Places the bones the source does not have, as convert_quaternius_to_vpg.py does."""
    for name in (*HELPERS_AT_ORIGIN, "pelvis"):
        N[name] = T[name]
    for s in "lr":
        hand, knuckle = f"hand_{s}", f"middle_01_{s}"
        size = np.linalg.norm(N[knuckle] - N[hand]) / np.linalg.norm(T[knuckle] - T[hand])
        N[f"ik_hand_{s}"] = N[hand] + (T[f"ik_hand_{s}"] - T[hand]) * size
        if s == "l":
            N["socket_offhand_grip"] = N[hand] + (T["socket_offhand_grip"] - T[hand]) * size
        for f in (*FINGERS, "thumb"):
            a, b, leaf = f"{f}_02_{s}", f"{f}_03_{s}", f"{f}_04_leaf_{s}"
            N[leaf] = N[b] + (T[leaf] - T[b]) * (np.linalg.norm(N[b] - N[a]) / np.linalg.norm(T[b] - T[a]))
        foot, ball, leaf = f"foot_{s}", f"ball_{s}", f"ball_leaf_{s}"
        N[leaf] = N[ball] + (T[leaf] - T[ball]) * (np.linalg.norm(N[ball] - N[foot]) / np.linalg.norm(T[ball] - T[foot]))


# -------------------------------------------------------------------------------- main


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("source")
    parser.add_argument("out")
    args = parser.parse_args()
    stem = pathlib.Path(args.out).stem

    tmpl = Glb(TEMPLATE)
    bones = [tmpl.nodes[j]["name"] for j in tmpl.doc["skins"][0]["joints"]]
    up = {b: tmpl.nodes[tmpl.parent[tmpl.index[b]]]["name"] for b in bones}
    rest = {b: tmpl.world(tmpl.index[b]) for b in bones}
    T = {b: m[:3, 3] for b, m in rest.items()}

    src = Glb(args.source)
    skin = src.doc["skins"][0]
    joints = [src.nodes[j]["name"] for j in skin["joints"]]
    names = source_names(joints)
    raw = {j: src.world(src.index[j]) for j in joints}
    binds = src.read(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    if max(np.abs(raw[j] @ b - np.eye(4)).max() for j, b in zip(joints, binds)) > 1e-2:
        raise SystemExit("the source's rest pose is not its bind pose")
    heads = {j: m[:3, 3] for j, m in raw.items()}

    prims = [q for m in src.doc["meshes"] for q in m["primitives"]]
    floor = min(src.read(q["attributes"]["POSITION"])[:, 1].min() for q in prims)

    # -X becomes +Z. The toes tell the way she faces.
    facing = heads["toes_01l"] - heads["footl"]
    G = turn(facing * [1, 0, 1], np.array([0.0, 0.0, 1.0]))
    G = np.round(G / 1.0) if np.abs(G - np.round(G)).max() < 0.3 else G  # a quarter turn, not the splay of the foot
    sign = G @ (heads["arm_stretchl"] - heads["arm_stretchr"])
    if sign[0] <= 0:
        raise SystemExit("left and right are swapped")

    # Height of the hips with the legs in the template's pose, for a scale of 1.
    down = lambda a, b: -unit(T[b] - T[a])[1]
    reach = lambda a, b: np.linalg.norm(heads[names[a]] - heads[names[b]])
    hips = reach("thigh_l", "calf_l") * down("thigh_l", "calf_l") + reach("calf_l", "foot_l") * down("calf_l", "foot_l")
    hips += heads["footl"][1] - floor
    scale = T["thigh_l"][1] / hips
    hip = G @ (heads["thigh_stretchl"] + heads["thigh_stretchr"]) / 2 * scale
    shift = np.array([0, T["thigh_l"][1], T["thigh_l"][2]]) - hip
    place = lambda v: (np.asarray(v) @ G.T) * scale + shift

    P = {vpg: place(heads[j]) for vpg, j in names.items()}
    # Spine joints at the template's shares of the way up, on the source's own spine; or where the source has them.
    column = [heads["rootx"], *(heads[j] for j in sorted(j for j in joints if re.fullmatch(r"spine_\d+x", j))), heads["neckx"]]
    column = np.array([place(p) for p in column])
    if len(column) == len(SPINE) + 2:
        P |= dict(zip(SPINE, column[1:-1]))
    else:
        for b in SPINE:
            y = np.interp(T[b][1], [T["pelvis"][1], T["neck_01"][1]], [column[0][1], column[-1][1]])
            P[b] = np.array([0, y, np.interp(y, column[:, 1], column[:, 2])])

    R, N = pose(P, T)
    # Back from the T-pose to the pose she was modelled in, per bone: x -> R^T (x - new head) + old head.
    back = np.zeros((len(bones), 3, 4))
    for i, b in enumerate(bones):
        r = R.get(b, np.eye(3)).T
        back[i, :, :3] = r
        back[i, :, 3] = P[b] - r @ N[b] if b in R else 0
    finish_heads(N, T)

    table = fold_table(src, joints, names, heads, T)
    share = np.zeros((len(joints), len(bones)))
    for j, joint in enumerate(joints):
        for bone, w in table[joint]:
            share[j, bones.index(bone)] = w

    doc = {k: src.doc[k] for k in ("asset", "materials", "textures", "samplers", "images") if k in src.doc}
    views, view_info, accessors = [], [], []

    def add_view(data, target=None):
        views.append(data)
        view_info.append({"target": target} if target else {})
        return len(views) - 1

    def add_accessor(values, component, kind, target, bounds=False):
        values = np.ascontiguousarray(values, DTYPE[component])
        acc = {"bufferView": add_view(values.tobytes(), target), "componentType": component, "count": len(values), "type": kind}
        if bounds:
            acc |= {"min": values.min(0).tolist(), "max": values.max(0).tolist()}
        accessors.append(acc)
        return len(accessors) - 1

    for image in doc.get("images", []):
        image["bufferView"] = add_view(src.views[image["bufferView"]])
    for material in doc["materials"]:
        pbr = material.setdefault("pbrMetallicRoughness", {})
        if "baseColorTexture" in pbr:
            pbr.pop("baseColorFactor", None)

    order = {b: i for i, b in enumerate(bones)}
    nodes = []
    for b in bones:
        node = {"name": b}
        turned = rest[up[b]][:3, :3] if up[b] in rest else np.eye(3)
        origin = N[up[b]] if up[b] in N else np.zeros(3)
        node["translation"] = (turned.T @ (N[b] - origin)).tolist()
        node["rotation"] = tmpl.nodes[tmpl.index[b]].get("rotation", [0, 0, 0, 1])
        children = [order[c] for c in bones if up[c] == b]
        if children:
            node["children"] = children
        nodes.append(node)

    meshes, squeezed, drift, dropped = [], 1.0, 0.0, 0.0
    for q in prims:
        attributes = {k: src.read(v) for k, v in q["attributes"].items()}
        full = np.zeros((len(attributes["POSITION"]), len(bones)))
        for c in range(4):
            full += share[attributes["JOINTS_0"][:, c]] * attributes["WEIGHTS_0"][:, c : c + 1].astype(float)
        best = np.argsort(-full, axis=1, kind="stable")[:, :4]
        weights = np.take_along_axis(full, best, 1)
        dropped = max(dropped, float((1 - weights.sum(1) / full.sum(1)).max()))
        weights /= weights.sum(1, keepdims=True)
        weights = weights.astype(np.float32).astype(float)

        modelled = place(attributes["POSITION"].astype(float))
        blend = np.einsum("vk,vkij->vij", weights, back[best])
        turned = blend[:, :, :3]
        squeezed = min(squeezed, float(np.linalg.det(turned).min()))
        posed = np.linalg.solve(turned, (modelled - blend[:, :, 3])[:, :, None])[:, :, 0]
        normals = np.einsum("vji,vj->vi", turned, attributes["NORMAL"].astype(float) @ G.T)
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-9)
        check = np.einsum("vij,vj->vi", turned, posed.astype(np.float32)) + blend[:, :, 3]
        drift = max(drift, float(np.abs(check - modelled).max()))

        out = {
            "POSITION": add_accessor(posed, 5126, "VEC3", 34962, bounds=True),
            "NORMAL": add_accessor(normals, 5126, "VEC3", 34962),
        }
        for key in sorted(k for k in attributes if k.startswith("TEXCOORD_")):
            out[key] = add_accessor(attributes[key], 5126, "VEC2", 34962)
        out["JOINTS_0"] = add_accessor(np.where(weights > 0, best, 0), 5121, "VEC4", 34962)
        out["WEIGHTS_0"] = add_accessor(weights, 5126, "VEC4", 34962)
        index = src.doc["accessors"][q["indices"]]
        indices = add_accessor(src.read(q["indices"]), index["componentType"], "SCALAR", 34963)
        material = src.doc["materials"][q["material"]]["name"]
        name = f"{stem}_{PARTS.get(material, material)}"
        meshes.append({"name": name, "primitives": [{"attributes": out, "indices": indices, "material": q["material"]}]})
        nodes.append({"name": name, "mesh": len(meshes) - 1, "skin": 0})

    inverse = []
    for b in bones:
        m = np.eye(4)
        m[:3, :3] = rest[b][:3, :3].T
        m[:3, 3] = -m[:3, :3] @ N[b]
        inverse.append(m.T.ravel())
    nodes.append({"name": stem, "children": [*range(len(bones), len(nodes)), order["root"]]})
    doc |= {
        "asset": {"version": "2.0", "generator": "VPG convert-autorig-to-vpg.py"},
        "scene": 0,
        "scenes": [{"nodes": [len(nodes) - 1]}],
        "nodes": nodes,
        "meshes": meshes,
        "skins": [{"name": stem, "joints": list(range(len(bones))), "inverseBindMatrices": add_accessor(np.array(inverse), 5126, "MAT4", None)}],
        "accessors": accessors,
        "bufferViews": view_info,
    }
    write_glb(args.out, doc, views)

    angle = lambda m: np.degrees(np.arccos(np.clip((np.trace(m) - 1) / 2, -1, 1)))
    twist = max(angle(R[f"hand_{s}"] @ R[f"lowerarm_{s}"].T) for s in "lr")
    top = max(a["max"][1] for a in accessors if "max" in a)
    low = min(a["min"][1] for a in accessors if "min" in a)
    print(f"{args.out}: {len(bones)} joints, {len(prims)} meshes, {top - low:.3f} m tall, soles at {low * 1000:+.1f} mm, scale {scale:.6f}")
    print(f"  arms raised {angle(R['upperarm_l']):.0f} deg, legs turned {angle(R['thigh_l']):.0f}, hands {twist:.0f}, feet {angle(R['foot_l']):.0f}")
    print(f"  back in the modelled pose the mesh is within {drift * 1e6:.0f} um; strongest squeeze {squeezed:.2f}; weight dropped {dropped:.3f}")


if __name__ == "__main__":
    sys.exit(main())
