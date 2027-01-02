#!/usr/bin/env python3
"""Convert HD_Characters (Yukes / Day of Reckoning style skeleton) GLBs to VPG Rig 2.0.

Source models: ~19.5-unit tall characters in T-pose facing +Z with Japanese Yukes bone names
(`root`, `kosi`, `mune`, `kubi`, `atama`, `d_kuchi`, `mabuta`, `mayuge`, `l/r_sakotsu`,
`l/r_ninoude`, `l/r_hizi`, `l/r_te`, `l/r_yubi00`, `l/r_yubi10`, `l/r_momo`, `l/r_sune`,
`l/r_ashi`), one or two skinned meshes sharing a vertex buffer across primitives, normalized
uint8 weights, and FBX2glTF unlit/emissive materials.

Output: 71-bone VPG Rig 2.0 GLBs matching `public/assets/characters/models/mannequin-blue.glb`
(exact bone names, order, hierarchy, and rest rotations), scaled uniformly so hip height
(`thigh_l`/`thigh_r` Y) equals the template's (0.9321 m) with soles resting at Y = 0 and hips
centred on the template's hips so every VPG clip keeps feet planted.

Each primitive is compacted to only the vertices it references (so no two primitives share a
bufferView, which keeps downstream tools like `scripts/add-breast-bones.mjs` safe), weights are
stored as normalized float32, and bogus FBX2glTF `KHR_materials_unlit` / `emissiveFactor`
properties are stripped so characters respond to scene lighting.

For female characters (e.g. `Stephanie_McMahon.glb`), run `scripts/add-breast-bones.mjs` on the
converted output to promote it to the 73-bone Female VPG Rig.

The nodes inside each output are named after the output file, and other scripts look them up by
those names (`Edge_head_eye4`, `HHH_body_Body`). Convert under the original file names and rename
afterwards: the models in `public/assets/characters/models/` are `edge.glb`, `hhh.glb` and so on.

Usage:
  python3 scripts/convert-hd-characters-to-vpg.py SOURCE.glb OUT.glb
  python3 scripts/convert-hd-characters-to-vpg.py --dir SRC_DIR --out-dir OUT_DIR
"""

from __future__ import annotations

import argparse
import copy
import json
import pathlib
import struct
import sys

import numpy as np

REPO = pathlib.Path(__file__).resolve().parent.parent
TEMPLATE = REPO / "public/assets/characters/models/mannequin-blue.glb"

HELPERS_AT_ORIGIN = ("root", "ik_hand_root", "ik_hand_gun", "socket_offhand")
FINGERS = ("index", "middle", "ring", "pinky")

# Source Yukes bone -> VPG Rig 2.0 bone.
SRC_TO_VPG = {
    "root": "pelvis",
    "kosi": "spine_01",
    "mune": "spine_03",
    "kubi": "neck_01",
    "atama": "Head",
    "d_kuchi": "Head",
    "mabuta": "Head",
    "mayuge": "Head",
    "l_sakotsu": "clavicle_l",
    "r_sakotsu": "clavicle_r",
    "l_ninoude": "upperarm_l",
    "r_ninoude": "upperarm_r",
    "l_hizi": "lowerarm_l",
    "r_hizi": "lowerarm_r",
    "l_te": "hand_l",
    "r_te": "hand_r",
    "l_yubi00": "thumb_01_l",
    "r_yubi00": "thumb_01_r",
    "l_yubi10": "middle_01_l",
    "r_yubi10": "middle_01_r",
    "l_momo": "thigh_l",
    "r_momo": "thigh_r",
    "l_sune": "calf_l",
    "r_sune": "calf_r",
    "l_ashi": "foot_l",
    "r_ashi": "foot_r",
}

DTYPE = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def quat_matrix(q):
    x, y, z, w = np.asarray(q, float)
    n = np.linalg.norm([x, y, z, w])
    if n == 0:
        return np.eye(3)
    x, y, z, w = x / n, y / n, z / n, w / n
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


