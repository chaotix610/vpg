"""Give every hat of the classic Character Creator heads of both sexes.

A hat of the original game replaces the wrestler's head and face by ones that are cut open under
it. The original made those for one sex only: hat 7 (model kind 5) for women, all other hats for
men. In the extracted tables the other sex took them over, so a woman wore a man's head under
eight hats, and a man in hat 7 wore a woman's head or, with head shapes 3 to 5, none at all.

This script makes the missing parts out of the original ones and enters them in manifest.json:

  hats.shapes   women's head shapes 7, 8 and 9 have groups of their own, 5 to 7, after the men's 0 to 4
  hats.models   "<kind>/<group>/<hair>" -> hat, head and face, for every kind and all eight groups

How a missing part is made
  heads   the wrestler's own sex has cut heads under its own hats: they serve under the others too.
  faces   the bare face, cut where the hat begins; bills and brims, which the original models on
          the face, are taken over from the other sex's.
  hats    the original hat, moved so that its rim lies on the rim of the new head (REFIT). A bandana
          or a cap worn backwards lies on the head itself, so it keeps its distance from the skin.
  heads under a cap or a bandana
          the cut edge of the hair turns in, so that it does not come through.
  paint   needs nothing: brow, nose and chin have the same texture rows on every face. Women's heads
          take the shoulders from the rows of a man's crown, which planCostume() keeps free of paint.
Hats 4 and 6 (kind 3) are only painted on the bare head. Hat 5 (kind 4) is a bare head with a
higher crown.

It also puts right one fault of the extraction: the men's cut heads and the women's with long hair
read their picture 16 rows too high, which pulled the hair line down the neck.

Usage (from the repository root), then rebuild the HD versions of the changed files:
  python3 scripts/build-hat-fits.py
  blender --background --factory-startup --python scripts/blender/build_hd_creator_parts.py -- --only hats/
Running it again changes nothing.
"""
import json
import os
import struct

import numpy as np

CREATOR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public/assets/characters/creator")
MANIFEST = os.path.join(CREATOR, "manifest.json")
HAT, HEAD, FACE = 21, 5, 20
NODES = {HAT: "hat", HEAD: "head", FACE: "face"}
FIRST_MODEL = 20000  # the original's numbers end below 11000
SUFFIX = "-refit"
MEN, WOMEN = range(5), {7: 5, 8: 6, 9: 7}  # groups of head shapes
HAIRS = range(4)
# Hair styles that stand for a women's hair group (all from 25 on have the same head).
WOMEN_HAIR = ("22", "23", "24", "25")
MEN_HEAD_SHAPE = ("0", "1", "2", "4", "5")
WOMENS_KIND = 5
ROWS_OFF = 16
# The men's heads on which hats sit two units higher. A level brim would hang below its own edge there,
# as seen from inside the head, and the HD face could not follow it.
HIGH_RIM = 3

# Middle of the skull at the height of the brow, for each sex.
CENTRE = {"men": np.array([0.0, 78.0, 1.5]), "women": np.array([0.0, 75.0, -2.0])}
# Texture rows, the same on every face: the brow, and the edge of a brim that sits higher.
BROW_ROW, BRIM_ROW = 25.27, 19.27
CLEAR = 0.4  # how far a hat stays off the hair, where it would cut through it


# ------------------------------------------------------------------------------------------ files


class Part:
    """One mesh in the original's units: points, texels, normals and triangles."""

    def __init__(self, slot, model, pos, uv, normal, tris, influence):
        self.slot, self.model, self.influence = slot, model, influence
        self.pos, self.uv, self.normal = (np.asarray(a, dtype=float) for a in (pos, uv, normal))
        self.tris = np.asarray(tris, dtype=int).reshape(-1, 3)

    def like(self, **changes):
        return Part(**{**dict(slot=self.slot, model=self.model, pos=self.pos, uv=self.uv, normal=self.normal,
                              tris=self.tris, influence=self.influence), **changes})


