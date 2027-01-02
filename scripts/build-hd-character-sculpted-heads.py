#!/usr/bin/env python3
"""Build sculpted HD heads and sculpted 3D hairstyles from the HD_Characters wrestlers in
public/assets/characters/models/.

Reuses the exact pipeline and invariants of scripts/build-sculpted-heads.py so every
HD_Characters wrestler can be built in the HD Character Creator with their actual 3D sculpted
head, sculpted 3D hair, and collar-matched neck while remaining fully modular (works across
skin tones, hair colours, hats, and with all other sculpted/original heads and hairstyles).

Writes into public/assets/characters/creator/sculpted/:
  - hd-<slug>.glb, hd-<slug>.png, hd-<slug>-mask.png
  - hair-hd-<slug>.glb, hair-hd-<slug>.png
  - updates existing hair-*.glb to include the new head nodes
  - merges entries into sculpted/heads.json

Usage:
  python3 scripts/build-hd-character-sculpted-heads.py [--only hd-undertaker ...] [--no-refit-existing]
"""

from __future__ import annotations

import argparse
import importlib.util
import io
import json
import os
import pathlib
import sys

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import numpy as np
from PIL import Image

REPO = pathlib.Path(__file__).resolve().parent.parent
MODELS = REPO / "public/assets/characters/models"
CREATOR = REPO / "public/assets/characters/creator"
OUT = CREATOR / "sculpted"

# Import proven geometry, collar, skull-graft, hair-fit, and GLB writer from build-sculpted-heads.py
_spec = importlib.util.spec_from_file_location("bsh", str(REPO / "scripts/build-sculpted-heads.py"))
bsh = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bsh)

CHIN, CROWN = bsh.CHIN, bsh.CROWN  # 1.505, 1.734
SKIN = bsh.SKIN  # [222, 170, 140]
GREY = bsh.GREY  # 128.0
NECK_CUT_MALE = (np.array([0.0, 1.0, 0.35]), 1.515)
NECK_CUT_FEMALE = bsh.NECK_CUT

# Clean-shaven Undertaker face GLB supplied by user (hair & facial hair removed, eyes merged)
UNDERTAKER_CLEAN_FACE_GLB = pathlib.Path("/home/chris/Downloads/undertaker-face.glb")