class Glb:
    def __init__(self, path: pathlib.Path | str):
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

    def read(self, accessor: int) -> np.ndarray:
        acc = self.doc["accessors"][accessor]
        width, dtype = WIDTH[acc["type"]], np.dtype(DTYPE[acc["componentType"]])
        stride = self.doc["bufferViews"][acc["bufferView"]].get("byteStride", width * dtype.itemsize)
        raw = np.frombuffer(self.views[acc["bufferView"]], np.uint8)[acc.get("byteOffset", 0) :]
        rows = np.lib.stride_tricks.as_strided(raw, (acc["count"], width * dtype.itemsize), (stride, 1))
        arr = np.ascontiguousarray(rows).view(dtype).reshape(acc["count"], width)
        if acc.get("normalized"):
            if acc["componentType"] == 5121:
                arr = arr.astype(np.float32) / 255.0
            elif acc["componentType"] == 5123:
                arr = arr.astype(np.float32) / 65535.0
        return arr

    def world(self, i: int) -> np.ndarray:
        n = self.nodes[i]
        if "matrix" in n:
            m = np.array(n["matrix"], float).reshape(4, 4).T
        else:
            m = np.eye(4)
            m[:3, :3] = quat_matrix(n.get("rotation", (0, 0, 0, 1))) * np.array(n.get("scale", (1, 1, 1)), float)
            m[:3, 3] = n.get("translation", (0, 0, 0))
        return self.world(self.parent[i]) @ m if i in self.parent else m


def write_glb(path: pathlib.Path | str, doc: dict, views: list[bytes]) -> None:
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


def clean_materials(materials: list[dict]) -> list[dict]:
    """Strip FBX2glTF unlit/ambient-emissive artifacts while keeping alphaMode/doubleSided/textures."""
    cleaned = []
    for m in materials:
        mat = copy.deepcopy(m)
        exts = mat.get("extensions")
        if isinstance(exts, dict):
            exts.pop("KHR_materials_unlit", None)
            if not exts:
                mat.pop("extensions", None)
        mat.pop("emissiveFactor", None)
        pbr = mat.setdefault("pbrMetallicRoughness", {})
        pbr.setdefault("metallicFactor", 0)
        pbr.setdefault("roughnessFactor", 0.9)
        cleaned.append(mat)
    return cleaned


def compute_vpg_heads(P: dict[str, np.ndarray], T: dict[str, np.ndarray], toe_z: dict[str, float]) -> dict[str, np.ndarray]:
    """Place all 71 VPG Rig 2.0 bones on the character's scaled joints."""
    N: dict[str, np.ndarray] = {}
    for name in (*HELPERS_AT_ORIGIN, "pelvis"):
        N[name] = T[name].copy()

    N["spine_01"] = P["kosi"].copy()
    N["spine_03"] = P["mune"].copy()
    r = (T["spine_02"][1] - T["spine_01"][1]) / (T["spine_03"][1] - T["spine_01"][1])
    N["spine_02"] = N["spine_01"] + r * (N["spine_03"] - N["spine_01"])
    N["neck_01"] = P["kubi"].copy()
    N["Head"] = P["atama"].copy()

    for s, sign in (("l", 1.0), ("r", -1.0)):
        N[f"upperarm_{s}"] = P[f"{s}_ninoude"].copy()
        N[f"lowerarm_{s}"] = P[f"{s}_hizi"].copy()
        N[f"hand_{s}"] = P[f"{s}_te"].copy()
        # Keep clavicle at source sakotsu Y/Z with the template's tiny X offset so L/R don't coincide.
        sak = P[f"{s}_sakotsu"]
        N[f"clavicle_{s}"] = np.array([sign * abs(T["clavicle_l"][0]), sak[1], sak[2]], dtype=float)

        N[f"middle_01_{s}"] = P[f"{s}_yubi10"].copy()
        N[f"thumb_01_{s}"] = P[f"{s}_yubi00"].copy()

        sh = np.linalg.norm(N[f"middle_01_{s}"] - N[f"hand_{s}"]) / np.linalg.norm(T[f"middle_01_{s}"] - T[f"hand_{s}"])
        for f in ("index", "ring", "pinky"):
            N[f"{f}_01_{s}"] = N[f"middle_01_{s}"] + (T[f"{f}_01_{s}"] - T[f"middle_01_{s}"]) * sh
        for f in (*FINGERS, "thumb"):
            chain = [f"{f}_01_{s}", f"{f}_02_{s}", f"{f}_03_{s}", f"{f}_04_leaf_{s}"]
            for parent, child in zip(chain, chain[1:]):
                N[child] = N[parent] + (T[child] - T[parent]) * sh
        N[f"ik_hand_{s}"] = N[f"hand_{s}"] + (T[f"ik_hand_{s}"] - T[f"hand_{s}"]) * sh

        N[f"thigh_{s}"] = P[f"{s}_momo"].copy()
        N[f"calf_{s}"] = P[f"{s}_sune"].copy()
        N[f"foot_{s}"] = P[f"{s}_ashi"].copy()
        sz = (toe_z[s] - N[f"foot_{s}"][2]) / (T[f"ball_leaf_{s}"][2] - T[f"foot_{s}"][2])
        sy = N[f"foot_{s}"][1] / T[f"foot_{s}"][1]
        for parent, child in ((f"foot_{s}", f"ball_{s}"), (f"ball_{s}", f"ball_leaf_{s}")):
            d = T[child] - T[parent]
            N[child] = N[parent] + np.array([d[0], d[1] * sy, d[2] * sz], dtype=float)

    sh_l = np.linalg.norm(N["middle_01_l"] - N["hand_l"]) / np.linalg.norm(T["middle_01_l"] - T["hand_l"])
    N["socket_offhand_grip"] = N["hand_l"] + (T["socket_offhand_grip"] - T["hand_l"]) * sh_l
    return N


