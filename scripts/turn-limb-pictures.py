"""Turn the pictures on forearms and lower legs of the classic Character Creator to the front.

Every picture for an arm or a leg is 32 texels wide, goes round the limb once and has its front in
the middle, at column 16: laces, shin pads and knee caps are drawn there. The outside is at column
24, so that is where tattoos, names and stripes are.

The extraction got the start of the picture wrong for some meshes: the lower legs, except those under
a long robe (entrance-k2 and entrance-k3), and the bare forearms. They read it 16 columns too far
along, which is half a turn: laces ran up the calf, and tattoos sat on the inside of the leg. Their
texture coordinates start at column 13 to 15 instead of 0, which tells them apart. This script moves
them back by 16 columns and leaves everything else in the files as it is.

Usage (from the repository root), after extracting the meshes again. Then rebuild the HD parts:
  python3 scripts/turn-limb-pictures.py
  blender --background --factory-startup --python scripts/blender/build_hd_creator_parts.py
Running it again changes nothing.
"""
import glob
import json
import os
import struct

import numpy as np

MESHES = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public/assets/characters/creator/meshes")
LIMBS = {6: "left lower leg", 13: "right lower leg", 11: "left forearm", 16: "right forearm"}
HALF_TURN = 16
LATE = 12  # a picture that starts after this column is half a turn off


def turn(path):
    """Corrects one file and returns the names of the parts it moved."""
    with open(path, "rb") as fh:
        data = bytearray(fh.read())
    size = struct.unpack("<I", data[12:16])[0]
    doc, start = json.loads(data[20:20 + size]), 28 + size
    moved = []
    for node in doc["nodes"]:
        if node.get("extras", {}).get("slot") not in LIMBS:
            continue
        for primitive in doc["meshes"][node["mesh"]]["primitives"]:
            accessor = doc["accessors"][primitive["attributes"]["TEXCOORD_0"]]
            view = doc["bufferViews"][accessor["bufferView"]]
            assert accessor["componentType"] == 5126 and "byteStride" not in view and "min" not in accessor, path
            uv = np.frombuffer(data, "<f4", accessor["count"] * 2,
                               start + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)).reshape(-1, 2)
            if uv[:, 0].min() > LATE:
                uv[:, 0] -= HALF_TURN
                moved.append(node["name"])
            del uv
    if moved:
        with open(path, "wb") as fh:
            fh.write(data)
    return moved


def main():
    files = sorted(glob.glob(os.path.join(MESHES, "**/*.glb"), recursive=True))
    changed = {path: moved for path in files if (moved := turn(path))}
    print(f"{sum(map(len, changed.values()))} pictures turned in {len(changed)} of {len(files)} files")


if __name__ == "__main__":
    main()
