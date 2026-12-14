#!/usr/bin/env python3
"""Generate 4x HD creator textures for VPG from data/creator/new_textures/.

Reads:
  - public/assets/characters/creator/{manifest.json,palettes.json,textures/*.png}
  - data/creator/{costume-layout.json,colours.json,parts/*.json}
  - data/roster/{roster.json,wrestlers/*.json}
  - data/creator/new_textures/  (read-only, never modified)

Writes:
  - public/assets/characters/creator/textures-hd/<id>.png and updated manifest.json
  - If reference/create-a-wrestler-poc/assets exists, mirrors byte-identical copies there too.

Never modifies textures/<id>.png, data/creator/new_textures/, meshes/, or palettes.json.
"""

from __future__ import annotations

import json
import pathlib
import re
import shutil
import time
from collections import defaultdict
from dataclasses import dataclass
from typing import Any

import numpy as np
from PIL import Image, ImageFilter

ROOT = pathlib.Path(__file__).resolve().parent.parent
CREATOR_DIR = ROOT / "public/assets/characters/creator"
DATA_CREATOR_DIR = ROOT / "data/creator"
DATA_ROSTER_DIR = ROOT / "data/roster"
NEW_TEX_DIR = DATA_CREATOR_DIR / "new_textures"
POC_ASSETS_DIR = ROOT / "reference/create-a-wrestler-poc/assets"

SCALE = 4
RICE_RE = re.compile(r"#([0-9A-Fa-f]{8})#(\d+)#(\d+)#([0-9A-Fa-f]{8})_")

# Folders whose skins/parts are unbranded/shared (preferred over custom wrestler logos).
UNIVERSAL_PREFIX = "Universal/"
CAW_PREFIX = "CAW/"


def s8(v: int) -> int:
    v &= 0xFF
    return v - 256 if v >= 128 else v


def s16(v: int) -> int:
    v &= 0xFFFF
    return v - 65536 if v >= 32768 else v


def widen5(v: int) -> int:
    return ((v << 3) | (v >> 2)) & 0xFF


def rgba5551_to_tuple(word: int) -> tuple[int, int, int, int]:
    return (
        widen5((word >> 11) & 31),
        widen5((word >> 6) & 31),
        widen5((word >> 1) & 31),
        255 if (word & 1) else 0,
    )


def build_rgba5551_lut() -> np.ndarray:
    words = np.arange(65536, dtype=np.uint32)
    r = widen5((words >> 11) & 31)
    g = widen5((words >> 6) & 31)
    b = widen5((words >> 1) & 31)
    a = np.where((words & 1) != 0, 255, 0).astype(np.uint32)
    out = np.stack([r, g, b, a], axis=-1).astype(np.uint8)
    return out


RGBA5551_LUT = build_rgba5551_lut()


def to_rdram(be_bytes: bytes) -> bytes:
    rem = len(be_bytes) & 3
    if rem:
        be_bytes = be_bytes + b"\x00" * (4 - rem)
    arr = np.frombuffer(be_bytes, dtype=np.uint8).reshape(-1, 4)[:, ::-1]
    return arr.tobytes()


def rice_crc32_rdram(rdram: bytes, bytes_per_line: int, height: int) -> str:
    crc = 0
    src_off = 0
    y = height - 1
    while y >= 0:
        esi = 0
        x = bytes_per_line - 4
        while x >= 0:
            off = src_off + x
            esi = int.from_bytes(rdram[off : off + 4], "little") ^ x
            esi &= 0xFFFFFFFF
            crc = (((crc << 4) & 0xFFFFFFFF) + ((crc >> 28) & 15)) & 0xFFFFFFFF
            crc = (crc + esi) & 0xFFFFFFFF
            x -= 4
        esi = (esi ^ (y & 0xFFFFFFFF)) & 0xFFFFFFFF
        crc = (crc + esi) & 0xFFFFFFFF
        src_off += bytes_per_line
        y -= 1
    return f"{crc:08X}"


def tget(container: Any, key: int | str, default: Any = None) -> Any:
    if container is None:
        return default
    if isinstance(container, dict):
        if str(key) in container:
            return container[str(key)]
        if key in container:
            return container[key]
        return default
    if isinstance(container, list) and isinstance(key, int):
        return container[key] if 0 <= key < len(container) else default
    return default


def load_catalog_decoder(data_creator_dir: pathlib.Path):
    """Build a decoder that converts VPG data/roster/wrestlers/*.json costumes into numeric look records."""
    layout = json.loads((data_creator_dir / "costume-layout.json").read_text("utf-8"))["parts"]
    colours_file = json.loads((data_creator_dir / "colours.json").read_text("utf-8"))
    colours_by_id = {
        k: {item["id"]: int(item["pack"]) for item in items}
        for k, items in colours_file.items()
        if isinstance(items, list)
    }
    lists_by_id: dict[str, dict[str, int]] = {}
    for p in (data_creator_dir / "parts").glob("*.json"):
        plist = json.loads(p.read_text("utf-8"))
        lists_by_id[p.stem] = {item["id"]: int(item["pack"]) for item in plist["items"]}

    def costume_values(costume: dict[str, Any]) -> dict[str, int]:
        values: dict[str, int] = {}
        for part in layout:
            key = part["key"]
            val = costume.get(key)
            if val is None:
                item_id = None
                chosen: list[str] = []
            elif isinstance(val, str):
                item_id = val
                chosen = []
            else:
                item_id = val.get("item")
                chosen = list(val.get("colours") or [])

            if "list" in part:
                item_map = lists_by_id[part["list"]]
            else:
                item_map = colours_by_id[part["colourList"]]

            values[part["field"]] = 0 if item_id is None else item_map[item_id]

            col_fields = part.get("colourFields") or []
            col_map = colours_by_id[part["colourList"]] if col_fields else {}
            for idx, cf in enumerate(col_fields):
                cid = chosen[idx] if idx < len(chosen) else None
                values[cf] = 0 if cid is None else col_map[cid]
        return values

    return costume_values


