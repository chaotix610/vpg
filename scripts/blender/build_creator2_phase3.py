"""Fit the Phase 3 wrestlers and bake interchangeable wardrobe parts.

OPENBLAS_NUM_THREADS=1 /opt/blender/blender -b --factory-startup --python-exit-code 1 \
    -P scripts/blender/build_creator2_phase3.py [-- --only 2010_HHH,2009_JBL]

Use registered high-poly GLBs, falling back to paired CC.asset bundles. All geometry here is in metres, Y up,
+Z forward. The runtime receives 74 signed values and optional clothing, never
the intermediate surface fits. Source primitive indices are zero-based.
"""
import json
import struct
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_highpoly_accessories as gear
import fit_exact_head_morph as fit
import fit_calibration_roster as roster
from build_goldberg import read_pixels, texels, paint, material, atlas, collar_fade
from calibrate_creator2_sliders import load_profile, Problem
from creator2_highpoly_targets import MODELS, TARGETS
from fit_wrestler_sliders import fit_registered_wrestler
from fit_pilot_shapes import VPG2_METRES, ROSTER_R, load_glb_bytes, UNIFIED
from fit_exact_head_morph import smoothstep as ramp

# The two paired SvR art sources use numeric CC.asset primitive indices.
# High-poly assets use stable node names, independent of glTF array order.
LEGACY = {s[0]: s for s in roster.REFERENCES if s[0] in ("Shawn", "Bigshow")}
SOURCES = {spec.id.split("_", 1)[1]: (slug, spec) for slug, spec in TARGETS.items()
           if spec.prefix and "_" in spec.id}
# Garment, boots, knees, elbows, wrists and tattoos in each source.
OUTFITS = {
    "HHH": ("body_Pants", "body_shoe", "body_Knee", "body_elbow", "body_tape", ""),
    "Jericho": ("body_pants", "body_shoes", "body_knee", "", "body_wrist", ""),
    "Christian": ("body_Material17 body_Material16", "body_Material7", "", "body_Material5", "body_shorts2", "body_Material9"),
    "Edge": ("body_leg_L1 body_leg1", "body_boot2", "", "body_Hiji3", "body_Hiji3", "body_Arm3"),
    "Matt": ("body_Zubon_01", "body_Boot", "", "body_Arm_01", "body_Arm_03", ""),
    "JBL": ("Material", "shoes", "hiza2", "", "", ""),
}
# Hair cards, complexion, hair and iris tints, definition, facial hair.
LOOKS = {
    "HHH": (["head_hair"], "cc8e69", "947247", "54707e", 52, "Beard"),
    "Shawn": ([1, 2], "d8a27f", "92734f", "4e7182", 25, "Stubble"),
    "Bigshow": ([], "d7a585", "38251f", "627369", -47, "Goatee"),
    "Jericho": (["head_hair_middle", "head_hair_top", "head_hair_front", "head_hair_back"], "d49b75", "987f4e", "587a8a", 23, ""),
    "Christian": (["head_Material11"], "c8936a", "8c7250", "556e79", 31, "Stubble"),
    "Edge": (["head__Ahair1", "head__Bhair1"], "cc9578", "9c794a", "56818b", 18, "Beard"),
    "Matt": (["head_Material5", "head_Material1"], "cd9269", "352a26", "5c4832", 6, "Chin Strap"),
    "Stephanie": (["head__hair", "head__hair8"], "ce977b", "725a46", "4d675b", 0, ""),
    "JBL": (["_hair"], "d99f7d", "523924", "5c7581", -25, ""),
}
BEARD_COLORS = {
    "HHH": "#664d33",
    "Shawn": "#6b533b",
    "Bigshow": "#261c17",
    "Christian": "#7d6548",
    "Edge": "#7d603c",
    "Matt": "#3a2f2a",
}
# Rest-head distance from crown (m) at the center forehead hairline.
HAIRLINE_TOP = {
    "HHH": .026,
    "Shawn": .028,
    "Jericho": .033,
    "Christian": .025,
    "Edge": .031,
    "Matt": .032,
    "Stephanie": .026,
    "JBL": .036,
}


def tile_p90(tile):
    vis = tile[..., 3] >= 80
    if not vis.any():
        vis = tile[..., 3] > 0
    if not vis.any():
        return 0.0
    return float(np.percentile(tile[vis, :3].max(axis=1), 90))


def normalize_hair_tile(tile, target_p90=195.0, ref_p90=None):
    """Normalize visible hair pixels while preserving darker root/back tiles relative to bright highlights."""
    out = tile.astype(float, copy=True)
    p90 = tile_p90(out)
    if p90 > 4.0:
        denom = max(p90, 0.72 * ref_p90) if ref_p90 is not None else p90
        out[..., :3] = np.clip(out[..., :3] * (target_p90 / denom), 0.0, 255.0)
    return out


