"""Source selection for the welded Creator 2 targets, in the supplied GLBs' rest frames."""
from dataclasses import dataclass
from pathlib import Path

import numpy as np

MODELS = Path(__file__).resolve().parents[2] / "public/assets/characters/models"


@dataclass(frozen=True)
class Target:
    id: str
    label: str
    filename: str
    prefix: str = ""
    face: str = ""
    eyes: str = ""
    teeth: str = ""
    torso: str = ""
    hips: str = ""
    arms: str = ""
    neck: str = ""
    legs: str = ""
    pads: str = ""
    scalp: str = ""
    female: bool = False

    def torso_node(self, meshes):
        # On a suit the exposed chest is only a narrow neckline. Use the
        # widest torso panel, never the outstretched arms, to measure width.
        return max((self.prefix + name for name in self.torso.split()),
                   key=lambda name: np.ptp(meshes[name][0][:, 0]))

    def select(self, meshes):
        # Match names exactly. In particular, Material, Material1 and Material10
        # can refer to a face, the back of its hairstyle and an eye card.
        def get(names):
            return [meshes[self.prefix + name] for name in names.split()]

        groups = {name: get(getattr(self, name)) for name in ("torso", "hips", "arms", "neck", "legs", "pads", "scalp")
                  if getattr(self, name)}
        face, = get(self.face)
        eyes = get(self.eyes)
        if len(eyes) == 2:
            (p, t), (q, u) = eyes
            eyes = [(np.vstack([p, q]), np.vstack([t, u + len(p)]))]
        if self.id == "goldberg":
            # The rigged head includes the entire neck. Retain it for the
            # joint surface pass but keep it out of chin landmark detection.
            p, t = face
            t = t[p[t, 1].min(1) > 1.605]
            ids, inverse = np.unique(t, return_inverse=True)
            face = p[ids], inverse.reshape(-1, 3)
        teeth = get(self.teeth)[0] if self.teeth else (np.empty((0, 3)), np.empty((0, 3), int))
        # The head solver also measures standing height from the lowest
        # footwear point. Keep the rest of the outfit out of these metrics.
        floor = min(meshes.values(), key=lambda part: part[0][:, 1].min())
        return groups, dict(face=face, eyes=eyes[0], teeth=teeth,
                            body_torso=meshes[self.torso_node(meshes)], floor=floor)


TARGETS = {
    # Original anchors have bespoke material selection and hairline handling.
    "undertaker": Target("2010_Taker", "Undertaker", "Undertaker-highpoly.glb"),
    "jeff_hardy": Target("2010_Jeff", "Jeff Hardy", "jeff-hardy-highpoly.glb"),
    "triple_h": Target("2010_HHH", "Triple H", "hhh-highpoly.glb", "HHH_",
                       "head_Face", "head_Eye", "head_tooth", "body_Body", "body_Pants",
                       "body_Arm body_tape", "head_Neck", "body_Momo", "body_elbow body_Knee", "head_Top"),
    "chris_jericho": Target("2010_Jericho", "Chris Jericho", "chris-jericho-highpoly.glb", "Chris_Jericho_",
                            "head_face", "head_eye", "", "body_body", "body_pants",
                            "body_arm body_wrist", "head_neck", "body_momo", "body_knee", "head_hair_back"),
    "christian": Target("2010_Christian", "Christian", "christian-highpoly.glb", "Christian_",
                        "head_Material", "head_Material10", "head_ha2", "body_body", "body_Material16",
                        "body_arm body_shorts2", "head_Material3", "body_Material17", "body_Material5", "head_Material1"),
    "edge": Target("2010_Edge", "Edge", "edge-highpoly.glb", "Edge_",
                   "head_face5", "head_eye4", "head_Ha3", "body_Body1", "body_leg1",
                   "body_Arm3", "head_neck3", "body_leg_L1", "body_Hiji3"),
    "matt_hardy": Target("2010_Matt", "Matt Hardy", "matt-hardy-highpoly.glb", "Matt_Hardy_",
                         "head_Face", "head_Eye", "head_Ha", "body_Material4", "body_Zubon_01",
                         "body_Arm_01 body_Arm_03", "head_Neck", "", "", "head_Top"),
    "jbl": Target("2009_JBL", "JBL", "jbl-highpoly.glb", "JBL_",
                  "Face", "eye", "Ha", "Body", "Material", "Arm", "atama1", "momo sune", "hiza2", "atama2"),
    "stephanie_mcmahon": Target("2010_Stephanie", "Stephanie McMahon", "stephanie-mcmahon-highpoly.glb",
                                "Stephanie_McMahon_", "head_face3", "head_eye", "", "body_chest2 body_uwagi2",
                                "body_leg2", "body_arm2", "head_neck", "body_leg2", female=True),
    "goldberg_rigged": Target("goldberg", "Goldberg", "goldberg-highpoly.glb", "goldberg_",
                              "head", "eye_l eye_r", "teeth", "torso", "trunks waist",
                              "upperarm_l upperarm_r", "head", "leg_l leg_r",
                              "elbow_pad_l elbow_pad_r knee_pad_l knee_pad_r"),
}


def check_sources():
    actual = {p.name for p in MODELS.glob("*-highpoly.glb")}
    expected = {s.filename for s in TARGETS.values()}
    if len(expected) != len(TARGETS) or len({s.id for s in TARGETS.values()}) != len(TARGETS):
        raise ValueError("High-poly sources and roster IDs must be unique")
    if actual != expected:
        raise ValueError(f"Unmapped high-poly GLBs: {actual-expected}. Missing GLBs: {expected-actual}")


def install_targets(manifest, slugs=TARGETS):
    """Replace the active reference in place, keeping legacy morph IDs for old saves."""
    rows = {r["id"]: r for r in manifest["calibrationRoster"]}
    for slug in slugs:
        spec = TARGETS[slug]
        morph = slug + "_exact"
        for part in ("body", "head"):
            entries = manifest[part + "Morphs"]
            if not any(e["id"] == morph for e in entries):
                entries.append(dict(id=morph, label=f"{spec.label} (Exact High-Poly Fit)",
                                    file=f"morphs/{part}/{morph}.json", female=spec.female))
        if rows.get(spec.id, {}).get("morph") != morph:
            rows[spec.id] = dict(id=spec.id, label=spec.label, morph=morph,
                                 sex="female" if spec.female else "male", source="high-poly")
    manifest["calibrationRoster"] = list(rows.values())