def chunks(path):
    with open(path, "rb") as fh:
        data = fh.read()
    size = struct.unpack("<I", data[12:16])[0]
    return json.loads(data[20:20 + size]), bytearray(data[28 + size:])


def write_chunks(path, doc, binary):
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    binary = bytes(binary) + b"\0" * (-len(binary) % 4)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(binary)))
        fh.write(struct.pack("<I4s", len(text), b"JSON") + text)
        fh.write(struct.pack("<I4s", len(binary), b"BIN\0") + binary)


def view(doc, binary, accessor):
    """An accessor's values, which can be written to."""
    a = doc["accessors"][accessor]
    v = doc["bufferViews"][a["bufferView"]]
    width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
    kind = {5123: "<u2", 5126: "<f4"}[a["componentType"]]
    return np.frombuffer(binary, kind, a["count"] * width, v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, width)


def read_part(models, model):
    entry = models[str(model)]
    doc, binary = chunks(os.path.join(CREATOR, entry["src"]))
    node = next(n for n in doc["nodes"] if n["name"] == entry["node"])
    prim = doc["meshes"][node["mesh"]]["primitives"][0]
    pos, normal, uv = (view(doc, binary, prim["attributes"][k]) for k in ("POSITION", "NORMAL", "TEXCOORD_0"))
    return Part(node["extras"]["slot"], model, pos, uv, normal, view(doc, binary, prim["indices"]), entry["influence"])


