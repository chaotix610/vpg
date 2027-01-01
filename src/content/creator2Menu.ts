/**
 * The 17-category APPEARANCE menu of HD Character Creator 2 for wrestlers on the unified
 * base meshes. Pure, so that every path and slider can be checked in Node.
 *
 * Category ids are the ones Creator Parts 2 files parts under (`data/creator/menus.json`);
 * names, order and submenus are this creator's own. Both columns are as long as the shared
 * ones, so `moveAppearanceFocus` works for either layout.
 */

import type { UnifiedSex } from "./creator2Unified";
import type { UnifiedSliderKey } from "./creator2Sliders";

/** Options and colours the screen builds itself. */
export type UnifiedMenuOption =
  | "base"
  | "build"
  | "skinColor"
  | "sculpt"
  | "bodySculpt"
  | "headMorph"
  | "faceSkin"
  | "hair"
  | "frontHair"
  | "hairColor"
  | "eyeType"
  | "eyeColor"
  | "eyelashes"
  | "eyelashesColor"
  | "eyebrows"
  | "eyebrowsColor"
  | "makeup"
  | "mouthColor"
  | "facialHair"
  | "facepaint"
  | "hat"
  | "clothing"
  | "tattoos"
  | "preview"
  | "entranceAttire"
  | "entranceProps";

export interface UnifiedMenuSlider {
  readonly key: UnifiedSliderKey;
  readonly label: string;
}

export type UnifiedMenuItem =
  | { readonly slider: UnifiedMenuSlider }
  | { readonly option: UnifiedMenuOption }
  | { readonly menu: UnifiedMenu };

export interface UnifiedMenu {
  readonly id: string;
  readonly label: string;
  /** Name on the female base, where it differs. */
  readonly femaleLabel?: string;
  readonly items: readonly UnifiedMenuItem[];
}

export interface UnifiedCategory extends UnifiedMenu {
  readonly column: "left" | "right";
  readonly camera: "body" | "face";
  readonly gapBefore?: boolean;
}

const slider = (key: UnifiedSliderKey, label: string): UnifiedMenuItem => ({ slider: { key, label } });
const option = (name: UnifiedMenuOption): UnifiedMenuItem => ({ option: name });
const menu = (id: string, label: string, items: readonly UnifiedMenuItem[], femaleLabel?: string): UnifiedMenuItem => ({
  menu: { id, label, items, ...(femaleLabel ? { femaleLabel } : {}) },
});

type BodyRegion = "neck" | "chest" | "shoulders" | "abdomen" | "arms" | "hands" | "legs" | "feet" | "head";
const hwd = (region: BodyRegion): UnifiedMenuItem[] => [
  slider(`${region}Height`, "HEIGHT"),
  slider(`${region}Width`, "WIDTH"),
  slider(`${region}Depth`, "DEPTH"),
];

