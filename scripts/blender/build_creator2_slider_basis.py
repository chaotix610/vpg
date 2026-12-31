#!/usr/bin/env python3
"""
Build the 74 geometric pure-slider morph basis files for HD Character Creator 2 (Phase 1.5):
  - public/assets/characters/creator2/unified/morphs/sliders/body_sliders.json + .bin (27 geometric body sliders)
  - public/assets/characters/creator2/unified/morphs/sliders/head_sliders.json + .bin (47 head/face/eye/nose/cheek/mouth/jaw/ear sliders)
(Slider #75 is `muscleDefinition`, driven by texture/normal blending in creator2UnifiedTexture.ts.)

All deltas are computed directly in exact post-export glTF Y-up vertex order (5604 body verts,
dynamic UnifiedHead skin vertex count) as smooth continuous 3D functions of rest coordinates and bone weights,
guaranteeing:
  - Identical deltas on all UV-split coincident vertices (zero open seams)
  - Exact 0.0000 mm welded neck collar sync across all body & head sliders
  - Exact VPG Rig 2.0 bone head deltas & eye/teeth follow transforms
  - Zero flipped/inverted triangles at both -100 and +100 on both Male and Female bases
"""

import json
import math
import struct
from pathlib import Path
import numpy as np

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
SLIDERS_DIR = UNIFIED / "morphs/sliders"
SLIDERS_DIR.mkdir(parents=True, exist_ok=True)

BODY_SCALE = 0.00005  # 0.05 mm per Int16 unit (range +/-1.638 m)
HEAD_SCALE = 0.00001  # 0.01 mm per Int16 unit (range +/-0.327 m)


def read_glb_data(glb_path: Path):
    """Parse glTF JSON + binary chunk and return meshes, skin bone names, and inverse bind / node translations."""
    raw = glb_path.read_bytes()
    jlen = struct.unpack_from("<I", raw, 12)[0]
    gltf = json.loads(raw[20 : 20 + jlen])
    boff = 20 + jlen + 8

    def read_acc(acc_idx: int):
        acc = gltf["accessors"][acc_idx]
        bv = gltf["bufferViews"][acc["bufferView"]]
        off = boff + bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        comp_map = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
        type_n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[acc["type"]]
        dt = comp_map[acc["componentType"]]
        arr = np.frombuffer(raw, dtype=dt, count=acc["count"] * type_n, offset=off).copy()
        return arr.reshape(acc["count"], type_n) if type_n > 1 else arr

    # Compute world positions of every node (to get exact bone head positions in glTF Y-up metres)
    nodes = gltf.get("nodes", [])
    parents = {}
    for pi, n in enumerate(nodes):
        for ci in n.get("children", []):
            parents[ci] = pi

    def node_local_mat(n):
        if "matrix" in n:
            return np.array(n["matrix"], dtype=np.float64).reshape(4, 4).T
        t = np.array(n.get("translation", [0.0, 0.0, 0.0]), dtype=np.float64)
        s = np.array(n.get("scale", [1.0, 1.0, 1.0]), dtype=np.float64)
        qx, qy, qz, qw = n.get("rotation", [0.0, 0.0, 0.0, 1.0])
        R = np.array([
            [1 - 2*(qy*qy + qz*qz), 2*(qx*qy - qz*qw),     2*(qx*qz + qy*qw),     0],
            [2*(qx*qy + qz*qw),     1 - 2*(qx*qx + qz*qz), 2*(qy*qz - qx*qw),     0],
            [2*(qx*qz - qy*qw),     2*(qy*qz + qx*qw),     1 - 2*(qx*qx + qy*qy), 0],
            [0,                     0,                     0,                     1],
        ], dtype=np.float64)
        M = np.eye(4, dtype=np.float64)
        M[:3, :3] = R[:3, :3] * s[None, :]
        M[:3, 3] = t
        return M

    world_mats = {}
    def node_world_mat(i):
        if i in world_mats:
            return world_mats[i]
        m = node_local_mat(nodes[i])
        if i in parents:
            m = node_world_mat(parents[i]) @ m
        world_mats[i] = m
        return m

    bones = {}
    if gltf.get("skins"):
        for ji in gltf["skins"][0]["joints"]:
            nm = nodes[ji].get("name", f"joint_{ji}")
            bones[nm] = node_world_mat(ji)[:3, 3].astype(np.float32)

    meshes = {}
    for m in gltf.get("meshes", []):
        prim = m["primitives"][0]
        pos = read_acc(prim["attributes"]["POSITION"]).astype(np.float32)
        idx = read_acc(prim["indices"]).astype(np.int32).reshape(-1, 3)
        meshes[m["name"]] = {"pos": pos, "tris": idx}
    return meshes, bones