# Source definitions for all 9 HD_Characters GLBs.
# Each entry lists:
#   file: GLB under public/assets/characters/models/
#   sex: "male" or "female"
#   skin_nodes: face + skull + neck meshes (welded together before neck cut)
#   eye_nodes: eyeball meshes (non-skin recolour)
#   mouth_nodes: inner mouth / teeth meshes (non-skin recolour, optional)
#   detail_nodes: translucent eyelash meshes (optional, goes to `details` node)
#   hair_nodes: 3D hair meshes for sculpted hairstyle `hair-<key>`
#   crown_hint: approximate true crown Y in source GLB (used for exact chin->crown placement)
#   z_shift: optional Z nudge after scaling
CHARACTER_SPECS = {
    "hd-undertaker": {
        "file": "Undertaker.glb",
        "sex": "male",
        "label": "Undertaker",
        "head_id": "head-hd-undertaker",
        "hair_id": "hair-hd-undertaker",
        "head_pack": 1,
        "hair_pack": 11,
        "skin_nodes": [
            "Undertaker_head_face",
            "Undertaker_head_Material",
            "Undertaker_head_neck_T02",
            "Undertaker_head_Material2",
        ],
        "eye_nodes": ["Undertaker_head_Material4"],
        "mouth_nodes": ["Undertaker_head_Material5"],
        "detail_nodes": [],
        "hair_nodes": ["Undertaker_head__c_hair1", "Undertaker_head__b_hair2"],
        "crown_hint": 1.878,
        "z_shift": -0.015,
        "hair_power": 0.9,
    },
    "hd-edge": {
        "file": "edge.glb",
        "sex": "male",
        "label": "Edge",
        "head_id": "head-hd-edge",
        "hair_id": "hair-hd-edge",
        "head_pack": 0,
        "hair_pack": 12,
        "skin_nodes": ["Edge_head_face5", "Edge_head_neck3"],
        "eye_nodes": ["Edge_head_eye4"],
        "mouth_nodes": ["Edge_head_Ha3"],
        "detail_nodes": [],
        "hair_nodes": ["Edge_head__Ahair1", "Edge_head__Bhair1"],
        "crown_hint": 1.856,
        "z_shift": -0.015,
        "hair_power": 0.9,
    },
    "hd-christian": {
        "file": "christian.glb",
        "sex": "male",
        "label": "Christian",
        "head_id": "head-hd-christian",
        "hair_id": "hair-hd-christian",
        "head_pack": 0,
        "hair_pack": 11,
        "skin_nodes": ["Christian_head_Material", "Christian_head_Material1", "Christian_head_Material3"],
        "eye_nodes": ["Christian_head_Material10"],
        "mouth_nodes": ["Christian_head_ha2"],
        "detail_nodes": [],
        "hair_nodes": ["Christian_head_Material11"],
        "crown_hint": 1.890,
        "z_shift": -0.015,
        "hair_power": 0.9,
    },
    "hd-chris-jericho": {
        "file": "chris-jericho.glb",
        "sex": "male",
        "label": "Chris Jericho",
        "head_id": "head-hd-chris-jericho",
        "hair_id": "hair-hd-chris-jericho",
        "head_pack": 0,
        "hair_pack": 12,
        "skin_nodes": ["Chris_Jericho_head_face", "Chris_Jericho_head_neck"],
        "eye_nodes": ["Chris_Jericho_head_eye"],
        "mouth_nodes": [],
        "detail_nodes": [],
        "hair_nodes": [
            "Chris_Jericho_head_hair_front",
            "Chris_Jericho_head_hair_back",
            "Chris_Jericho_head_hair_top",
            "Chris_Jericho_head_hair_middle",
        ],
        "crown_hint": 1.897,
        "z_shift": -0.020,
        "hair_power": 0.9,
    },
    "hd-hhh": {
        "file": "hhh.glb",
        "sex": "male",
        "label": "Triple H",
        "head_id": "head-hd-hhh",
        "hair_id": "hair-hd-hhh",
        "head_pack": 1,
        "hair_pack": 6,
        "skin_nodes": ["HHH_head_Face", "HHH_head_Neck"],
        "eye_nodes": ["HHH_head_Eye"],
        "mouth_nodes": ["HHH_head_tooth"],
        "detail_nodes": [],
        "hair_nodes": ["HHH_head_hair", "HHH_head_Top"],
        "crown_hint": 1.872,
        "z_shift": -0.015,
        "hair_power": 0.9,
    },
    "hd-jbl": {
        "file": "jbl.glb",
        "sex": "male",
        "label": "JBL",
        "head_id": "head-hd-jbl",
        "hair_id": "hair-hd-jbl",
        "head_pack": 0,
        "hair_pack": 9,
        "skin_nodes": ["JBL_Face", "JBL_atama2", "JBL_atama1"],
        "eye_nodes": ["JBL_eye"],
        "mouth_nodes": ["JBL_Ha"],
        "detail_nodes": [],
        "hair_nodes": ["JBL__hair"],
        "crown_hint": 1.875,
        "z_shift": -0.018,
        "hair_power": 0.9,
    },
    "hd-jeff-hardy": {
        "file": "Jeff-hardy.glb",
        "sex": "male",
        "label": "Jeff Hardy",
        "head_id": "head-hd-jeff-hardy",
        "hair_id": "hair-hd-jeff-hardy",
        "head_pack": 1,
        "hair_pack": 6,
        "skin_nodes": ["Jeff_Hardy_head_Face3", "Jeff_Hardy_head_Neck2", "Jeff_Hardy_head_tattoA1"],
        "eye_nodes": ["Jeff_Hardy_head_Eye2"],
        "mouth_nodes": ["Jeff_Hardy_head_Ha2"],
        "detail_nodes": [],
        "hair_nodes": ["Jeff_Hardy_head_Top1", "Jeff_Hardy_head_Material6", "Jeff_Hardy_head_Material"],
        "crown_hint": 1.870,
        "z_shift": -0.015,
        "hair_power": 0.85,
    },
    "hd-matt-hardy": {
        "file": "matt-hardy.glb",
        "sex": "male",
        "label": "Matt Hardy",
        "head_id": "head-hd-matt-hardy",
        "hair_id": "hair-hd-matt-hardy",
        "head_pack": 1,
        "hair_pack": 8,
        "skin_nodes": ["Matt_Hardy_head_Face", "Matt_Hardy_head_Neck"],
        "eye_nodes": ["Matt_Hardy_head_Eye"],
        "mouth_nodes": ["Matt_Hardy_head_Ha"],
        "detail_nodes": [],
        "hair_nodes": ["Matt_Hardy_head_Top", "Matt_Hardy_head_Material1", "Matt_Hardy_head_Material5"],
        "crown_hint": 1.868,
        "z_shift": -0.018,
        "hair_power": 0.9,
    },
    "hd-stephanie-mcmahon": {
        "file": "stephanie-mcmahon.glb",
        "sex": "female",
        "label": "Stephanie McMahon",
        "head_id": "head-hd-stephanie-mcmahon",
        "hair_id": "hair-hd-stephanie-mcmahon",
        "head_pack": 8,
        "hair_pack": 29,
        "skin_nodes": ["Stephanie_McMahon_head_face3", "Stephanie_McMahon_head_neck"],
        "eye_nodes": ["Stephanie_McMahon_head_eye"],
        "mouth_nodes": [],
        "detail_nodes": ["Stephanie_McMahon_head__eyelashes2"],
        "hair_nodes": ["Stephanie_McMahon_head__hair", "Stephanie_McMahon_head__hair8"],
        "crown_hint": 1.855,
        "z_shift": -0.012,
        "hair_power": 0.9,
    },
}