def plan_costume(manifest: dict[str, Any], record: dict[str, int], entrance_on: bool) -> dict[str, Any]:
    t = manifest["tables"]
    rules = manifest["rules"]
    slots = [{"model": 0, "pixels": 0, "palette": 0, "colours": (0, 0)} for _ in range(manifest["slots"]["count"])]
    layers: dict[str, Any] = {}

    skin = record["skin_color"] if record["skin_color"] < 8 else 0
    hair_colour = record["hair_color"] if record["hair_color"] < 8 else 0
    body_type = s8(record["body_type"])
    body_set = tget(t["typeToSet"], body_type, 0)
    skin_set = tget(t["typeToSkin"], body_type, 0)
    female = body_set >= t["femaleFromSet"]
    sex = "female" if female else "male"

    ring = record["ring_attire"] if record["ring_attire"] < t["ring"]["limit"] else 0
    upper = record["upper_attire"] if record["upper_attire"] < t["upper"]["limit"] else 0
    if female and upper == 0 and (ring < rules["womenRingFrom"] or tget(t["upper"]["womenRingTop"], ring, 0) == 0):
        upper = rules["womenUpperDefault"]

    entrance = record["entrance_attire"] if (entrance_on and record["entrance_attire"] < t["entrance"]["limit"]) else 0
    if entrance == rules["entranceDropsUpper"]:
        upper = 0

    hats_allowed = bool(tget(rules["hatsAllowed"], entrance, 0))
    covers_waist = bool(tget(rules["coversWaist"], entrance, 0))

    def layer_list(lst: list[int] | None, target_slots: list[int], colours: tuple[int, int]) -> list[dict[str, Any]]:
        if not lst:
            return []
        return [{"slot": slot, "texture": lst[i] if i < len(lst) else 0, "colours": colours} for i, slot in enumerate(target_slots)]

    if record["hair_type"] < rules["hairLimit"]:
        layers["hair"] = layer_list(tget(t["hair"]["lists"], record["hair_type"]), t["hair"]["slots"], (record["hair_color"], 0))

    parts = tget(t["bodySets"], body_set, [])
    skins = tget(t["skinSets"], skin_set, [])
    for pos, slot in enumerate(t["slotOfPosition"]):
        part = parts[pos] if pos < len(parts) else 0
        pal = skins[pos] if pos < len(skins) else 0
        if part:
            slots[slot]["model"] = part
        if pal:
            slots[slot].update({"palette": pal, "pixels": pal + 1, "colours": (record["skin_color"], 0)})

    slots[4].update({"model": t["head"]["neck"]["model"], "pixels": t["head"]["neck"]["pixels"], "palette": t["head"][sex]["palette"]})
    slots[5].update({"palette": t["head"][sex]["palette"], "pixels": t["head"][sex]["pixels"]})

    def place_hat(idx: int, colours: tuple[int, int]) -> list[dict[str, Any]]:
        shape = t["hats"]["shapes"][1 if female else 0][s8(record["head_shape"])]
        hair = t["hats"]["hairs"][1 if female else 0][s8(record["hair_type"])]
        kind = tget(t["hats"]["kinds"], idx, 0)
        hat_models = tget(t["hats"]["models"], f"{kind}/{shape}/{hair}", [0, 0, 0])
        slots[t["hats"]["slot"]]["model"] = hat_models[0]
        slots[5]["model"] = hat_models[1]
        slots[20]["model"] = hat_models[2]
        return layer_list(tget(t["hats"]["textures"], idx), t["hats"]["slots"], colours)

    hat = record["hats_caps"]
    if 1 <= hat <= t["hats"]["last"] and hats_allowed:
        layers["hats"] = place_hat(hat - 1, (record["hats_caps_color"], 0))
    else:
        head_face = tget(tget(t["head"]["lists"][sex], s8(record["head_shape"]), []), s8(record["hair_type"]), [0, 0])
        slots[5]["model"] = head_face[0]
        slots[20]["model"] = head_face[1]

    if record["face_number"] < rules["faceLimit"]:
        pal = tget(t["head"]["facePalettes"], record["face_number"], 0)
        slots[20].update({"pixels": pal + 1, "palette": pal})

    extras_codes = [0, 0, 0]

    def apply_extras(colours: tuple[int, int], kind: int) -> None:
        if kind == 0 or kind >= t["extras"]["limit"]:
            return
        group = tget(t["extras"]["groups"], kind)
        codes = tget(t["extras"]["codes"], group, [])
        models = tget(tget(t["extras"]["models"], group), body_set, [])
        count = tget(t["extras"]["counts"], group, 0)
        palettes = tget(t["extras"]["palettes"], kind, [])
        for i in range(count):
            code = codes[i]
            pos = ((code << 16) & 0xFFFFFFFF) >> 28
            if pos >= 8:
                pos -= 16
            extras_codes[pos] = code
            if covers_waist and pos == 0:
                continue
            slots[t["extras"]["first"] + pos].update(
                {"model": models[i], "palette": palettes[i], "pixels": palettes[i] + 1, "colours": colours}
            )

    def replace_models(lst: list[int] | None, targets: list[int]) -> None:
        if not lst:
            return
        for i, slot in enumerate(targets):
            if i < len(lst) and lst[i]:
                slots[slot]["model"] = lst[i]

    ring_kind = tget(t["ring"]["kinds"], ring, 0)
    replace_models(tget(tget(t["ring"]["models"], ring_kind), body_set), t["ring"]["modelSlots"])
    ring_style = tget(t["ring"]["styles"], ring, {})
    layers["ring"] = layer_list(ring_style.get("textures"), t["ring"]["textureSlots"], (record["ring_attire_color_1"], record["ring_attire_color_2"]))
    apply_extras((record["ring_attire_color_1"], record["ring_attire_color_2"]), ring_style.get("extras", 0))

    upper_kind = tget(t["upper"]["kinds"], upper, 0)
    if upper:
        replace_models(tget(tget(t["upper"]["models"], upper_kind), body_set), t["upper"]["modelSlots"])
        up_style = tget(t["upper"]["styles"], upper, {})
        layers["upper"] = layer_list(up_style.get("textures"), t["upper"]["textureSlots"], (record["upper_attire_color_1"], record["upper_attire_color_2"]))
        apply_extras((record["upper_attire_color_1"], record["upper_attire_color_2"]), up_style.get("extras", 0))

    if entrance:
        ent_kind = tget(t["entrance"]["kinds"], entrance, 0)
        replace_models(tget(tget(t["entrance"]["models"], ent_kind), body_set), t["entrance"]["slots"])
        ent_style = tget(t["entrance"]["styles"], entrance, {})
        ent_cols = (record["entrance_attire_color_1"], record["entrance_attire_color_2"])
        layers["entrance"] = layer_list(ent_style.get("textures"), t["entrance"]["slots"], ent_cols)
        apply_extras(ent_cols, ent_style.get("extras", 0))
        if ent_style.get("special", 0) >= rules["entranceHatFrom"]:
            layers["entranceHat"] = place_hat(ent_style["special"] - rules["entranceHatBase"], ent_cols)

    if 1 <= record["gloves"] <= t["gloves"]["last"]:
        g_col = tget(t["gloves"]["column"], body_set, 0)
        replace_models(tget(tget(t["gloves"]["models"], record["gloves"]), g_col), t["gloves"]["modelSlots"])
        layers["gloves"] = layer_list(tget(t["gloves"]["textures"], record["gloves"]), t["gloves"]["textureSlots"], (record["gloves_color"], 0))

    def pads(val: int, part: dict[str, Any], target_slots: list[int], colour: int) -> list[dict[str, Any]] | None:
        return layer_list(tget(part["textures"], val), target_slots, (colour, 0)) if 1 <= val <= part["last"] else None

    layers["elbowLeft"] = pads(record["left_elbow_pad"], t["elbows"], t["elbows"]["left"], record["left_elbow_pad_color"])
    layers["elbowRight"] = pads(record["right_elbow_pad"], t["elbows"], t["elbows"]["right"], record["right_elbow_pad_color"])
    layers["kneeLeft"] = pads(record["left_knee_pad"], t["knees"], t["knees"]["left"], record["left_knee_pad_color"])
    layers["kneeRight"] = pads(record["right_knee_pad"], t["knees"], t["knees"]["right"], record["right_knee_pad_color"])

    if 1 <= record["tattoo"] <= t["tattoos"]["last"] and tget(t["tattoos"]["textures"], record["tattoo"]):
        layers["tattoo"] = layer_list(tget(t["tattoos"]["textures"], record["tattoo"]), t["tattoos"]["slots"], (0, 0))

    if 1 <= record["wristband"] <= t["wristbands"]["last"]:
        band = layer_list(tget(t["wristbands"]["textures"], record["wristband"]), t["wristbands"]["slots"][1], (record["wristband_color"], 0))
        layers["wristbands"] = [[{**band[i], "slot": s} for i, s in enumerate(lst)] for lst in t["wristbands"]["slots"]]

    if record["boots"] < t["boots"]["limit"]:
        b_kind = tget(t["boots"]["kinds"], record["boots"], 0)
        if b_kind:
            b_col = tget(t["boots"]["column"], body_set, 0)
            replace_models(tget(tget(t["boots"]["models"], b_kind), b_col), t["boots"]["modelSlots"])
        layers["boots"] = layer_list(tget(t["boots"]["textures"], s8(record["boots"])), t["boots"]["textureSlots"], (record["boots_color_1"], record["boots_color_2"]))

    face = s8(record["face_number"])
    tone = tget(rules["skinTone"], skin, 0)
    facial = None
    if 1 <= record["facial_hair"] <= t["facialHair"]["last"]:
        pixels = tget(t["facialHair"]["pictures"], record["facial_hair"], 0)
        offset = s8(tget(t["facialHair"]["faceRows"], face, 0) - tget(t["facialHair"]["hairRows"], record["facial_hair"], 0)) if face < rules["faceRowsBelow"] else 0
        facial = {"pixels": pixels, "palette": pixels + tone, "offset": offset}

    mask_offset = 0
    if 1 <= record["masks_etc"] <= t["masks"]["last"]:
        layers["masks"] = layer_list(tget(t["masks"]["textures"], record["masks_etc"]), t["masks"]["slots"], (0, 0))
        if face < rules["faceRowsBelow"] and tget(t["masks"]["maskRows"], record["masks_etc"], -1) >= 0:
            mask_offset = s8(tget(t["masks"]["faceRows"], face, 0) - tget(t["masks"]["maskRows"], record["masks_etc"], 0))

    front = s8(record["front_hair"])
    front_limit = tget(t["hair"]["frontLimit"], s8(record["hair_type"]), 0)
    front_hair = {"pixels": tget(t["hair"]["front"], front, 0), "palette": tget(t["hair"]["palettes"], hair_colour, 0)} if 0 <= front < front_limit else None

    order_row = t["order"]["table"][6 * t["order"]["upperClass"][upper_kind] + t["order"]["ringClass"][ring_kind]]
    steps = list(t["order"]["rows"][order_row])
    entrance_before_hair = bool(tget(rules["entranceBeforeHair"], entrance, 0))

    return {
        "slots": slots,
        "layers": layers,
        "skin": skin,
        "tone": tone,
        "hairColour": hair_colour,
        "hatsAllowed": hats_allowed and bool(layers.get("hats")),
        "entrance": entrance,
        "entranceBeforeHair": entrance_before_hair,
        "facial": facial,
        "frontHair": front_hair,
        "maskOffset": mask_offset,
        "steps": steps,
    }