def exterior_face(part, reference):
    """Strip interior mouth-bag and socket triangles hidden behind exterior face skin."""
    fp, ft, fuv, fim = part
    fc = fp[ft].mean(1)
    fn = np.cross(fp[ft[:, 1]] - fp[ft[:, 0]], fp[ft[:, 2]] - fp[ft[:, 0]])
    fn /= np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-12)
    hc = np.array([0., reference[:, 1].mean(), reference[:, 2].mean() - .02])
    out = fc - hc
    out /= np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)
    front_zone = (abs(fc[:, 0]) < .065) & (fc[:, 2] > -.02)
    tree = gear.tree_of(fp, ft)
    keep = np.ones(len(ft), dtype=bool)
    for i in np.flatnonzero(front_zone):
        if float(fn[i] @ out[i]) < -.15:
            keep[i] = False
            continue
        hit, _, _, dist = tree.ray_cast(tuple(fc[i] + .3 * out[i]), tuple(-out[i]), .35)
        if hit is not None and dist < .3 - .0025:
            keep[i] = False
    return (fp, ft[keep], fuv, fim)


def read_parts(path):
    """Order the texture coordinates exactly as read_glb_meshes orders world meshes."""
    raw = load_glb_bytes(path)
    length = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:20+length])
    data = memoryview(raw)[28+length:]

    def view(i):
        v = doc["bufferViews"][i]
        at = v.get("byteOffset", 0)
        return data[at:at+v["byteLength"]]

    meshes = fit.read_glb_meshes(raw)[0]
    scale = VPG2_METRES if path.suffix == ".js" else 1.
    prims = [pr for n in doc["nodes"] if "mesh" in n for pr in doc["meshes"][n["mesh"]]["primitives"]]
    result = []
    with tempfile.TemporaryDirectory() as folder:
        png = Path(folder) / "diffuse.png"
        for (p, t), prim in zip(meshes.values(), prims, strict=True):
            acc = doc["accessors"][prim["attributes"]["TEXCOORD_0"]]
            assert acc["componentType"] == 5126 and acc["count"] == len(p)
            uv = np.frombuffer(view(acc["bufferView"]), "<f4", len(p)*2, acc.get("byteOffset", 0)).reshape(-1, 2)
            mat = doc["materials"][prim["material"]]
            index = mat["pbrMetallicRoughness"]["baseColorTexture"]["index"]
            image = doc["images"][doc["textures"][index]["source"]]
            png.write_bytes(view(image["bufferView"]))
            result.append((p*scale, t, uv.astype(float), read_pixels(png)))
    return result if path.suffix == ".js" else dict(zip(meshes, result))


def sample(points, parts, ids):
    """Transfer the closest triangle's art using barycentric UVs, including mirrored seams."""
    vertices, faces, uv, material_ids = [], [], [], []
    for i in ids:
        p, t, tex, _ = parts[i]
        faces.append(t + sum(map(len, vertices)))
        vertices.append(p)
        uv.append(tex)
        material_ids.append(np.full(len(t), i))
    v, t, coords = np.vstack(vertices), np.vstack(faces), np.vstack(uv)
    tree = gear.tree_of(v, t)
    hits = [tree.find_nearest(q) for q in points]
    indices = np.array([h[2] for h in hits])
    tri = t[indices]
    a, b, c = v[tri].transpose(1, 0, 2)
    u, w, d = b-a, c-a, np.array([h[0] for h in hits])-a
    n = np.cross(u, w)
    n /= np.maximum((n*n).sum(1, keepdims=True), 1e-20)
    r, s = (np.cross(d, w)*n).sum(1), (np.cross(u, d)*n).sum(1)
    xy = np.einsum("ij,ijk->ik", np.column_stack([1-r-s, r, s]), coords[tri])
    which = np.concatenate(material_ids)[indices]
    colors = np.empty((len(points), 4))
    for i in ids:
        keep = which == i
        im = parts[i][3]
        size = np.array([im.shape[1], im.shape[0]])
        pix = np.clip(xy[keep]*size-.5, 0, size-1.001)
        x, y = pix.astype(int).T
        fx, fy = (pix-np.floor(pix)).T[:, :, None]
        colors[keep] = ((1-fy)*((1-fx)*im[y, x]+fx*im[y, x+1]) +
                        fy*((1-fx)*im[y+1, x]+fx*im[y+1, x+1]))
    return colors, np.array([h[3] for h in hits])