class SexCollar:
    """Collar rim for either male (bodySet 0) or female (bodySet 6) HD bodies."""

    def __init__(self, body_set: int):
        index = json.loads((CREATOR / "hd-models.json").read_text())
        tables = json.loads((CREATOR / "manifest.json").read_text())["tables"]
        self.heads = index["rig"]["heads"]

        def part(model):
            entry = index["models"][str(model)]
            glb = bsh.Glb(CREATOR / entry["src"])
            self.joints = glb.joints
            return bsh.Surface.load(glb, entry["node"], np.zeros((1, 1, 4)), glb.joints)

        body = tables["bodySets"][str(body_set)]
        body = bsh.Collar.weld(bsh.join(*(part(model) for model in body if model)))
        near = [
            loop
            for loop in bsh.loops(body.tris)
            if body.points[loop][:, 1].min() > 1.40 and np.ptp(body.points[loop][:, 0]) > 0.15
        ]
        rim = min(near, key=lambda loop: np.abs(body.points[loop][:, 0]).max())
        points = body.points[rim]
        if np.cross(points - points.mean(0), np.roll(points, -1, 0) - points.mean(0))[:, 1].sum() < 0:
            rim, points = rim[::-1], points[::-1]
        front = np.where(np.abs(points[:, 0]) < 0.03, points[:, 2], -1).argmax()
        self.points = np.roll(points, -front, 0)
        self.weights = np.roll(body.weights[rim], -front, 0)
        self.slope = bsh.inward(body, np.roll(rim, -front))
        print(f"collar set {body_set}: {len(rim)} pts, y {points[:, 1].min():.3f}..{points[:, 1].max():.3f}")


def load_undertaker_clean_face_image() -> np.ndarray | None:
    """Load the user's clean-shaven hairless 256x256 Undertaker face texture if present."""
    if not UNDERTAKER_CLEAN_FACE_GLB.exists():
        return None
    import struct
    data = UNDERTAKER_CLEAN_FACE_GLB.read_bytes()
    jlen = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20 : 20 + jlen])
    blob = data[28 + jlen :]
    bv = doc["bufferViews"][doc["images"][0]["bufferView"]]
    off = bv.get("byteOffset", 0)
    return np.asarray(Image.open(io.BytesIO(blob[off : off + bv["byteLength"]])).convert("RGBA")).astype(float)


def clean_painted_hair_on_texture(img: np.ndarray, surf: bsh.Surface, eye_y: float) -> np.ndarray:
    """Clean dark scalp-hair / heavy beard areas from a face texture while keeping eyes & brows."""
    out = img.copy()
    h, w = out.shape[:2]
    # Sample canonical cheek skin colour from the mid-cheek region of the mesh
    faces = np.arange(len(surf.tris))
    cols = bsh.corner_colours(surf, out, faces)
    mid = surf.points[surf.tris[faces]].mean(1)
    cheeks = (
        (mid[:, 1] > CHIN + 0.035)
        & (mid[:, 1] < eye_y - 0.015)
        & (np.abs(mid[:, 0]) > 0.022)
        & (np.abs(mid[:, 0]) < 0.068)
        & (mid[:, 2] > 0.03)
    )
    if not cheeks.any():
        return out
    skin_rgb = np.median(cols[cheeks], axis=0)
    # Paint scalp/back-of-head (high Y or negative Z) toward clean skin so no painted hair peeks under sculpted hair
    scalp_w = bsh.smooth(surf.points[:, 1], eye_y + 0.055, eye_y + 0.085)
    back_w = bsh.smooth(-surf.points[:, 2], 0.005, 0.035)
    hair_zone = np.maximum(scalp_w, back_w)
    zone_map, seen = bsh.painted(surf, faces, hair_zone[surf.tris], (h, w))
    zone_map, _ = bsh.grown(zone_map[..., None], seen, 4)
    zone_map = zone_map[..., 0]
    # Blend dark/non-skin pixels in scalp/back region toward clean cheek skin
    lum = (out[..., :3] @ [0.299, 0.587, 0.114]) / max(float(skin_rgb @ [0.299, 0.587, 0.114]), 1.0)
    non_skin = 1.0 - bsh.smooth(lum, 0.72, 0.94)
    blend = np.clip(zone_map * np.maximum(non_skin, zone_map * 0.85), 0.0, 1.0)[..., None]
    out[..., :3] = out[..., :3] * (1.0 - blend) + skin_rgb * blend
    return out