class PictureStore:
    def __init__(self, manifest: dict[str, Any], pals_hex: dict[str, str]):
        self.manifest = manifest
        self.palettes: dict[int, np.ndarray] = {}
        for k, hexstr in pals_hex.items():
            raw = bytes.fromhex(hexstr)
            words = np.frombuffer(raw, dtype=">u2").astype(np.uint16)
            self.palettes[int(k)] = words

        self.pictures: dict[int, tuple[int, int, str, np.ndarray]] = {}
        self.rgba_preview: dict[int, np.ndarray] = {}
        for k, entry in manifest["pictures"].items():
            pid = int(k)
            w, h, fmt = entry["width"], entry["height"], entry["format"]
            im = Image.open(CREATOR_DIR / entry["src"])
            arr = np.asarray(im, dtype=np.uint8)
            self.pictures[pid] = (w, h, fmt, arr)
            prev_id = entry.get("preview")
            if prev_id is not None and prev_id in self.palettes:
                pw = self.palettes[prev_id]
                p256 = np.zeros(256, dtype=np.uint16)
                n = min(256, len(pw))
                p256[:n] = pw[:n]
                self.rgba_preview[pid] = RGBA5551_LUT[p256[arr]]


@dataclass
class ComposedTileInfo:
    slot: int
    width: int
    height: int
    fmt: str
    indices: np.ndarray  # (H, W) uint8
    colours: np.ndarray  # (256,) uint16
    owners: np.ndarray   # (H, W) int32 pid
    source: int
    layer_meta: dict[int, dict[str, Any]]  # pid -> {offset, isBase, roleKey, meta}
    tex_crc: str | None
    pal_crc: str | None


def shade_of(rules: dict[str, Any], code: int, layer: int) -> int:
    mask = rules["rampMasks"][layer]
    if (code & (~mask & 0xFFFF)) != 0 or code < 2:
        return -1
    return ((code & mask) >> rules["rampShifts"][layer]) >> 1


def compose_with_meta(store: PictureStore, plan: dict[str, Any], compute_crc: bool = True) -> dict[int, ComposedTileInfo]:
    m = store.manifest
    t = m["tables"]
    rules = m["rules"]
    bands = t["bands"]
    layer_colours = rules["layerColours"]
    costume_ramps = m["colours"]["costume"]
    shades = rules["costumeShades"]
    costume_colours = rules["costumeColours"]
    first = m["slots"]["extrasFirst"]

    out: dict[int, dict[str, Any]] = {}

    def load_tile(pixels_id: int, palette_id: int, meta: dict[str, Any]) -> dict[str, Any] | None:
        if pixels_id not in store.pictures or palette_id not in store.palettes:
            return None
        w, h, fmt, arr = store.pictures[pixels_id]
        pal = store.palettes[palette_id]
        colours = np.zeros(256, dtype=np.uint16)
        n = min(256, len(pal))
        colours[:n] = pal[:n]
        owners = np.full((h, w), pixels_id, dtype=np.int32)
        return {
            "width": w,
            "height": h,
            "fmt": fmt,
            "indices": arr.copy(),
            "colours": colours,
            "owners": owners,
            "source": pixels_id,
            "layer_meta": {pixels_id: {"offset": 0, "isBase": True, **meta}},
        }

    def recolour(tile: dict[str, Any], colours_pair: tuple[int, int], base: int) -> None:
        c = tile["colours"]
        for which in (0, 1):
            col = s8(colours_pair[which])
            if col <= 0:
                continue
            for i in range(base, base + shades):
                sh = shade_of(rules, int(c[(i + shades) & 255]), which + 1)
                if sh < 0:
                    continue
                c[i & 255] = costume_ramps[col][shades - 1 - sh] if col < costume_colours else 1

    def draw_layer(tile: dict[str, Any], pixels_id: int, palette_id: int, base: int, row_offset: int, meta: dict[str, Any]) -> bool:
        if not pixels_id or not palette_id or pixels_id not in store.pictures or palette_id not in store.palettes:
            return False
        pw, ph, _, arr = store.pictures[pixels_id]
        pal = store.palettes[palette_id]
        if pw != tile["width"] or tile["height"] < row_offset:
            return False
        rows = min(tile["height"] - abs(row_offset), ph)
        dst_y0 = row_offset if row_offset >= 0 else 0
        src_y0 = -row_offset if row_offset < 0 else 0
        sub = np.minimum(arr[src_y0 : src_y0 + rows], layer_colours - 1)
        n = min(256, len(pal))
        opaque = np.zeros(sub.shape, dtype=bool)
        for idx_val in range(min(layer_colours, n)):
            if pal[idx_val] != 0:
                opaque |= (sub == idx_val)
        dst_slice = tile["indices"][dst_y0 : dst_y0 + rows]
        own_slice = tile["owners"][dst_y0 : dst_y0 + rows]
        dst_slice[opaque] = sub[opaque] + base
        own_slice[opaque] = pixels_id

        cnt = min(layer_colours, n, 256 - base)
        tile["colours"][base : base + cnt] = pal[:cnt]
        tile["layer_meta"][pixels_id] = {"offset": row_offset, "isBase": False, **meta}
        return True

    for slot in range(1, first):
        if not t["loaded"][slot]:
            continue
        entry = plan["slots"][slot]
        if not entry["pixels"] or not entry["palette"]:
            continue
        tile = load_tile(entry["pixels"], entry["palette"], {"channelKind": "skin", "baseSkin": plan["skin"]})
        if tile is None:
            continue
        if plan["skin"] > 0:
            pal = store.palettes[entry["palette"]]
            sk = plan["skin"] * 16
            if sk + 16 <= len(pal):
                tile["colours"][:16] = pal[sk : sk + 16]
        out[slot] = tile

    for slot in range(first, m["slots"]["count"]):
        entry = plan["slots"][slot]
        if not entry["pixels"]:
            continue
        tile = load_tile(entry["pixels"], entry["palette"], {"channelKind": "costume", "baseColours": list(entry["colours"])})
        if tile is not None:
            recolour(tile, entry["colours"], 0)
            out[slot] = tile

    entrance_tile = next((e for e in (plan["layers"].get("entrance") or []) if e and e["slot"] == t["hats"]["slot"] and e["texture"]), None)
    hat = (plan["layers"].get("entranceHat") or [None])[0] or entrance_tile or ((plan["layers"].get("hats") or [None])[0] if plan["hatsAllowed"] else None)
    if hat and hat.get("texture"):
        tile = load_tile(hat["texture"] + 1, hat["texture"], {"channelKind": "costume", "baseColours": list(hat["colours"])})
        if tile is not None:
            recolour(tile, hat["colours"], 0)
            out[t["hats"]["slot"]] = tile

    def layered(slot: int) -> bool:
        return bool(t["layered"][slot] and slot in out)

    face = out.get(20)
    if plan["facial"] and face is not None:
        draw_layer(
            face,
            plan["facial"]["pixels"],
            plan["facial"]["palette"],
            bands["facialHair"],
            plan["facial"]["offset"],
            {"channelKind": "skin", "baseSkin": plan["skin"]},
        )

    for entry in plan["layers"].get("tattoo") or []:
        if not entry["texture"] or not layered(entry["slot"]):
            continue
        if draw_layer(
            out[entry["slot"]],
            entry["texture"],
            entry["texture"] + plan["tone"],
            bands["tattoo"],
            0,
            {"channelKind": "skin", "baseSkin": plan["skin"]},
        ):
            recolour(out[entry["slot"]], entry["colours"], bands["tattoo"])

    def apply(entries: list[dict[str, Any]] | None, base: int, offset: int = 0) -> None:
        for entry in entries or []:
            if not entry["texture"] or not layered(entry["slot"]):
                continue
            off = offset if entry["slot"] == 20 else 0
            if draw_layer(
                out[entry["slot"]],
                entry["texture"] + 1,
                entry["texture"],
                base,
                off,
                {"channelKind": "costume", "baseColours": list(entry["colours"])},
            ):
                recolour(out[entry["slot"]], entry["colours"], base)

    steps_map = [
        lambda: apply(plan["layers"].get("ring"), bands["ring"]),
        lambda: apply(plan["layers"].get("upper"), bands["upper"]),
        lambda: [apply(lst, bands["wristbands"]) for lst in (plan["layers"].get("wristbands") or [])],
        lambda: apply(plan["layers"].get("boots"), bands["boots"]),
        lambda: apply(plan["layers"].get("masks"), bands["mask"], plan["maskOffset"]),
        lambda: (apply(plan["layers"].get("elbowLeft"), bands["elbows"]), apply(plan["layers"].get("elbowRight"), bands["elbows"])),
        lambda: (apply(plan["layers"].get("kneeLeft"), bands["knees"]), apply(plan["layers"].get("kneeRight"), bands["knees"])),
        lambda: apply(plan["layers"].get("gloves"), bands["gloves"]),
    ]
    for step in plan["steps"]:
        if step < len(steps_map):
            steps_map[step]()

    if plan["entranceBeforeHair"]:
        apply(plan["layers"].get("entrance"), bands["entrance"])
    if plan["frontHair"] and face is not None and plan["frontHair"]["pixels"] > 0:
        draw_layer(
            face,
            plan["frontHair"]["pixels"],
            plan["frontHair"]["palette"],
            bands["hair"],
            0,
            {"channelKind": "hair", "baseHair": plan["hairColour"]},
        )

    hair_palette = t["hair"]["palettes"][plan["hairColour"]]
    for entry in plan["layers"].get("hair") or []:
        if not entry["texture"] or not layered(entry["slot"]):
            continue
        if draw_layer(
            out[entry["slot"]],
            entry["texture"],
            hair_palette,
            bands["hair"],
            0,
            {"channelKind": "hair", "baseHair": plan["hairColour"]},
        ):
            recolour(out[entry["slot"]], entry["colours"], bands["hair"])

    if not plan["entranceBeforeHair"]:
        apply(plan["layers"].get("entrance"), bands["entrance"])
    if plan["hatsAllowed"]:
        apply(plan["layers"].get("hats"), bands["hat"])

    result: dict[int, ComposedTileInfo] = {}
    for slot, tile in out.items():
        tex_crc = None
        pal_crc = None
        if compute_crc:
            fmt = tile["fmt"]
            w, h = tile["width"], tile["height"]
            w_bytes = (w >> 1) if fmt == "ci4" else w
            if w_bytes >= 4:
                idx_arr = tile["indices"]
                cimax = int(idx_arr.max())
                if fmt == "ci4":
                    flat = idx_arr.reshape(-1) & 15
                    packed = ((flat[0::2] << 4) | flat[1::2]).astype(np.uint8)
                    pix_bytes = packed.tobytes()
                else:
                    pix_bytes = idx_arr.tobytes()
                tex_crc = rice_crc32_rdram(to_rdram(pix_bytes), w_bytes, h)
                pal_be = tile["colours"].astype(">u2").tobytes()
                pal_crc = rice_crc32_rdram(to_rdram(pal_be), max(4, (cimax + 1) * 2), 1)

        result[slot] = ComposedTileInfo(
            slot=slot,
            width=tile["width"],
            height=tile["height"],
            fmt=tile["fmt"],
            indices=tile["indices"],
            colours=tile["colours"],
            owners=tile["owners"],
            source=tile["source"],
            layer_meta=tile["layer_meta"],
            tex_crc=tex_crc,
            pal_crc=pal_crc,
        )
    return result