def cut_band(attributes, tris, axis, lo, hi):
    """Clip both ends of a cuff. Interpolate skin, normal, rest and UV together.

    Using face centres alone leaves a sawtooth silhouette along the cut.
    Cache intersections per edge, including separate points at UV seams.
    """
    values = abs(attributes[:, axis])
    candidates = tris[(values[tris].max(1) > lo) & (values[tris].min(1) < hi)]
    ids, remap = np.unique(candidates, return_inverse=True)
    points = list(attributes[ids])
    polygons = remap.reshape(-1, 3).tolist()
    for end, sign in [(lo, 1), (hi, -1)]:
        clipped, cuts = [], {}
        for poly in polygons:
            keep = []
            for a, b in zip(poly, poly[1:] + poly[:1]):
                da, db = [sign*(abs(points[i][axis])-end) for i in (a, b)]
                if da >= 0:
                    keep.append(a)
                if da*db < 0:
                    edge = min(a, b), max(a, b)
                    if edge not in cuts:
                        cuts[edge] = len(points)
                        points.append(points[a]+(points[b]-points[a])*(da/(da-db)))
                    keep.append(cuts[edge])
            if len(keep) >= 3:
                clipped.append(keep)
        polygons = clipped
    triangles = np.array([(p[0], a, b) for p in polygons for a, b in zip(p[1:], p[2:])])
    used, remap = np.unique(triangles, return_inverse=True)
    return np.array(points)[used], remap.reshape(-1, 3)