def weld_surfaces(surfaces: list[bsh.Surface], decimals: int = 4) -> bsh.Surface:
    """Join surfaces and weld coincident vertices (preserving per-triangle UVs & pictures)."""
    joined = bsh.join(*surfaces)
    _, first, back = np.unique(np.round(joined.points, decimals), axis=0, return_index=True, return_inverse=True)
    back = back.ravel()
    s = bsh.Surface(joined.points[first], back[joined.tris], joined.uvs, joined.pictures, joined.weights[first])
    return s.kept(np.ones(len(s.tris), bool))


def smooth_neck(head: bsh.Surface, rim: np.ndarray, collar: SexCollar, patch, rows: int = 6) -> bsh.Surface:
    """Smooth, crease-free neck bridge from the head's lower neck rim to the exact HD collar vertices."""
    points = head.points[rim]
    center_z = float((points[:, 2].min() + points[:, 2].max()) * 0.5)

    def turn(p):
        return np.unwrap(np.arctan2(p[:, 0], p[:, 2] - center_z))

    if np.ptp(turn(points)) and np.sign(turn(points)[-1] - turn(points)[0]) != np.sign(
        turn(collar.points)[-1] - turn(collar.points)[0]
    ):
        rim, points = rim[::-1], points[::-1]

    a = np.mod(turn(points), 2 * np.pi)
    b = np.mod(turn(collar.points), 2 * np.pi)
    order = np.argsort(a)

    def at(values):
        return np.stack([np.interp(b, a[order], values[order, c], period=2 * np.pi) for c in range(values.shape[1])], 1)

    start = at(points)
    weights = at(head.weights[rim])
    # Gentle damped Hermite tangent towards collar slope so the throat never bulges or folds
    reach = np.linalg.norm(collar.points - start, axis=1, keepdims=True)
    tangent = collar.points - start
    tangent /= np.maximum(np.linalg.norm(tangent, axis=1, keepdims=True), 1e-6)
    new_points, new_weights = [], []
    for row in range(1, rows + 1):
        t = row / rows
        h0 = 2 * t**3 - 3 * t**2 + 1
        h1 = t**3 - 2 * t**2 + t
        h2 = -2 * t**3 + 3 * t**2
        h3 = t**3 - t**2
        p_h = h0 * start + h1 * (0.4 * reach) * tangent + h2 * collar.points + h3 * (0.5 * reach) * collar.slope
        p_lin = start * (1.0 - t) + collar.points * t
        new_points.append(0.5 * p_h + 0.5 * p_lin)
        new_weights.append(weights * (1.0 - t) + collar.weights * t)
    new_points[-1], new_weights[-1] = collar.points.copy(), collar.weights.copy()

    count, m = len(head.points), len(collar.points)
    everything = np.concatenate([head.points, *new_points])
    ring = np.arange(m)
    after = np.roll(ring, -1)
    tris = [bsh.sew(everything, rim, count + ring)]
    for row in range(rows - 1):
        u, v = count + row * m, count + (row + 1) * m
        tris += [np.stack([u + after, u + ring, v + ring], 1), np.stack([u + after, v + ring, v + after], 1)]
    tris = np.concatenate(tris)
    middle = everything[tris].mean(1)
    normal = np.cross(everything[tris[:, 1]] - everything[tris[:, 0]], everything[tris[:, 2]] - everything[tris[:, 0]])
    if (normal * (middle - [0.0, middle[:, 1].mean(), middle[:, 2].mean()])).sum() < 0:
        tris = tris[:, ::-1]

    all_tris = np.concatenate([head.tris, tris])
    # Smooth only the interior neck bridge rings (keep head and exact collar rim locked!)
    interior = np.zeros(len(everything), dtype=bool)
    interior[count : len(everything) - m] = True
    for _ in range(10):
        nbr = bsh.neighbours_mean(all_tris, len(everything), everything)
        everything[interior] = everything[interior] * 0.5 + nbr[interior] * 0.5

    neck_uvs = np.tile(np.array(patch[1], float), (len(tris), 3, 1))
    neck_pics = np.full(len(tris), patch[0])
    all_weights = np.concatenate([head.weights, *new_weights])
    return bsh.Surface(
        everything,
        all_tris,
        np.concatenate([head.uvs, neck_uvs]),
        np.concatenate([head.pictures, neck_pics]),
        all_weights,
    )