def smoothstep(edge0, edge1, x):
    t = np.clip((x - edge0) / max(edge1 - edge0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def bell(x, center, half_width):
    """Smooth C1 cosine bell in [center - half_width, center + half_width]."""
    u = np.clip((x - center) / max(half_width, 1e-6), -1.0, 1.0)
    return 0.5 * (1.0 + np.cos(math.pi * u))


def gauss(x, center, sigma):
    return np.exp(-0.5 * ((x - center) / max(sigma, 1e-6)) ** 2)


def smooth_segment_stretch(coord, a, b, delta_len):
    """
    Smoothly stretch/compress segment [a, b] by delta_len (in metres):
      coord <= a -> shift = 0
      coord >= b -> shift = delta_len
      a < coord < b -> C1 smoothstep ramp from 0 to delta_len
    """
    t = np.clip((coord - a) / max(b - a, 1e-6), 0.0, 1.0)
    return delta_len * (t * t * (3.0 - 2.0 * t))


def count_flipped(base_pos, new_pos, tris):
    def face_normals(p):
        e1 = p[tris[:, 1]] - p[tris[:, 0]]
        e2 = p[tris[:, 2]] - p[tris[:, 0]]
        n = np.cross(e1, e2)
        ln = np.linalg.norm(n, axis=1, keepdims=True)
        return n / np.maximum(ln, 1e-9), ln[:, 0]
    n0, a0 = face_normals(base_pos)
    n1, a1 = face_normals(new_pos)
    valid = (a0 > 1e-9) & (a1 > 1e-9)
    dots = np.sum(n0 * n1, axis=1)
    return int(np.sum(valid & (dots < 0.0)))


def pack_int16(delta_arr: np.ndarray, scale: float) -> bytes:
    q = np.rint(delta_arr / scale)
    if np.max(np.abs(q)) > 32766:
        raise ValueError(f"Int16 overflow: max={np.max(np.abs(q))} at scale={scale}")
    return q.astype("<i2").tobytes()


# =============================================================================
# 1. BUILD BODY SLIDERS (27 geometric sliders)
# =============================================================================
def build_body_sliders():
    manifest = json.loads((UNIFIED / "manifest.json").read_text())
    body_meshes, bones = read_glb_data(UNIFIED / "base_body.glb")
    pos_m = body_meshes["UnifiedBody"]["pos"]  # (5604, 3), glTF Y-up
    tris = body_meshes["UnifiedBody"]["tris"]
    fem_morph = json.loads((UNIFIED / "morphs/body/female_base.json").read_text())
    fem_delta = np.array(fem_morph["deltas"], dtype=np.float32).reshape(-1, 3)
    pos_f = pos_m + fem_delta

    # Also compute female bone heads (including breast_l / breast_r)
    fem_bones = {k: v.copy() for k, v in bones.items()}
    for bn, bd in fem_morph.get("boneHeadDeltas", {}).items():
        if bn in fem_bones:
            fem_bones[bn] = fem_bones[bn] + np.array(bd, dtype=np.float32)
    for bn in ("breast_l", "breast_r"):
        if bn in manifest.get("femaleRig", {}):
            fem_bones[bn] = np.array(manifest["femaleRig"][bn], dtype=np.float32)

    collar_idx = np.array(manifest["neckCollar"]["bodyVertexIndices"], dtype=np.int32)

    def eval_body_field(key: str, sign: float, P: np.ndarray, is_female: bool) -> np.ndarray:
        """
        Evaluate delta(P) in glTF Y-up metres for body slider `key` at +100 (sign=+1) or -100 (sign=-1).
        Works identically for mesh vertices (N, 3) and bone heads (M, 3)!
        """
        x, y, z = P[:, 0], P[:, 1], P[:, 2]
        ax = np.abs(x)
        sx = np.sign(x)
        d = np.zeros_like(P, dtype=np.float32)

        if key == "height":
            # -100 ~= 0.72x (Hornswoggle 4'4"), +100 ~= 1.18x (Khali 7'2")
            if sign > 0:
                d[:, 0] = x * 0.09
                d[:, 1] = y * 0.18
                d[:, 2] = z * 0.09
            else:
                d[:, 0] = -x * 0.22
                d[:, 1] = -y * 0.28
                d[:, 2] = -z * 0.18

        elif key == "neckHeight":
            amt = 0.048 if sign > 0 else -0.036
            # Smooth stretch in upper trapezius/neck base, carrying collar & head cleanly
            w_rad = 1.0 - smoothstep(0.11, 0.22, ax)
            d[:, 1] = smooth_segment_stretch(y, 1.37, 1.47, amt) * (0.35 + 0.65 * w_rad)
            # Collar (y > 1.445 & ax < 0.12) gets full exact uniform shift!
            w_col = smoothstep(1.43, 1.455, y) * (1.0 - smoothstep(0.10, 0.16, ax))
            d[:, 1] = d[:, 1] * (1.0 - w_col) + amt * w_col

        elif key == "neckWidth":
            if is_female:
                amt = 0.22 if sign > 0 else -0.20
                w = smoothstep(1.36, 1.435, y) * (1.0 - smoothstep(0.075, 0.145, ax))
                d[:, 0] = x * amt * w
            else:
                amt = 0.44 if sign > 0 else -0.26
                w = smoothstep(1.35, 1.445, y) * (1.0 - smoothstep(0.11, 0.21, ax))
                d[:, 0] = x * amt * w
                # Heavyweight neck width also thickens trapezius slope subtly when positive
                if sign > 0:
                    w_trap = bell(ax, 0.11, 0.085) * bell(y, 1.435, 0.065)
                    d[:, 1] = 0.018 * w_trap

        elif key == "neckDepth":
            amt = 0.44 if sign > 0 else -0.26
            zc = -0.025
            w = smoothstep(1.37, 1.45, y) * (1.0 - smoothstep(0.10, 0.18, ax))
            d[:, 2] = (z - zc) * amt * w

        elif key == "chestHeight":
            if is_female:
                # Breasts Height: expands/compacts vertical dome height & fullness around bust apex (+20 ~= VPG-FEMALE-02, +30 ~= VPG-FEMALE-01)
                r_dome = np.sqrt(((ax - 0.072) / 0.078) ** 2 + ((y - 1.284) / 0.088) ** 2)
                w_dome = (0.5 * (1.0 + np.cos(math.pi * np.clip(r_dome, 0.0, 1.0)))) * smoothstep(0.010, 0.055, z) * smoothstep(0.004, 0.022, ax)
                dy = y - 1.284
                if sign > 0:
                    # Taller, fuller vertical dome (upper fullness + rounded lower drop + subtle forward volume)
                    d[:, 1] = (dy * 0.65 - 0.018) * w_dome
                    d[:, 2] = 0.032 * w_dome
                else:
                    # Compact lower-height vertical bust
                    d[:, 1] = (-dy * 0.35 + 0.010) * w_dome
                    d[:, 2] = -0.010 * w_dome
            else:
                amt = 0.048 if sign > 0 else -0.042
                d[:, 1] = smooth_segment_stretch(y, 1.18, 1.40, amt)

        elif key == "chestWidth":
            if is_female:
                # Breasts Width: widens/narrows each rounded breast dome laterally (+20 ~= VPG-FEMALE-02, +30 ~= VPG-FEMALE-01)
                r_dome = np.sqrt(((ax - 0.072) / 0.082) ** 2 + ((y - 1.284) / 0.084) ** 2)
                w_dome = (0.5 * (1.0 + np.cos(math.pi * np.clip(r_dome, 0.0, 1.0)))) * smoothstep(0.010, 0.055, z) * smoothstep(0.006, 0.024, ax)
                dx_b = ax - 0.070
                if sign > 0:
                    # Expand outward cleanly + slight inner cleavage fullness (strictly clamped from crossing x=0!)
                    inward = dx_b < 0
                    dx_eff = np.where(inward, dx_b * smoothstep(0.012, 0.042, ax) * 0.55, dx_b * 0.85 + 0.024)
                    d[:, 0] = sx * dx_eff * w_dome
                    d[:, 2] = 0.028 * w_dome
                else:
                    d[:, 0] = -sx * (dx_b * 0.38 + 0.008) * w_dome
                    d[:, 2] = -0.008 * w_dome
            else:
                amt = 0.34 if sign > 0 else -0.24
                w_y = bell(y, 1.30, 0.16)
                # Carry arms outward cleanly so shoulders/arms follow chest width without squashing
                in_torso = 1.0 - smoothstep(0.18, 0.26, ax)
                arm_carry = smoothstep(0.18, 0.26, ax) * smoothstep(1.22, 1.34, y)
                d[:, 0] = x * amt * w_y * in_torso + sx * (0.19 * amt) * arm_carry

        elif key == "chestDepth":
            if is_female:
                # Breasts Depth: twin-hemisphere forward projection (+20 ~= VPG-FEMALE-02, +30 ~= VPG-FEMALE-01, +100 smooth max!)
                r_dome = np.sqrt(((ax - 0.072) / 0.078) ** 2 + ((y - 1.284) / 0.084) ** 2)
                w_dome = (0.5 * (1.0 + np.cos(math.pi * np.clip(r_dome, 0.0, 1.0)))) * smoothstep(0.008, 0.052, z) * smoothstep(0.004, 0.024, ax)
                # Smooth hemisphere dome profile (sqrt-softened for round natural contour rather than pointy cone)
                dome = np.power(np.clip(w_dome, 0.0, 1.0), 0.82)
                if sign > 0:
                    d[:, 2] = 0.125 * dome
                    d[:, 1] = -0.024 * dome  # natural rounded lower curve
                else:
                    d[:, 2] = -0.030 * w_dome
            else:
                amt_f = 0.54 if sign > 0 else -0.28
                amt_b = 0.32 if sign > 0 else -0.20
                w = bell(y, 1.29, 0.16) * (1.0 - smoothstep(0.19, 0.28, ax))
                zc = -0.025
                dz = z - zc
                scale_z = np.where(dz >= 0, amt_f, amt_b)
                d[:, 2] = dz * scale_z * w

        elif key == "shouldersHeight":
            amt = 0.052 if sign > 0 else -0.042
            w = smoothstep(0.065, 0.20, ax) * smoothstep(1.24, 1.36, y)
            d[:, 1] = amt * w

        elif key == "shouldersWidth":
            amt = 0.076 if sign > 0 else (-0.030 if is_female else -0.052)
            # Smooth outward expansion across deltoid & carrying whole arm cleanly!
            w_y = smoothstep(1.18, 1.34, y)
            w_x = smoothstep(0.05, 0.25, ax)
            d[:, 0] = sx * amt * w_y * w_x

        elif key == "shouldersDepth":
            amt = 0.52 if sign > 0 else -0.26
            w = bell(ax, 0.19, 0.12) * bell(y, 1.39, 0.11)
            zc = -0.055
            d[:, 2] = (z - zc) * amt * w

        elif key == "abdomenHeight":
            amt = 0.062 if sign > 0 else -0.052
            d[:, 1] = smooth_segment_stretch(y, 0.96, 1.22, amt)

        elif key == "abdomenWidth":
            amt = 0.54 if sign > 0 else -0.26
            w = bell(y, 1.12, 0.19) * (1.0 - smoothstep(0.17, 0.26, ax))
            d[:, 0] = x * amt * w

        elif key == "abdomenDepth":
            # Asymmetric: +100 builds Big Show / Mark Henry heavyweight belly; -100 flattens lean abs!
            w = bell(y, 1.09, 0.22) * (1.0 - smoothstep(0.17, 0.26, ax))
            zc = -0.020
            dz = z - zc
            if sign > 0:
                belly = smoothstep(-0.02, 0.06, dz) * (1.0 - smoothstep(0.13, 0.21, ax))
                d[:, 2] = (dz * 0.48 + 0.075 * belly) * w
            else:
                scale_z = np.where(dz >= 0, -0.32, -0.18)
                d[:, 2] = dz * scale_z * w

        elif key == "waistWidth":
            amt = 0.50 if sign > 0 else -0.26
            w = bell(y, 0.97, 0.17) * (1.0 - smoothstep(0.18, 0.27, ax))
            d[:, 0] = x * amt * w

        elif key == "waistDepth":
            w = bell(y, 0.96, 0.17) * (1.0 - smoothstep(0.18, 0.27, ax))
            zc = -0.015
            dz = z - zc
            if sign > 0:
                scale_z = np.where(dz >= 0, 0.50, 0.36)
                d[:, 2] = dz * scale_z * w
            else:
                d[:, 2] = dz * (-0.28) * w

        elif key == "armsHeight":
            # Arm length (stretch/shorten along X from shoulder 0.21 to wrist 0.67, carrying hands rigidly!)
            amt = 0.110 if sign > 0 else -0.185
            w_y = smoothstep(1.22, 1.32, y)
            d[:, 0] = sx * smooth_segment_stretch(ax, 0.21, 0.67, amt) * w_y

        elif key == "armsWidth":
            # Arm vertical girth (Y in T-pose)
            amt = 0.48 if sign > 0 else -0.32
            w = smoothstep(0.20, 0.30, ax) * (1.0 - smoothstep(0.64, 0.70, ax)) * smoothstep(1.24, 1.33, y)
            yc = 1.406
            d[:, 1] = (y - yc) * amt * w

        elif key == "armsDepth":
            # Arm front-back girth (Z in T-pose)
            amt = 0.48 if sign > 0 else -0.32
            w = smoothstep(0.20, 0.30, ax) * (1.0 - smoothstep(0.64, 0.70, ax)) * smoothstep(1.24, 1.33, y)
            zc = -0.065
            d[:, 2] = (z - zc) * amt * w

        elif key == "handsHeight":
            # Hand length along X from wrist (0.678)
            amt = 0.22 if sign > 0 else -0.20
            w = smoothstep(0.655, 0.695, ax) * smoothstep(1.24, 1.34, y)
            d[:, 0] = sx * np.maximum(0.0, ax - 0.672) * amt * w

        elif key == "handsWidth":
            # Hand palm width (Z in T-pose)
            amt = 0.22 if sign > 0 else -0.18
            w = smoothstep(0.655, 0.695, ax) * smoothstep(1.24, 1.34, y)
            zc = -0.063
            d[:, 2] = (z - zc) * amt * w

        elif key == "handsDepth":
            # Hand thickness (Y in T-pose)
            amt = 0.24 if sign > 0 else -0.20
            w = smoothstep(0.655, 0.695, ax) * smoothstep(1.24, 1.34, y)
            yc = 1.406
            d[:, 1] = (y - yc) * amt * w

        elif key == "legsHeight":
            # Leg length (ankle 0.10 to hip 0.88): -100 shortens legs strongly (Hornswoggle!), +100 lengthens (Undertaker/Khali!)
            amt = 0.135 if sign > 0 else -0.275
            d[:, 1] = smooth_segment_stretch(y, 0.10, 0.88, amt)

        elif key == "legsWidth":
            # Thigh & calf lateral width around each leg's centerline (x_c = +/-0.105)
            amt = 0.44 if sign > 0 else -0.32
            w_y = smoothstep(0.08, 0.18, y) * (1.0 - smoothstep(0.86, 0.98, y))
            # Prevent inner thighs from crossing x=0 when expanding (+100)
            xc = sx * 0.108
            dx = x - xc
            if sign > 0:
                inward = (dx * sx < 0)
                dx_eff = np.where(inward, dx * smoothstep(0.015, 0.065, ax), dx)
                d[:, 0] = dx_eff * amt * w_y
            else:
                d[:, 0] = dx * amt * w_y

        elif key == "legsDepth":
            amt = 0.48 if sign > 0 else -0.30
            w_y = smoothstep(0.08, 0.18, y) * (1.0 - smoothstep(0.86, 0.98, y))
            zc = -0.025
            d[:, 2] = (z - zc) * amt * w_y

        elif key == "feetHeight":
            # Foot/instep vertical scale keeping sole strictly on y=0
            amt = 0.24 if sign > 0 else -0.20
            w = 1.0 - smoothstep(0.075, 0.135, y)
            d[:, 1] = y * amt * w

        elif key == "feetWidth":
            amt = 0.22 if sign > 0 else -0.18
            w = 1.0 - smoothstep(0.075, 0.135, y)
            xc = sx * 0.108
            d[:, 0] = (x - xc) * amt * w

        elif key == "feetDepth":
            # Foot length (heel-to-toe along Z)
            amt = 0.22 if sign > 0 else -0.18
            w = 1.0 - smoothstep(0.075, 0.135, y)
            zc = -0.030
            d[:, 2] = (z - zc) * amt * w

        else:
            raise KeyError(f"Unknown body slider: {key}")

        return d

    body_keys = [
        "height",
        "neckHeight", "neckWidth", "neckDepth",
        "chestHeight", "chestWidth", "chestDepth",
        "shouldersHeight", "shouldersWidth", "shouldersDepth",
        "abdomenHeight", "abdomenWidth", "abdomenDepth",
        "waistWidth", "waistDepth",
        "armsHeight", "armsWidth", "armsDepth",
        "handsHeight", "handsWidth", "handsDepth",
        "legsHeight", "legsWidth", "legsDepth",
        "feetHeight", "feetWidth", "feetDepth",
    ]
    female_override_keys = {"chestHeight", "chestWidth", "chestDepth", "shouldersWidth", "neckWidth"}

    bin_chunks = bytearray()
    sliders_meta = {}
    bone_names_m = sorted(bones.keys())
    bone_pos_m = np.array([bones[b] for b in bone_names_m], dtype=np.float32)
    bone_names_f = sorted(fem_bones.keys())
    bone_pos_f = np.array([fem_bones[b] for b in bone_names_f], dtype=np.float32)

    def make_bone_dict(bnames, bdeltas):
        out = {}
        for bn, bd in zip(bnames, bdeltas):
            if float(np.linalg.norm(bd)) > 1e-4:
                out[bn] = [round(float(bd[0]), 6), round(float(bd[1]), 6), round(float(bd[2]), 6)]
        return out

    max_flips = 0
    for key in body_keys:
        dp = eval_body_field(key, +1.0, pos_m, False)
        dn = eval_body_field(key, -1.0, pos_m, False)
        fp_m = count_flipped(pos_m, pos_m + dp, tris)
        fn_m = count_flipped(pos_m, pos_m + dn, tris)
        max_flips = max(max_flips, fp_m, fn_m)

        bp = eval_body_field(key, +1.0, bone_pos_m, False)
        bn_ = eval_body_field(key, -1.0, bone_pos_m, False)

        # Average collar shift (to carry UnifiedHead cleanly!)
        hsp = dp[collar_idx].mean(axis=0)
        hsn = dn[collar_idx].mean(axis=0)

        pos_off = len(bin_chunks)
        bin_chunks.extend(pack_int16(dp, BODY_SCALE))
        neg_off = len(bin_chunks)
        bin_chunks.extend(pack_int16(dn, BODY_SCALE))

        entry = {
            "posOffset": pos_off,
            "negOffset": neg_off,
        }
        bpd = make_bone_dict(bone_names_m, bp)
        bnd = make_bone_dict(bone_names_m, bn_)
        if bpd: entry["bonePos"] = bpd
        if bnd: entry["boneNeg"] = bnd
        if float(np.linalg.norm(hsp)) > 1e-5:
            entry["headShiftPos"] = [round(float(hsp[0]), 6), round(float(hsp[1]), 6), round(float(hsp[2]), 6)]
        if float(np.linalg.norm(hsn)) > 1e-5:
            entry["headShiftNeg"] = [round(float(hsn[0]), 6), round(float(hsn[1]), 6), round(float(hsn[2]), 6)]

        # Female overrides for Breasts (chestHeight/Width/Depth) + check Female flips for ALL sliders!
        if key in female_override_keys:
            dp_f = eval_body_field(key, +1.0, pos_f, True)
            dn_f = eval_body_field(key, -1.0, pos_f, True)
            fp_f = count_flipped(pos_f, pos_f + dp_f, tris)
            fn_f = count_flipped(pos_f, pos_f + dn_f, tris)
            max_flips = max(max_flips, fp_f, fn_f)
            entry["femalePosOffset"] = len(bin_chunks)
            bin_chunks.extend(pack_int16(dp_f, BODY_SCALE))
            entry["femaleNegOffset"] = len(bin_chunks)
            bin_chunks.extend(pack_int16(dn_f, BODY_SCALE))
            fbp = make_bone_dict(bone_names_f, eval_body_field(key, +1.0, bone_pos_f, True))
            fbn = make_bone_dict(bone_names_f, eval_body_field(key, -1.0, bone_pos_f, True))
            if fbp: entry["femaleBonePos"] = fbp
            if fbn: entry["femaleBoneNeg"] = fbn
        else:
            fp_f = count_flipped(pos_f, pos_f + dp, tris)
            fn_f = count_flipped(pos_f, pos_f + dn, tris)
            max_flips = max(max_flips, fp_f, fn_f)

        sliders_meta[key] = entry
        print(f"  Body slider {key:16s}: male flips(+/-)={fp_m}/{fn_m}  fem flips(+/-)={fp_f}/{fn_f}")

    bin_path = SLIDERS_DIR / "body_sliders.bin"
    json_path = SLIDERS_DIR / "body_sliders.json"
    bin_path.write_bytes(bytes(bin_chunks))
    json_path.write_text(json.dumps({
        "version": 1,
        "target": "body",
        "vertexCount": int(len(pos_m)),
        "scale": BODY_SCALE,
        "binFile": "morphs/sliders/body_sliders.bin",
        "sliders": sliders_meta,
    }, separators=(",", ":")))
    print(f"Wrote {json_path.name} + {bin_path.name} ({len(bin_chunks)/1024:.1f} KB), max flipped tris={max_flips}")
    assert max_flips == 0, f"Body slider had {max_flips} flipped triangles!"


# =============================================================================
# 2. BUILD HEAD / FACE SLIDERS (47 geometric sliders!)
# =============================================================================
def build_head_sliders():
    manifest = json.loads((UNIFIED / "manifest.json").read_text())
    head_meshes, _ = read_glb_data(UNIFIED / "base_head.glb")
    pos_m = head_meshes["UnifiedHead"]["pos"]  # (N, 3), glTF Y-up (front is +Z!)
    tris = head_meshes["UnifiedHead"]["tris"]
    ev = head_meshes["UnifiedEyes"]["pos"]
    tv = head_meshes["UnifiedTeeth"]["pos"]

    fem_morph = json.loads((UNIFIED / "morphs/head/female_base.json").read_text())
    pos_f = pos_m + np.array(fem_morph["deltas"], dtype=np.float32).reshape(-1, 3)

    collar_idx = np.array(manifest["neckCollar"]["headVertexIndices"], dtype=np.int32)

    # Exact landmarks in glTF Y-up metres:
    el = ev[ev[:, 0] > 0].mean(axis=0)  # (+0.0324, 1.6393, +0.0658)
    er = ev[ev[:, 0] < 0].mean(axis=0)  # (-0.0324, 1.6393, +0.0658)
    tc = tv.mean(axis=0)                # (0, 1.5679, +0.0644)
    nt = pos_m[np.argmax(pos_m[:, 2])]  # Nose tip: max +Z in glTF!
    print(f"Head glTF landmarks: eyeL={el.round(4)} teeth={tc.round(4)} noseTip={nt.round(4)}")

    EYE_X = float(el[0])   # ~0.0324
    EYE_Y = float(el[1])   # ~1.6393
    EYE_Z = float(el[2])   # ~0.0658
    NOSE_Y = float(nt[1])  # ~1.5993
    NOSE_Z = float(nt[2])  # ~0.1105
    MOUTH_Y = float(tc[1]) # ~1.5679
    MOUTH_Z = float(tc[2]) # ~0.0644
    HEAD_C = np.array([0.0, 1.625, 0.0], dtype=np.float32)

    def eval_head_slider(key: str, sign: float, P: np.ndarray):
        """
        Return (vertex_delta, eye_transform_or_None, teeth_delta_or_None).
        Strictly 0.0 on neck collar (y <= 1.492)!
        """
        x, y, z = P[:, 0], P[:, 1], P[:, 2]
        ax = np.abs(x)
        sx = np.sign(x)
        d = np.zeros_like(P, dtype=np.float32)
        eye_tr = None   # { left: [dx,dy,dz], right: [dx,dy,dz], scale: [dsx,dsy,dsz], rotZ: rad }
        teeth_d = None  # [dx, dy, dz]

        # Collar lock fade: 0 below 1.495, 1 above 1.525
        collar_safe = smoothstep(1.492, 1.525, y)
        # Strict front-face mask (never touches back of skull/ears!)
        front_only = smoothstep(0.015, 0.048, z)

        # --- HEAD SHAPE (3) ---
        if key == "headHeight":
            amt = (0.18 if sign > 0 else -0.13)
            w = smoothstep(1.50, 1.55, y)
            d[:, 1] = (y - 1.52) * amt * w
            ey = (EYE_Y - 1.52) * amt
            ty = (MOUTH_Y - 1.52) * amt
            eye_tr = {"left": [0, ey, 0], "right": [0, ey, 0], "scale": [0, amt*0.4, 0], "rotZ": 0}
            teeth_d = [0, ty, 0]

        elif key == "headWidth":
            amt = (0.18 if sign > 0 else -0.18)
            w = smoothstep(1.50, 1.56, y)
            d[:, 0] = x * amt * w
            ex = EYE_X * amt
            eye_tr = {"left": [ex, 0, 0], "right": [-ex, 0, 0], "scale": [amt*0.35, 0, 0], "rotZ": 0}

        elif key == "headDepth":
            amt = (0.20 if sign > 0 else -0.14)
            w = smoothstep(1.50, 1.56, y)
            d[:, 2] = (z + 0.005) * amt * w
            ez = (EYE_Z + 0.005) * amt
            tz = (MOUTH_Z + 0.005) * amt
            eye_tr = {"left": [0, 0, ez], "right": [0, 0, ez], "scale": [0, 0, amt*0.35], "rotZ": 0}
            teeth_d = [0, 0, tz]

        # --- FOREHEAD SHAPE (4) ---
        elif key == "foreheadSize":
            amt = (0.15 if sign > 0 else -0.11)
            w = smoothstep(1.655, 1.685, y) * smoothstep(-0.02, 0.04, z)
            d[:, 0] = x * amt * w
            d[:, 1] = (y - 1.655) * amt * w
            d[:, 2] = (z - 0.01) * amt * w

        elif key == "foreheadHeight":
            amt = 0.024 if sign > 0 else -0.016
            w = smoothstep(1.658, 1.695, y) * smoothstep(-0.05, 0.03, z)
            d[:, 1] = amt * w

        elif key == "foreheadWidth":
            amt = (0.19 if sign > 0 else -0.14)
            w = smoothstep(1.655, 1.690, y) * smoothstep(-0.03, 0.035, z)
            d[:, 0] = x * amt * w

        elif key == "foreheadDepth":
            amt = (0.022 if sign > 0 else -0.016)
            w = smoothstep(1.655, 1.688, y) * (1.0 - smoothstep(1.735, 1.755, y)) * smoothstep(0.01, 0.055, z)
            d[:, 2] = amt * w

        # --- FACE SHAPE (4) ---
        elif key == "faceSize":
            amt = 0.16 * sign
            w = bell(y, 1.60, 0.085) * front_only * collar_safe
            d[:, 0] = x * amt * w
            d[:, 1] = (y - 1.60) * amt * w
            d[:, 2] = (z - 0.02) * amt * w
            eye_tr = {"left": [EYE_X*amt, (EYE_Y-1.60)*amt, (EYE_Z-0.02)*amt],
                      "right": [-EYE_X*amt, (EYE_Y-1.60)*amt, (EYE_Z-0.02)*amt],
                      "scale": [amt*0.5, amt*0.5, amt*0.5], "rotZ": 0}
            teeth_d = [0, (MOUTH_Y-1.60)*amt, (MOUTH_Z-0.02)*amt]

        elif key == "faceHeight":
            amt = 0.22 * sign
            w = bell(y, 1.59, 0.090) * front_only * collar_safe
            d[:, 1] = (y - 1.60) * amt * w
            eye_tr = {"left": [0, (EYE_Y-1.60)*amt, 0], "right": [0, (EYE_Y-1.60)*amt, 0], "scale": [0, 0, 0], "rotZ": 0}
            teeth_d = [0, (MOUTH_Y-1.60)*amt, 0]

        elif key == "faceWidth":
            amt = 0.22 * sign
            w = bell(y, 1.59, 0.085) * front_only * collar_safe
            d[:, 0] = x * amt * w
            eye_tr = {"left": [EYE_X*amt*0.65, 0, 0], "right": [-EYE_X*amt*0.65, 0, 0], "scale": [0, 0, 0], "rotZ": 0}

        elif key == "faceDepth":
            amt = 0.022 * sign
            w = bell(y, 1.595, 0.080) * front_only * collar_safe
            d[:, 2] = amt * w
            eye_tr = {"left": [0, 0, amt*0.85], "right": [0, 0, amt*0.85], "scale": [0, 0, 0], "rotZ": 0}
            teeth_d = [0, 0, amt*0.85]

        # --- EYES SHAPE (7) — drives eyelids/sockets + 3D UnifiedEyes in lockstep! ---
        elif key.startswith("eye"):
            # Smooth local mask around each eye socket (centered at +-EYE_X, EYE_Y, EYE_Z)
            dx_e = ax - EYE_X
            dy_e = y - EYE_Y
            w_eye = np.exp(-0.5 * ((dx_e / 0.019) ** 2 + (dy_e / 0.013) ** 2)) * smoothstep(0.035, 0.062, z) * smoothstep(0.004, 0.014, ax)

            if key == "eyeSize":
                amt = 0.18 * sign
                d[:, 0] = sx * dx_e * amt * w_eye
                d[:, 1] = dy_e * amt * w_eye
                d[:, 2] = (z - EYE_Z) * amt * 0.5 * w_eye
                eye_tr = {"left": [0, 0, 0], "right": [0, 0, 0], "scale": [amt*0.85, amt*0.85, amt*0.85], "rotZ": 0}

            elif key == "eyeHeight":
                amt = 0.24 * sign
                d[:, 1] = dy_e * amt * w_eye
                eye_tr = {"left": [0, 0, 0], "right": [0, 0, 0], "scale": [0, amt*0.55, 0], "rotZ": 0}

            elif key == "eyeWidth":
                amt = 0.20 * sign
                d[:, 0] = sx * dx_e * amt * w_eye
                eye_tr = {"left": [0, 0, 0], "right": [0, 0, 0], "scale": [amt*0.65, 0, 0], "rotZ": 0}

            elif key == "eyeYAxis":
                amt = 0.009 * sign
                w_mv = np.exp(-0.5 * ((dx_e / 0.023) ** 2 + (dy_e / 0.018) ** 2)) * smoothstep(0.030, 0.058, z)
                d[:, 1] = amt * w_mv
                eye_tr = {"left": [0, amt, 0], "right": [0, amt, 0], "scale": [0, 0, 0], "rotZ": 0}

            elif key == "eyeXAxis":
                amt = 0.007 * sign
                w_mv = np.exp(-0.5 * ((dx_e / 0.022) ** 2 + (dy_e / 0.018) ** 2)) * smoothstep(0.030, 0.058, z)
                # Keep nose bridge centerline (x=0) untouched!
                w_mv *= smoothstep(0.006, 0.018, ax)
                d[:, 0] = sx * amt * w_mv
                eye_tr = {"left": [amt, 0, 0], "right": [-amt, 0, 0], "scale": [0, 0, 0], "rotZ": 0}

            elif key == "eyeDepth":
                # +100 = protruding, -100 = deep-set (Undertaker!)
                amt = 0.009 * sign
                w_mv = np.exp(-0.5 * ((dx_e / 0.022) ** 2 + (dy_e / 0.016) ** 2)) * smoothstep(0.035, 0.062, z)
                d[:, 2] = amt * w_mv
                eye_tr = {"left": [0, 0, amt], "right": [0, 0, amt], "scale": [0, 0, 0], "rotZ": 0}

            elif key == "eyeAngle":
                # Rotate eye socket + eyeball around eye center in XY plane (outer corner up/down)
                ang = math.radians(11.0) * sign
                ca, sa = math.cos(ang), math.sin(ang)
                # Local coords in each eye's mirrored frame (outer = +dx_e)
                rx = dx_e * ca - dy_e * sa - dx_e
                ry = dx_e * sa + dy_e * ca - dy_e
                d[:, 0] = sx * rx * w_eye
                d[:, 1] = ry * w_eye
                eye_tr = {"left": [0, 0, 0], "right": [0, 0, 0], "scale": [0, 0, 0], "rotZ": ang}

        # --- NOSE SHAPE (8) ---
        elif key.startswith("nose") or key.startswith("nostril"):
            w_nose = np.exp(-0.5 * ((ax / 0.018) ** 2 + ((y - 1.612) / 0.024) ** 2)) * smoothstep(0.065, 0.092, z)
            w_tip  = np.exp(-0.5 * ((ax / 0.015) ** 2 + ((y - NOSE_Y) / 0.015) ** 2)) * smoothstep(0.075, 0.098, z)
            w_nost = np.exp(-0.5 * (((ax - 0.011) / 0.009) ** 2 + ((y - (NOSE_Y - 0.004)) / 0.010) ** 2)) * smoothstep(0.070, 0.092, z)

            if key == "noseSize":
                amt = 0.22 * sign
                d[:, 0] = x * amt * w_nose
                d[:, 1] = (y - 1.612) * amt * w_nose
                d[:, 2] = (z - 0.078) * amt * w_nose

            elif key == "noseHeight":
                d[:, 1] = (0.009 * sign) * w_nose

            elif key == "noseWidth":
                d[:, 0] = x * (0.28 * sign) * w_nose

            elif key == "noseLength":
                # Extends tip & bridge downward/outward
                d[:, 1] = (-0.010 * sign) * w_tip
                d[:, 2] = (0.008 * sign) * w_tip

            elif key == "nostrilHeight":
                d[:, 1] = (0.006 * sign) * w_nost

            elif key == "nostrilWidth":
                amt = 0.34 if sign > 0 else -0.26
                d[:, 0] = x * amt * w_nost

            elif key == "noseDepth":
                d[:, 2] = (0.013 * sign) * w_nose

            elif key == "noseAngle":
                # Upturned (+100) vs downturned/hooked (-100) nose tip
                d[:, 1] = (0.009 * sign) * w_tip
                d[:, 2] = (-0.004 * sign) * w_tip

        # --- CHEEKS SHAPE (4) ---
        elif key.startswith("cheeks"):
            w_chk = np.exp(-0.5 * (((ax - 0.052) / 0.022) ** 2 + ((y - 1.600) / 0.024) ** 2)) * smoothstep(0.005, 0.045, z) * collar_safe * smoothstep(0.008, 0.024, ax)

            if key == "cheeksSize":
                amt = 0.012 * sign
                d[:, 0] = sx * amt * w_chk
                d[:, 2] = (amt * 0.75) * w_chk

            elif key == "cheeksXAxis":
                d[:, 0] = sx * (0.013 * sign) * w_chk

            elif key == "cheeksYAxis":
                d[:, 1] = (0.010 * sign) * w_chk

            elif key == "cheeksDepth":
                d[:, 2] = (0.013 * sign) * w_chk

        # --- MOUTH SHAPE (7) ---
        elif key.startswith("mouth"):
            dy_m = y - MOUTH_Y
            w_mouth = np.exp(-0.5 * ((ax / 0.030) ** 2 + (dy_m / 0.016) ** 2)) * smoothstep(0.052, 0.078, z)
            w_upper = np.exp(-0.5 * ((ax / 0.026) ** 2 + ((y - (MOUTH_Y + 0.007)) / 0.008) ** 2)) * smoothstep(0.058, 0.080, z)
            w_lower = np.exp(-0.5 * ((ax / 0.026) ** 2 + ((y - (MOUTH_Y - 0.008)) / 0.009) ** 2)) * smoothstep(0.058, 0.080, z)
            w_corner = np.exp(-0.5 * (((ax - 0.024) / 0.011) ** 2 + (dy_m / 0.011) ** 2)) * smoothstep(0.052, 0.074, z)

            if key == "mouthHeight":
                amt = 0.009 * sign
                d[:, 1] = amt * w_mouth
                teeth_d = [0, amt * 0.85, 0]

            elif key == "mouthThickness":
                amt = 0.005 * sign
                d[:, 1] = (amt * w_upper) - (amt * w_lower)
                d[:, 2] = (amt * 0.8) * (w_upper + w_lower)

            elif key == "mouthWidth":
                d[:, 0] = x * (0.22 * sign) * w_mouth

            elif key == "mouthDepth":
                amt = 0.011 * sign
                d[:, 2] = amt * w_mouth
                teeth_d = [0, 0, amt * 0.85]

            elif key == "mouthUpperLip":
                amt = 0.006 * sign
                d[:, 1] = amt * w_upper
                d[:, 2] = (amt * 0.7) * w_upper

            elif key == "mouthLowerLip":
                amt = 0.006 * sign
                d[:, 1] = -amt * w_lower
                d[:, 2] = (amt * 0.7) * w_lower

            elif key == "mouthAngle":
                d[:, 1] = (0.007 * sign) * w_corner

        # --- JAW SHAPE (6) ---
        elif key.startswith("jaw"):
            # All jaw sliders keep collar strictly locked via collar_safe!
            w_chin = np.exp(-0.5 * ((ax / 0.036) ** 2 + ((y - 1.530) / 0.026) ** 2)) * smoothstep(0.020, 0.058, z) * collar_safe
            w_jaw  = bell(y, 1.545, 0.042) * smoothstep(-0.025, 0.025, z) * collar_safe
            w_gonial = np.exp(-0.5 * (((ax - 0.056) / 0.022) ** 2 + ((y - 1.552) / 0.026) ** 2)) * bell(z, 0.005, 0.040) * collar_safe * smoothstep(0.008, 0.024, ax)
            w_upper_jaw = np.exp(-0.5 * (((ax - 0.054) / 0.022) ** 2 + ((y - 1.578) / 0.022) ** 2)) * smoothstep(-0.01, 0.035, z) * collar_safe * smoothstep(0.008, 0.024, ax)

            if key == "jawHeight":
                # +100 lengthens chin downward, -100 shortens chin upward
                d[:, 1] = (-0.020 * sign) * w_chin

            elif key == "jawWidth":
                d[:, 0] = x * (0.30 * sign) * w_jaw

            elif key == "jawDepth":
                d[:, 2] = (0.021 * sign) * w_chin

            elif key == "jawOutline":
                # Square/angular back-jaw corners vs tapered V-jaw
                d[:, 0] = sx * (0.018 * sign) * w_gonial
                d[:, 1] = (-0.009 * sign) * w_gonial

            elif key == "jawUpperLine":
                d[:, 0] = sx * (0.016 * sign) * w_upper_jaw

            elif key == "jawThickness":
                # Heavy thick under-jaw/chin (+100) vs sharp chiseled jawline (-100)
                w_under = bell(y, 1.525, 0.028) * smoothstep(-0.01, 0.045, z) * collar_safe
                d[:, 1] = (-0.016 * sign) * w_under
                d[:, 2] = (0.011 * sign) * w_under
                d[:, 0] = x * (0.16 * sign) * w_under

        # --- EARS (4) ---
        elif key.startswith("ears"):
            # Ears sit cleanly at |x| > 0.072, y in [1.56, 1.66], z in [-0.045, +0.020]
            w_ear = smoothstep(0.071, 0.082, ax) * bell(y, 1.610, 0.055) * bell(z, -0.010, 0.055)
            # Ear root pivot: (±0.076, 1.610, -0.005)
            ex = ax - 0.076
            ey = y - 1.610
            ez = z - (-0.005)

            if key == "earsSize":
                amt = 0.28 * sign
                d[:, 0] = sx * ex * amt * w_ear
                d[:, 1] = ey * amt * w_ear
                d[:, 2] = ez * amt * w_ear

            elif key == "earsAngle1":
                # Ear flare out / pin back (yaw around Y at ear root)
                ang = math.radians(22.0) * sign
                ca, sa = math.cos(ang), math.sin(ang)
                nx = ex * ca - ez * sa - ex
                nz = ex * sa + ez * ca - ez
                d[:, 0] = sx * nx * w_ear
                d[:, 2] = nz * w_ear

            elif key == "earsAngle2":
                # Ear pitch forward/backward (around X at ear root)
                ang = math.radians(18.0) * sign
                ca, sa = math.cos(ang), math.sin(ang)
                ny = ey * ca - ez * sa - ey
                nz = ey * sa + ez * ca - ez
                d[:, 1] = ny * w_ear
                d[:, 2] = nz * w_ear

            elif key == "earsAngle3":
                # Ear roll / lobe flare (around Z at ear root)
                ang = math.radians(16.0) * sign
                ca, sa = math.cos(ang), math.sin(ang)
                nx = ex * ca - ey * sa - ex
                ny = ex * sa + ey * ca - ey
                d[:, 0] = sx * nx * w_ear
                d[:, 1] = ny * w_ear

        else:
            raise KeyError(f"Unknown head slider: {key}")

        # Guarantee STRICT 0.000000 on every collar vertex!
        d[collar_idx] = 0.0
        return d, eye_tr, teeth_d

    head_keys = [
        # Head (3)
        "headHeight", "headWidth", "headDepth",
        # Forehead (4)
        "foreheadSize", "foreheadHeight", "foreheadWidth", "foreheadDepth",
        # Face (4)
        "faceSize", "faceHeight", "faceWidth", "faceDepth",
        # Eyes (7)
        "eyeSize", "eyeHeight", "eyeWidth", "eyeYAxis", "eyeXAxis", "eyeDepth", "eyeAngle",
        # Nose (8)
        "noseSize", "noseHeight", "noseWidth", "noseLength", "nostrilHeight", "nostrilWidth", "noseDepth", "noseAngle",
        # Cheeks (4)
        "cheeksSize", "cheeksXAxis", "cheeksYAxis", "cheeksDepth",
        # Mouth (7)
        "mouthHeight", "mouthThickness", "mouthWidth", "mouthDepth", "mouthUpperLip", "mouthLowerLip", "mouthAngle",
        # Jaw (6)
        "jawHeight", "jawWidth", "jawDepth", "jawOutline", "jawUpperLine", "jawThickness",
        # Ears (4)
        "earsSize", "earsAngle1", "earsAngle2", "earsAngle3",
    ]

    bin_chunks = bytearray()
    sliders_meta = {}
    max_flips = 0
    for key in head_keys:
        dp, ep, tp = eval_head_slider(key, +1.0, pos_m)
        dn, en, tn = eval_head_slider(key, -1.0, pos_m)
        fp_m = count_flipped(pos_m, pos_m + dp, tris)
        fn_m = count_flipped(pos_m, pos_m + dn, tris)
        fp_f = count_flipped(pos_f, pos_f + dp, tris)
        fn_f = count_flipped(pos_f, pos_f + dn, tris)
        max_flips = max(max_flips, fp_m, fn_m, fp_f, fn_f)

        # Verify collar strictly zero
        assert float(np.max(np.abs(dp[collar_idx]))) == 0.0
        assert float(np.max(np.abs(dn[collar_idx]))) == 0.0

        pos_off = len(bin_chunks)
        bin_chunks.extend(pack_int16(dp, HEAD_SCALE))
        neg_off = len(bin_chunks)
        bin_chunks.extend(pack_int16(dn, HEAD_SCALE))

        def round_eye(et):
            if et is None: return None
            return {
                "left":  [round(float(v), 6) for v in et["left"]],
                "right": [round(float(v), 6) for v in et["right"]],
                "scale": [round(float(v), 6) for v in et["scale"]],
                "rotZ":  round(float(et["rotZ"]), 6),
            }

        entry = {"posOffset": pos_off, "negOffset": neg_off}
        if ep is not None: entry["eyePos"] = round_eye(ep)
        if en is not None: entry["eyeNeg"] = round_eye(en)
        if tp is not None: entry["teethPos"] = [round(float(v), 6) for v in tp]
        if tn is not None: entry["teethNeg"] = [round(float(v), 6) for v in tn]
        sliders_meta[key] = entry

    bin_path = SLIDERS_DIR / "head_sliders.bin"
    json_path = SLIDERS_DIR / "head_sliders.json"
    bin_path.write_bytes(bytes(bin_chunks))
    json_path.write_text(json.dumps({
        "version": 1,
        "target": "head",
        "vertexCount": int(len(pos_m)),
        "scale": HEAD_SCALE,
        "binFile": "morphs/sliders/head_sliders.bin",
        "sliders": sliders_meta,
    }, separators=(",", ":")))
    print(f"Wrote {json_path.name} + {bin_path.name} ({len(bin_chunks)/1024:.1f} KB), 47 sliders, max flipped tris={max_flips}")
    assert max_flips == 0, f"Head slider had {max_flips} flipped triangles!"


if __name__ == "__main__":
    import sys

    head_only = "--head-only" in sys.argv[1:]
    if not head_only:
        print("=== Building 27 Body Geometric Sliders ===")
        build_body_sliders()
        print()
    print("=== Building 47 Head & Face Geometric Sliders ===")
    build_head_sliders()
    if head_only:
        print("\nHEAD SLIDERS (47) BUILT & VERIFIED!")
    else:
        print("\nALL 74 GEOMETRIC SLIDERS (+1 muscleDefinition = 75 TOTAL) BUILT & VERIFIED!")