@dataclass
class NewTexFile:
    path: pathlib.Path
    rel: str
    tex: str | None
    fmt: int | None
    siz: int | None
    pal: str | None
    key: str | None
    size: tuple[int, int]


def index_new_textures() -> tuple[list[NewTexFile], dict[str, list[NewTexFile]], dict[str, list[NewTexFile]], list[NewTexFile]]:
    all_files: list[NewTexFile] = []
    by_key: dict[str, list[NewTexFile]] = defaultdict(list)
    by_tex: dict[str, list[NewTexFile]] = defaultdict(list)
    non_rice: list[NewTexFile] = []

    for p in sorted(NEW_TEX_DIR.rglob("*.png")):
        rel = str(p.relative_to(NEW_TEX_DIR)).replace("\\", "/")
        if "/Blood/" in f"/{rel}":
            continue
        with Image.open(p) as im:
            sz = im.size
        # Skip nameplates (512x64 or pal 2B25C477) and screenshots/reference photos (> 512 px).
        if sz[0] > 512 or sz[1] > 512 or sz == (512, 64):
            continue
        m = RICE_RE.search(p.name)
        if m:
            tex, fmt, siz, pal = m.group(1).upper(), int(m.group(2)), int(m.group(3)), m.group(4).upper()
            if pal == "2B25C477":
                continue
            key = f"{tex}#{fmt}#{siz}#{pal}"
            item = NewTexFile(p, rel, tex, fmt, siz, pal, key, sz)
            by_key[key].append(item)
            by_tex[tex].append(item)
        else:
            item = NewTexFile(p, rel, None, None, None, None, None, sz)
            non_rice.append(item)
        all_files.append(item)
    return all_files, by_key, by_tex, non_rice


def resize_to_target(im: Image.Image, target_w: int, target_h: int) -> np.ndarray:
    rgba = im.convert("RGBA")
    if rgba.size != (target_w, target_h):
        arr = np.asarray(rgba, dtype=np.float32)
        a = arr[..., 3:4] / 255.0
        pm = np.concatenate([arr[..., :3] * a, arr[..., 3:4]], axis=-1)
        pil_pm = Image.fromarray(np.clip(pm, 0, 255).astype(np.uint8), "RGBA").resize((target_w, target_h), Image.Resampling.LANCZOS)
        out = np.asarray(pil_pm, dtype=np.float32)
        alpha = out[..., 3:4]
        safe_a = np.maximum(alpha / 255.0, 1e-4)
        rgb = np.where(alpha > 0, out[..., :3] / safe_a, 0.0)
        return np.clip(np.concatenate([rgb, alpha], axis=-1), 0, 255).astype(np.uint8)
    return np.asarray(rgba, dtype=np.uint8)


def downsample_box(arr: np.ndarray, w1: int, h1: int) -> np.ndarray:
    return np.asarray(Image.fromarray(arr, "RGBA").resize((w1, h1), Image.Resampling.BOX), dtype=np.float32)


def upscale_1x_to_4x(rgba_1x: np.ndarray, w1: int, h1: int, is_transparent_layer: bool) -> np.ndarray:
    """Cleanly upscale 1x N64 pixel-art to 4x without dark/transparent alpha fringes."""
    src = rgba_1x
    pad = np.pad(src, ((1, 1), (1, 1), (0, 0)), mode="edge")
    C = pad[1:-1, 1:-1]
    A = pad[:-2, 1:-1]
    B = pad[1:-1, 2:]
    D = pad[1:-1, :-2]
    F = pad[2:, 1:-1]

    eq = lambda X, Y: np.all(X == Y, axis=-1, keepdims=True)
    ab_ne_dc = (~eq(A, F)) & (~eq(D, B))
    p1 = np.where(ab_ne_dc & eq(D, A), D, C)
    p2 = np.where(ab_ne_dc & eq(A, B), B, C)
    p3 = np.where(ab_ne_dc & eq(D, F), D, C)
    p4 = np.where(ab_ne_dc & eq(B, F), B, C)

    epx2 = np.zeros((h1 * 2, w1 * 2, 4), dtype=np.uint8)
    epx2[0::2, 0::2] = p1
    epx2[0::2, 1::2] = p2
    epx2[1::2, 0::2] = p3
    epx2[1::2, 1::2] = p4

    def resize_pm(img_arr: np.ndarray) -> np.ndarray:
        f = img_arr.astype(np.float32)
        a = f[..., 3:4] / 255.0
        rgb_pm = f[..., :3] * a
        pil_rgb = Image.fromarray(np.clip(rgb_pm, 0, 255).astype(np.uint8), "RGB").resize(
            (w1 * SCALE, h1 * SCALE), Image.Resampling.LANCZOS
        )
        pil_a = Image.fromarray(img_arr[..., 3], "L").resize(
            (w1 * SCALE, h1 * SCALE), Image.Resampling.LANCZOS
        )
        r_rgb = np.asarray(pil_rgb, dtype=np.float32)
        r_a = np.asarray(pil_a, dtype=np.float32)[..., None]
        safe_a = np.maximum(r_a / 255.0, 1e-4)
        unpm = np.where(r_a > 12.0, r_rgb / safe_a, 0.0)
        return np.clip(np.concatenate([unpm, r_a], axis=-1), 0, 255).astype(np.uint8)

    up_epx = resize_pm(epx2).astype(np.float32)
    up_lanc = resize_pm(rgba_1x).astype(np.float32)
    blended = np.clip(0.55 * up_epx + 0.45 * up_lanc, 0, 255).astype(np.uint8)

    rgb_pil = Image.fromarray(blended[..., :3], "RGB").filter(ImageFilter.UnsharpMask(radius=1.0, percent=85, threshold=2))
    out = blended.copy()
    out[..., :3] = np.asarray(rgb_pil, dtype=np.uint8)
    if is_transparent_layer:
        a1 = (rgba_1x[..., 3] > 0).astype(np.uint8) * 255
        mask4 = np.repeat(np.repeat(a1, SCALE, axis=0), SCALE, axis=1)
        out[..., 3] = np.where((mask4 > 0) & (out[..., 3] >= 64), 255, 0).astype(np.uint8)
        near_empty = out[..., 3] == 0
        out[near_empty, :3] = 0
    else:
        out[..., 3] = 255
    return out