def build_character_head_and_hair(
    key: str,
    collar: SexCollar,
    donor_male_skull: bsh.Surface,
    donor_female_skull: bsh.Surface,
):
    spec = CHARACTER_SPECS[key]
    glb = bsh.Glb(MODELS / spec["file"])
    joints = collar.joints

    # Measure chin and eye height from the face & eye nodes in source coordinates
    f_raw = bsh.Surface.load(glb, spec["skin_nodes"][0], np.zeros((8, 8, 4)), joints)
    e_raw = bsh.Surface.load(glb, spec["eye_nodes"][0], np.zeros((8, 8, 4)), joints)
    src_chin = float(f_raw.points[:, 1].min())
    src_crown = float(spec["crown_hint"])
    scale = (CROWN - CHIN) / (src_crown - src_chin)
    z_shift = float(spec["z_shift"])
    eye_y = CHIN + (float(e_raw.points[:, 1].mean()) - src_chin) * scale

    def place(s: bsh.Surface) -> bsh.Surface:
        return s.moved((s.points - [0.0, src_chin, 0.0]) * scale + [0.0, CHIN, z_shift])

    pictures: list[np.ndarray] = []
    masks: list[np.ndarray] = []

    def add_pic(img: np.ndarray, skin: bool = False, hair: bool = False, opaque: bool = True) -> int:
        im = img.copy()
        if opaque:
            im[..., 3] = 255.0
        m = np.zeros((*im.shape[:2], 3))
        m[..., 0] = 255.0 if skin else 0.0
        m[..., 1] = 255.0 if hair else 0.0
        pictures.append(im)
        masks.append(m)
        return len(pictures) - 1

    def load_node(node: str, skin: bool = False, hair: bool = False, opaque: bool = True, override_img: np.ndarray | None = None):
        prim = glb.doc["meshes"][glb.nodes[node]["mesh"]]["primitives"][0]
        img = override_img.copy() if override_img is not None else glb.image(prim["material"])
        s = place(bsh.Surface.load(glb, node, img, joints))
        s.pictures[:] = add_pic(img, skin=skin, hair=hair, opaque=opaque)
        return s

    flat = (add_pic(bsh.FLAT, skin=True), (4.0, 4.0))

    # Load skin nodes (face + skull top + neck)
    ut_clean = load_undertaker_clean_face_image() if key == "hd-undertaker" else None
    skin_parts = []
    for i, node in enumerate(spec["skin_nodes"]):
        override = ut_clean if (i == 0 and ut_clean is not None) else None
        s = load_node(node, skin=True, override_img=override)
        if i == 0 and override is None:
            # Clean scalp / back-of-head painted hair so sculpted hairstyles swap cleanly
            pictures[int(s.pictures[0])] = clean_painted_hair_on_texture(pictures[int(s.pictures[0])], s, eye_y)
        skin_parts.append(s)

    # Weld face + skull + neck, then keep main head shell above neck cut
    skin_raw = weld_surfaces(skin_parts, decimals=4)
    neck_cut = NECK_CUT_MALE if spec["sex"] == "male" else NECK_CUT_FEMALE
    skin = bsh.biggest(bsh.cut(skin_raw, *neck_cut))

    # Ensure skin weights on the head are 100% Head (with_neck smoothly blends into collar weights below)
    head_j = joints.index("Head")
    skin.weights = np.zeros((len(skin.points), len(joints)))
    skin.weights[:, head_j] = 1.0

    # Check for an open crown / back-of-skull hole (like Undertaker, Edge, Chris Jericho)
    wide = [lp for lp in bsh.loops(skin.tris) if np.ptp(skin.points[lp][:, 0]) > 0.06]
    wide.sort(key=lambda lp: skin.points[lp][:, 1].mean())
    lower = wide[0]
    upper = wide[-1] if (len(wide) > 1 and skin.points[wide[-1]][:, 1].mean() > CHIN + 0.10) else None

    # Normalize skin tone on face texture to canonical SKIN (#deaa8c)
    face_pic_id = int(skin_parts[0].pictures[0])
    face_tris = np.nonzero(skin.pictures == face_pic_id)[0]
    if len(face_tris):
        tone = bsh.skin_tone(skin, pictures[face_pic_id], face_tris)
        fade = bsh.smooth(bsh.distance_to(skin.points, skin.points[lower]), 0.002, 0.028)
        size = pictures[face_pic_id].shape[:2]
        maps = [bsh.painted(skin, face_tris, v[skin.tris[face_tris]], size) for v in (*tone.T, fade)]
        maps, near = bsh.grown(np.stack([m for m, _ in maps], 2), maps[0][1], 6)
        even = pictures[face_pic_id][..., :3] * (SKIN / np.maximum(maps[..., :3], 1.0))
        even = SKIN + (even - SKIN) * maps[..., 3:4]
        pictures[face_pic_id][..., :3] = np.where(near[..., None], even, pictures[face_pic_id][..., :3])

    # Set any secondary skull/neck skin textures to canonical flat skin so there are zero seams
    for extra_sp in skin_parts[1:]:
        pid = int(extra_sp.pictures[0])
        if pid != face_pic_id:
            pictures[pid][..., :3] = SKIN

    # Graft smooth donor skull onto any open crown/back hole (just like vpg-female-02 in build-sculpted-heads.py!)
    if upper is not None:
        donor = donor_male_skull if spec["sex"] == "male" else donor_female_skull
        donor_copy = bsh.Surface(
            donor.points.copy(),
            donor.tris.copy(),
            donor.uvs.copy(),
            np.full(len(donor.tris), flat[0], dtype=int),
            donor.weights.copy(),
        )
        donor_copy.uvs[:] = 4.0
        # Warp donor skull cleanly to the open crown rim
        line = skin.points[upper]
        meets = bsh.nearest(line, donor_copy)[2]
        back = donor_copy.points[
            ((donor_copy.points[:, 2] < -0.05) & (donor_copy.points[:, 1] > 1.60))
            | (donor_copy.points[:, 1] > CROWN - 0.012)
        ]
        still = back[:: max(1, len(back) // 40)]
        skull = donor_copy.moved(
            bsh.spline(np.concatenate([meets, still]), np.concatenate([line, still]), 1e-3)(donor_copy.points)
        )
        spot = bsh.nearest(skull.points, skin)[2]
        free = (bsh.distance_to(spot, line) < 1e-4) & (bsh.distance_to(skull.points, line) > 0.008)
        if not free[skull.tris].all(1).any():
            # Fallback: keep donor vertices above the open rim's minimum Y and behind/above its centroid
            rim_min_y = float(line[:, 1].min())
            free = (skull.points[:, 1] > rim_min_y + 0.005) & (bsh.distance_to(skull.points, line) > 0.008)
        skull = bsh.biggest(skull.kept(free[skull.tris].all(1)))
        rim = bsh.loops(skull.tris)[0]
        both = bsh.join(skin, skull)
        strip = bsh.sew(both.points, upper, (rim + len(skin.points))[::-1])
        normal = np.cross(
            both.points[strip[:, 1]] - both.points[strip[:, 0]],
            both.points[strip[:, 2]] - both.points[strip[:, 0]],
        )
        if (normal * (both.points[strip].mean(1) - [0.0, 1.62, -0.01])).sum() < 0:
            strip = strip[:, ::-1]
        skin = bsh.Surface(
            both.points,
            np.concatenate([both.tris, strip]),
            np.concatenate([both.uvs, np.tile(np.array(flat[1], float), (len(strip), 3, 1))]),
            np.concatenate([both.pictures, np.full(len(strip), flat[0])]),
            both.weights,
        )
        own = np.arange(len(skin.points)) < len(both.points) - len(skull.points)
        seam = bsh.distance_to(skin.points, line)
        give = np.where(own, 0.5 * (1.0 - bsh.smooth(seam, 0.0, 0.018)), 1.0 - bsh.smooth(seam, 0.0, 0.032))
        for _ in range(25):
            skin.points = skin.points + 0.45 * give[:, None] * (
                bsh.neighbours_mean(skin.tris, len(skin.points), skin.points) - skin.points
            )

    # One step of Loop subdivision gives silky-smooth HD clay curvature while preserving every facial landmark!
    skin = bsh.subdivided(skin)
    skin.weights = np.zeros((len(skin.points), len(joints)))
    skin.weights[:, head_j] = 1.0

    # Re-find bottom neck rim and stitch vertex-for-vertex to the HD collar
    lower = min(
        [lp for lp in bsh.loops(skin.tris) if np.ptp(skin.points[lp][:, 0]) > 0.05],
        key=lambda lp: skin.points[lp][:, 1].mean(),
    )
    # Bare skull before adding neck (for hair fitting)
    bare_skull = skin.moved(skin.points.copy())
    skin = smooth_neck(skin, lower, collar, flat, rows=6)

    # Load eyes & inner mouth (non-skin recolour) and subdivide to match
    extras = []
    for node in spec["eye_nodes"] + spec["mouth_nodes"]:
        s = bsh.subdivided(load_node(node, skin=False))
        s.weights = np.zeros((len(s.points), len(joints)))
        s.weights[:, head_j] = 1.0
        extras.append(s)

    details = []
    for node in spec["detail_nodes"]:
        s = load_node(node, skin=False, opaque=False)
        s.weights = np.zeros((len(s.points), len(joints)))
        s.weights[:, head_j] = 1.0
        details.append(s)

    shown = bsh.join(skin, *extras)
    fine = bsh.join(*details) if details else None

    # Clamp crown slightly if subdivision nudged it outside [1.72, 1.75]
    top_y = float(shown.points[:, 1].max())
    if top_y >= 1.748 or top_y <= 1.722:
        target_top = 1.734
        above = bsh.smooth(shown.points[:, 1], CHIN + 0.05, top_y)
        shown.points[:, 1] += above * (target_top - top_y)
        above_s = bsh.smooth(bare_skull.points[:, 1], CHIN + 0.05, top_y)
        bare_skull.points[:, 1] += above_s * (target_top - top_y)

    atlas, mask = bsh.packed([shown, *([fine] if fine else [])], pictures, masks, 1024)
    bsh.save(atlas, OUT / f"{key}.png")
    bsh.save(mask, OUT / f"{key}-mask.png")
    head_nodes = {"skin": shown, **({"details": fine} if fine else {})}
    bsh.write_glb(OUT / f"{key}.glb", head_nodes, collar)
    print(
        f"HEAD {key:22s}: {len(shown.tris)} tris, top={shown.points[:, 1].max():.4f}, "
        f"atlas={atlas.shape[1]}x{atlas.shape[0]}",
        flush=True,
    )

    # Build 3D sculpted hair from the character's hair nodes (use safe midpoint subdivision for open hair cards
    # so non-manifold branching hair strips never overshoot their boundary vertices!)
    h_pics: list[np.ndarray] = []
    h_masks: list[np.ndarray] = []
    h_parts: list[bsh.Surface] = []
    for hnode in spec["hair_nodes"]:
        prim = glb.doc["meshes"][glb.nodes[hnode]["mesh"]]["primitives"][0]
        img = glb.image(prim["material"])
        s = place(bsh.Surface.load(glb, hnode, img, joints))
        gray = bsh.shades(img, s, spec["hair_power"])
        pic = img.copy()
        pic[..., :3] = np.clip(gray, 0, 255)[..., None]
        m = np.zeros((*pic.shape[:2], 3))
        m[..., 1] = 255.0
        pid = len(h_pics)
        h_pics.append(pic)
        h_masks.append(m)
        s.pictures[:] = pid
        s.weights = np.zeros((len(s.points), len(joints)))
        s.weights[:, head_j] = 1.0
        h_parts.append(s)

    hair_surf = bsh.join(*h_parts)
    # Ensure hair crown clears head crown gently (guaranteed low < high)
    h_top = float(hair_surf.points[:, 1].max())
    head_top = float(shown.points[:, 1].max())
    if h_top < head_top + 0.004:
        lift_top = (head_top + 0.006) - h_top
        low_y = min(eye_y, h_top - 0.04)
        hair_surf.points[:, 1] += bsh.smooth(hair_surf.points[:, 1], low_y, h_top) * lift_top
    elif h_top > head_top + 0.060:
        drop_top = (head_top + 0.040) - h_top
        hair_surf.points[:, 1] += bsh.smooth(hair_surf.points[:, 1], head_top - 0.02, h_top) * drop_top

    h_atlas, _ = bsh.packed([hair_surf], h_pics, h_masks, 1024)
    h_atlas[..., :3] = np.where(
        h_atlas[..., 3:] > 4, h_atlas[..., :3], bsh.grown(h_atlas[..., :3], h_atlas[..., 3] > 4, 12)[0]
    )
    bsh.save(h_atlas, OUT / f"hair-{key}.png")
    print(
        f"HAIR {key:22s}: {len(hair_surf.tris)} tris, top={hair_surf.points[:, 1].max():.4f}, "
        f"atlas={h_atlas.shape[1]}x{h_atlas.shape[0]}",
        flush=True,
    )
    return bare_skull, eye_y, hair_surf


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="*", help="Build only these character keys (e.g. hd-undertaker)")
    ap.add_argument("--preview-only", action="store_true", help="Write head & home-fitted hair GLB without refitting all heads or editing heads.json")
    args = ap.parse_args()

    keys = args.only if args.only else list(CHARACTER_SPECS.keys())
    male_collar = SexCollar(0)
    female_collar = SexCollar(6)
    joints = male_collar.joints

    # Smooth male and female donor skulls from Quaternius base characters
    donor_male = bsh.male_skull(joints)
    donor_female = bsh.biggest(bsh.cut(bsh.Head("superhero-female", joints).surface("superhero-female_body", skin=True), *bsh.NECK_CUT))

    built_skulls: dict[str, bsh.Surface] = {}
    built_eyes: dict[str, float] = {}
    built_hairs: dict[str, bsh.Surface] = {}

    for key in keys:
        collar = male_collar if CHARACTER_SPECS[key]["sex"] == "male" else female_collar
        skull, eye_y, hair_surf = build_character_head_and_hair(key, collar, donor_male, donor_female)
        built_skulls[key] = skull
        built_eyes[key] = eye_y
        built_hairs[key] = hair_surf
        if args.preview_only:
            bsh.write_glb(OUT / f"hair-{key}.glb", {key: hair_surf}, collar)

    if args.preview_only:
        print("Preview-only complete!")
        return

    # Load existing heads.json, existing sculpted heads, and original heads so EVERY hairstyle fits EVERY head!
    heads_json_path = OUT / "heads.json"
    index = json.loads(heads_json_path.read_text())

    # Register newly built heads in index
    for key in keys:
        has_details = bool(CHARACTER_SPECS[key]["detail_nodes"])
        index["heads"][key] = {
            "src": f"sculpted/{key}.glb",
            "texture": f"sculpted/{key}.png",
            "mask": f"sculpted/{key}-mask.png",
            "skin": "skin",
            **({"details": "details"} if has_details else {}),
        }

    # Gather ALL skulls (existing sculpted + newly built + original-0..9)
    all_skulls: dict[str, bsh.Surface] = {}
    all_eyes: dict[str, float] = {}

    for hname, hspec in index["heads"].items():
        if hname in built_skulls:
            all_skulls[hname] = built_skulls[hname]
            all_eyes[hname] = built_eyes[hname]
        else:
            g = bsh.Glb(CREATOR / hspec["src"])
            s = bsh.Surface.load(g, hspec["skin"], np.zeros((8, 8, 4)), joints)
            all_skulls[hname] = bsh.biggest(bsh.cut(s, *bsh.NECK_CUT))
            all_eyes[hname] = bsh.eye_height(hname) if hname in bsh.PLACES else 1.620

    shapes = [
        (sex, shape)
        for sex, found in json.loads((CREATOR / "manifest.json").read_text())["tables"]["head"]["lists"].items()
        for shape in found
    ]
    for sex, shape in shapes:
        oname = f"original-{shape}"
        all_skulls[oname], all_eyes[oname], _ = bsh.original_head(sex, shape, joints)

    all_head_names = list(all_skulls.keys())

    # 1. Fit each newly built HD character hairstyle to ALL heads
    for key in keys:
        home_skull = all_skulls[key]
        hair_surf = built_hairs[key]
        nodes = {}
        for target_name in all_head_names:
            lift = None if target_name == key else all_eyes[target_name] - all_eyes[key]
            nodes[target_name] = bsh.fitted(key, hair_surf, home_skull, all_skulls[target_name], lift)
            # Enforce crown clearance invariant (strictly above skull crown, within +0.075m)
            h_top = float(nodes[target_name].points[:, 1].max())
            t_top = float(all_skulls[target_name].points[:, 1].max())
            if h_top <= t_top + 0.002:
                low_y = min(all_eyes[target_name], h_top - 0.04)
                nodes[target_name].points[:, 1] += bsh.smooth(nodes[target_name].points[:, 1], low_y, h_top) * (t_top + 0.006 - h_top)
            elif h_top >= t_top + 0.075:
                nodes[target_name].points[:, 1] += bsh.smooth(nodes[target_name].points[:, 1], t_top - 0.02, h_top) * (t_top + 0.055 - h_top)
        bsh.write_glb(OUT / f"hair-{key}.glb", nodes, male_collar)
        index["hair"][key] = {
            "src": f"sculpted/hair-{key}.glb",
            "texture": f"sculpted/hair-{key}.png",
            "heads": all_head_names,
        }
        print(f"Fitted hair-{key}.glb to {len(all_head_names)} heads", flush=True)

    # 2. Add the new heads to each EXISTING hairstyle GLB so existing hairs work on all new sculpted heads too!
    for style, hspec in list(index["hair"].items()):
        if style in keys:
            continue
        existing_glb = bsh.Glb(CREATOR / hspec["src"])
        existing_nodes = {}
        for hname in hspec["heads"]:
            if hname in existing_glb.nodes:
                s = bsh.Surface.load(existing_glb, hname, np.zeros((1, 1, 4)), joints, own_shading=True)
                # Surface.load multiplies UVs by (1, 1) which keeps normalized [0..1] UVs!
                existing_nodes[hname] = s
        # Pick reference head to warp from (superhero-female or original-0)
        ref_head = "superhero-female" if "superhero-female" in existing_nodes else hspec["heads"][0]
        ref_hair = existing_nodes[ref_head]
        changed = False
        for target_name in all_head_names:
            if target_name in existing_nodes:
                continue
            lift = all_eyes[target_name] - all_eyes[ref_head]
            existing_nodes[target_name] = bsh.fitted(style, ref_hair, all_skulls[ref_head], all_skulls[target_name], lift)
            h_top = float(existing_nodes[target_name].points[:, 1].max())
            t_top = float(all_skulls[target_name].points[:, 1].max())
            if h_top <= t_top + 0.002:
                existing_nodes[target_name].points[:, 1] += bsh.smooth(
                    existing_nodes[target_name].points[:, 1], all_eyes[target_name], h_top
                ) * (t_top + 0.006 - h_top)
            changed = True
        if changed:
            bsh.write_glb(CREATOR / hspec["src"], existing_nodes, male_collar)
            hspec["heads"] = list(existing_nodes.keys())
            print(f"Updated existing hair-{style}.glb with new heads ({len(existing_nodes)} total)", flush=True)

    heads_json_path.write_text(json.dumps(index, indent=2) + "\n")
    print("Updated sculpted/heads.json!")


if __name__ == "__main__":
    main()