class Pilot:
    to_rest = gear.Wrestler.to_rest

    def __init__(self, key, manifest, model, problem):
        self.key = key
        self.manifest = manifest
        if key in SOURCES:
            self.slug, source = SOURCES[key]
            self.id, self.name, self.face = source.id, source.label, source.face
        else:
            _, self.slug, self.name, _, self.face = LEGACY[key][:5]
            self.id = f"2010_{key}"
        self.year = int(self.id.split("_")[0])
        self.hair, skin, hair, eyes, muscle, self.beard = LOOKS[key]
        row = next(r for r in manifest["calibrationRoster"] if r["id"] == self.id)
        if key in SOURCES and row["morph"] != self.slug + "_exact":
            raise ValueError(f"Run the high-poly solver before building {self.id}")
        docs = [json.loads((UNIFIED / f"morphs/{part}/{row['morph']}.json").read_text()) for part in ("body", "head")]
        values, self.metrics, pose = fit_registered_wrestler(model, problem, docs, self.id)
        if values != row["reconstruction"]["sliders"]:
            raise ValueError(f"Stale calibration for {self.id}")
        self.preset = dict(version=1, id=self.id, name=self.name, sex=row["sex"], sliderProfile="highpoly",
                           skin="#"+skin, eyeColor="#"+eyes, hairColor="#"+hair, face=self.slug,
                           eyeType="eye_hooded", eyebrows="", tattoos=[], layers=[], meshes=[], sliders=dict(values, muscleDefinition=muscle))
        if key == "Stephanie":
            self.preset["eyelashes"] = "lashes_natural"
            self.preset["eyelashesColor"] = "#1a1311"
        self.base, self.tris, self.pos, self.delta = {}, {}, {}, {}
        for skin, points in zip((model.body, model.head), np.split(pose, [problem.cut])):
            k = skin.part
            self.base[k], self.tris[k] = skin.base / 1000, skin.tris
            self.pos[k], self.delta[k] = points, points-self.base[k]
        if key in SOURCES:
            # Project in the registered target space. The same UV layout
            # remains valid on the slider-only head and on later sculpt edits.
            head_delta = np.array(docs[1]["deltas"]).reshape(-1, 3)
            self.reference = self.base["head"] + head_delta[:len(self.base["head"])]
            self.reference[:, 2] -= self.metrics["alignZ"]/1000
            parts = read_parts(MODELS / source.filename)
            self.head = self.body = {name.removeprefix(source.prefix): v for name, v in parts.items()}
            all_parts = list(parts.values())
        else:
            self.head, self.body = [read_parts(ROSTER_R / f"{self.id}_{a}.js") for a in "HB"]
            all_parts = self.head + self.body
        offset = np.array([0, min(p[:, 1].min() for p, *_ in all_parts), self.metrics["alignZ"]/1000])
        for p, *_ in all_parts:
            p -= offset
        self.tree = gear.tree_of(self.pos["head"], self.tris["head"])
        print(self.id, "mean mm", self.metrics["head"]["mean"], self.metrics["body"]["mean"], flush=True)

    def add(self, group, key, label, path, **props):
        entries = self.manifest[group]
        item = dict(id=key, label=(self.name+" "+label).strip(), file=path, **props)
        for i, existing in enumerate(entries):
            if existing["id"] == key:
                entries[i] = item
                break
        else:
            entries.append(item)
        return key

    def face_layers(self):
        surface = self.reference if self.key in SOURCES else self.pos["head"]
        mask, p = texels(self, "head", surface=surface)
        _, rest = texels(self, "head", rest=True)
        x, y, z = p.T
        rx, ry, rz = rest.T
        a = abs(x)
        ra = abs(rx)
        rtop = rest[:, 1].max() - ry
        # The painted lip line on legacy low-poly sources often sits 10-30 mm above
        # the opening in the reconstructed face. High-poly sources are already
        # registered to the exact head; read mouth_center from exact_head_fits.
        base_head = self.base["head"]
        lips = (abs(base_head[:, 1]-1.567)<.005) & (base_head[:, 2]>.065) & (abs(base_head[:, 0])<.021)
        lip = surface[lips, 1].mean()
        dy = y-lip
        if self.key in SOURCES:
            analysis_path = Path(__file__).with_name("exact_head_fits") / f"{self.slug}_head_delta_analysis.json"
            analysis = json.loads(analysis_path.read_text())
            mouth_y = analysis["landmarkDeltasMm"]["mouth_center"]["targetMm"][1] / 1000
        else:
            mouth_y = {"Shawn": 1.676, "Bigshow": 1.677}[self.key]
        q = p.copy()
        mouth = (1-ramp(.023, .066, a))*ramp(.024, .058, z)
        q[:, 1] += (mouth_y-lip)*mouth*(1-ramp(.005, .069, abs(dy)))
        face_parts = {self.face: exterior_face(self.head[self.face], surface)} if self.key in SOURCES else self.head
        raw, dist = sample(q, face_parts, [self.face])
        texture = "headSkinFemale" if self.preset["sex"] == "female" else "headSkin"
        base = read_pixels(UNIFIED / self.manifest["textures"][texture])[mask, :3]
        # Normalise each source by its cheek colour in canonical rest-head space
        # so tall/short skulls never sample eye sockets or brow shadow as cheek skin.
        cheek = (ra > .034) & (ra < .056) & (rtop > .125) & (rtop < .150) & (rz > .043)
        rgb = raw[:, :3] * np.median(base[cheek], 0)/np.median(raw[cheek, :3], 0)
        rgb = rgb.clip(6, 249)
        front = ramp(-.055, .035, z)
        blend = front*(1-ramp(.012, .043, dist))*collar_fade(self, p)
        if self.key in SOURCES:
            # High-poly sources have clean painted lips and chins with no dark
            # mouth interior. Guard only the tight center lip seam if dark pixels
            # appear, keeping painted lips, philtrum, chin and jaw shading intact.
            raw_lum = raw[:, :3] @ np.array([0.299, 0.587, 0.114])
            slit = (1-ramp(.003, .007, abs(dy)))*(1-ramp(.018, .028, a))*ramp(.045, .065, z)
            dark_slit = slit*(1-ramp(45., 85., raw_lum))
            blend *= (.94 if self.key == "Stephanie" else .96)*(1-.85*dark_slit)
            blend *= ramp(1.498, 1.522, ry)
        else:
            # Leave the shared closed lips undisturbed on legacy low-poly scans.
            blend *= .87*(1-mouth*(1-ramp(.011, .027, abs(dy))))
        nostril = (1-ramp(.014, .026, a))*(1-ramp(.007, .021, abs(dy-.037)))*ramp(.064, .083, z)
        blend *= 1-.35*nostril
        if self.hair:
            # Evaluate the hairline in canonical rest-head space so it sits cleanly
            # at the forehead hair boundary without encroaching on bare forehead or brows.
            line = HAIRLINE_TOP[self.key] + .008*ramp(.028, .054, ra) + .038*ramp(.055, .086, ra)
            line += .062*(1-ramp(.012, .065, rz)) + .037*(1-ramp(-.055, -.004, rz))
            line -= .017*ramp(.082, .099, ra)*(1-ramp(.0, .026, rz))
            line += .005*np.cos(rx*86)*ramp(.032, .071, rz)
            noise = np.random.default_rng(723).normal(0, 1, len(x))
            wave = 3*np.sin(1050*rx+230*rz+2*np.sin(103*ry))+10*noise
            hair = 1-ramp(line-.006, line+.005, rtop+noise*.0018)
            # Keep the ears skin-coloured even on short, swept-back styles.
            ear = ramp(.065, .073, ra)*(1-ramp(.036, .048, abs(ry-1.622)))
            ear *= 1-ramp(.013, .033, rz)
            hair *= 1-ear
            lum = raw[:, :3] @ np.array([0.299, 0.587, 0.114])
            hair_vis = (hair > .5) & (dist < .016)
            lum_med = float(np.median(lum[hair_vis])) if hair_vis.any() else 90.
            detail = np.clip((lum-lum_med)*.18, -22., 22.)*(1-ramp(.004, .016, dist))
            if self.key == "Jericho":
                # Keep the forehead hairline softer so blond roots blend naturally into skin.
                hair *= .68 + .32*(1-ramp(.015, .055, rz))
            tone = np.clip(198. + wave*.65 + detail, 145., 235.)
            if self.key == "Jericho":
                tone *= .84 + .16*(1-ramp(.015, .055, rz))
            hair_id = self.slug+"_hairline"
            file = f"hairlines/{hair_id}.png"
            paint(file, mask, tone[:, None], hair)
            self.preset["hairline"] = self.add("hairlines", hair_id, "Hairline", file)
            blend *= ramp(line-.008, line+.010, rtop)
            blend *= ramp(.000, .038, rz)
            self.hair_mesh()
        if self.beard:
            # Find the beard along the jaw and above the upper lip, with the
            # lip opening and nose left on the permanent face texture.
            limit = .024 - .026*ramp(.009, .044, a) + .051*ramp(.046, .079, a)
            width = .085
            if self.beard == "Goatee":
                width = .044
                limit = .030-.017*ramp(.018, .035, a)
            if self.beard == "Chin Strap":
                limit -= .020
            beard = (1-ramp(limit-.010, limit+.007, dy))*(1-ramp(width-.007, width+.007, a))
            beard *= ramp(.74, 1.27, np.hypot(x/.033, dy/.009))*ramp(-.006, .045, z)
            cheek_r = max(float(np.median(base[cheek, 0])), 80.)
            rel_r = rgb[:, 0] / cheek_r
            if self.key == "Christian":
                darkness = 1 - ramp(.70, .96, rel_r)
            elif self.beard == "Stubble":
                darkness = 1 - ramp(.55, .93, rel_r)
            else:
                darkness = 1 - ramp(.50, .93, rel_r)
            main = beard*darkness*(1-ramp(.012, .026, dist))
            main *= ramp(.007, .013, abs(dy)) + (1-ramp(.007, .013, abs(dy)))*ramp(.023, .035, a)
            if self.beard == "Stubble":
                strength = .65 if self.key == "Christian" else .55
                main *= strength*ramp(.021, .035, abs(dy)+.18*a)
            elif self.beard == "Goatee":
                # Fill gaps where the cut mouth left no source texels.
                sides = ramp(.021, .031, a)*(1-ramp(.035, .045, a))*(1-ramp(.006, .017, dy))
                moustache = ramp(.007, .012, dy)*(1-ramp(.016, .026, dy+.25*a))*(1-ramp(.026, .038, a))
                chin = (1-ramp(-.024, -.011, dy))*(1-ramp(.022, .04, a))
                main = np.maximum(main, .92*np.maximum.reduce([sides, moustache, chin])*ramp(.052, .079, z))
            beard_rgb = rgb.copy()
            vis_b = main > .15
            if vis_b.any():
                p90_b = float(np.percentile(beard_rgb[vis_b].max(axis=1), 90))
                if p90_b > 4.:
                    beard_rgb = np.clip(beard_rgb * (195. / p90_b), 0., 255.)
            key = self.slug+"_"+self.beard.lower().replace(" ", "_")
            file = f"facial_hair/{key}.png"
            paint(file, mask, beard_rgb, main)
            self.preset["facialHair"] = self.add("facialHair", key, self.beard, file, dyeable=True)
            self.preset["facialHairColor"] = BEARD_COLORS[self.key]
            blend *= 1 - .95*np.clip(main*2.2, 0., 1.)
        rgb = base + (rgb-base)*blend[:, None]
        file = f"faces/{self.slug}.png"
        paint(file, mask, rgb)
        self.add("faces", self.slug, "", file)

    def swept_roots(self, mesh, image):
        """Continue the loose source strands over the reconstructed scalp.

        Sample from the outside to avoid the mouth and eyeball sockets. The
        crown has only a few millimetres of lift and tapers into the temples.
        """
        center = np.array([0., self.pos["head"][:, 1].max()-.103, -.006])
        u, v = np.meshgrid(np.linspace(-1, 1, 57), np.linspace(0, 1, 23))
        side = abs(u)
        angle = u*1.34
        start = .81+.41*side**3 + (.12 if self.key == "Shawn" else 0.)
        end = 2.96-.30*side**2
        arc = start+(end-start)*v
        direction = np.stack([np.sin(arc)*np.sin(angle), np.sin(arc)*np.cos(angle), np.cos(arc)], 2)
        radius = np.array([.4-gear.cast(self.tree, center+.4*d, -d)[2]
                           for d in direction.reshape(-1, 3)]).reshape(u.shape)
        rand = np.random.default_rng(519)
        height = .006 if self.key in ("HHH", "Matt", "Shawn", "Edge") else .003
        lift = height*(1+rand.uniform(-.26, .26, u.shape[1]))
        lift = lift*np.sin(np.pi*v)**.6*(1-ramp(.84, 1., side))
        points = center+direction*(radius+lift-.0003)[..., None]
        # The remaining quarter of the atlas holds tapered root-to-tip locks.
        texture = gear.front_hair_texture(512)[::2, :256].copy()
        texture[:, :, :3] = (texture[:, :, :3]*.72+37).clip(0, 255)
        root_p90 = 152.0 if self.key in ("JBL", "Christian", "Jericho") else 195.0
        image[256:, 256:] = normalize_hair_tile(texture, root_p90)
        mesh.grid(points, np.stack([.75+.24*u, .505+.49*v], 2))

    def hair_mesh(self):
        # Keep the silhouette and the transparent strand cards together in
        # one dyeable atlas. The skin layer fills the gaps between their roots.
        mesh = gear.Mesh()
        atlas_image = np.zeros((512, 512, 4))
        ref_p90 = max((tile_p90(self.head[idx][3]) for idx in self.hair), default=0.0) if len(self.hair) > 1 else None
        for i, index in enumerate(self.hair):
            p, t, uv, image = self.head[index]
            q = p.copy()
            if self.key in SOURCES:
                # Transport hair cards from the exact reference head onto the
                # slider head before seating roots, preserving the 3D silhouette.
                q += gear.nearest4_delta(q, self.reference, self.pos["head"] - self.reference)
            # Seat the roots of hanging strands just outside the fitted skin,
            # leaving the loose ends at their original lengths.
            distance, normals = gear.signed_distance(self.tree, q)
            touch = (distance < .0025) & (distance > -.024) & (q[:, 1] > 1.64)
            q[touch] += (.0025-distance[touch, None])*normals[touch]
            if self.key in ("HHH", "Shawn", "Matt"):
                start = {"HHH": 1.775, "Shawn": 1.764, "Matt": 1.679}[self.key]
                for at in np.flatnonzero(q[:, 1] > start-.030):
                    hit, n, _, _ = self.tree.find_nearest(tuple(q[at]))
                    root = np.array(hit)-.002*np.array(n)
                    q[at] += (root-q[at])*ramp(start-.030, start, q[at, 1])
            elif self.key in ("JBL", "Christian", "Jericho"):
                # Preserve short spiky/lifted volume; only gently pull extreme outliers.
                for at in np.flatnonzero(distance > .022):
                    hit = np.array(self.tree.find_nearest(tuple(q[at]))[0])
                    q[at] += (hit-q[at])*.25*(1-.022/distance[at])
            tile = np.array([i % 2, i // 2])
            col, row = tile*256
            ix = np.arange(256)
            image = image[(ix*image.shape[0]//256)[:, None], ix*image.shape[1]//256]
            if self.key == "JBL":
                # JBL's source hair cards are semi-transparent (median alpha ~115);
                # lift alpha so masked rendering retains dense combed strands.
                image = image.astype(float, copy=True)
                image[..., 3] = np.clip(image[..., 3] * 1.65, 0.0, 255.0)
            atlas_image[row:row+256, col:col+256] = normalize_hair_tile(image, 195.0, ref_p90=ref_p90)
            mesh.add(q, (tile+uv.clip(.003, .997))*.5, t)
        if len(self.hair) < 4:
            self.swept_roots(mesh, atlas_image)
        q = mesh.arrays()[0]
        key = self.slug+"_hair"
        file = f"hair/{key}.glb"
        cutoff = .16 if self.key == "JBL" else (.25 if self.key in ("Christian", "Jericho") else .32)
        gear.write_glb(UNIFIED/file, key, mesh, self.to_rest(q, "head", key, .009), atlas_image, q, cutoff=cutoff)
        self.preset["hair"] = self.add("hairMeshes", key, "Hair", file, category="hair")

    def layer(self, mask, color, alpha, title, category):
        key = self.slug+"_"+title.lower().replace(" ", "_")+"_"+str(self.year)
        file = f"clothing_layers/{key}.png"
        paint(file, mask, color, alpha)
        self.add("clothingLayers", key, title, file, category=category, dyeable=True)
        self.preset["layers"].append(dict(id=key, color=None))

    def gear_mesh(self, title, category, mask, coords, source, zone, offset):
        """Bind a padded shell cut from the continuous skin, with rolled edges.

        Sample the original gear into the body's UV layout before thickening.
        Weld spatial duplicates when finding the garment rim, retaining UV
        splits on the outside so there is no extra lip along a texture seam.
        """
        key = self.slug+"_"+title.lower().replace(" ", "_")+"_"+str(self.year)
        path = f"clothing_meshes/{key}.glb"
        skin, tris = self.pos["body"], self.tris["body"]
        axis, lo, hi = zone
        body_uv = material(UNIFIED/"base_body.glb", "UnifiedBody")[0]
        source_points = np.column_stack((skin, self.base["body"], gear.smooth_normals(skin, tris), body_uv))
        clipped, faces = cut_band(source_points, tris, axis, lo, hi)
        fitted, base, normal, uv = np.split(clipped, [3, 6, 9], axis=1)
        outer = fitted+offset*normal
        if category == "feet":
            outer[:, 1] = np.maximum(.0002, outer[:, 1])
        edges = faces[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
        merged = np.unique(np.round(fitted, 6), axis=0, return_inverse=True)[1].ravel()
        _, inv, counts = np.unique(np.sort(merged[edges], 1), axis=0, return_inverse=True, return_counts=True)
        edge = edges[counts[inv.ravel()]==1]
        rim, index = np.unique(edge, return_inverse=True)
        a, b = edge.T
        c, d = index.reshape(-1, 2).T + len(fitted)
        faces = np.vstack([faces, np.column_stack([b,a,c]), np.column_stack([b,c,d])])
        points = np.vstack([outer, fitted[rim]+.0004*normal[rim]])
        mesh = gear.Mesh()
        mesh.add(points, np.vstack([uv, uv[rim]]), faces)
        region = (abs(coords[:, axis])>lo-.075) & (abs(coords[:, axis])<hi+.075)
        color = np.full_like(coords, 26)
        tex, _ = sample(coords[region], self.body, source)
        color[region] = tex[:, :3].clip(15, 246)
        image = atlas(mask, color)
        # Start a fraction of a millimetre outside the base and preserve
        # these neighbours as the garment follows the runtime skin.
        rest = base + outer-fitted
        rest = np.vstack([rest, base[rim] + .0004*normal[rim]])
        gear.write_glb(UNIFIED/path, key, mesh, rest, image, points)
        self.add("clothingMeshes", key, title, path, category=category, target="body", dyeable=True)
        self.preset["meshes"].append(dict(id=key, color=None))

    def body_layers(self):
        mask, p = texels(self, "body")
        x, y, z = p.T
        a = abs(x)
        if self.key == "Stephanie":
            # Separate the two pieces of the suit. Keep the open neckline
            # transparent so it always uses the selected complexion.
            pants = y < 1.07
            color = np.zeros_like(p)
            color[pants] = sample(p[pants], self.body, ["body_leg2"])[0][:, :3]
            self.layer(mask, color, 1-ramp(1.052, 1.061, y), "Pants", "ring_attire")
            jacket = (y > .95) & (a < .748)
            color = np.zeros_like(p)
            cloth_col, cloth_dist = sample(p[jacket], self.body, ["body_uwagi2", "body_Material11", "body_arm2"])
            _, chest_dist = sample(p[jacket], self.body, ["body_chest2"])
            color[jacket] = cloth_col[:, :3]
            # Keep the open V-neck transparent wherever the bare chest mesh is
            # closer than the jacket/bustier, independent of alignZ shifts.
            chest_open = np.zeros(len(p))
            chest_open[jacket] = 1.0 - ramp(-0.004, 0.004, chest_dist - cloth_dist)
            chest_open *= (1.0 - ramp(0.085, 0.115, a)) * ramp(1.38, 1.41, y)
            alpha = ramp(.963, .977, y)*(1-ramp(.705, .712, a))
            alpha *= 1.0 - chest_open
            alpha *= 1-ramp(1.556, 1.573, y)*(1-ramp(.065, .115, a))
            self.layer(mask, color.clip(12, 236), alpha, "Jacket", "ring_attire")
            self.gear_mesh("Boots", "feet", mask, p, ["body_boot"], (1, -.1, .17), .004)
            return
        if self.key in OUTFITS:
            leg, boots, knee, elbow, wrist, tattoo = [names.split() for names in OUTFITS[self.key]]
        else:
            leg, boots, knee, elbow, wrist, tattoo = {
                "Shawn": ([6,8], [7], [], [], [4], [0,1]),
                "Bigshow": ([0,6], [10,9], [8], [8], [], [1,5]),
            }[self.key]
        waist = max(self.body[i][0][:,1].max() for i in leg)
        active = y < waist+.01
        color = np.zeros_like(p)
        cloth, distance = sample(p[active], self.body, leg)
        color[active] = cloth[:, :3].clip(15, 255)
        if self.key in ("HHH", "Jericho", "JBL"):
            outline = np.zeros(len(p))
            outline[active] = 1-ramp(.011, .027, distance)
            low = .905 + .132*ramp(.018, .19, a)
            alpha = np.maximum(outline, ramp(low, low+.008, y)*(1-ramp(waist-.028, waist-.022, y)))
            self.layer(mask, color, alpha, "Trunks", "ring_attire")
        elif self.key == "Bigshow":
            # Body_B2 includes the one-shoulder strap. Fill its silhouette
            # continuously over both shoulder seams, even where projecting
            # onto the bare chest would otherwise interrupt the strap.
            along = ramp(1.30, 1.57, y)
            inner = -.225 + .342*ramp(1.233, 1.507, y)
            outer = .176+.067*(1-along)
            alpha = ramp(.737, .745, y)*ramp(inner-.005, inner+.005, x)
            alpha *= 1-ramp(outer-.006, outer+.006, x)*ramp(1.26, 1.42, y)
            alpha *= 1-ramp(1.581, 1.640, y)*(1-ramp(.067, .10, x))
            color[active] = color[active].clip(15, 55)
            self.layer(mask, color, alpha, "Singlet", "ring_attire")
        else:
            alpha = ramp(.035, .060, y)*(1-ramp(waist-.022, waist-.015, y))
            if self.key in ("Edge","Christian"):
                alpha *= ramp(.34, .36, y)
            self.layer(mask, color, alpha, "Pants" if self.key in ("Shawn","Matt") else "Tights", "ring_attire")

        height = max(self.body[i][0][:,1].max() for i in boots)
        self.gear_mesh("Boots", "feet", mask, p, boots, (1, -.1, height), .004)
        if knee:
            lo, hi = {"HHH": (.442,.693), "Jericho": (.423,.615), "Bigshow": (.432,.665), "JBL": (.42,.658)}[self.key]
            self.gear_mesh("Knee Pads", "knee_pad", mask, p, knee, (1, lo, hi), .008)
        if elbow:
            lo, hi = (.432,.542) if self.key != "Matt" else (.424,.56)
            self.gear_mesh("Elbow Pads", "elbow_pad", mask, p, elbow, (0, lo, hi), .006)
        if wrist:
            low = .55 if self.key == "Matt" else .636
            band_color = np.zeros_like(p)
            wrist_zone = a > low-.03
            tex, _ = sample(p[wrist_zone], self.body, wrist)
            band_color[wrist_zone] = tex[:, :3]
            self.layer(mask, band_color, ramp(low,low+.005,a)*(1-ramp(.725,.730,a)), "Wrist Tape", "wristband")
        if tattoo:
            if self.key == "Christian":
                zone = (x > .17) & (x < .34) & (y > 1.48)
            elif self.key == "Edge":
                zone = (y > 1.38) & (a > .16) & (a < .56)
            else:
                zone = (y>1.36)&(a>.155)
                if self.key=="Bigshow":
                    zone |= (y>.35)&(y<.55)
            ink, dist = sample(p[zone], self.body, tattoo)
            alpha = np.zeros(len(p))
            if self.key in SOURCES:
                near = dist < .015
                skin_r = float(np.percentile(ink[near, 0], 82)) if near.any() else 160.
                rel = ink[:, 0] / max(skin_r, 80.)
                alpha[zone] = (1-ramp(.55, .86, rel))*(1-ramp(.008, .021, dist))*ink[:, 3]/255
            else:
                alpha[zone] = (1-ramp(84, 155, ink[:,0]))*(1-ramp(.008,.021,dist))*ink[:,3]/255
            color = np.zeros_like(p)
            color[zone] = ink[:, :3]
            key = self.slug+"_ink"
            path = f"tattoos/{key}.png"
            paint(path, mask, color, alpha)
            self.add("tattoos", key, "Tattoos", path, region="arms")
            self.preset["tattoos"].append(key)

    def write(self):
        path = f"roster_presets/{self.slug}.json"
        self.add("rosterPresets", self.id, "", path)
        (UNIFIED/path).write_text(json.dumps(self.preset, indent=2)+"\n")


def main():
    only = sys.argv[sys.argv.index("--only")+1].split(",") if "--only" in sys.argv else []
    valid = {SOURCES[k][1].id if k in SOURCES else f"2010_{k}" for k in LOOKS}
    if set(only) - valid:
        raise ValueError(f"Unknown pilot ids: {sorted(set(only) - valid)}")
    md = UNIFIED / "manifest.json"
    manifest = json.loads(md.read_text())
    model = load_profile(manifest, "highpolySliders")
    problems = [Problem(model, sex) for sex in (0, 1)]
    report = Path(__file__).with_name("phase3_pilot_fits.json")
    metrics = json.loads(report.read_text()) if only and report.exists() else {}
    for key in LOOKS:
        source = SOURCES[key][1] if key in SOURCES else None
        if only and (source.id if source else f"2010_{key}") not in only:
            continue
        pilot = Pilot(key, manifest, model, problems[int(bool(source and source.female))])
        pilot.face_layers()
        pilot.body_layers()
        pilot.write()
        metrics[pilot.id] = pilot.metrics
    md.write_text(json.dumps(manifest, indent=2, ensure_ascii=False)+"\n")
    report.write_text(json.dumps(metrics, indent=2)+"\n")


if __name__ == "__main__":
    main()