def write_parts(name, parts):
    doc = {"asset": {"version": "2.0", "generator": "scripts/build-hat-fits.py"}, "scene": 0,
           "scenes": [{"nodes": list(range(len(parts)))}], "nodes": [], "meshes": [], "accessors": [], "bufferViews": []}
    binary = bytearray()

    def add(values, component, kind, target, **more):
        raw = values.tobytes()
        doc["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(raw), "target": target})
        doc["accessors"].append({"bufferView": len(doc["bufferViews"]) - 1, "componentType": component,
                                 "count": len(values), "type": kind, **more})
        binary.extend(raw + b"\0" * (-len(raw) % 4))
        return len(doc["accessors"]) - 1

    for part in parts:
        pos, node = part.pos.astype("<f4"), NODES[part.slot]
        attributes = {
            "POSITION": add(pos, 5126, "VEC3", 34962, min=pos.min(0).tolist(), max=pos.max(0).tolist()),
            "NORMAL": add(part.normal.astype("<f4"), 5126, "VEC3", 34962),
            "TEXCOORD_0": add(part.uv.astype("<f4"), 5126, "VEC2", 34962),
        }
        indices = add(part.tris.reshape(-1).astype("<u2"), 5123, "SCALAR", 34963)
        doc["nodes"].append({"name": node, "mesh": len(doc["meshes"]), "extras": {
            "slot": part.slot, "partId": part.model, "vertices": len(pos), "influence": part.influence, "uv": "texels"}})
        doc["meshes"].append({"name": node, "primitives": [{"attributes": attributes, "indices": indices, "mode": 4}]})
    doc["buffers"] = [{"byteLength": len(binary)}]
    write_chunks(os.path.join(CREATOR, "meshes/hats", name), doc, binary)


# --------------------------------------------------------------------------------------- geometry


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def followed(points, source, shifts, reach=6):
    """How far each point goes along when every `source` point moves by its shift: the less, the further away."""
    def near(p):
        return np.exp(-(np.linalg.norm(p[:, None] - source[None], axis=2) / reach) ** 2)
    return near(points) @ np.linalg.lstsq(near(source), shifts, rcond=1e-6)[0]


def refit(points, source, target):
    """Moves points smoothly, so that every `source` point lands exactly on its `target`.

    The rest follows the stretch and shift along each axis that fits them best.
    """
    ends = [np.polyfit(source[:, k], target[:, k], 1) if np.ptp(source[:, k]) > 1 else (1.0, np.mean(target[:, k] - source[:, k]))
            for k in range(3)]
    slope, shift = np.array(ends).T
    return points * slope + shift + followed(points, source, target - (source * slope + shift))


def moved(part, move, **changes):
    """A part whose points `move`; its normals turn with the surface."""
    out = move(part.pos)
    step = 0.05
    turn = np.stack([(move(part.pos + step * axis) - move(part.pos - step * axis)) / (2 * step) for axis in np.eye(3)], 2)
    normal = unit(np.einsum("nij,nj->ni", np.linalg.inv(turn).transpose(0, 2, 1), part.normal))
    return part.like(pos=out, normal=normal, **changes)


def outside(parts, centre, directions):
    """How far out the parts reach from the centre in each direction, where on which part, or nan."""
    far = np.full(len(directions), np.nan)
    spot = [None] * len(directions)
    for part in parts:
        a, b, c = (part.pos[part.tris[:, k]] for k in range(3))
        e1, e2, s = b - a, c - a, centre - a
        for i, d in enumerate(directions):
            h = np.cross(d, e2)
            det = np.einsum("ij,ij->i", e1, h)
            q = np.cross(s, e1)
            flat = np.abs(det) < 1e-9
            det = np.where(flat, 1, det)
            u, v, t = np.einsum("ij,ij->i", s, h) / det, q @ d / det, np.einsum("ij,ij->i", e2, q) / det
            hit = ~flat & (u >= -1e-6) & (v >= -1e-6) & (u + v <= 1 + 1e-6) & (t > 0)
            if hit.any():
                k = np.nonzero(hit)[0][t[hit].argmax()]
                if not far[i] >= t[k]:
                    far[i], spot[i] = t[k], (part, part.tris[k], (1 - u[k] - v[k], u[k], v[k]))
    return far, spot


def on_other_head(points, own, other, own_centre, other_centre):
    """The place as far off the `other` head as each point is off its `own`, in the same direction."""
    away = points - own_centre
    direction = unit(away)
    was, now = outside(own, own_centre, direction)[0], outside(other, other_centre, direction)[0]
    grow = np.where(np.isnan(was) | np.isnan(now), np.nanmedian(now - was), now - was)
    return other_centre + direction * (np.linalg.norm(away, axis=1) + grow)[:, None]


def cleared(hat, head, fixed):
    """Moves a hat out where hair would show through it. The `fixed` points stay on the face."""
    corners = np.array([(i, j, 5 - i - j) for i in range(6) for j in range(6 - i)]) / 5
    pos = hat.pos.copy()
    _, same = np.unique(pos.round(3), axis=0, return_inverse=True)
    same = same.reshape(-1)
    # A spot moves with the free corners of its triangle, each by its share.
    shares = corners * ~fixed[hat.tris][:, None]
    grip = (shares ** 2).sum(2)
    for _ in range(12):
        push = np.zeros(same.max() + 1)
        spots = np.einsum("sk,tkc->tsc", corners, pos[hat.tris])
        away = spots - CENTRE["women"]
        far = np.linalg.norm(away, axis=2)
        hair = outside([head], CENTRE["women"], unit(away).reshape(-1, 3))[0].reshape(far.shape)
        # What is well inside is hair that hangs over the hat.
        short = np.where((hair - far < 3) & (grip > 0.1), hair + CLEAR - far, 0)
        need = (np.maximum(short, 0) / np.maximum(grip, 0.1))[..., None] * shares
        np.maximum.at(push, same[hat.tris], need.max(1))
        push = np.where(fixed, 0, push[same])
        if push.max() < 0.02:
            break
        pos += unit(pos - CENTRE["women"]) * push[:, None]
    return hat.like(pos=pos)


def at_texel(face, texels):
    """The points of a face that show the given texels, or the nearest one it has."""
    a, b, c = (face.uv[face.tris[:, k]] for k in range(3))
    out = []
    for texel in np.asarray(texels, dtype=float):
        best = None
        for k in range(len(face.tris)):
            shares = nearest_shares(texel, a[k], b[k], c[k])
            off = np.linalg.norm(shares @ np.stack([a[k], b[k], c[k]]) - texel)
            if best is None or off < best[0] - 1e-9:
                best = off, shares @ face.pos[face.tris[k]]
        out.append(best[1])
    return np.array(out)


def nearest_shares(p, a, b, c):
    """Barycentric shares of the point of a flat triangle that is nearest to `p`."""
    m = np.stack([b - a, c - a], 1)
    if abs(np.linalg.det(m)) > 1e-9:
        v, w = np.linalg.solve(m, p - a)
        if v >= 0 and w >= 0 and v + w <= 1:
            return np.array([1 - v - w, v, w])
    best = None
    for i, j, s, e in ((0, 1, a, b), (1, 2, b, c), (2, 0, c, a)):
        run = e - s
        t = float(np.clip((p - s) @ run / max(run @ run, 1e-9), 0, 1))
        off = np.linalg.norm(s + t * run - p)
        if best is None or off < best[0]:
            shares = np.zeros(3)
            shares[i], shares[j] = 1 - t, t
            best = off, shares
    return best[1]


def clipped(part, value, model):
    """What is left of a part where `value(uv)` is not negative. The points it keeps stay in order."""
    score = value(part.uv)
    score[np.abs(score) < 1e-6] = 0
    pos, uv, normal = list(part.pos), list(part.uv), list(part.normal)
    made, tris = {}, []

    def between(i, j):
        key = (min(i, j), max(i, j))
        if key not in made:
            t = score[key[0]] / (score[key[0]] - score[key[1]])
            made[key] = len(pos)
            for values in (pos, uv, normal):
                values.append(values[key[0]] * (1 - t) + values[key[1]] * t)
        return made[key]

    for tri in part.tris:
        ring = []
        for i, j in zip(tri, np.roll(tri, -1)):
            if score[i] >= 0:
                ring.append(i)
            if score[i] * score[j] < 0:
                ring.append(between(i, j))
        tris += [(ring[0], ring[k], ring[k + 1]) for k in range(1, len(ring) - 1)]
    return tidy(part.like(model=model, pos=pos, uv=uv, normal=unit(np.array(normal)), tris=tris))


def tidy(part):
    """Leaves out points that no triangle uses. The first ones are bound to the neck and keep their place."""
    used = np.unique(part.tris)
    bound = part.influence >> 4
    if not np.isin(np.arange(bound), used).all():
        raise SystemExit(f"model {part.model} lost points of the neck")
    renumber = np.full(len(part.pos), -1)
    renumber[used] = np.arange(len(used))
    return part.like(pos=part.pos[used], uv=part.uv[used], normal=part.normal[used], tris=renumber[part.tris])


def joined(face, extra, model):
    return face.like(model=model, pos=np.concatenate([face.pos, extra.pos]), uv=np.concatenate([face.uv, extra.uv]),
                     normal=np.concatenate([face.normal, extra.normal]), tris=np.concatenate([face.tris, extra.tris + len(face.pos)]))


def only(part, keep):
    """The triangles for which `keep(texels)` holds, as a part that is bound to the head alone."""
    chosen = [tri for tri in part.tris if keep(part.uv[tri])]
    return tidy(part.like(tris=chosen, influence=0))


def rim(head, face):
    """The points of the open edge under a hat, around the head from the back to the front."""
    top = head.pos[:, 1].max()
    points = np.concatenate([part.pos[np.abs(part.pos[:, 1] - top) < 0.01] for part in (head, face)])
    right = np.unique(points[points[:, 0] >= 0].round(3), axis=0)
    right = right[right[:, 2].argsort()]
    if len(right) != 6:
        raise SystemExit(f"model {head.model}: the rim has {len(right)} points on one side instead of 6")
    return np.concatenate([right, right[1:] * [-1, 1, 1]])


# ------------------------------------------------------------------------------------------- hats


class Fitter:
    def __init__(self, manifest):
        self.models, self.tables = manifest["models"], manifest["tables"]
        self.hats, self.heads = self.tables["hats"], self.tables["head"]["lists"]
        self.known = {}

    def part(self, model):
        if model not in self.known:
            self.known[model] = read_part(self.models, model)
        return self.known[model]

    def original(self, kind, group, hair=0):
        return self.hats["models"][f"{kind}/{group}/{hair}"]

    def women_bare(self, shape, hair):
        """Head and face without a hat."""
        return [self.part(m) for m in self.heads["female"][str(shape)][WOMEN_HAIR[hair]]]

    def men_bare(self, group):
        return [self.part(m) for m in self.heads["male"][MEN_HEAD_SHAPE[group]]["0"]]

    def women_own(self, group, hair=0):
        """Hat, head and face of a woman in the women's hat. It may have been moved to its new place already."""
        entry = self.original(WOMENS_KIND, group + 5, hair) if f"{WOMENS_KIND}/{group + 5}/{hair}" in self.hats["models"] else \
            self.original(WOMENS_KIND, group, hair)
        return [self.part(m) for m in entry]

    # ---- women in men's hats

    def woman(self, kind, shape, hair):
        group = shape - 7
        bare_head, bare_face = self.women_bare(shape, hair)
        if kind == 3:
            return [None, bare_head, bare_face]
        if kind == 4:
            return [None, *self.raised(bare_head, bare_face)]
        hat, _, men_face = (self.part(m) for m in self.original(kind, 0))
        _, cut_head, own_face = self.women_own(group, hair)
        plain = only(own_face, lambda uv: uv[:, 1].max() > BRIM_ROW + 0.1)
        men = self.men_bare(0)
        if kind in (0, 1, 6):
            # The cap that is worn backwards comes down to the neck, over all of thick or long hair.
            cut_head = self.tucked(cut_head, plain, *((0.75, 8, 12) if kind == 6 and hair > 1 else (0.8, 0, 4)))
        # A cap presses thick hair in, so all hair styles wear it on the head with the shortest.
        skull = [self.women_bare(shape, 0)[0], bare_face]
        if kind in (0, 6):
            return [self.wrapped(hat, men, men_face, skull, cut_head), cut_head,
                    bare_face if kind == 0 else self.under_arch(bare_face)]
        men_rim = rim(*(self.part(m) for m in self.original(2, 0)[1:]))
        if kind != 1:
            women_rim = rim(cut_head, plain)
            return [moved(hat, lambda p: refit(p, men_rim, women_rim), model=None), cut_head, plain.like(model=None)]
        # A cap comes down to the brow, where its bill is joined to the face.
        brow = on_other_head(men_rim, men, skull, CENTRE["men"], CENTRE["women"])
        brow += unit((brow - CENTRE["women"]) * [1, 0, 1]) * 0.3
        for i, point in enumerate(men_rim):
            if point[2] > 8:
                texel = next(uv for p, uv in zip(men_face.pos, men_face.uv) if np.allclose(p, point, atol=0.01))
                brow[i] = at_texel(bare_face, [texel])[0]
        lower = lambda p: refit(p, men_rim, brow)
        bill = only(men_face, lambda uv: uv[:, 1].max() < BROW_ROW + 0.1)
        face = clipped(bare_face, lambda uv: uv[:, 1] - BROW_ROW, None)
        cap = moved(hat, lower, model=None)
        front = np.array([np.linalg.norm(men_face.pos - p, axis=1).min() < 0.01 for p in hat.pos])
        return [cleared(cap, cut_head, front), cut_head, joined(face, moved(bill, lower), None)]

    def wrapped(self, hat, men, men_face, bare, worn_head):
        """A hat that lies on the skin: its front edge on the same texels of the face, the rest as far off the head."""
        out = moved(hat, lambda p: on_other_head(p, men, bare, CENTRE["men"], CENTRE["women"]), model=None)
        front = np.zeros(len(hat.pos), dtype=bool)
        on_face = out.pos.copy()
        for i, point in enumerate(hat.pos):
            off = np.linalg.norm(men_face.pos - point, axis=1)
            if off.min() < 0.01:
                front[i] = True
                on_face[i] = at_texel(bare[1], [men_face.uv[off.argmin()]])[0]
        # The crown goes along with its front edge, or it would stand up as a ridge behind a lower forehead.
        out.pos = np.where(front[:, None], on_face, out.pos + followed(out.pos, out.pos[front], (on_face - out.pos)[front]))
        return cleared(out, worn_head, front)

    @staticmethod
    def tucked(head, face, least, start, end):
        """A cut head whose hair turns in under a hat that sits right on it, but not where it meets the face.

        It is `least` times as wide down to `start` units below the cut, and as wide as before from `end` on.
        """
        below = head.pos[:, 1].max() - head.pos[:, 1]
        width = least + (1 - least) * np.clip((below - start) / (end - start), 0, 1)
        beside = np.linalg.norm(head.pos[:, None] - face.pos[None], axis=2).min(1) < 0.01
        width[beside & (below > 0.01)] = 1
        middle = CENTRE["women"] * [1, 0, 1]
        flat = np.array([1, 0, 1])
        return head.like(model=None, pos=head.pos * (1 - flat) + middle + (head.pos - middle) * flat * width[:, None])

    @staticmethod
    def under_arch(face):
        """The face below the opening of a cap that is worn backwards: three lines on each side of the brow."""
        for at, row, slope in ((6, 14.27, 0), (6, 14.27, 4 / 7), (13, 18.27, 7 / 2)):
            face = clipped(face, lambda uv: uv[:, 1] - row - slope * (np.abs(uv[:, 0] - 16) - at), None)
        return face

    def raised(self, head, face):
        """A bare head whose crown rises like the men's under the same hat."""
        bare, high = self.men_bare(0), [self.part(m) for m in self.original(4, 0)[1:]]
        # The two list their points in different orders: the same one shows nearly the same texel.
        twins = [np.linalg.norm(low.uv[:, None] - up.uv[None], axis=2) + 0.3 * np.linalg.norm(low.pos[:, None] - up.pos[None], axis=2)
                 for low, up in zip(bare, high)]
        twins = [apart.argmin(1) for apart in twins]
        out = []
        for part in (head, face):
            _, spots = outside(bare, CENTRE["men"], unit(part.pos - CENTRE["women"]))
            pos, uv = part.pos.copy(), part.uv.copy()
            for i, spot in enumerate(spots):
                if spot and part.pos[i, 1] > CENTRE["women"][1]:
                    source, corners, shares = spot
                    k = bare.index(source)
                    up, there = high[k], twins[k][corners]
                    pos[i] += np.array(shares) @ (up.pos[there] - source.pos[corners])
                    if part is face and source is bare[1]:
                        uv[i, 1] += np.array(shares) @ (up.uv[there] - source.uv[corners])[:, 1]
            out.append(part.like(model=None, pos=pos, uv=uv))
        return out

    # ---- men in the women's hat

    def man(self, group, hair):
        hat, women_head, women_face = self.women_own(1)
        head, face = (self.part(m) for m in self.original(2, group, hair if hair < 3 else 0)[1:])
        plain = only(women_face, lambda uv: uv[:, 1].max() > BRIM_ROW + 0.1)
        women_rim, men_rim = rim(women_head, plain), rim(head, face)
        tilt = 0.35 if group == HIGH_RIM else 0

        def higher(points):
            out = refit(points, women_rim, men_rim)
            beyond = np.linalg.norm(points * [1, 0, 1], axis=1) - 12
            return out + np.outer(np.maximum(beyond, 0) * tilt, [0, 1, 0])
        brim = only(women_face, lambda uv: uv[:, 1].max() < BRIM_ROW + 0.1)
        return [moved(hat, higher, model=None), head, joined(face, moved(brim, higher), None)]


def right_rows(manifest):
    """Moves the texels of the cut heads that read their picture too high. Returns how many files changed."""
    models = manifest["models"]
    bare = [read_part(models, m) for lists in manifest["tables"]["head"]["lists"].values()
            for m in sorted({entry[0] for shapes in lists.values() for entry in shapes.values()})]
    wrong = set()
    for model in sorted({entry[1] for entry in manifest["tables"]["hats"]["models"].values() if entry[1]}):
        part, best = read_part(models, model), (0, 0)
        for other in bare:
            here, there = np.nonzero(np.linalg.norm(part.pos[:, None] - other.pos[None], axis=2) < 0.6)
            offs, counts = np.unique((part.uv[here, 1] - other.uv[there, 1]).round(), return_counts=True)
            if len(counts):
                best = max(best, (counts.max(), offs[counts.argmax()]))
        if best[1] == -ROWS_OFF:
            wrong.add(model)
    changed = 0
    folder = os.path.join(CREATOR, "meshes/hats")
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        doc, binary = chunks(path)
        found = [n for n in doc["nodes"] if n["extras"]["partId"] in wrong]
        for node in found:
            view(doc, binary, doc["meshes"][node["mesh"]]["primitives"][0]["attributes"]["TEXCOORD_0"])[:, 1] += ROWS_OFF
        if found:
            with open(path, "r+b") as fh:  # everything but these texels stays as it is
                fh.seek(os.path.getsize(path) - len(binary))
                fh.write(binary)
            changed += 1
    print(f"{len(wrong)} heads read their picture {ROWS_OFF} rows too high: {changed} files put right")


def main():
    with open(MANIFEST, encoding="utf-8") as fh:
        manifest = json.load(fh)
    models, hats = manifest["models"], manifest["tables"]["hats"]
    right_rows(manifest)

    # Start from the original's own parts, so that a second run makes the same ones again.
    for model in [m for m in models if int(m) >= FIRST_MODEL]:
        del models[model]
    folder = os.path.join(CREATOR, "meshes/hats")
    for name in os.listdir(folder):
        if name.endswith(f"{SUFFIX}.glb"):
            os.remove(os.path.join(folder, name))
    fitter = Fitter(manifest)
    table, made = dict(hats["models"]), {}
    kinds = sorted(set(hats["kinds"].values()))
    jobs = [(kind, group, hair, (lambda k=kind, s=shape, h=hair: fitter.woman(k, s, h)))
            for kind in kinds if kind != WOMENS_KIND for shape, group in WOMEN.items() for hair in HAIRS]
    jobs += [(WOMENS_KIND, group, hair, (lambda g=group, h=hair: fitter.man(g, h))) for group in MEN for hair in HAIRS]
    for group in range(3):
        for hair in HAIRS:
            table[f"{WOMENS_KIND}/{group + 5}/{hair}"] = [p.model for p in fitter.women_own(group, hair)]
    fresh = 0
    for kind, group, hair, make in jobs:
        parts, new = make(), []
        for i, part in enumerate(parts):
            if part is None or part.model is not None:
                continue
            key = (part.slot, part.pos.round(4).tobytes(), part.uv.round(4).tobytes(), part.tris.tobytes())
            if key not in made:
                made[key] = FIRST_MODEL + len(made)
                new.append(made[key])
            parts[i] = part.like(model=made[key])
        table[f"{kind}/{group}/{hair}"] = [part.model if part else 0 for part in parts]
        if not new:
            continue
        name = f"hat-{kind}-{group}-{hair}{SUFFIX}.glb"
        write_parts(name, [part for part in parts if part])
        fresh += 1
        for part in parts:
            if part and part.model in new:
                models[str(part.model)] = {"src": f"meshes/hats/{name}", "node": NODES[part.slot], "vertices": len(part.pos),
                                           "faces": len(part.tris), "influence": part.influence}
    hats["models"] = dict(sorted(table.items()))
    for shape, group in WOMEN.items():
        hats["shapes"][1][shape] = group
    with open(MANIFEST, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, separators=(",", ":"), ensure_ascii=False)
    print(f"{len(made)} parts in {fresh} files")


if __name__ == "__main__":
    main()