def quantize_to_indexed_png(rgba: np.ndarray, out_path: pathlib.Path, transparent: bool) -> None:
    """Save 4x RGBA array cleanly as an adaptive 256-color indexed PNG with exact tRNS alpha."""
    im = Image.fromarray(rgba, "RGBA")
    if transparent:
        alpha = rgba[..., 3]
        opaque_mask = alpha >= 128
        if not np.any(opaque_mask):
            pal_im = Image.new("P", im.size, 0)
            pal_im.putpalette([0] * 768)
            pal_im.info["transparency"] = 0
            pal_im.save(out_path, format="PNG", optimize=True, compress_level=9, transparency=0)
            return
        first_y, first_x = np.argwhere(opaque_mask)[0]
        fill_rgb = rgba[first_y, first_x, :3]
        clean_rgb = np.where(opaque_mask[..., None], rgba[..., :3], fill_rgb[None, None, :]).astype(np.uint8)
        q255 = Image.fromarray(clean_rgb, "RGB").quantize(colors=255, method=Image.Quantize.MAXCOVERAGE, dither=Image.Dither.FLOYDSTEINBERG)
        q_idx = np.asarray(q255, dtype=np.uint8)
        old_pal = q255.getpalette() or []
        used = np.unique(q_idx[opaque_mask])
        remap = np.zeros(256, dtype=np.uint8)
        new_pal = [0, 0, 0]  # index 0 = transparent black
        for new_i, old_i in enumerate(used, start=1):
            remap[old_i] = new_i
            r = old_pal[old_i * 3] if old_i * 3 + 2 < len(old_pal) else 0
            g = old_pal[old_i * 3 + 1] if old_i * 3 + 2 < len(old_pal) else 0
            b = old_pal[old_i * 3 + 2] if old_i * 3 + 2 < len(old_pal) else 0
            new_pal.extend([r, g, b])
        new_idx = np.where(opaque_mask, remap[q_idx], 0).astype(np.uint8)
        out_im = Image.fromarray(new_idx, "P")
        while len(new_pal) < 768:
            new_pal.extend([0, 0, 0])
        out_im.putpalette(new_pal[:768])
        out_im.save(out_path, format="PNG", optimize=True, compress_level=9, transparency=0)
    else:
        q256 = im.convert("RGB").quantize(colors=256, method=Image.Quantize.MAXCOVERAGE, dither=Image.Dither.FLOYDSTEINBERG)
        q256.save(out_path, format="PNG", optimize=True, compress_level=9)


@dataclass
class Observation:
    file: NewTexFile
    exact: bool
    is_universal: bool
    is_caw: bool
    is_non_rice: bool
    slot: int
    tile_w: int
    tile_h: int
    offset: int
    unoccluded_frac: float
    struct_err: float
    meta: dict[str, Any]
    hd_rgba: np.ndarray | None = None
    unoccluded_mask_1x: np.ndarray | None = None  # (ph, pw) bool in layer coords


def load_hd_rgba_cached(cache: dict[pathlib.Path, np.ndarray], item: NewTexFile, w4: int, h4: int) -> np.ndarray:
    if item.path not in cache:
        with Image.open(item.path) as im:
            cache[item.path] = np.asarray(im.convert("RGBA"), dtype=np.uint8)
    raw = cache[item.path]
    if raw.shape[1] != w4 or raw.shape[0] != h4:
        return resize_to_target(Image.fromarray(raw, "RGBA"), w4, h4)
    return raw