def convert_one(src_path: pathlib.Path, out_path: pathlib.Path, tmpl: Glb) -> None:
    stem = out_path.stem
    src = Glb(src_path)

    bones = [tmpl.nodes[j]["name"] for j in tmpl.doc["skins"][0]["joints"]]
    bone_order = {b: i for i, b in enumerate(bones)}
    up = {b: tmpl.nodes[tmpl.parent[tmpl.index[b]]]["name"] for b in bones}
    rest = {b: tmpl.world(tmpl.index[b]) for b in bones}
    T = {b: m[:3, 3] for b, m in rest.items()}

    # Gather all source joint world positions and validate unknown joints.
    src_heads: dict[str, np.ndarray] = {}
    for sk in src.doc.get("skins", []):
        ibms = src.read(sk["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
        for jnode, ibm in zip(sk["joints"], ibms, strict=True):
            jname = src.nodes[jnode]["name"]
            if jname not in SRC_TO_VPG:
                raise SystemExit(f"{src_path}: unmapped source joint '{jname}'")
            w = src.world(jnode)
            if np.abs(w @ ibm - np.eye(4)).max() > 1e-2:
                raise SystemExit(f"{src_path}: joint '{jname}' rest pose does not match bind pose")
            src_heads[jname] = w[:3, 3]

    # Collect mesh nodes (with their skin and world transform).
    mesh_nodes = [
        (ni, n) for ni, n in enumerate(src.nodes) if "mesh" in n and "skin" in n
    ]
    if not mesh_nodes:
        raise SystemExit(f"{src_path}: no skinned mesh nodes found")

    # Find floor (lowest vertex Y across all skinned meshes).
    floor = float("inf")
    for ni, n in mesh_nodes:
        mw = src.world(ni)
        mesh = src.doc["meshes"][n["mesh"]]
        seen_pos: set[int] = set()
        for pr in mesh["primitives"]:
            pa = pr["attributes"]["POSITION"]
            if pa in seen_pos:
                continue
            seen_pos.add(pa)
            pts = src.read(pa).astype(float)
            pts_w = pts @ mw[:3, :3].T + mw[:3, 3]
            floor = min(floor, float(pts_w[:, 1].min()))

    # Verify facing (+Z) and left (+X).
    if src_heads["l_ninoude"][0] <= src_heads["r_ninoude"][0]:
        raise SystemExit(f"{src_path}: expected character left at +X")

    s_hip_y = 0.5 * (src_heads["l_momo"][1] + src_heads["r_momo"][1]) - floor
    t_hip_y = 0.5 * (T["thigh_l"][1] + T["thigh_r"][1])
    scale = t_hip_y / s_hip_y

    hip_mid = 0.5 * (src_heads["l_momo"] + src_heads["r_momo"]) * scale
    shift = np.array([-hip_mid[0], -floor * scale, T["thigh_l"][2] - hip_mid[2]], dtype=float)
    place = lambda v: np.asarray(v, float) * scale + shift

    P = {j: place(pos) for j, pos in src_heads.items()}

    # Measure toe tip Z for each foot in scaled+shifted space.
    toe_z = {"l": -float("inf"), "r": -float("inf")}
    for ni, n in mesh_nodes:
        mw = src.world(ni)
        sk = src.doc["skins"][n["skin"]]
        jnames = [src.nodes[j]["name"] for j in sk["joints"]]
        mesh = src.doc["meshes"][n["mesh"]]
        pr0 = mesh["primitives"][0]
        pts_w = place(src.read(pr0["attributes"]["POSITION"]).astype(float) @ mw[:3, :3].T + mw[:3, 3])
        jts = src.read(pr0["attributes"]["JOINTS_0"])
        wts = src.read(pr0["attributes"]["WEIGHTS_0"]).astype(float)
        for s in ("l", "r"):
            bname = f"{s}_ashi"
            if bname in jnames:
                bi = jnames.index(bname)
                mask = ((jts == bi) & (wts > 0.3)).any(axis=1)
                if mask.any():
                    toe_z[s] = max(toe_z[s], float(pts_w[mask, 2].max()))

    N = compute_vpg_heads(P, T, toe_z)

    # Assemble clean output glTF document.
    doc: dict = {}
    for k in ("textures", "samplers", "images"):
        if k in src.doc:
            doc[k] = copy.deepcopy(src.doc[k])
    doc["materials"] = clean_materials(src.doc.get("materials", []))

    views: list[bytes] = []
    view_info: list[dict] = []
    accessors: list[dict] = []

    def add_view(data: bytes, target: int | None = None) -> int:
        views.append(data)
        view_info.append({"target": target} if target else {})
        return len(views) - 1

    def add_accessor(values: np.ndarray, component: int, kind: str, target: int | None, bounds: bool = False) -> int:
        arr = np.ascontiguousarray(values, DTYPE[component])
        acc: dict = {
            "bufferView": add_view(arr.tobytes(), target),
            "componentType": component,
            "count": len(arr),
            "type": kind,
        }
        if bounds:
            acc["min"] = arr.min(0).tolist()
            acc["max"] = arr.max(0).tolist()
        accessors.append(acc)
        return len(accessors) - 1

    for image in doc.get("images", []):
        image["bufferView"] = add_view(src.views[image["bufferView"]])

    # 71 VPG joint nodes in exact canonical order.
    nodes: list[dict] = []
    for b in bones:
        node: dict = {"name": b}
        turned = rest[up[b]][:3, :3] if up[b] in rest else np.eye(3)
        origin = N[up[b]] if up[b] in N else np.zeros(3)
        node["translation"] = (turned.T @ (N[b] - origin)).tolist()
        node["rotation"] = list(tmpl.nodes[tmpl.index[b]].get("rotation", [0, 0, 0, 1]))
        children = [bone_order[c] for c in bones if up[c] == b]
        if children:
            node["children"] = children
        nodes.append(node)

    out_meshes: list[dict] = []
    used_mesh_names: set[str] = set()
    total_verts = 0
    top_y = -float("inf")
    low_y = float("inf")
    max_dropped = 0.0

    for ni, n in mesh_nodes:
        mw = src.world(ni)
        rot_m = mw[:3, :3]
        sk = src.doc["skins"][n["skin"]]
        jnames = [src.nodes[j]["name"] for j in sk["joints"]]
        vpg_map = np.array([bone_order[SRC_TO_VPG[jn]] for jn in jnames], dtype=np.int32)

        src_mesh = src.doc["meshes"][n["mesh"]]
        raw_name = src_mesh.get("name", n.get("name", f"mesh_{ni}"))
        if len(mesh_nodes) == 1:
            part_prefix = stem
        elif raw_name.endswith("_B"):
            part_prefix = f"{stem}_body"
        elif raw_name.endswith("_H"):
            part_prefix = f"{stem}_head"
        else:
            part_prefix = f"{stem}_{raw_name}"

        for pi, pr in enumerate(src_mesh["primitives"]):
            attrs = pr["attributes"]
            raw_indices = src.read(pr["indices"]).ravel()
            # Compact to unique vertices referenced by this primitive so every primitive owns its own bufferView.
            uniq, inv = np.unique(raw_indices, return_inverse=True)

            pts_all = src.read(attrs["POSITION"]).astype(float)
            pts = place(pts_all[uniq] @ rot_m.T + mw[:3, 3])
            top_y = max(top_y, float(pts[:, 1].max()))
            low_y = min(low_y, float(pts[:, 1].min()))

            nrm_all = src.read(attrs["NORMAL"]).astype(float)
            nrm = nrm_all[uniq] @ rot_m.T
            nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)

            jts_all = src.read(attrs["JOINTS_0"])[uniq]
            wts_all = src.read(attrs["WEIGHTS_0"]).astype(float)[uniq]

            # Accumulate into 71 VPG joints (merges facial bones into Head cleanly).
            full = np.zeros((len(uniq), len(bones)), dtype=float)
            for c in range(4):
                mapped = vpg_map[jts_all[:, c]]
                np.add.at(full, (np.arange(len(uniq)), mapped), wts_all[:, c])

            row_sum = full.sum(axis=1, keepdims=True)
            if (row_sum <= 1e-6).any():
                raise SystemExit(f"{src_path}: zero-weight vertices found in {part_prefix}")

            best = np.argsort(-full, axis=1, kind="stable")[:, :4]
            weights = np.take_along_axis(full, best, 1)
            max_dropped = max(max_dropped, float((1.0 - weights.sum(1) / row_sum.ravel()).max()))
            weights /= weights.sum(axis=1, keepdims=True)
            weights_f32 = weights.astype(np.float32)
            # Re-normalize in float32 to keep sums tight within 1e-6.
            weights_f32 /= weights_f32.sum(axis=1, keepdims=True)
            joints_u8 = np.where(weights_f32 > 0, best, 0).astype(np.uint8)

            out_attrs: dict[str, int] = {
                "POSITION": add_accessor(pts, 5126, "VEC3", 34962, bounds=True),
                "NORMAL": add_accessor(nrm, 5126, "VEC3", 34962),
            }
            for key in sorted(k for k in attrs if k.startswith("TEXCOORD_")):
                uv = src.read(attrs[key])[uniq]
                out_attrs[key] = add_accessor(uv, 5126, "VEC2", 34962)
            out_attrs["JOINTS_0"] = add_accessor(joints_u8, 5121, "VEC4", 34962)
            out_attrs["WEIGHTS_0"] = add_accessor(weights_f32, 5126, "VEC4", 34962)

            idx_comp = 5123 if len(uniq) <= 65535 else 5125
            idx_acc = add_accessor(inv, idx_comp, "SCALAR", 34963)
            out_prim: dict = {"attributes": out_attrs, "indices": idx_acc}
            mat_label = f"p{pi}"
            if "material" in pr:
                out_prim["material"] = pr["material"]
                mat_label = doc["materials"][pr["material"]].get("name") or mat_label

            mesh_name = f"{part_prefix}_{mat_label}"
            if mesh_name in used_mesh_names:
                suffix = 2
                while f"{mesh_name}_{suffix}" in used_mesh_names:
                    suffix += 1
                mesh_name = f"{mesh_name}_{suffix}"
            used_mesh_names.add(mesh_name)

            out_meshes.append({"name": mesh_name, "primitives": [out_prim]})
            nodes.append({"name": mesh_name, "mesh": len(out_meshes) - 1, "skin": 0})
            total_verts += len(uniq)

    # Inverse bind matrices for the 71 VPG bones.
    inverse = []
    for b in bones:
        m = np.eye(4)
        m[:3, :3] = rest[b][:3, :3].T
        m[:3, 3] = -m[:3, :3] @ N[b]
        inverse.append(m.T.ravel())

    root_children = [*range(len(bones), len(nodes)), bone_order["root"]]
    nodes.append({"name": stem, "children": root_children})

    doc |= {
        "asset": {"version": "2.0", "generator": "VPG convert-hd-characters-to-vpg.py"},
        "scene": 0,
        "scenes": [{"nodes": [len(nodes) - 1]}],
        "nodes": nodes,
        "meshes": out_meshes,
        "skins": [
            {
                "name": stem,
                "joints": list(range(len(bones))),
                "inverseBindMatrices": add_accessor(np.array(inverse), 5126, "MAT4", None),
            }
        ],
        "accessors": accessors,
        "bufferViews": view_info,
    }
    write_glb(out_path, doc, views)

    print(
        f"{out_path.name:24s}: {len(bones)} joints, {len(out_meshes)} mesh(es), {total_verts:4d} verts, "
        f"height={top_y - low_y:.3f} m, soles={low_y * 1000:+.2f} mm, scale={scale:.5f}, dropped={max_dropped:.4f}"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("source", nargs="?", help="single input GLB")
    parser.add_argument("out", nargs="?", help="single output GLB")
    parser.add_argument("--dir", type=pathlib.Path, help="convert every .glb in this directory")
    parser.add_argument("--out-dir", type=pathlib.Path, help="output directory for --dir mode")
    args = parser.parse_args()

    tmpl = Glb(TEMPLATE)

    if args.dir:
        out_dir = args.out_dir or args.dir
        files = sorted(args.dir.glob("*.glb"))
        if not files:
            raise SystemExit(f"No .glb files found in {args.dir}")
        for src_file in files:
            convert_one(src_file, out_dir / src_file.name, tmpl)
        return 0

    if not args.source or not args.out:
        parser.error("provide SOURCE OUT, or --dir SRC_DIR [--out-dir OUT_DIR]")

    convert_one(pathlib.Path(args.source), pathlib.Path(args.out), tmpl)
    return 0


if __name__ == "__main__":
    sys.exit(main())