const LEFT: ReadonlyArray<Omit<UnifiedCategory, "column">> = [
  {
    id: "body",
    label: "BODY",
    camera: "body",
    items: [
      option("base"),
      option("build"),
      option("bodySculpt"),
      slider("height", "HEIGHT"),
      menu("shape", "SHAPE", [
        slider("muscleDefinition", "MUSCLE DEFINITION"),
        menu("neck", "NECK", hwd("neck")),
        menu("chest", "CHEST", hwd("chest"), "BREASTS"),
        menu("shoulders", "SHOULDERS", hwd("shoulders")),
        menu("abdomen", "ABDOMEN", hwd("abdomen")),
        menu("waist", "WAIST", [slider("waistWidth", "WIDTH"), slider("waistDepth", "DEPTH")]),
        menu("arms", "ARMS", hwd("arms")),
        menu("hands", "HANDS", hwd("hands")),
        menu("legs", "LEGS", hwd("legs")),
        menu("feet", "FEET", hwd("feet")),
      ]),
      option("skinColor"),
    ],
  },
  {
    id: "head",
    label: "HEAD",
    camera: "face",
    items: [
      option("sculpt"),
      option("headMorph"),
      menu("head-shape", "HEAD SHAPE", hwd("head")),
      menu("forehead", "FOREHEAD SHAPE", [
        slider("foreheadSize", "SIZE"),
        slider("foreheadHeight", "HEIGHT"),
        slider("foreheadWidth", "WIDTH"),
        slider("foreheadDepth", "DEPTH"),
      ]),
    ],
  },
  { id: "hair", label: "HAIR", camera: "face", items: [option("hair"), option("frontHair"), option("hairColor")] },
  {
    id: "face",
    label: "FACE",
    camera: "face",
    items: [
      option("sculpt"),
      option("faceSkin"),
      menu("face-shape", "FACE SHAPE", [
        slider("faceSize", "SIZE"),
        slider("faceHeight", "HEIGHT"),
        slider("faceWidth", "WIDTH"),
        slider("faceDepth", "DEPTH"),
      ]),
      menu("eyes", "EYES", [
        menu("eye-shape", "SHAPE", [
          slider("eyeSize", "SIZE"),
          slider("eyeHeight", "HEIGHT"),
          slider("eyeWidth", "WIDTH"),
          slider("eyeYAxis", "Y-AXIS"),
          slider("eyeXAxis", "X-AXIS"),
          slider("eyeDepth", "DEPTH"),
          slider("eyeAngle", "ANGLE"),
        ]),
        option("eyeType"),
        option("eyeColor"),
        menu("eyelashes", "EYELASHES", [option("eyelashes"), option("eyelashesColor")]),
        menu("eyebrows", "EYEBROWS", [option("eyebrows"), option("eyebrowsColor")]),
        option("makeup"),
      ]),
      menu("nose", "NOSE", [
        menu("nose-shape", "SHAPE", [
          slider("noseSize", "SIZE"),
          slider("noseHeight", "HEIGHT"),
          slider("noseWidth", "WIDTH"),
          slider("noseLength", "LENGTH"),
          slider("nostrilHeight", "NOSTRIL HEIGHT"),
          slider("nostrilWidth", "NOSTRIL WIDTH"),
          slider("noseDepth", "DEPTH"),
          slider("noseAngle", "ANGLE"),
        ]),
      ]),
      menu("cheeks", "CHEEKS", [
        menu("cheek-shape", "SHAPE", [
          slider("cheeksSize", "SIZE"),
          slider("cheeksXAxis", "X-AXIS"),
          slider("cheeksYAxis", "Y-AXIS"),
          slider("cheeksDepth", "DEPTH"),
        ]),
      ]),
      menu("mouth", "MOUTH", [
        menu("mouth-shape", "SHAPE", [
          slider("mouthHeight", "HEIGHT"),
          slider("mouthThickness", "THICKNESS"),
          slider("mouthWidth", "WIDTH"),
          slider("mouthDepth", "DEPTH"),
          slider("mouthUpperLip", "UPPER LIP"),
          slider("mouthLowerLip", "LOWER LIP"),
          slider("mouthAngle", "ANGLE"),
        ]),
        option("mouthColor"),
      ]),
      menu("jaw", "JAW", [
        menu("jaw-shape", "SHAPE", [
          slider("jawHeight", "HEIGHT"),
          slider("jawWidth", "WIDTH"),
          slider("jawDepth", "DEPTH"),
          slider("jawOutline", "OUTLINE"),
          slider("jawUpperLine", "UPPER LINE"),
          slider("jawThickness", "THICKNESS"),
        ]),
      ]),
      menu("ears", "EARS", [
        slider("earsSize", "SIZE"),
        slider("earsAngle1", "ANGLE 1"),
        slider("earsAngle2", "ANGLE 2"),
        slider("earsAngle3", "ANGLE 3"),
      ]),
    ],
  },
  { id: "facial_hair", label: "FACIAL HAIR", camera: "face", items: [option("facialHair")] },
  { id: "masks_etc", label: "MASKS / FACEPAINT", camera: "face", items: [option("facepaint"), option("clothing")] },
  { id: "hats_caps", label: "HATS / CAPS", camera: "face", items: [option("hat")] },
  { id: "ring_attire", label: "LOWER BODY ATTIRE", camera: "body", items: [option("clothing")] },
  { id: "upper_body", label: "UPPER BODY ATTIRE", camera: "body", items: [option("clothing")] },
];

const RIGHT: ReadonlyArray<Omit<UnifiedCategory, "column">> = [
  { id: "tattoo", label: "TATTOO", camera: "body", items: [option("tattoos")] },
  { id: "gloves", label: "GLOVES", camera: "body", items: [option("clothing")] },
  { id: "wristband", label: "WRIST BAND", camera: "body", items: [option("clothing")] },
  { id: "elbow_pad", label: "ELBOW PAD", camera: "body", items: [option("clothing")] },
  { id: "knee_pad", label: "KNEE PAD", camera: "body", items: [option("clothing")] },
  { id: "feet", label: "FEET", camera: "body", items: [option("clothing")] },
  {
    id: "entrance_attire",
    label: "ENTRANCE ATTIRE",
    camera: "body",
    gapBefore: true,
    items: [option("preview"), option("entranceAttire")],
  },
  { id: "weapons_props", label: "ENTRANCE PROPS", camera: "body", items: [option("preview"), option("entranceProps")] },
];

export const UNIFIED_LEFT_CATEGORIES: readonly UnifiedCategory[] = LEFT.map((c) => ({ ...c, column: "left" }));
export const UNIFIED_RIGHT_CATEGORIES: readonly UnifiedCategory[] = RIGHT.map((c) => ({ ...c, column: "right" }));
export const UNIFIED_CATEGORIES: readonly UnifiedCategory[] = [...UNIFIED_LEFT_CATEGORIES, ...UNIFIED_RIGHT_CATEGORIES];

export function menuLabel(m: UnifiedMenu, sex: UnifiedSex): string {
  return (sex === "female" && m.femaleLabel) || m.label;
}

/** The category and the submenus opened in it, outermost first. Stops at an unknown id. */
export function resolveMenuPath(categoryId: string, path: readonly string[]): UnifiedMenu[] {
  const category = UNIFIED_CATEGORIES.find((c) => c.id === categoryId);
  if (!category) return [];
  const out: UnifiedMenu[] = [category];
  for (const id of path) {
    const next = out[out.length - 1].items.flatMap((i) => ("menu" in i && i.menu.id === id ? [i.menu] : []))[0];
    if (!next) break;
    out.push(next);
  }
  return out;
}

/** Every slider in a menu and the menus below it, in screen order. */
export function menuSliders(m: UnifiedMenu): UnifiedSliderKey[] {
  return m.items.flatMap((i) => ("slider" in i ? [i.slider.key] : "menu" in i ? menuSliders(i.menu) : []));
}