def main() -> None:
    t0 = time.time()
    manifest = json.loads((CREATOR_DIR / "manifest.json").read_text("utf-8"))
    manifest.pop("hd", None)
    for entry in manifest["pictures"].values():
        entry.pop("hd", None)

    pals_hex = json.loads((CREATOR_DIR / "palettes.json").read_text("utf-8"))["palettes"]
    roster = json.loads((DATA_ROSTER_DIR / "roster.json").read_text("utf-8"))
    costume_values = load_catalog_decoder(DATA_CREATOR_DIR)
    store = PictureStore(manifest, pals_hex)

    print(f"Loaded {len(store.pictures)} creator pictures and {len(store.palettes)} palettes in {time.time() - t0:.1f}s")
    all_new, by_key, by_tex, non_rice = index_new_textures()
    print(f"Indexed {len(all_new)} usable new_textures PNGs ({len(by_key)} Rice keys, {len(by_tex)} texCRCs, {len(non_rice)} non-Rice)")

    # Map pid -> canonical 1x RGBA + opaque mask
    canon_1x: dict[int, tuple[np.ndarray, np.ndarray, bool]] = {}
    for pid, (w, h, fmt, arr) in store.pictures.items():
        rgba = store.rgba_preview.get(pid)
        if rgba is None:
            rgba = np.zeros((h, w, 4), dtype=np.uint8)
        opaque = rgba[..., 3] > 0
        has_trans = bool(np.any(~opaque))
        canon_1x[pid] = (rgba, opaque, has_trans)

    # Build plans across Passes A, B, C
    plan_queue: list[tuple[str, dict[str, Any]]] = []

    default_file = json.loads((DATA_ROSTER_DIR / "wrestlers/default.json").read_text("utf-8"))
    base_rec = costume_values(default_file["costumes"][0])

    # Pass A & B: all roster wrestlers x all costumes x Ring & Entrance (native skin first, then skins 0..7)
    wrestler_records: dict[str, list[dict[str, int]]] = {}
    for wid in roster["wrestlers"]:
        wfile = json.loads((DATA_ROSTER_DIR / f"wrestlers/{wid}.json").read_text("utf-8"))
        recs = [costume_values(c) for c in wfile["costumes"]]
        wrestler_records[wid] = recs
        for ci, rec in enumerate(recs):
            for ent in (False, True):
                plan_queue.append((f"roster:{wid}:c{ci}:e{int(ent)}", plan_costume(manifest, rec, ent)))
        for ci, rec in enumerate(recs):
            orig_sk = rec["skin_color"]
            for sk in range(8):
                if sk == orig_sk:
                    continue
                for ent in (False, True):
                    plan_queue.append((f"roster-alt:{wid}:c{ci}:s{sk}:e{int(ent)}", plan_costume(manifest, {**rec, "skin_color": sk}, ent)))

    # Pass C: Universal/single probes (body_type x skin, faces x skin, hairs x hair_color, and all individual styles)
    t_tbl = manifest["tables"]
    rules = manifest["rules"]
    for bt in range(22):
        for sk in range(8):
            r = {**base_rec, "body_type": bt, "skin_color": sk, "ring_attire": 0, "upper_attire": 0, "boots": 0, "knee_pad": 0, "elbow_pad": 0, "wristband": 0, "gloves": 0, "tattoo": 0, "facial_hair": 0, "hair_type": 0, "front_hair": 0, "hats_caps": 0, "masks_etc": 0}
            plan_queue.append((f"probe:body:{bt}:s{sk}", plan_costume(manifest, r, False)))
    for fc in range(rules["faceLimit"]):
        for sk in range(8):
            r = {**base_rec, "face_number": fc, "skin_color": sk, "facial_hair": 0, "hair_type": 0, "front_hair": 0, "hats_caps": 0, "masks_etc": 0}
            plan_queue.append((f"probe:face:{fc}:s{sk}", plan_costume(manifest, r, False)))
    for ht in range(rules["hairLimit"]):
        for hc in range(8):
            bt = 15 if ht >= t_tbl["femaleHairFirst"] else 0
            r = {**base_rec, "body_type": bt, "hair_type": ht, "hair_color": hc, "skin_color": 0, "hats_caps": 0, "masks_etc": 0}
            plan_queue.append((f"probe:hair:{ht}:h{hc}", plan_costume(manifest, r, False)))
    for r_i in range(1, t_tbl["ring"]["limit"]):
        plan_queue.append((f"probe:ring:{r_i}", plan_costume(manifest, {**base_rec, "ring_attire": r_i, "upper_attire": 0, "boots": 0, "knee_pad": 0, "elbow_pad": 0, "wristband": 0, "gloves": 0}, False)))
    for u_i in range(1, t_tbl["upper"]["limit"]):
        plan_queue.append((f"probe:upper:{u_i}", plan_costume(manifest, {**base_rec, "ring_attire": 0, "upper_attire": u_i, "boots": 0, "knee_pad": 0, "elbow_pad": 0, "wristband": 0, "gloves": 0}, False)))
    for b_i in range(1, t_tbl["boots"]["limit"]):
        plan_queue.append((f"probe:boots:{b_i}", plan_costume(manifest, {**base_rec, "ring_attire": 0, "upper_attire": 0, "boots": b_i}, False)))
    for h_i in range(1, t_tbl["hats"]["last"] + 1):
        plan_queue.append((f"probe:hat:{h_i}", plan_costume(manifest, {**base_rec, "hats_caps": h_i}, False)))
    for e_i in range(1, t_tbl["entrance"]["limit"]):
        plan_queue.append((f"probe:ent:{e_i}", plan_costume(manifest, {**base_rec, "entrance_attire": e_i}, True)))
    for w_i in range(1, t_tbl["wristbands"]["last"] + 1):
        plan_queue.append((f"probe:wb:{w_i}", plan_costume(manifest, {**base_rec, "ring_attire": 0, "upper_attire": 0, "wristband": w_i}, False)))
    for g_i in range(1, t_tbl["gloves"]["last"] + 1):
        plan_queue.append((f"probe:gloves:{g_i}", plan_costume(manifest, {**base_rec, "ring_attire": 0, "upper_attire": 0, "gloves": g_i}, False)))
    for ep_i in range(1, t_tbl["elbows"]["last"] + 1):
        plan_queue.append((f"probe:elbow:{ep_i}", plan_costume(manifest, {**base_rec, "ring_attire": 0, "upper_attire": 0, "left_elbow_pad": ep_i, "right_elbow_pad": ep_i}, False)))
    for kp_i in range(1, t_tbl["knees"]["last"] + 1):
        plan_queue.append((f"probe:knee:{kp_i}", plan_costume(manifest, {**base_rec, "ring_attire": 0, "upper_attire": 0, "left_knee_pad": kp_i, "right_knee_pad": kp_i}, False)))
    for m_i in range(1, t_tbl["masks"]["last"] + 1):
        plan_queue.append((f"probe:mask:{m_i}", plan_costume(manifest, {**base_rec, "masks_etc": m_i, "facial_hair": 0, "hair_type": 0, "front_hair": 0}, False)))
    for tt_i in range(1, t_tbl["tattoos"]["last"] + 1):
        plan_queue.append((f"probe:tattoo:{tt_i}", plan_costume(manifest, {**base_rec, "tattoo": tt_i, "ring_attire": 0, "upper_attire": 0}, False)))

    raw_img_cache: dict[pathlib.Path, np.ndarray] = {}
    observations: dict[int, list[Observation]] = defaultdict(list)
    seen_obs_dedup: set[tuple[Any, ...]] = set()
    matched_new_keys: set[str] = set()
    matched_non_rice: set[str] = set()

    def record_tile_match(tile: ComposedTileInfo, item: NewTexFile, exact: bool) -> None:
        w4, h4 = tile.width * SCALE, tile.height * SCALE
        hd = load_hd_rgba_cached(raw_img_cache, item, w4, h4)
        hd_ds = downsample_box(hd, tile.width, tile.height)
        n64_rgba = RGBA5551_LUT[tile.colours[tile.indices]].astype(np.float32)

        for pid, linfo in tile.layer_meta.items():
            pw, ph, _, _ = store.pictures[pid]
            _, opaque_1x, _ = canon_1x[pid]
            tot_op = int(opaque_1x.sum())
            if tot_op == 0:
                continue
            off = linfo["offset"]
            dst_y0 = off if off >= 0 else 0
            src_y0 = -off if off < 0 else 0
            rows = min(tile.height - dst_y0, ph - src_y0)
            if rows <= 0:
                continue
            meta_key = (
                linfo.get("channelKind"),
                linfo.get("baseSkin"),
                linfo.get("baseHair"),
                tuple(linfo.get("baseColours") or ()),
            )
            dedup = (pid, exact, item.key or item.rel, item.rel, tile.slot, off, meta_key)
            if dedup in seen_obs_dedup:
                continue
            seen_obs_dedup.add(dedup)

            own_sub = (tile.owners[dst_y0 : dst_y0 + rows] == pid)
            op_sub = opaque_1x[src_y0 : src_y0 + rows]
            vis_sub = own_sub & op_sub
            vis_cnt = int(vis_sub.sum())
            if vis_cnt == 0:
                continue

            unocc_frac = vis_cnt / tot_op
            diff = hd_ds[dst_y0 : dst_y0 + rows, :, :3][vis_sub] - n64_rgba[dst_y0 : dst_y0 + rows, :, :3][vis_sub]
            err = float(np.mean(diff * diff)) / (255.0 * 255.0)

            mask_full = np.zeros((ph, pw), dtype=bool)
            mask_full[src_y0 : src_y0 + rows] = vis_sub

            pid_hd = np.zeros((ph * SCALE, pw * SCALE, 4), dtype=np.uint8)
            pid_hd[src_y0 * SCALE : (src_y0 + rows) * SCALE] = hd[dst_y0 * SCALE : (dst_y0 + rows) * SCALE]

            obs = Observation(
                file=item,
                exact=exact,
                is_universal=item.rel.startswith(UNIVERSAL_PREFIX),
                is_caw=item.rel.startswith(CAW_PREFIX),
                is_non_rice=item.tex is None,
                slot=tile.slot,
                tile_w=tile.width,
                tile_h=tile.height,
                offset=off,
                unoccluded_frac=unocc_frac,
                struct_err=err,
                meta=linfo,
                hd_rgba=pid_hd,
                unoccluded_mask_1x=mask_full,
            )
            observations[pid].append(obs)

    # Execute Passes A, B, C
    for _, plan in plan_queue:
        tiles = compose_with_meta(store, plan, compute_crc=True)
        for tile in tiles.values():
            if not tile.tex_crc or not tile.pal_crc:
                continue
            siz = 0 if tile.fmt == "ci4" else 1
            full_key = f"{tile.tex_crc}#2#{siz}#{tile.pal_crc}"
            if full_key in by_key:
                matched_new_keys.add(full_key)
                for item in by_key[full_key]:
                    record_tile_match(tile, item, exact=True)
            elif tile.tex_crc in by_tex:
                for item in by_tex[tile.tex_crc]:
                    record_tile_match(tile, item, exact=False)

    # Pass D: Special combinatorial recovery for Faarooq & D-Von faces (7599 & 7603)
    for wid, folder, face_pid_expected in [("faarooq", "Faarooq", 7599), ("d-von-dudley", "D-Von", 7603)]:
        if observations[face_pid_expected]:
            continue
        c0 = wrestler_records[wid][0]
        folder_dir = NEW_TEX_DIR / folder
        folder_tex: dict[str, list[NewTexFile]] = defaultdict(list)
        folder_key: dict[str, list[NewTexFile]] = defaultdict(list)
        for p in folder_dir.rglob("*.png"):
            if "/Blood/" in f"/{p.as_posix()}":
                continue
            m_re = RICE_RE.search(p.name)
            if m_re:
                tex, fmt, siz, pal = m_re.group(1).upper(), int(m_re.group(2)), int(m_re.group(3)), m_re.group(4).upper()
                item = NewTexFile(p, str(p.relative_to(NEW_TEX_DIR)).replace("\\", "/"), tex, fmt, siz, pal, f"{tex}#{fmt}#{siz}#{pal}", (0, 0))
                folder_tex[tex].append(item)
                folder_key[item.key].append(item)
        found = False
        for sk in (4, c0["skin_color"], 0, 5, 6, 7):
            if found:
                break
            for fh in [0, c0["facial_hair"], *range(1, t_tbl["facialHair"]["last"] + 1)]:
                if found:
                    break
                for fr in [0, c0["front_hair"]]:
                    for mk in [0, c0["masks_etc"]]:
                        plan = plan_costume(manifest, {**c0, "skin_color": sk, "facial_hair": fh, "front_hair": fr, "masks_etc": mk, "hats_caps": 0}, False)
                        t20 = compose_with_meta(store, plan, compute_crc=True).get(20)
                        if t20 and t20.tex_crc in folder_tex:
                            k = f"{t20.tex_crc}#2#1#{t20.pal_crc}"
                            exact = k in folder_key
                            items = folder_key[k] if exact else folder_tex[t20.tex_crc]
                            for it in items:
                                record_tile_match(t20, it, exact=exact)
                            print(f"Pass D recovered {wid} face {face_pid_expected} (fh={fh}, fr={fr}, sk={sk}, exact={exact})")
                            found = True
                            break

    # Pass E: Verified mapping for genuine non-Rice slot textures in new_textures
    non_rice_targets = [
        ("Austin/Attire 1/face.png", "steve-austin", 0, False, 20),
        ("Austin/Attire 1/left_lower_leg.png", "steve-austin", 0, False, 6),
        ("Austin/Attire 1/right_lower_leg.png", "steve-austin", 0, False, 13),
        ("Austin/Attire 1/right_upper_leg.png", "steve-austin", 0, False, 14),
        ("Kane/Attire 2/mat_face.png", "kane", 1, False, 20),
        ("Kane/Attire 2/mat_head.png", "kane", 1, False, 5),
        ("Kane/Attire 2/mat_leg_upper.png", "kane", 1, False, 7),
        ("Kane/Attire 2/mat_torso_back_lower.png", "kane", 1, False, 23),
        ("Kane/Attire 2/mat_torso_back_upper.png", "kane", 1, False, 24),
        ("Kane/Attire 2/mat_torso_front_lower.png", "kane", 1, False, 2),
        ("Chris Jericho/Attire 1/Jericho face 1.png", "chris-jericho", 0, False, 20),
        ("Eddie Guerrero/Attire 1/1st eddie face.png", "eddie-guerrero", 0, False, 20),
        ("Kurt Angle/Attire 1/kurt 1.png", "kurt-angle", 0, False, 20),
        ("Ladies/Trish/Attire 1/trish face.png", "trish-stratus", 0, False, 20),
        ("The Rock/Attire 3/2nd face.png", "the-rock", 2, False, 20),
        ("The Rock/face 2.png", "the-rock", 0, False, 20),
    ]
    for rel_path, wid, ci, ent, slot_num in non_rice_targets:
        matches = [x for x in non_rice if x.rel == rel_path]
        if not matches:
            continue
        item = matches[0]
        rec = wrestler_records[wid][ci]
        plan = plan_costume(manifest, rec, ent)
        tile = compose_with_meta(store, plan, compute_crc=False).get(slot_num)
        if not tile or item.size != (tile.width * SCALE, tile.height * SCALE):
            continue
        hd = load_hd_rgba_cached(raw_img_cache, item, tile.width * SCALE, tile.height * SCALE)
        ds_luma = downsample_box(hd, tile.width, tile.height)[..., :3].mean(axis=-1)
        n64_luma = RGBA5551_LUT[tile.colours[tile.indices]][..., :3].mean(axis=-1)
        corr = float(np.corrcoef(ds_luma.ravel(), n64_luma.ravel())[0, 1])
        if corr >= 0.65:
            record_tile_match(tile, item, exact=True)
            matched_non_rice.add(rel_path)

    print(
        f"Harvested observations for {len(observations)}/{len(store.pictures)} pictures in {time.time() - t0:.1f}s "
        f"(Rice keys matched: {len(matched_new_keys)}, non-Rice verified: {len(matched_non_rice)})"
    )

    # Decompose and save all 2,535 textures
    hd_dir_live = CREATOR_DIR / "textures-hd"
    mirror_poc = POC_ASSETS_DIR.exists()
    hd_dir_poc = POC_ASSETS_DIR / "textures-hd"
    if hd_dir_live.exists():
        shutil.rmtree(hd_dir_live)
    hd_dir_live.mkdir(parents=True, exist_ok=True)
    if mirror_poc:
        if hd_dir_poc.exists():
            shutil.rmtree(hd_dir_poc)
        hd_dir_poc.mkdir(parents=True, exist_ok=True)

    counts = {"extracted": 0, "synthesized": 0, "upscaled": 0}
    total_hd_bytes = 0
    extracted_obs_meta: dict[int, dict[str, Any]] = {}

    def rank_fn(obs: Observation) -> tuple[Any, ...]:
        cov_bucket = int(round(obs.unoccluded_frac * 20))
        if obs.exact and obs.is_universal and obs.unoccluded_frac >= 0.70:
            tier = 0
        elif obs.exact and not obs.is_caw and obs.unoccluded_frac >= 0.85:
            tier = 1
        elif obs.exact and not obs.is_caw:
            tier = 2
        elif obs.exact:
            tier = 3
        else:
            tier = 4
        return (0 if obs.exact else 1, tier, -cov_bucket, round(obs.struct_err, 4), obs.file.rel)

    def render_pid_n64_1x(pid: int, meta: dict[str, Any]) -> np.ndarray:
        w, h, fmt, arr = store.pictures[pid]
        entry = manifest["pictures"][str(pid)]
        pal_id = entry.get("preview")
        if pal_id is None or pal_id not in store.palettes:
            return canon_1x[pid][0]
        pal = store.palettes[pal_id]
        colours = np.zeros(256, dtype=np.uint16)
        colours[: min(256, len(pal))] = pal[: min(256, len(pal))]
        kind = meta.get("channelKind")
        if kind == "skin":
            sk = meta.get("baseSkin", 0)
            if sk > 0 and sk * 16 + 16 <= len(pal) and fmt == "ci8":
                colours[:16] = pal[sk * 16 : sk * 16 + 16]
            elif "facialHair" in entry.get("roles", []) or "tattoo" in entry.get("roles", []):
                tn = tget(rules["skinTone"], sk, 0)
                p2 = store.palettes.get(pid + tn)
                if p2 is None:
                    p2 = store.palettes.get(entry.get("preview", 0) + tn)
                if p2 is not None:
                    colours[: min(16, len(p2))] = p2[: min(16, len(p2))]
        elif kind == "hair":
            hc = meta.get("baseHair", 0)
            hp_id = t_tbl["hair"]["palettes"][hc]
            hp = store.palettes[hp_id]
            colours[: min(16, len(hp))] = hp[: min(16, len(hp))]
        elif kind == "costume":
            cols = meta.get("baseColours", [0, 0])
            shades = rules["costumeShades"]
            ramps = manifest["colours"]["costume"]
            for which in (0, 1):
                col = s8(cols[which])
                if col <= 0:
                    continue
                for i in range(shades):
                    sh = shade_of(rules, int(colours[(i + shades) & 255]), which + 1)
                    if sh >= 0:
                        colours[i] = ramps[col][shades - 1 - sh] if col < rules["costumeColours"] else 1
        return RGBA5551_LUT[colours[arr]]

    skin_patch_for_neck: tuple[np.ndarray, np.ndarray] | None = None
    all_pids = sorted(int(k) for k in manifest["pictures"].keys())

    for pid in all_pids:
        entry = manifest["pictures"][str(pid)]
        w, h = entry["width"], entry["height"]
        w4, h4 = w * SCALE, h * SCALE
        rgba1_default, opaque1, has_trans = canon_1x[pid]
        obs_list = observations.get(pid, [])
        roles = entry.get("roles", [])
        is_neck = "neck" in roles

        if obs_list and not is_neck:
            exact_obs = [o for o in obs_list if o.exact]
            if exact_obs:
                obs_list = exact_obs
            obs_list.sort(key=rank_fn)
            primary = obs_list[0]
            out_hd = np.zeros((h4, w4, 4), dtype=np.uint8)
            covered_1x = np.zeros((h, w), dtype=bool)

            mask0_4 = np.repeat(np.repeat(primary.unoccluded_mask_1x, SCALE, axis=0), SCALE, axis=1)
            need_1x = opaque1
            out_hd[mask0_4] = primary.hd_rgba[mask0_4]
            covered_1x |= primary.unoccluded_mask_1x

            for alt in obs_list[1:]:
                missing_1x = need_1x & (~covered_1x)
                if not np.any(missing_1x):
                    break
                take_1x = missing_1x & alt.unoccluded_mask_1x
                if not np.any(take_1x):
                    continue
                alt_rgba = alt.hd_rgba.astype(np.float32)
                overlap_1x = covered_1x & alt.unoccluded_mask_1x & opaque1
                if int(overlap_1x.sum()) >= 16:
                    ov4 = np.repeat(np.repeat(overlap_1x, SCALE, axis=0), SCALE, axis=1)
                    ref_rgb = out_hd[ov4][..., :3].astype(np.float32)
                    alt_rgb = alt_rgba[ov4][..., :3]
                    ref_mean = ref_rgb.mean(axis=0)
                    alt_mean = alt_rgb.mean(axis=0)
                    ref_std = np.maximum(ref_rgb.std(axis=0), 4.0)
                    alt_std = np.maximum(alt_rgb.std(axis=0), 4.0)
                    gain = np.clip(ref_std / alt_std, 0.5, 2.0)
                    alt_rgba[..., :3] = np.clip((alt_rgba[..., :3] - alt_mean) * gain + ref_mean, 0, 255)
                take4 = np.repeat(np.repeat(take_1x, SCALE, axis=0), SCALE, axis=1)
                out_hd[take4] = np.clip(alt_rgba, 0, 255).astype(np.uint8)[take4]
                covered_1x |= take_1x

            still_missing_1x = need_1x & (~covered_1x)
            if np.any(still_missing_1x):
                n64_obs0 = render_pid_n64_1x(pid, primary.meta)
                up_fallback = upscale_1x_to_4x(n64_obs0, w, h, has_trans).astype(np.float32)
                vis_ok = covered_1x & opaque1
                if int(vis_ok.sum()) >= 20:
                    vis4 = np.repeat(np.repeat(vis_ok, SCALE, axis=0), SCALE, axis=1)
                    hd_rgb = out_hd[vis4][..., :3].astype(np.float32)
                    fb_rgb = up_fallback[vis4][..., :3]
                    scale_rgb = np.clip(np.maximum(hd_rgb.std(axis=0), 4.0) / np.maximum(fb_rgb.std(axis=0), 4.0), 0.5, 2.0)
                    shift_rgb = hd_rgb.mean(axis=0) - fb_rgb.mean(axis=0) * scale_rgb
                    up_fallback[..., :3] = np.clip(up_fallback[..., :3] * scale_rgb + shift_rgb, 0, 255)
                miss4 = np.repeat(np.repeat(still_missing_1x, SCALE, axis=0), SCALE, axis=1)
                if not has_trans:
                    miss_pil = Image.fromarray((miss4.astype(np.uint8) * 255), "L")
                    dilated = miss_pil.filter(ImageFilter.MaxFilter(5))
                    feathered = dilated.filter(ImageFilter.GaussianBlur(radius=2.5))
                    w_blur = np.asarray(feathered, dtype=np.float32) / 255.0
                    w_blend = np.maximum(w_blur, miss4.astype(np.float32))[..., None]
                    blended = out_hd[..., :3].astype(np.float32) * (1.0 - w_blend) + up_fallback[..., :3] * w_blend
                    out_hd[..., :3] = np.clip(blended, 0, 255).astype(np.uint8)
                    out_hd[..., 3] = 255
                else:
                    out_hd[miss4] = np.clip(up_fallback, 0, 255).astype(np.uint8)[miss4]

            if has_trans:
                mask4 = np.repeat(np.repeat(opaque1, SCALE, axis=0), SCALE, axis=1)
                out_hd[~mask4] = 0
                if not primary.meta.get("isBase", False) and "facialHair" not in roles and "tattoo" not in roles:
                    n64_fg = render_pid_n64_1x(pid, primary.meta).astype(np.float32)
                    fg_rgb4 = np.repeat(np.repeat(n64_fg[..., :3], SCALE, axis=0), SCALE, axis=1)
                    empty1 = ~opaque1
                    empty_near1 = np.asarray(
                        Image.fromarray((empty1.astype(np.uint8) * 255), "L").filter(ImageFilter.MaxFilter(5)),
                        dtype=np.uint8,
                    ) > 0
                    near_empty4 = np.repeat(np.repeat(empty_near1, SCALE, axis=0), SCALE, axis=1)
                    hd_f = out_hd[..., :3].astype(np.float32)
                    fg_dist = np.linalg.norm(hd_f - fg_rgb4, axis=-1)
                    r_c, g_c, b_c = hd_f[..., 0], hd_f[..., 1], hd_f[..., 2]
                    looks_flesh = (r_c > g_c + 14) & (g_c > b_c + 8) & (r_c > 140)
                    fg_is_flesh = (fg_rgb4[..., 0] > fg_rgb4[..., 1] + 10) & (fg_rgb4[..., 1] > fg_rgb4[..., 2] + 5) & (fg_rgb4[..., 0] > 110)
                    bleed = mask4 & near_empty4 & (fg_dist > 110.0) & looks_flesh & (~fg_is_flesh)
                    out_hd[bleed, 3] = 0
                out_hd[mask4, 3] = np.where(out_hd[mask4, 3] >= 64, 255, 0).astype(np.uint8)
                out_hd[out_hd[..., 3] == 0, :3] = 0
            else:
                out_hd[..., 3] = 255

            if skin_patch_for_neck is None and primary.is_universal and "body" in roles and primary.meta.get("baseSkin") == 0 and primary.unoccluded_frac >= 0.95:
                skin_patch_for_neck = (out_hd.copy(), render_pid_n64_1x(pid, primary.meta))

            hd_meta: dict[str, Any] = {
                "src": f"textures-hd/{pid}.png",
                "width": w4,
                "height": h4,
                "source": "extracted",
            }
            ck = primary.meta.get("channelKind")
            if ck == "skin":
                hd_meta["baseSkin"] = int(primary.meta.get("baseSkin", 0))
            elif ck == "hair":
                hd_meta["baseHair"] = int(primary.meta.get("baseHair", 0))
            elif ck == "costume":
                hd_meta["baseColours"] = [s8(x) for x in primary.meta.get("baseColours", [0, 0])]
            extracted_obs_meta[pid] = hd_meta
            counts["extracted"] += 1
        elif is_neck:
            n64_neck = render_pid_n64_1x(pid, {"channelKind": "skin", "baseSkin": 0})
            if skin_patch_for_neck is not None:
                src_skin_hd, _ = skin_patch_for_neck
                sh, sw = src_skin_hd.shape[:2]
                y0 = max(0, sh // 2 - h4 // 2)
                x0 = max(0, sw // 2 - w4 // 2)
                patch = src_skin_hd[y0 : y0 + h4, x0 : x0 + w4].astype(np.float32)
                p_rgb = patch[..., :3]
                grain = (p_rgb - p_rgb.mean(axis=(0, 1))) * 0.45
                base_up = upscale_1x_to_4x(n64_neck, w, h, False)[..., :3].astype(np.float32)
                out_hd = np.zeros((h4, w4, 4), dtype=np.uint8)
                out_hd[..., :3] = np.clip(base_up + grain, 0, 255).astype(np.uint8)
                out_hd[..., 3] = 255
            else:
                out_hd = upscale_1x_to_4x(n64_neck, w, h, False)
            hd_meta = {
                "src": f"textures-hd/{pid}.png",
                "width": w4,
                "height": h4,
                "source": "synthesized",
                "baseSkin": 0,
            }
            counts["synthesized"] += 1
        else:
            out_hd = upscale_1x_to_4x(rgba1_default, w, h, has_trans)
            hd_meta = {
                "src": f"textures-hd/{pid}.png",
                "width": w4,
                "height": h4,
                "source": "upscaled",
            }
            if any(r in roles for r in ("body", "face", "head", "neck", "facialHair", "tattoo")):
                hd_meta["baseSkin"] = 0
            elif any(r in roles for r in ("hair", "frontHair")):
                hd_meta["baseHair"] = 0
            else:
                hd_meta["baseColours"] = [0, 0]
            counts["upscaled"] += 1

        out_live = hd_dir_live / f"{pid}.png"
        quantize_to_indexed_png(out_hd, out_live, has_trans)
        if mirror_poc:
            shutil.copyfile(out_live, hd_dir_poc / f"{pid}.png")
        total_hd_bytes += out_live.stat().st_size
        entry["hd"] = hd_meta

    manifest["hd"] = {
        "scale": SCALE,
        "dir": "textures-hd",
        "count": len(all_pids),
        "extracted": counts["extracted"],
        "synthesized": counts["synthesized"],
        "upscaled": counts["upscaled"],
    }

    manifest_text = json.dumps(manifest, separators=(",", ":"))
    (CREATOR_DIR / "manifest.json").write_text(manifest_text, "utf-8")
    if mirror_poc:
        (POC_ASSETS_DIR / "manifest.json").write_text(manifest_text, "utf-8")

    print(
        f"Done in {time.time() - t0:.1f}s! Generated {len(all_pids)} HD PNGs: "
        f"extracted={counts['extracted']}, synthesized={counts['synthesized']}, upscaled={counts['upscaled']}; "
        f"total size={total_hd_bytes / 1024 / 1024:.2f} MB"
    )


if __name__ == "__main__":
    main()
