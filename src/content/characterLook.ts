import type { CatalogOption, CreatorCatalog } from "./creatorCatalog";
import { partAssetKey, WEAPON_FIELD, type PartAssets, type PartMesh, type PartTexture } from "./creatorPartAssets.ts";
import type { AkiBoneSpec, Vec3 } from "./vpgRig";

/**
 * Pure modular character look rules, attire planning, indexed-PNG decoding,
 * and N64 palette-index slot tile composition.
 *
 * Adapted into strongly-typed TypeScript from the reference proof of concept
 * (rom-look.js + compose-core.js + data.js height/weight rules), kept free of
 * Babylon and DOM dependencies so it can run identically in browser and Node tests.
 */

// ------------------------------------------------------------------ manifest & document types

export type WrapMode = "mirror" | "repeat" | "clamp";

export interface ManifestSkeleton {
  readonly unit: number;
  readonly floor: number;
  readonly bones: readonly AkiBoneSpec[];
  readonly links: readonly (readonly [string, string])[];
  readonly headCenter: Vec3;
  readonly boneOrder: readonly string[];
  readonly seams: Readonly<Record<string, readonly [number, number]>>;
}

export interface ManifestModelEntry {
  readonly src: string;
  readonly node: string;
  readonly vertices: number;
  readonly faces: number;
  readonly influence: number;
}

export interface ManifestHdPictureEntry {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly source: "extracted" | "synthesized" | "upscaled";
  readonly baseSkin?: number;
  readonly baseHair?: number;
  readonly baseColours?: readonly [number, number];
}

export interface ManifestPictureEntry {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly format: "ci4" | "ci8";
  readonly bytes: number;
  readonly wrap?: readonly [WrapMode, WrapMode];
  readonly preview?: number;
  readonly roles?: readonly string[];
  readonly hd?: ManifestHdPictureEntry;
}

export interface LookFieldSpec {
  readonly name: string;
  readonly label: string;
  readonly group: string;
  readonly kind: "build" | "style" | "colour";
  readonly first: number;
  readonly last: number;
  readonly noneAtZero?: boolean;
  readonly swatch?: "skin" | "hair" | "costume";
  readonly wide?: boolean;
  readonly female?: { readonly first: number; readonly last: number };
}

export interface ManifestStyleEntry {
  readonly textures: readonly number[];
  readonly extras: number;
  readonly special?: number;
}

export interface CharacterManifest {
  readonly version: number;
  readonly kind: "rom";
  readonly skeleton: ManifestSkeleton;
  readonly slots: {
    readonly count: number;
    readonly extrasFirst: number;
    readonly names: readonly (string | null)[];
    readonly bones: readonly (number | null)[];
  };
  readonly colours: {
    readonly costume: readonly (readonly number[])[];
  };
  readonly swatches: {
    readonly costume: readonly (string | null)[];
    readonly skin: readonly string[];
    readonly hair: readonly string[];
  };
  readonly pictures: Readonly<Record<string, ManifestPictureEntry>>;
  readonly palettes: string;
  readonly models: Readonly<Record<string, ManifestModelEntry>>;
  readonly hd?: {
    readonly scale: number;
    readonly dir: string;
    readonly count: number;
    readonly extracted: number;
    readonly synthesized: number;
    readonly upscaled: number;
  };
  readonly rules: {
    readonly womenRingFrom: number;
    readonly womenUpperDefault: number;
    readonly entranceDropsUpper: number;
    readonly hatsAllowed: readonly number[];
    readonly coversWaist: readonly number[];
    readonly entranceBeforeHair: readonly number[];
    readonly hairLimit: number;
    readonly faceLimit: number;
    readonly faceRowsBelow: number;
    readonly entranceHatFrom: number;
    readonly entranceHatBase: number;
    readonly skinTone: readonly number[];
    readonly layerColours: number;
    readonly costumeShades: number;
    readonly costumeColours: number;
    readonly rampMasks: readonly number[];
    readonly rampShifts: readonly number[];
  };
  readonly tables: {
    readonly typeToSet: readonly number[];
    readonly typeToSkin: readonly number[];
    readonly femaleFromSet: number;
    readonly slotOfPosition: readonly number[];
    readonly bodySets: readonly (readonly number[])[];
    readonly skinSets: readonly (readonly number[])[];
    readonly loaded: readonly number[];
    readonly layered: readonly number[];
    readonly bands: {
      readonly facialHair: number;
      readonly tattoo: number;
      readonly ring: number;
      readonly upper: number;
      readonly wristbands: number;
      readonly boots: number;
      readonly mask: number;
      readonly elbows: number;
      readonly knees: number;
      readonly gloves: number;
      readonly entrance: number;
      readonly hair: number;
      readonly hat: number;
    };
    readonly head: {
      readonly neck: { readonly model: number; readonly pixels: number };
      readonly male: { readonly palette: number; readonly pixels: number };
      readonly female: { readonly palette: number; readonly pixels: number };
      readonly lists: {
        readonly male: readonly (readonly (readonly [number, number])[])[];
        readonly female: readonly (readonly (readonly [number, number])[])[];
      };
      readonly facePalettes: readonly number[];
    };
    readonly hair: {
      readonly slots: readonly number[];
      readonly lists: readonly (readonly number[])[];
      readonly front: readonly number[];
      readonly frontLimit: readonly number[];
      readonly palettes: readonly number[];
    };
    readonly hats: {
      readonly last: number;
      readonly slot: number;
      readonly slots: readonly number[];
      readonly shapes: readonly (readonly number[])[];
      readonly hairs: readonly (readonly number[])[];
      readonly kinds: readonly number[];
      readonly models: Readonly<Record<string, readonly [number, number, number]>>;
      readonly textures: readonly (readonly number[])[];
    };
    readonly extras: {
      readonly first: number;
      readonly limit: number;
      readonly slots: readonly number[];
      readonly groups: readonly number[];
      readonly codes: Readonly<Record<string, readonly number[]>>;
      readonly models: Readonly<Record<string, readonly (readonly number[])[]>>;
      readonly counts: Readonly<Record<string, number>>;
      readonly palettes: readonly (readonly number[])[];
    };
    readonly ring: {
      readonly limit: number;
      readonly kinds: readonly number[];
      readonly models: Readonly<Record<string, readonly (readonly number[])[]>>;
      readonly modelSlots: readonly number[];
      readonly textureSlots: readonly number[];
      readonly styles: readonly ManifestStyleEntry[];
    };
    readonly upper: {
      readonly limit: number;
      readonly kinds: readonly number[];
      readonly womenRingTop: readonly number[];
      readonly models: Readonly<Record<string, readonly (readonly number[])[]>>;
      readonly modelSlots: readonly number[];
      readonly textureSlots: readonly number[];
      readonly styles: readonly ManifestStyleEntry[];
    };
    readonly entrance: {
      readonly limit: number;
      readonly kinds: readonly number[];
      readonly models: Readonly<Record<string, readonly (readonly number[])[]>>;
      readonly slots: readonly number[];
      readonly styles: readonly ManifestStyleEntry[];
    };
    readonly gloves: {
      readonly last: number;
      readonly column: readonly number[];
      readonly models: readonly (readonly (readonly number[])[])[];
      readonly modelSlots: readonly number[];
      readonly textures: readonly (readonly number[])[];
      readonly textureSlots: readonly number[];
    };
    readonly elbows: {
      readonly last: number;
      readonly left: readonly number[];
      readonly right: readonly number[];
      readonly textures: readonly (readonly number[])[];
    };
    readonly knees: {
      readonly last: number;
      readonly left: readonly number[];
      readonly right: readonly number[];
      readonly textures: readonly (readonly number[])[];
    };
    readonly tattoos: {
      readonly last: number;
      readonly slots: readonly number[];
      readonly textures: readonly (readonly number[] | null)[];
    };
    readonly wristbands: {
      readonly last: number;
      readonly slots: readonly (readonly number[])[];
      readonly textures: readonly (readonly number[])[];
    };
    readonly boots: {
      readonly limit: number;
      readonly column: readonly number[];
      readonly kinds: readonly number[];
      readonly models: Readonly<Record<string, readonly (readonly number[])[]>>;
      readonly modelSlots: readonly number[];
      readonly textures: readonly (readonly number[])[];
      readonly textureSlots: readonly number[];
    };
    readonly facialHair: {
      readonly last: number;
      readonly pictures: readonly number[];
      readonly faceRows: readonly number[];
      readonly hairRows: readonly number[];
    };
    readonly masks: {
      readonly last: number;
      readonly slots: readonly number[];
      readonly textures: readonly (readonly number[])[];
      readonly faceRows: readonly number[];
      readonly maskRows: readonly number[];
    };
    readonly order: {
      readonly upperClass: readonly number[];
      readonly ringClass: readonly number[];
      readonly table: readonly number[];
      readonly rows: readonly (readonly number[])[];
    };
  };
  readonly fields: readonly LookFieldSpec[];
}

export interface CostumeFieldValue {
  label: string;
  group: string;
  value: number;
  partId?: string;
  display?: string;
  range?: [number, number];
  colour?: string | null;
}

export interface WrestlerCostume {
  costume?: number;
  rosterIndex?: number | null;
  female?: boolean;
  costumeSet?: number;
  portrait?: number | null;
  palette?: number | null;
  fields: Record<string, CostumeFieldValue>;
}

export interface WrestlerParam {
  index: number;
  name: string;
  label: string | null;
  value: number;
  min: number;
  max: number;
}

export interface WrestlerAttributes {
  speed: number;
  specificWeapon?: number;
  weaponPart?: string;
  attack: {
    head: number;
    body: number;
    arms: number;
    legs: number;
    flying: number;
  };
  defence: {
    head: number;
    body: number;
    arms: number;
    legs: number;
    flying: number;
  };
}

export interface WrestlerProfile {
  fullName: string;
  shortName: string;
  ringName: string | null;
  height: string;
  weight: string;
  heightRaw: number;
  weightRaw: number;
  themeSong?: unknown;
  entranceVideo?: unknown;
  profileIndex?: number | null;
  rating?: number | null;
  attributes: WrestlerAttributes;
  style?: { index: number; name: string };
  partner?: string | null;
  rivals?: string[];
  allParams?: WrestlerParam[];
}

export interface WrestlerDocument {
  id: string;
  rosterIndex?: number | null;
  costumeIndices?: number[];
  profile: WrestlerProfile;
  moveset?: unknown;
  /** move_id from data/combat/MOVES.json by slot number (1–291), from the roster file. */
  moves?: Record<string, string>;
  look: {
    costumes: WrestlerCostume[];
  };
  source?: Record<string, unknown>;
}

export interface WrestlerSummary {
  readonly id: string;
  readonly rosterIndex: number | null;
  readonly fullName: string;
  readonly shortName: string;
  readonly ringName: string | null;
  readonly heightRaw: number;
  readonly weightRaw: number;
  readonly costumeCount: number;
  readonly bodyTypes: readonly number[];
  readonly custom?: boolean;
  readonly edited?: boolean;
}

// ------------------------------------------------------------------ height & weight helpers

export const HEIGHT_CLASSES: Readonly<Record<number, string>> = {
  36: "Short (class)",
  37: "Medium (class)",
  38: "Tall (class)",
  39: "Tall, shown fake",
};

export const WEIGHT_CLASSES: Readonly<Record<number, string>> = {
  500: "Light heavy",
  501: "Heavy",
  502: "Super heavy",
  503: "400 lb, shown fake",
};

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

export function heightText(raw: number): string {
  if (raw in HEIGHT_CLASSES) return HEIGHT_CLASSES[raw].replace(" (class)", "").toLowerCase();
  const inches = 60 + Number(raw);
  return `${Math.floor(inches / 12)}'${inches % 12}"`;
}

export function heightInches(raw: number): number {
  const byClass: Record<number, number> = { 36: 67, 37: 73, 38: 78, 39: 79 };
  return byClass[raw] ?? 60 + Number(raw);
}

/** Uniform visual scale factor applied to the VPG character root for a given heightRaw. */
export function heightScaleFor(heightRaw: number): number {
  return clamp(heightInches(heightRaw) / 73, 0.82, 1.25);
}

export function weightText(raw: number): string {
  if (raw in WEIGHT_CLASSES) return WEIGHT_CLASSES[raw].toLowerCase();
  return `${Number(raw) + 100} lb`;
}

export function weightPounds(raw: number): number {
  const byClass: Record<number, number> = { 500: 230, 501: 290, 502: 380, 503: 400 };
  return byClass[raw] ?? Number(raw) + 100;
}

// ------------------------------------------------------------------ attire planning

const signed = (value: number): number => (value << 24) >> 24;

export interface SlotSpec {
  model: number;
  pixels: number;
  palette: number;
  colours: [number, number];
  modelFields?: readonly string[];
  textureField?: string;
}

export interface LayerSlotEntry {
  slot: number;
  texture: number;
  colours: [number, number];
  /** Rows of the tile above this one stay as they are. */
  firstRow?: number;
}

export interface CostumePlan {
  slots: SlotSpec[];
  layers: {
    hair?: LayerSlotEntry[];
    hats?: LayerSlotEntry[];
    entranceHat?: LayerSlotEntry[];
    ring?: LayerSlotEntry[];
    upper?: LayerSlotEntry[];
    entrance?: LayerSlotEntry[];
    gloves?: LayerSlotEntry[];
    elbowLeft?: LayerSlotEntry[] | null;
    elbowRight?: LayerSlotEntry[] | null;
    kneeLeft?: LayerSlotEntry[] | null;
    kneeRight?: LayerSlotEntry[] | null;
    tattoo?: LayerSlotEntry[];
    wristbands?: LayerSlotEntry[][];
    boots?: LayerSlotEntry[];
    masks?: LayerSlotEntry[];
  };
  skin: number;
  tone: number;
  hairColour: number;
  hatsAllowed: boolean;
  entrance: number;
  entranceBeforeHair: number;
  facial: { pixels: number; palette: number; offset: number } | null;
  frontHair: { pixels: number; palette: number } | null;
  maskOffset: number;
  steps: number[];
  extrasCodes: number[];
  set: number;
  skinSet: number;
  female: boolean;
  ring: number;
  upper: number;
  swaps: string[];
  entranceHat: boolean;
  hatBlocked: boolean;
  assets?: Readonly<Record<string, PartAssets>>;
}

export interface DressedSlot {
  slot: number;
  bone: number;
  model: number;
  pixels: number;
  palette: number;
  mesh?: PartMesh;
}

export interface DrawnLayerInfo {
  field: string;
  label: string;
  slots: string[];
  option: string;
  src: string;
}

export interface CostumeRecipe {
  record: Record<string, number>;
  plan: CostumePlan;
  dressed: DressedSlot[];
  build: number;
  set: number;
  setName: string;
  female: boolean;
  swaps: { field: string; swap: string }[];
  layers: DrawnLayerInfo[];
  notes: string[];
  entrance: boolean;
  prop?: { mesh: PartMesh; texture?: PartTexture };
  /** HD creator only: sculpted pieces that are worn beside the plan's parts, or instead of them. */
  hd?: HdLook;
}

/** Keys in `sculpted/heads.json` and `sculpted/bodies.json`. A hairstyle the first does not have means a bald head. */
export interface HdLook {
  /** Bends the plan's parts, which are those of the default women's build, onto another body. */
  readonly body?: string;
  /** Replaces the plan's neck, head and face. */
  readonly head?: string;
  /** The plan has the barest original head when this is set. */
  readonly hair?: string;
  /** Model of the bare original head that wears the hair. Some hats bring a larger head of their own. */
  readonly skull?: number;
  readonly beard?: string;
  /** Hex colour of the hair. */
  readonly hairColour: string;
}

/** Painted on the original heads, so sculpted heads have their own instead. */
const PAINTED_ON_HEADS = new Set(["face_number", "front_hair", "facial_hair"]);
/** The original hairstyles with the least hair modelled into the head. Hair of the HD creator is fitted to these. */
const BARE_HAIR = { male: 0, female: 22 } as const;

/** Women's heads take the skin beside the neck from the tile's top rows, which men's hats are painted over. */
const WOMEN_CROWN_ROW = 5;

const layerList = (
  list: readonly number[] | undefined | null,
  slots: readonly number[],
  colours: [number, number],
): LayerSlotEntry[] => slots.map((slot, position) => ({ slot, texture: list?.[position] ?? 0, colours }));

/** Computes every active slot model, texture and colour layer for one costume record. */
export function planCostume(
  manifest: CharacterManifest,
  record: Readonly<Record<string, number>>,
  options: { entrance?: boolean } = {},
): CostumePlan {
  const t = manifest.tables;
  const rules = manifest.rules;
  const slots: SlotSpec[] = Array.from({ length: manifest.slots.count }, () => ({
    model: 0,
    pixels: 0,
    palette: 0,
    colours: [0, 0],
  }));
  const layers: CostumePlan["layers"] = {};

  const skin = record.skin_color < 8 ? record.skin_color : 0;
  const hairColour = record.hair_color < 8 ? record.hair_color : 0;
  const bodyType = signed(record.body_type);
  const set = t.typeToSet[bodyType] ?? 0;
  const skinSet = t.typeToSkin[bodyType] ?? 0;
  const female = set >= t.femaleFromSet;
  const sex = female ? "female" : "male";

  const ring = record.ring_attire < t.ring.limit ? record.ring_attire : 0;
  let upper = record.upper_attire < t.upper.limit ? record.upper_attire : 0;
  if (female && upper === 0 && (ring < rules.womenRingFrom || t.upper.womenRingTop[ring] === 0)) {
    upper = rules.womenUpperDefault;
  }

  const entrance = options.entrance && record.entrance_attire < t.entrance.limit ? record.entrance_attire : 0;
  if (entrance === rules.entranceDropsUpper) upper = 0;
  const hatsAllowed = rules.hatsAllowed[entrance] ?? 1;
  const coversWaist = rules.coversWaist[entrance] ?? 0;

  if (record.hair_type < rules.hairLimit) {
    layers.hair = layerList(t.hair.lists[record.hair_type], t.hair.slots, [record.hair_color, 0]);
  }

  const parts = t.bodySets[set];
  const skins = t.skinSets[skinSet];
  for (let position = 0; position < t.slotOfPosition.length; position += 1) {
    const slot = t.slotOfPosition[position];
    const part = parts[position];
    const palette = skins[position];
    if (part) Object.assign(slots[slot], { model: part, modelFields: ["body_type"] });
    if (palette) {
      Object.assign(slots[slot], { palette, pixels: palette + 1, colours: [record.skin_color, 0], textureField: "body_type" });
    }
  }

  Object.assign(slots[4], { model: t.head.neck.model, pixels: t.head.neck.pixels, palette: t.head[sex].palette, modelFields: ["body_type"], textureField: "body_type" });
  Object.assign(slots[5], { palette: t.head[sex].palette, pixels: t.head[sex].pixels, textureField: "head_shape" });

  const placeHat = (index: number, colours: [number, number], field: string): LayerSlotEntry[] => {
    const shape = t.hats.shapes[female ? 1 : 0][signed(record.head_shape)];
    const hair = t.hats.hairs[female ? 1 : 0][signed(record.hair_type)];
    const kind = t.hats.kinds[index];
    const [hatModel, headModel, faceModel] = t.hats.models[`${kind}/${shape}/${hair}`] ?? [0, 0, 0];
    Object.assign(slots[t.hats.slot], { model: hatModel, modelFields: [field] });
    Object.assign(slots[5], { model: headModel, modelFields: [field, "head_shape", "hair_type"] });
    Object.assign(slots[20], { model: faceModel, modelFields: [field, "head_shape", "hair_type"] });
    const list = layerList(t.hats.textures[index], t.hats.slots, colours);
    return female ? list.map((entry) => (entry.slot === 5 ? { ...entry, firstRow: WOMEN_CROWN_ROW } : entry)) : list;
  };

  const hat = record.hats_caps;
  if (hat >= 1 && hat <= t.hats.last && hatsAllowed) {
    layers.hats = placeHat(hat - 1, [record.hats_caps_color, 0], "hats_caps");
  } else {
    const [head, face] = t.head.lists[sex][signed(record.head_shape)]?.[signed(record.hair_type)] ?? [0, 0];
    Object.assign(slots[5], { model: head, modelFields: ["head_shape", "hair_type"] });
    Object.assign(slots[20], { model: face, modelFields: ["head_shape", "hair_type"] });
  }

  if (record.face_number < rules.faceLimit) {
    const palette = t.head.facePalettes[record.face_number];
    Object.assign(slots[20], { pixels: palette + 1, palette, textureField: "face_number" });
  }

  const extrasCodes = [0, 0, 0];
  const extras = (colours: [number, number], kind: number, field: string) => {
    if (kind === 0 || kind >= t.extras.limit) return;
    const group = t.extras.groups[kind];
    const codes = t.extras.codes[String(group)];
    const models = t.extras.models[String(group)][set];
    const count = t.extras.counts[String(group)];
    const palettes = t.extras.palettes[kind];
    for (let index = 0; index < count; index += 1) {
      const code = codes[index];
      const position = (code << 16) >> 28;
      extrasCodes[position] = code;
      if (coversWaist && position === 0) continue;
      Object.assign(slots[t.extras.first + position], {
        model: models[index],
        palette: palettes[index],
        pixels: palettes[index] + 1,
        colours,
        modelFields: [field],
        textureField: field,
      });
    }
  };

  const swaps: string[] = [];
  const replaceModels = (field: string, list: readonly number[] | undefined, targets: readonly number[]) => {
    if (!list) return;
    let changed = false;
    targets.forEach((slot, position) => {
      const model = list[position];
      if (model) {
        slots[slot].model = model;
        slots[slot].modelFields = [field];
        changed = true;
      }
    });
    if (changed) swaps.push(field);
  };

  const ringKind = t.ring.kinds[ring];
  replaceModels("ring_attire", t.ring.models[String(ringKind)]?.[set], t.ring.modelSlots);
  const ringStyle = t.ring.styles[ring];
  layers.ring = layerList(ringStyle.textures, t.ring.textureSlots, [record.ring_attire_color_1, record.ring_attire_color_2]);
  extras([record.ring_attire_color_1, record.ring_attire_color_2], ringStyle.extras, "ring_attire");

  const upperKind = t.upper.kinds[upper];
  if (upper) {
    replaceModels("upper_attire", t.upper.models[String(upperKind)]?.[set], t.upper.modelSlots);
    const style = t.upper.styles[upper];
    layers.upper = layerList(style.textures, t.upper.textureSlots, [record.upper_attire_color_1, record.upper_attire_color_2]);
    extras([record.upper_attire_color_1, record.upper_attire_color_2], style.extras, "upper_attire");
  }

  let entranceHat = false;
  if (entrance) {
    const kind = t.entrance.kinds[entrance];
    replaceModels("entrance_attire", t.entrance.models[String(kind)]?.[set], t.entrance.slots);
    const style = t.entrance.styles[entrance];
    const colours: [number, number] = [record.entrance_attire_color_1, record.entrance_attire_color_2];
    layers.entrance = layerList(style.textures, t.entrance.slots, colours);
    extras(colours, style.extras, "entrance_attire");
    if ((style.special ?? 0) >= rules.entranceHatFrom) {
      layers.entranceHat = placeHat((style.special ?? 0) - rules.entranceHatBase, colours, "entrance_attire");
      entranceHat = true;
    }
  }

  if (record.gloves >= 1 && record.gloves <= t.gloves.last) {
    replaceModels("gloves", t.gloves.models[record.gloves]?.[t.gloves.column[set]], t.gloves.modelSlots);
    layers.gloves = layerList(t.gloves.textures[record.gloves], t.gloves.textureSlots, [record.gloves_color, 0]);
  }

  const pads = (
    value: number,
    part: { last: number; textures: readonly (readonly number[])[] },
    slotsAt: readonly number[],
    colour: number,
  ): LayerSlotEntry[] | null =>
    value >= 1 && value <= part.last ? layerList(part.textures[value], slotsAt, [colour, 0]) : null;

  layers.elbowLeft = pads(record.left_elbow_pad, t.elbows, t.elbows.left, record.left_elbow_pad_color);
  layers.elbowRight = pads(record.right_elbow_pad, t.elbows, t.elbows.right, record.right_elbow_pad_color);
  layers.kneeLeft = pads(record.left_knee_pad, t.knees, t.knees.left, record.left_knee_pad_color);
  layers.kneeRight = pads(record.right_knee_pad, t.knees, t.knees.right, record.right_knee_pad_color);

  if (record.tattoo >= 1 && record.tattoo <= t.tattoos.last && t.tattoos.textures[record.tattoo]) {
    layers.tattoo = layerList(t.tattoos.textures[record.tattoo], t.tattoos.slots, [0, 0]);
  }

  if (record.wristband >= 1 && record.wristband <= t.wristbands.last) {
    const band = layerList(t.wristbands.textures[record.wristband], t.wristbands.slots[1], [record.wristband_color, 0]);
    layers.wristbands = t.wristbands.slots.map((list) => list.map((slot, position) => ({ ...band[position], slot })));
  }

  if (record.boots < t.boots.limit) {
    const kind = t.boots.kinds[record.boots];
    if (kind) replaceModels("boots", t.boots.models[String(kind)]?.[t.boots.column[set]], t.boots.modelSlots);
    layers.boots = layerList(t.boots.textures[signed(record.boots)], t.boots.textureSlots, [
      record.boots_color_1,
      record.boots_color_2,
    ]);
  }

  const face = signed(record.face_number);
  const tone = rules.skinTone[skin];
  let facial: CostumePlan["facial"] = null;
  if (record.facial_hair >= 1 && record.facial_hair <= t.facialHair.last) {
    const pixels = t.facialHair.pictures[record.facial_hair];
    const offset =
      face < rules.faceRowsBelow ? signed(t.facialHair.faceRows[face] - t.facialHair.hairRows[record.facial_hair]) : 0;
    facial = { pixels, palette: pixels + tone, offset };
  }

  let maskOffset = 0;
  if (record.masks_etc >= 1 && record.masks_etc <= t.masks.last) {
    layers.masks = layerList(t.masks.textures[record.masks_etc], t.masks.slots, [0, 0]);
    if (face < rules.faceRowsBelow && t.masks.maskRows[record.masks_etc] >= 0) {
      maskOffset = signed(t.masks.faceRows[face] - t.masks.maskRows[record.masks_etc]);
    }
  }

  const front = signed(record.front_hair);
  const frontLimit = t.hair.frontLimit[signed(record.hair_type)] ?? 0;
  const frontHair =
    front >= 0 && front < frontLimit ? { pixels: t.hair.front[front], palette: t.hair.palettes[hairColour] } : null;

  const orderRow = t.order.table[6 * t.order.upperClass[upperKind] + t.order.ringClass[ringKind]];
  const steps = [...t.order.rows[orderRow]];
  const entranceBeforeHair = rules.entranceBeforeHair[entrance];

  return {
    slots,
    layers,
    skin,
    tone,
    hairColour,
    hatsAllowed: Boolean(hatsAllowed) && Boolean(layers.hats),
    entrance,
    entranceBeforeHair,
    facial,
    frontHair,
    maskOffset,
    steps,
    extrasCodes,
    set,
    skinSet,
    female,
    ring,
    upper,
    swaps,
    entranceHat,
    hatBlocked: hat >= 1 && hat <= t.hats.last && !hatsAllowed,
  };
}

/** Active slots that have a model to draw, along with their AKI bone index. */
export function dressedSlots(manifest: CharacterManifest, plan: CostumePlan): DressedSlot[] {
  const first = manifest.slots.extrasFirst;
  const bones = manifest.slots.bones;
  const entries: DressedSlot[] = [];
  for (let slot = 1; slot < manifest.slots.count; slot += 1) {
    const entry = plan.slots[slot];
    if (!entry.model) continue;
    const bone = slot < first ? bones[slot] : bones[manifest.tables.extras.slots[plan.extrasCodes[slot - first] & 15]];
    if (bone === null || bone === undefined) continue;
    const key = partAssetKey(slot, entry.model);
    const mesh = entry.modelFields?.map((field) => plan.assets?.[field]?.meshes?.[key]).find(Boolean);
    entries.push({ slot, bone, model: entry.model, pixels: entry.pixels, palette: entry.palette, ...(mesh && { mesh }) });
  }
  return entries;
}

function drawnLayers(manifest: CharacterManifest, plan: CostumePlan): DrawnLayerInfo[] {
  const t = manifest.tables;
  const names = manifest.slots.names;
  const out: DrawnLayerInfo[] = [];
  const add = (
    label: string,
    field: string,
    entries: readonly LayerSlotEntry[] | undefined | null,
    pictureOf: (texture: number) => number = (texture) => texture + 1,
  ) => {
    const used = (entries ?? []).filter((entry) => entry?.texture && t.layered[entry.slot]);
    if (!used.length) return;
    const slotNames = used.map((entry) => names[entry.slot] ?? `slot_${entry.slot}`);
    out.push({
      field,
      label,
      slots: slotNames,
      option: slotNames.join(", "),
      src: `textures/${pictureOf(used[0].texture)}.png`,
    });
  };
  if (plan.facial?.pixels) {
    out.push({ field: "facial_hair", label: "Facial hair", slots: ["face"], option: "face", src: `textures/${plan.facial.pixels}.png` });
  }
  add("Tattoo", "tattoo", plan.layers.tattoo, (texture) => texture);
  const steps = [
    () => add("Ring attire", "ring_attire", plan.layers.ring),
    () => add("Upper attire", "upper_attire", plan.layers.upper),
    () => add("Wristbands", "wristband", (plan.layers.wristbands ?? []).flat()),
    () => add("Boots", "boots", plan.layers.boots),
    () => add("Mask", "masks_etc", plan.layers.masks),
    () => add("Elbow pads", "left_elbow_pad", [...(plan.layers.elbowLeft ?? []), ...(plan.layers.elbowRight ?? [])]),
    () => add("Knee pads", "left_knee_pad", [...(plan.layers.kneeLeft ?? []), ...(plan.layers.kneeRight ?? [])]),
    () => add("Gloves", "gloves", plan.layers.gloves),
  ];
  for (const step of plan.steps) steps[step]?.();
  if (plan.entranceBeforeHair) add("Entrance attire", "entrance_attire", plan.layers.entrance);
  if (plan.frontHair && plan.frontHair.pixels > 0) {
    out.push({ field: "front_hair", label: "Front hair", slots: ["face"], option: "face", src: `textures/${plan.frontHair.pixels}.png` });
  }
  add("Hair", "hair_type", plan.layers.hair, (texture) => texture);
  if (!plan.entranceBeforeHair) add("Entrance attire", "entrance_attire", plan.layers.entrance);
  if (plan.hatsAllowed) add("Hat", "hats_caps", plan.layers.hats);
  return out;
}

// ------------------------------------------------------------------ CharacterLookBook

export interface LookOption {
  readonly value: number;
  readonly label: string;
  readonly partId?: string;
  readonly subcategory?: string;
}

export class CharacterLookBook {
  readonly manifest: CharacterManifest;
  readonly fields: readonly LookFieldSpec[];
  readonly byName: ReadonlyMap<string, LookFieldSpec>;
  readonly swatches: CharacterManifest["swatches"];
  /** Names, menu order and hidden items from `data/creator/`. Without it, every value in range is offered by number. */
  readonly catalog: CreatorCatalog | null;
  /** The HD creator's book: it offers the sculpted heads, hair and beard and puts them in recipes. */
  readonly hd: boolean;

  constructor(manifest: CharacterManifest, catalog: CreatorCatalog | null = null, { hd = false } = {}) {
    this.manifest = manifest;
    this.fields = manifest.fields;
    this.byName = new Map(manifest.fields.map((field) => [field.name, field]));
    this.swatches = manifest.swatches;
    this.catalog = catalog;
    this.hd = hd;
  }

  field(name: string): LookFieldSpec | undefined {
    return this.byName.get(name);
  }

  female(costume: WrestlerCostume): boolean {
    const build = this.byName.get("body_type")!;
    const type = clamp(Number(costume?.fields?.body_type?.value ?? 0) || 0, build.first, build.last);
    return (this.manifest.tables.typeToSet[type] ?? 0) >= this.manifest.tables.femaleFromSet;
  }

  range(costume: WrestlerCostume, field: LookFieldSpec): [number, number] {
    const span = field.female && this.female(costume) ? field.female : field;
    return [span.first, span.last];
  }

  value(costume: WrestlerCostume, name: string): number {
    const field = this.byName.get(name);
    if (!field) return 0;
    const raw = Number(costume?.fields?.[name]?.value ?? 0);
    const [first, last] = this.range(costume, field);
    return clamp(Number.isFinite(raw) ? raw : first, first, last);
  }

  outOfRange(costume: WrestlerCostume, name: string): boolean {
    const raw = Number(costume?.fields?.[name]?.value ?? 0);
    return raw !== this.value(costume, name);
  }

  label(field: LookFieldSpec, value: number): string {
    const choices = this.catalog?.byField.get(field.name);
    if (choices?.none && value === 0) return "None";
    const named = choices?.byValue.get(value);
    if (named) return named.label;
    if (field.kind === "colour") return value === 0 ? "Drawn" : `Colour ${value}`;
    if (field.kind === "build") return `Build ${value}`;
    if (field.noneAtZero && value === 0) return "None";
    return `Style ${value}`;
  }

  part(costume: WrestlerCostume, field: string): CatalogOption | undefined {
    const choices = this.catalog?.byField.get(field);
    const value = this.value(costume, field);
    const id = costume.fields[field]?.partId;
    const selected = id ? choices?.byId.get(id) : undefined;
    return selected?.value === value ? selected : choices?.byValue.get(value);
  }

  /** The sculpted piece that brings this feature itself, so that the field changes nothing. */
  builtIn(costume: WrestlerCostume, field: string): "head" | "hairstyle" | null {
    const look = this.hdLook(costume);
    if (look?.head && PAINTED_ON_HEADS.has(field)) return "head";
    return look?.hair && field === "front_hair" ? "hairstyle" : null;
  }

  private sex(costume: WrestlerCostume): "male" | "female" {
    return this.female(costume) ? "female" : "male";
  }

  /** The sculpted pieces the HD creator shows on this costume. */
  private hdLook(costume: WrestlerCostume): HdLook | null {
    if (!this.hd) return null;
    // Full-face masks and glasses paint on slot 20 (face), so they use the original head; necklaces on the chest do not.
    const maskId = this.value(costume, "masks_etc");
    const faceSlot = this.manifest.tables.masks.slots.indexOf(20);
    const masked = maskId > 0 && faceSlot >= 0 && Boolean(this.manifest.tables.masks.textures[maskId]?.[faceSlot]);
    const head = masked ? undefined : this.part(costume, "head_shape")?.hd;
    const hair = this.part(costume, "hair_type")?.hd ?? (head && "bald");
    const beard = masked || head ? undefined : this.part(costume, "facial_hair")?.hd;
    const body = this.part(costume, "body_type")?.hd;
    if (!body && !head && !hair && !beard) return null;
    const sex = this.sex(costume);
    const skull = this.manifest.tables.head.lists[sex][signed(this.value(costume, "head_shape"))]?.[BARE_HAIR[sex]]?.[0];
    return {
      ...(body && { body }),
      ...(head && { head }),
      ...(hair && { hair }),
      ...(hair && !head && skull && { skull }),
      ...(beard && { beard }),
      hairColour: this.swatches.hair[this.value(costume, "hair_color")] ?? "#000000",
    };
  }

  /**
   * The original hairstyles are part of the original heads, so a sculpted head needs a sculpted
   * one, which fit every head. After one of the two fields changed, the other one follows:
   * hair to the sculpted style with the same `pack`, or else the first.
   */
  private matchHeadAndHair(costume: WrestlerCostume, changed: "head_shape" | "hair_type"): void {
    if (!this.part(costume, "head_shape")?.hd || this.part(costume, "hair_type")?.hd) return;
    const other = changed === "head_shape" ? "hair_type" : "head_shape";
    const [field, entry] = [this.byName.get(other)!, costume.fields[other]];
    if (!entry) return;
    delete entry.partId;
    if (changed === "head_shape") {
      const [first, last] = this.range(costume, field);
      const styles = this.catalog?.byField.get(other)?.options.filter(
        (option) => option.hd && !option.hidden && option.value >= first && option.value <= last,
      );
      const match = styles?.find((option) => option.value === this.value(costume, other)) ?? styles?.[0];
      if (match) Object.assign(entry, { value: match.value, partId: match.id });
    }
    entry.display = this.selectionLabel(costume, field);
  }

  selectionLabel(costume: WrestlerCostume, field: LookFieldSpec): string {
    return this.part(costume, field.name)?.label ?? this.label(field, this.value(costume, field.name));
  }

  /**
   * The values the menu offers for a field, in menu order: those in range for
   * the costume's build, without hidden items. The current value is kept even
   * when hidden, so it still shows; pass `keepCurrent: false` to leave it out.
   */
  options(costume: WrestlerCostume, field: LookFieldSpec, { keepCurrent = true } = {}): LookOption[] {
    const [first, last] = this.range(costume, field);
    const choices = this.catalog?.byField.get(field.name);
    if (!choices) {
      return Array.from({ length: last - first + 1 }, (_, index) => ({ value: first + index, label: this.label(field, first + index) }));
    }
    const current = this.part(costume, field.name);
    const sculptedHead = Boolean(this.part(costume, "head_shape")?.hd);
    const out: LookOption[] = [];
    if (choices.none && first === 0) out.push({ value: 0, label: "None" });
    for (const option of choices.options) {
      if (option.value < first || option.value > last) continue;
      const kept = keepCurrent && option.id === current?.id;
      if (option.hidden && !kept) continue;
      if (option.hd && !this.hd && !kept) continue;
      if (this.hd && field.name === "hair_type" && sculptedHead && !option.hd && !kept) continue;
      out.push({
        value: option.value,
        label: option.label,
        partId: option.id,
        subcategory: option.subcategory,
      });
    }
    return out;
  }

  /** The value `delta` places along the menu from the current one, wrapping at the ends. */
  stepValue(costume: WrestlerCostume, field: LookFieldSpec, delta: number): number {
    return this.stepOption(costume, field, delta).value;
  }

  stepOption(costume: WrestlerCostume, field: LookFieldSpec, delta: number): LookOption {
    const options = this.options(costume, field);
    const value = this.value(costume, field.name);
    if (!options.length) return { value, label: this.label(field, value) };
    const current = this.part(costume, field.name);
    const at = options.findIndex((option) => current ? option.partId === current.id : option.value === value);
    const from = at >= 0 ? at : delta > 0 ? -1 : 0;
    const n = options.length;
    return options[(((from + delta) % n) + n) % n];
  }

  hint(costume: WrestlerCostume, field: LookFieldSpec): string {
    const value = this.value(costume, field.name);
    const t = this.manifest.tables;
    if (field.kind === "colour") return value ? (this.swatches.costume[value] ?? "") : "drawn colours";
    if (field.kind === "build") {
      const set = t.typeToSet[value] ?? 0;
      return `body set ${set}${set >= t.femaleFromSet ? ", women" : ""}`;
    }
    if (field.name === "ring_attire") return `kind ${t.ring.kinds[value]}`;
    if (field.name === "upper_attire" && value) return `kind ${t.upper.kinds[value]}`;
    if (field.name === "boots" && t.boots.kinds[value]) return `kind ${t.boots.kinds[value]}`;
    if (field.name === "entrance_attire" && value) {
      return `kind ${t.entrance.kinds[value]}${this.manifest.rules.hatsAllowed[value] ? "" : ", no hat"}`;
    }
    return "";
  }

  swatch(costume: WrestlerCostume, field: LookFieldSpec): { colour: string | null; fallback: boolean } | null {
    const value = this.value(costume, field.name);
    if (field.kind === "colour") {
      return value ? { colour: this.swatches.costume[value] ?? null, fallback: false } : { colour: null, fallback: true };
    }
    if (field.swatch) {
      return { colour: this.swatches[field.swatch][value] ?? null, fallback: false };
    }
    return null;
  }

  record(costume: WrestlerCostume): Record<string, number> {
    return Object.fromEntries(this.fields.map((field) => [field.name, this.value(costume, field.name)]));
  }

  recipe(
    costume: WrestlerCostume,
    { entrance = false, weapon }: { entrance?: boolean; weapon?: Pick<WrestlerAttributes, "specificWeapon" | "weaponPart"> } = {},
  ): CostumeRecipe {
    const m = this.manifest;
    const record = this.record(costume);
    const hd = this.hdLook(costume);
    const bare = BARE_HAIR[this.sex(costume)];
    const plan = planCostume(m, hd?.hair ? { ...record, hair_type: bare } : record, { entrance });
    // The original hairstyles are partly painted on, down to the shoulders.
    if (hd?.hair) Object.assign(plan, { layers: { ...plan.layers, hair: [] }, frontHair: null });
    if (hd?.head || hd?.beard) plan.facial = null;
    plan.assets = Object.fromEntries(this.fields.flatMap((field) => {
      const assets = this.part(costume, field.name)?.assets;
      return assets ? [[field.name, assets]] : [];
    }));
    const weaponAssets = weapon && this.catalog?.weapon(weapon.specificWeapon ?? 0, weapon.weaponPart)?.assets;
    const propMesh = weaponAssets?.meshes?.[partAssetKey(17, 0)];
    const propTexture = weaponAssets?.textures?.[partAssetKey(17, 0)];
    if (propMesh && propTexture) plan.assets = { ...plan.assets, [WEAPON_FIELD]: weaponAssets };
    const dressed = dressedSlots(m, plan);
    const notes: string[] = [];
    if (plan.female && record.upper_attire === 0 && plan.upper === m.rules.womenUpperDefault && plan.entrance !== m.rules.entranceDropsUpper) {
      notes.push(`Upper attire None on a women's build wears style ${plan.upper}`);
    }
    if (plan.entrance === m.rules.entranceDropsUpper && record.upper_attire) {
      notes.push(`entrance attire ${plan.entrance} drops the upper attire`);
    }
    if (plan.hatBlocked) notes.push("the entrance attire covers the hat");
    if (plan.entranceHat) notes.push("the entrance attire brings its own hat");
    if (m.rules.coversWaist[plan.entrance]) notes.push("the entrance attire covers the waist prop");
    if (this.hd && !hd?.head && this.part(costume, "head_shape")?.hd) {
      notes.push("masks are made for the original heads, so one of those is worn under it");
    }
    const value = record.body_type;
    return {
      record,
      plan,
      dressed,
      build: value,
      set: plan.set,
      setName: this.selectionLabel(costume, this.byName.get("body_type")!),
      female: plan.female,
      swaps: plan.swaps.map((field) => ({ field, swap: this.byName.get(field)?.label.toLowerCase() ?? field })),
      layers: drawnLayers(m, plan),
      notes,
      entrance: plan.entrance > 0,
      ...(propMesh && { prop: { mesh: propMesh, texture: propTexture } }),
      ...(hd && { hd }),
    };
  }

  normalise(costume: WrestlerCostume): WrestlerCostume {
    costume.fields ??= {};
    for (const field of this.fields) {
      const entry = costume.fields[field.name] ?? { label: field.label, group: field.group, value: 0 };
      entry.label = field.label;
      entry.group = field.group;
      entry.value = Number(entry.value ?? 0);
      entry.range = this.range(costume, field);
      if (field.kind === "colour" && !("colour" in entry)) entry.colour = null;
      costume.fields[field.name] = entry;
      entry.display = this.selectionLabel(costume, field);
    }
    this.matchHeadAndHair(costume, "head_shape");
    costume.female = this.female(costume);
    return costume;
  }

  setValue(costume: WrestlerCostume, name: string, value: number, partId?: string): void {
    const field = this.byName.get(name);
    if (!field) return;
    if (!costume.fields[name]) {
      costume.fields[name] = { label: field.label, group: field.group, value: 0 };
    }
    const entry = costume.fields[name];
    const [first, last] = this.range(costume, field);
    entry.value = clamp(Math.round(value), first, last);
    const part = partId ? this.catalog?.byField.get(name)?.byId.get(partId) : undefined;
    if (part?.custom && part.value === entry.value) entry.partId = part.id;
    else delete entry.partId;
    entry.display = this.selectionLabel(costume, field);
    if (field.kind === "colour") entry.colour = entry.value ? (this.swatches.costume[entry.value] ?? null) : null;
    if (name === "body_type") {
      costume.female = this.female(costume);
      // Head shapes and hair styles have separate men/women ranges: clamp them into range.
      for (const other of this.fields) {
        if (!other.female) continue;
        const [low, high] = this.range(costume, other);
        const current = costume.fields[other.name];
        if (!current) continue;
        if (current.value < low || current.value > high) {
          current.value = clamp(current.value, low, high);
          delete current.partId;
          current.display = this.label(other, current.value);
        }
        current.range = [low, high];
      }
    }
    if (name === "head_shape" || name === "hair_type") this.matchHeadAndHair(costume, name);
  }

  /** Randomizes a costume among the offered (not hidden) options, preserving male/female build ranges. */
  randomize(costume: WrestlerCostume, rng: () => number = Math.random): void {
    const pick = (field: LookFieldSpec): LookOption => {
      const options = this.options(costume, field, { keepCurrent: false });
      const value = this.value(costume, field.name);
      return options.length ? options[Math.floor(rng() * options.length)] : { value, label: this.label(field, value) };
    };
    const bodyField = this.byName.get("body_type")!;
    const build = pick(bodyField);
    this.setValue(costume, "body_type", build.value, build.partId);
    for (const field of this.fields) {
      if (field.name === "body_type") continue;
      if (field.noneAtZero && field.name !== "ring_attire" && field.name !== "boots" && rng() < 0.65) {
        this.setValue(costume, field.name, 0);
      } else {
        const option = pick(field);
        this.setValue(costume, field.name, option.value, option.partId);
      }
    }
  }
}

// ------------------------------------------------------------------ indexed PNG & tile composition

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export interface DecodedIndexedPng {
  width: number;
  height: number;
  depth: number;
  rowBytes: number;
  rows: Uint8Array;
}

export interface DecodedRgbaPng {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

function unfilterPngScanlines(
  raw: Uint8Array,
  rowBytes: number,
  height: number,
  step: number,
): Uint8Array {
  const rows = new Uint8Array(rowBytes * height);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (rowBytes + 1)];
    const line = raw.subarray(row * (rowBytes + 1) + 1, (row + 1) * (rowBytes + 1));
    const out = rows.subarray(row * rowBytes, (row + 1) * rowBytes);
    const above = row ? rows.subarray((row - 1) * rowBytes, row * rowBytes) : new Uint8Array(rowBytes);
    for (let x = 0; x < rowBytes; x += 1) {
      const left = x >= step ? out[x - step] : 0;
      const up = above[x];
      const corner = x >= step ? above[x - step] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - corner);
        add = pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
      }
      out[x] = (line[x] + add) & 255;
    }
  }
  return rows;
}

function joinPngParts(parts: readonly Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/** Decode an indexed-colour (type 3) PNG to packed scanline indices, palette untouched. */
export async function decodeIndexedPng(bytes: Uint8Array): Promise<DecodedIndexedPng> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    throw new Error("not a PNG");
  }
  let width = 0;
  let height = 0;
  let depth = 0;
  const parts: Uint8Array[] = [];
  for (let at = 8; at < bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      depth = data[8];
      if (data[9] !== 3) throw new Error("not an indexed-colour PNG");
      if (data[12]) throw new Error("interlaced PNGs are not supported");
    } else if (type === "IDAT") {
      parts.push(data);
    } else if (type === "IEND") {
      break;
    }
    at += 12 + length;
  }
  const raw = await inflate(joinPngParts(parts));
  const rowBytes = Math.ceil((width * depth) / 8);
  const step = Math.max(1, depth >> 3);
  return { width, height, depth, rowBytes, rows: unfilterPngScanlines(raw, rowBytes, height, step) };
}

/** Decode indexed, grayscale, RGB, or RGBA PNG data into RGBA pixels. */
export async function decodePngRgba(bytes: Uint8Array): Promise<DecodedRgbaPng> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    throw new Error("not a PNG");
  }
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let plte: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const parts: Uint8Array[] = [];
  for (let at = 8; at < bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      depth = data[8];
      colorType = data[9];
      if (data[12]) throw new Error("interlaced PNGs are not supported");
    } else if (type === "PLTE") {
      plte = data;
    } else if (type === "tRNS") {
      trns = data;
    } else if (type === "IDAT") {
      parts.push(data);
    } else if (type === "IEND") {
      break;
    }
    at += 12 + length;
  }

  if (![0, 2, 3, 4, 6].includes(colorType)) {
    throw new Error(`unsupported PNG color type ${colorType}`);
  }
  if ((colorType === 3 || colorType === 0) && ![1, 2, 4, 8].includes(depth)) {
    throw new Error(`unsupported indexed PNG depth ${depth}`);
  }
  if ([2, 4, 6].includes(colorType) && depth !== 8) {
    throw new Error(`unsupported truecolour PNG depth ${depth}`);
  }

  const raw = await inflate(joinPngParts(parts));
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const rowBytes = Math.ceil((width * channels * depth) / 8);
  const step = Math.max(1, (channels * depth) >> 3);
  const rows = unfilterPngScanlines(raw, rowBytes, height, step);
  const rgba = new Uint8ClampedArray(width * height * 4);

  if (colorType === 0 || colorType === 4) {
    const mask = (1 << depth) - 1;
    const transparent = trns && trns.length >= 2 ? (trns[0] << 8) | trns[1] : -1;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const bit = x * depth * channels;
        const at = y * rowBytes + (bit >> 3);
        const sample = (rows[at] >> (8 - depth - (bit & 7))) & mask;
        const pixel = (y * width + x) * 4;
        rgba.fill(sample * 255 / mask, pixel, pixel + 3);
        rgba[pixel + 3] = colorType === 4 ? rows[at + 1] : sample === transparent ? 0 : 255;
      }
    }
  } else if (colorType === 3) {
    if (!plte) throw new Error("indexed PNG missing PLTE");
    const perByte = 8 / depth;
    const mask = (1 << depth) - 1;
    for (let y = 0; y < height; y += 1) {
      const rowBase = y * rowBytes;
      for (let x = 0; x < width; x += 1) {
        const idx =
          depth === 8
            ? rows[rowBase + x]
            : (rows[rowBase + Math.floor(x / perByte)] >> (8 - depth * ((x % perByte) + 1))) & mask;
        const pOff = idx * 3;
        const o = (y * width + x) * 4;
        rgba[o] = plte[pOff] ?? 0;
        rgba[o + 1] = plte[pOff + 1] ?? 0;
        rgba[o + 2] = plte[pOff + 2] ?? 0;
        rgba[o + 3] = trns ? (idx < trns.length ? trns[idx] : 255) : 255;
      }
    }
  } else if (colorType === 6) {
    rgba.set(rows.subarray(0, width * height * 4));
  } else {
    const tr = trns && trns.length >= 6 ? trns[1] : -1;
    const tg = trns && trns.length >= 6 ? trns[3] : -1;
    const tb = trns && trns.length >= 6 ? trns[5] : -1;
    for (let i = 0; i < width * height; i += 1) {
      const r = rows[i * 3];
      const g = rows[i * 3 + 1];
      const b = rows[i * 3 + 2];
      const o = i * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = r === tr && g === tg && b === tb ? 0 : 255;
    }
  }

  return { width, height, rgba };
}

export interface PicturePayload {
  width: number;
  height: number;
  eightBit: boolean;
  payload: Uint8Array;
}

export function pictureOf(entry: ManifestPictureEntry, png: DecodedIndexedPng): PicturePayload {
  return {
    width: entry.width,
    height: entry.height,
    eightBit: entry.format === "ci8",
    payload: png.rows.subarray(0, entry.bytes),
  };
}

export function paletteBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length >> 1);
  for (let index = 0; index < out.length; index += 1) {
    out[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return out;
}

const widen5 = (value: number): number => ((value << 3) | (value >> 2)) & 255;

/** Widens an N64 RGBA5551 16-bit word to 0xRRGGBBAA. */
export function rgba5551(word: number): number {
  return (
    ((widen5((word >> 11) & 31) << 24) |
      (widen5((word >> 6) & 31) << 16) |
      (widen5((word >> 1) & 31) << 8) |
      (word & 1 ? 255 : 0)) >>>
    0
  );
}

export interface ComposedTile {
  width: number;
  height: number;
  indices: Uint8Array;
  colours: Uint16Array;
  source: number;
  rgba?: Uint8ClampedArray;
  pixelWidth?: number;
  pixelHeight?: number;
}

export function tileRgba(tile: ComposedTile): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(tile.width * tile.height * 4);
  for (let index = 0; index < tile.indices.length; index += 1) {
    const colour = rgba5551(tile.colours[tile.indices[index]]);
    rgba[index * 4] = colour >>> 24;
    rgba[index * 4 + 1] = (colour >>> 16) & 255;
    rgba[index * 4 + 2] = (colour >>> 8) & 255;
    rgba[index * 4 + 3] = colour & 255;
  }
  return rgba;
}

export interface TileAssetStore {
  picture(id: number): PicturePayload;
  palette(id: number): Uint8Array;
  tryPalette?(id: number): Uint8Array | undefined;
}

export interface HdPicturePayload {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  baseSkin?: number;
  baseHair?: number;
  baseColours?: readonly [number, number];
}

export interface HdTileAssetStore {
  hdPicture(id: number): HdPicturePayload | undefined;
  partTexture?(src: string): DecodedRgbaPng | undefined;
}

const PALETTE_SIZE = 256;
const SKIN_ROW = 16;

function loadTile(store: TileAssetStore, pixelsId: number, paletteId: number): ComposedTile {
  const { width, height, eightBit, payload } = store.picture(pixelsId);
  const palette = store.palette(paletteId);
  const indices = new Uint8Array(width * height);
  for (let index = 0; index < indices.length; index += 1) {
    if (eightBit) indices[index] = payload[index];
    else indices[index] = index & 1 ? payload[index >> 1] & 15 : payload[index >> 1] >> 4;
  }
  const colours = new Uint16Array(PALETTE_SIZE);
  for (let index = 0; index < Math.min(PALETTE_SIZE, palette.length / 2); index += 1) {
    colours[index] = (palette[index * 2] << 8) | palette[index * 2 + 1];
  }
  return { width, height, indices, colours, source: pixelsId };
}

function drawLayer(
  store: TileAssetStore,
  target: ComposedTile,
  pixelsId: number,
  paletteId: number,
  base: number,
  rowOffset: number,
  layerColours: number,
): boolean {
  if (!pixelsId || !paletteId) return false;
  const { width, height, payload } = store.picture(pixelsId);
  const palette = store.palette(paletteId);
  const colourAt = (index: number) => (palette[index * 2] << 8) | palette[index * 2 + 1];
  if (width !== target.width || target.height < rowOffset) return false;
  const rows = Math.min(target.height - Math.abs(rowOffset), height);
  let destination = rowOffset >= 0 ? rowOffset * width : 0;
  let source = rowOffset < 0 ? -rowOffset * (width >> 1) : 0;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < width >> 1; column += 1) {
      const byte = payload[source];
      source += 1;
      for (const nibble of [byte >> 4, byte & 15]) {
        const index = Math.min(nibble, layerColours - 1);
        if (colourAt(index) !== 0) target.indices[destination] = index + base;
        destination += 1;
      }
    }
  }
  const count = Math.min(layerColours * 2, palette.length, (PALETTE_SIZE - base) * 2) >> 1;
  for (let index = 0; index < count; index += 1) target.colours[base + index] = colourAt(index);
  return true;
}

/** Extracts the colour ramp shade for key code `code` on channel `layer` (1 or 2), or -1. */
export function shadeOf(rules: CharacterManifest["rules"], code: number, layer: number): number {
  const mask = rules.rampMasks[layer];
  return (code & ~mask & 0xffff) !== 0 || code < 2 ? -1 : ((code & mask) >> rules.rampShifts[layer]) >> 1;
}

function recolourWords(
  manifest: CharacterManifest,
  words: Uint16Array,
  colours: readonly [number, number],
  base: number,
): void {
  const { rules } = manifest;
  const ramps = manifest.colours.costume;
  const shades = rules.costumeShades;
  for (let which = 0; which < 2; which += 1) {
    const colour = signed(colours[which]);
    if (colour <= 0) continue;
    for (let index = base; index < base + shades; index += 1) {
      const shade = shadeOf(rules, words[(index + shades) & 255], which + 1);
      if (shade < 0) continue;
      words[index & 255] = colour < rules.costumeColours ? ramps[colour][shades - 1 - shade] : 1;
    }
  }
}

function recolour(
  manifest: CharacterManifest,
  target: ComposedTile,
  colours: readonly [number, number],
  base: number,
): void {
  recolourWords(manifest, target.colours, colours, base);
}

function fillWordsFromBytes(bytes: Uint8Array, out: Uint16Array): void {
  const count = Math.min(out.length, bytes.length >> 1);
  for (let i = 0; i < count; i += 1) {
    out[i] = (bytes[i * 2] << 8) | bytes[i * 2 + 1];
  }
}

function shiftDetailColor(
  r: number,
  g: number,
  b: number,
  sr: number,
  sg: number,
  sb: number,
  dr: number,
  dg: number,
  db: number,
): [number, number, number] {
  const sY = 0.299 * sr + 0.587 * sg + 0.114 * sb;
  const dY = 0.299 * dr + 0.587 * dg + 0.114 * db;
  const hY = 0.299 * r + 0.587 * g + 0.114 * b;
  const dl = hY - sY;
  const gain = Math.min(1.8, Math.max(0.35, (dY + 42) / (sY + 42)));
  const cw = 0.35;
  const dcR = r - sr - dl;
  const dcG = g - sg - dl;
  const dcB = b - sb - dl;
  return [
    Math.min(255, Math.max(0, Math.round(dr + dl * gain + dcR * cw))),
    Math.min(255, Math.max(0, Math.round(dg + dl * gain + dcG * cw))),
    Math.min(255, Math.max(0, Math.round(db + dl * gain + dcB * cw))),
  ];
}

export function paintPartTexture(
  manifest: CharacterManifest,
  store: Pick<HdTileAssetStore, "partTexture">,
  texture: PartTexture,
  target: Uint8ClampedArray,
  width: number,
  height: number,
  colours: readonly [number, number],
  words: Uint16Array,
  offset = 0,
): boolean {
  const picture = store.partTexture?.(texture.src);
  const mask = texture.mask ? store.partTexture?.(texture.mask) : undefined;
  if (!picture || !width || !height || (texture.mask && !mask)) return false;
  const shifts = new Map<number, [number, number, number, number, number, number]>();
  for (const [key, entry] of Object.entries(texture.palette ?? {})) {
    const which = entry.channel === "colour1" ? 0 : 1;
    const costume = entry.channel === "colour1" || entry.channel === "colour2";
    if (costume && colours[which] === 0) continue;
    const word = costume
      ? manifest.colours.costume[colours[which]]?.[manifest.rules.costumeShades - 1 - entry.shade]
      : words[entry.shade];
    if (word === undefined) continue;
    const src = Number.parseInt(entry.source.slice(1), 16);
    const dst = rgba5551(word);
    shifts.set(Number(key), [src >> 16, (src >> 8) & 255, src & 255, dst >>> 24, (dst >>> 16) & 255, (dst >>> 8) & 255]);
  }
  for (let y = Math.max(0, -offset); y < height && y + offset < target.length / (width * 4); y += 1) {
    for (let x = 0; x < width; x += 1) {
      const s = (Math.floor(y * picture.height / height) * picture.width + Math.floor(x * picture.width / width)) * 4;
      const d = ((y + offset) * width + x) * 4;
      const alpha = picture.rgba[s + 3] / 255;
      if (!alpha) continue;
      const shift = mask && mask.rgba[s + 3] ? shifts.get(mask.rgba[s]) : undefined;
      let r = picture.rgba[s];
      let g = picture.rgba[s + 1];
      let b = picture.rgba[s + 2];
      if (shift) [r, g, b] = shiftDetailColor(r, g, b, ...shift);
      const behind = target[d + 3] / 255 * (1 - alpha);
      const coverage = alpha + behind;
      target[d] = (r * alpha + target[d] * behind) / coverage;
      target[d + 1] = (g * alpha + target[d + 1] * behind) / coverage;
      target[d + 2] = (b * alpha + target[d + 2] * behind) / coverage;
      target[d + 3] = coverage * 255;
    }
  }
  return true;
}

function wordsDiffer(a: Uint16Array, b: Uint16Array, count: number): boolean {
  for (let i = 0; i < count; i += 1) {
    if (a[i] !== b[i]) return true;
  }
  return false;
}

function unpackWordsRgba(words: Uint16Array, count: number): Uint8Array {
  const out = new Uint8Array(count * 4);
  for (let i = 0; i < count; i += 1) {
    const c = rgba5551(words[i]);
    out[i * 4] = c >>> 24;
    out[i * 4 + 1] = (c >>> 16) & 255;
    out[i * 4 + 2] = (c >>> 8) & 255;
    out[i * 4 + 3] = c & 255;
  }
  return out;
}

function initHdBaseTile(
  manifest: CharacterManifest,
  tile: ComposedTile,
  pic: PicturePayload,
  paletteBytesSrc: Uint8Array,
  pixelsId: number,
  scale: number,
  hdStore: HdTileAssetStore,
  options: { isSkinBase: boolean; planSkin: number; colours: readonly [number, number] },
  imported?: HdPicturePayload,
): void {
  const pw = pic.width * scale;
  const ph = pic.height * scale;
  tile.pixelWidth = pw;
  tile.pixelHeight = ph;
  const dst = new Uint8ClampedArray(pw * ph * 4);
  tile.rgba = dst;
  if (!pic.width || !pic.height) return;

  const hd = imported ?? hdStore.hdPicture(pixelsId);
  const meta = manifest.pictures[String(pixelsId)]?.hd;
  const srcWords = new Uint16Array(PALETTE_SIZE);
  fillWordsFromBytes(paletteBytesSrc, srcWords);

  if (options.isSkinBase) {
    const baseSkin = hd?.baseSkin ?? meta?.baseSkin ?? 0;
    if (baseSkin > 0 && baseSkin * SKIN_ROW + SKIN_ROW <= paletteBytesSrc.length >> 1) {
      for (let i = 0; i < SKIN_ROW; i += 1) {
        const sIdx = baseSkin * SKIN_ROW + i;
        srcWords[i] = (paletteBytesSrc[sIdx * 2] << 8) | paletteBytesSrc[sIdx * 2 + 1];
      }
    }
  } else {
    const baseColours = hd?.baseColours ?? meta?.baseColours ?? ([0, 0] as const);
    recolourWords(manifest, srcWords, baseColours, 0);
  }

  const hasValidHd = Boolean(hd && hd.width === pw && hd.height === ph);
  const recolorLimit = options.isSkinBase ? SKIN_ROW : PALETTE_SIZE;
  const changed = wordsDiffer(srcWords, tile.colours, recolorLimit);

  if (hasValidHd && !changed) {
    dst.set(hd!.rgba);
    return;
  }

  const srcRgba = unpackWordsRgba(srcWords, PALETTE_SIZE);
  const dstRgba = unpackWordsRgba(tile.colours, PALETTE_SIZE);

  for (let y1 = 0; y1 < pic.height; y1 += 1) {
    for (let x1 = 0; x1 < pic.width; x1 += 1) {
      const i1 = y1 * pic.width + x1;
      const idx = pic.eightBit
        ? pic.payload[i1]
        : i1 & 1
          ? pic.payload[i1 >> 1] & 15
          : pic.payload[i1 >> 1] >> 4;
      const doShift = idx < recolorLimit && srcWords[idx] !== tile.colours[idx];
      const sr = srcRgba[idx * 4];
      const sg = srcRgba[idx * 4 + 1];
      const sb = srcRgba[idx * 4 + 2];
      const dr = dstRgba[idx * 4];
      const dg = dstRgba[idx * 4 + 1];
      const db = dstRgba[idx * 4 + 2];
      const da = dstRgba[idx * 4 + 3];

      for (let sy = 0; sy < scale; sy += 1) {
        const rowOff = ((y1 * scale + sy) * pw + x1 * scale) * 4;
        for (let sx = 0; sx < scale; sx += 1) {
          const pOff = rowOff + sx * 4;
          if (!hasValidHd) {
            dst[pOff] = dr;
            dst[pOff + 1] = dg;
            dst[pOff + 2] = db;
            dst[pOff + 3] = da;
          } else if (!doShift) {
            dst[pOff] = hd!.rgba[pOff];
            dst[pOff + 1] = hd!.rgba[pOff + 1];
            dst[pOff + 2] = hd!.rgba[pOff + 2];
            dst[pOff + 3] = hd!.rgba[pOff + 3];
          } else {
            const [r, g, b] = shiftDetailColor(
              hd!.rgba[pOff],
              hd!.rgba[pOff + 1],
              hd!.rgba[pOff + 2],
              sr,
              sg,
              sb,
              dr,
              dg,
              db,
            );
            dst[pOff] = r;
            dst[pOff + 1] = g;
            dst[pOff + 2] = b;
            dst[pOff + 3] = hd!.rgba[pOff + 3];
          }
        }
      }
    }
  }
}

function drawLayerHd(
  manifest: CharacterManifest,
  store: TileAssetStore,
  hdStore: HdTileAssetStore,
  target: ComposedTile,
  pixelsId: number,
  paletteId: number,
  rowOffset: number,
  layerColours: number,
  scale: number,
  channelSpec:
    | { kind: "costume"; colours: readonly [number, number] }
    | { kind: "skinTone"; tone: number; colours: readonly [number, number] }
    | { kind: "hair"; hairColour: number; colours: readonly [number, number] },
  imported?: HdPicturePayload,
): void {
  if (!pixelsId || !paletteId || !target.rgba) return;
  const pic = store.picture(pixelsId);
  const dstPaletteBytes = store.palette(paletteId);
  if (pic.width !== target.width || target.height < rowOffset) return;

  const hd = imported ?? hdStore.hdPicture(pixelsId);
  const meta = manifest.pictures[String(pixelsId)]?.hd;
  const pw = pic.width * scale;
  const ph = pic.height * scale;
  const hasValidHd = Boolean(hd && hd.width === pw && hd.height === ph);

  let srcPaletteBytes = dstPaletteBytes;
  let srcColours: readonly [number, number] = channelSpec.colours;
  if (channelSpec.kind === "skinTone") {
    const baseSkin = hd?.baseSkin ?? meta?.baseSkin ?? 0;
    const baseTone = manifest.rules.skinTone[baseSkin] ?? 0;
    if (baseTone !== channelSpec.tone) {
      srcPaletteBytes = store.tryPalette?.(pixelsId + baseTone) ?? dstPaletteBytes;
    }
  } else if (channelSpec.kind === "hair") {
    const baseHair = hd?.baseHair ?? meta?.baseHair ?? 0;
    if (baseHair !== channelSpec.hairColour) {
      const basePalId = manifest.tables.hair.palettes[baseHair];
      srcPaletteBytes = (basePalId ? store.tryPalette?.(basePalId) : undefined) ?? dstPaletteBytes;
    }
  } else {
    srcColours = hd?.baseColours ?? meta?.baseColours ?? [0, 0];
  }

  const rawWords = new Uint16Array(32);
  fillWordsFromBytes(dstPaletteBytes, rawWords);
  const srcWords = new Uint16Array(32);
  fillWordsFromBytes(srcPaletteBytes, srcWords);
  recolourWords(manifest, srcWords, srcColours, 0);
  const dstWords = new Uint16Array(32);
  fillWordsFromBytes(dstPaletteBytes, dstWords);
  recolourWords(manifest, dstWords, channelSpec.colours, 0);

  const srcRgba = unpackWordsRgba(srcWords, layerColours);
  const dstRgba = unpackWordsRgba(dstWords, layerColours);
  const dstW4 = target.pixelWidth ?? target.width * scale;
  const dstBuf = target.rgba;

  const rows = Math.min(target.height - Math.abs(rowOffset), pic.height);
  const dstY0 = rowOffset >= 0 ? rowOffset : 0;
  const srcY0 = rowOffset < 0 ? -rowOffset : 0;
  const halfW = pic.width >> 1;

  for (let row = 0; row < rows; row += 1) {
    const ySrc1 = srcY0 + row;
    const yDst1 = dstY0 + row;
    const srcRowByteOff = ySrc1 * halfW;
    for (let x1 = 0; x1 < pic.width; x1 += 1) {
      const byte = pic.payload[srcRowByteOff + (x1 >> 1)];
      const nibble = x1 & 1 ? byte & 15 : byte >> 4;
      const idx = Math.min(nibble, layerColours - 1);
      if (rawWords[idx] === 0) continue;

      const doShift = srcWords[idx] !== dstWords[idx];
      const sr = srcRgba[idx * 4];
      const sg = srcRgba[idx * 4 + 1];
      const sb = srcRgba[idx * 4 + 2];
      const dr = dstRgba[idx * 4];
      const dg = dstRgba[idx * 4 + 1];
      const db = dstRgba[idx * 4 + 2];

      for (let sy = 0; sy < scale; sy += 1) {
        const srcRow4 = (ySrc1 * scale + sy) * pw;
        const dstRow4 = (yDst1 * scale + sy) * dstW4;
        for (let sx = 0; sx < scale; sx += 1) {
          const x4 = x1 * scale + sx;
          const sOff = (srcRow4 + x4) * 4;
          const dOff = (dstRow4 + x4) * 4;
          const sa = hasValidHd ? hd!.rgba[sOff + 3] : 255;
          if (sa === 0) continue;

          let r: number;
          let g: number;
          let b: number;
          if (!hasValidHd) {
            r = dr;
            g = dg;
            b = db;
          } else if (!doShift) {
            r = hd!.rgba[sOff];
            g = hd!.rgba[sOff + 1];
            b = hd!.rgba[sOff + 2];
          } else {
            [r, g, b] = shiftDetailColor(
              hd!.rgba[sOff],
              hd!.rgba[sOff + 1],
              hd!.rgba[sOff + 2],
              sr,
              sg,
              sb,
              dr,
              dg,
              db,
            );
          }

          if (sa >= 255) {
            dstBuf[dOff] = r;
            dstBuf[dOff + 1] = g;
            dstBuf[dOff + 2] = b;
            dstBuf[dOff + 3] = 255;
          } else {
            const a = sa / 255;
            const inv = 1 - a;
            dstBuf[dOff] = Math.round(r * a + dstBuf[dOff] * inv);
            dstBuf[dOff + 1] = Math.round(g * a + dstBuf[dOff + 1] * inv);
            dstBuf[dOff + 2] = Math.round(b * a + dstBuf[dOff + 2] * inv);
            dstBuf[dOff + 3] = Math.min(255, Math.round(sa + dstBuf[dOff + 3] * inv));
          }
        }
      }
    }
  }
}

function runSlotComposition(
  manifest: CharacterManifest,
  plan: CostumePlan,
  store: TileAssetStore,
  hdStore?: HdTileAssetStore,
): Record<number, ComposedTile> {
  const t = manifest.tables;
  const bands = t.bands;
  const layerColours = manifest.rules.layerColours;
  const first = manifest.slots.extrasFirst;
  const scale = manifest.hd?.scale ?? 4;
  const out: Record<number, ComposedTile> = {};
  const replacement = (field: string | undefined, slot: number, picture: number) =>
    field && plan.assets?.[field]?.textures?.[partAssetKey(slot, picture)];

  const inheritedHd = (field: string | undefined, slot: number, original: number): HdPicturePayload | undefined => {
    const texture = replacement(field, slot, original);
    if (!texture || !texture.inheritRecolour) return;
    const picture = hdStore?.partTexture?.(texture.src);
    if (picture) return { ...picture, baseSkin: 0, baseHair: 0, baseColours: [0, 0] };
  };

  const replaceBase = (tile: ComposedTile, field: string | undefined, slot: number, picture: number, colours: readonly [number, number]) => {
    const texture = replacement(field, slot, picture);
    if (!hdStore || !texture || texture.inheritRecolour || !tile.rgba) return;
    const buffer = new Uint8ClampedArray(tile.rgba.length);
    if (paintPartTexture(manifest, hdStore, texture, buffer, tile.width * scale, tile.height * scale, colours, tile.colours)) tile.rgba = buffer;
  };

  for (let slot = 1; slot < first; slot += 1) {
    if (!t.loaded[slot]) continue;
    const entry = plan.slots[slot];
    if (!entry.pixels || !entry.palette) continue;
    const tile = loadTile(store, entry.pixels, entry.palette);
    if (plan.skin > 0) {
      for (let index = 0; index < SKIN_ROW; index += 1) {
        tile.colours[index] = tile.colours[plan.skin * SKIN_ROW + index];
      }
    }
    if (hdStore) {
      initHdBaseTile(manifest, tile, store.picture(entry.pixels), store.palette(entry.palette), entry.pixels, scale, hdStore, {
        isSkinBase: true,
        planSkin: plan.skin,
        colours: entry.colours,
      }, inheritedHd(entry.textureField, slot, entry.pixels));
      replaceBase(tile, entry.textureField, slot, entry.pixels, entry.colours);
    }
    out[slot] = tile;
  }

  for (let slot = first; slot < manifest.slots.count; slot += 1) {
    const entry = plan.slots[slot];
    if (!entry.pixels) continue;
    const tile = loadTile(store, entry.pixels, entry.palette);
    recolour(manifest, tile, entry.colours, 0);
    if (hdStore) {
      initHdBaseTile(manifest, tile, store.picture(entry.pixels), store.palette(entry.palette), entry.pixels, scale, hdStore, {
        isSkinBase: false,
        planSkin: plan.skin,
        colours: entry.colours,
      }, inheritedHd(entry.textureField, slot, entry.pixels));
      replaceBase(tile, entry.textureField, slot, entry.pixels, entry.colours);
    }
    out[slot] = tile;
  }

  // Some entrance outfits carry their own hat mesh and tile in the attire layer table.
  const entranceTile = plan.layers.entrance?.find((entry) => entry.slot === t.hats.slot && entry.texture);
  const hat = plan.layers.entranceHat?.[0] ?? entranceTile ?? (plan.hatsAllowed ? plan.layers.hats?.[0] : null);
  if (hat?.texture) {
    const field = plan.layers.entranceHat?.[0] || entranceTile ? "entrance_attire" : "hats_caps";
    const tile = loadTile(store, hat.texture + 1, hat.texture);
    recolour(manifest, tile, hat.colours, 0);
    if (hdStore) {
      initHdBaseTile(manifest, tile, store.picture(hat.texture + 1), store.palette(hat.texture), hat.texture + 1, scale, hdStore, {
        isSkinBase: false,
        planSkin: plan.skin,
        colours: hat.colours,
      }, inheritedHd(field, t.hats.slot, hat.texture + 1));
      replaceBase(tile, field, t.hats.slot, hat.texture + 1, hat.colours);
    }
    out[t.hats.slot] = tile;
  }

  const layered = (slot: number) => Boolean(t.layered[slot] && out[slot]);
  const draw = (
    field: string,
    slot: number,
    target: ComposedTile,
    pixels: number,
    palette: number,
    base: number,
    offset: number,
    channelSpec:
      | { kind: "costume"; colours: readonly [number, number] }
      | { kind: "skinTone"; tone: number; colours: readonly [number, number] }
      | { kind: "hair"; hairColour: number; colours: readonly [number, number] },
  ) => {
    const drawn = drawLayer(store, target, pixels, palette, base, offset, layerColours);
    if (drawn && hdStore) {
      const texture = replacement(field, slot, pixels);
      if (texture && !texture.inheritRecolour && target.rgba) {
        const words = new Uint16Array(PALETTE_SIZE);
        fillWordsFromBytes(store.palette(palette), words);
        if (paintPartTexture(manifest, hdStore, texture, target.rgba,
          target.width * scale, store.picture(pixels).height * scale, channelSpec.colours, words, offset * scale)) return true;
      }
      drawLayerHd(manifest, store, hdStore, target, pixels, palette, offset, layerColours, scale, channelSpec, inheritedHd(field, slot, pixels));
    }
    return drawn;
  };

  const face = out[20];
  if (plan.facial && face) {
    draw("facial_hair", 20, face, plan.facial.pixels, plan.facial.palette, bands.facialHair, plan.facial.offset, {
      kind: "skinTone",
      tone: plan.tone,
      colours: [0, 0],
    });
  }

  for (const entry of plan.layers.tattoo ?? []) {
    if (!entry.texture || !layered(entry.slot)) continue;
    if (
      draw("tattoo", entry.slot, out[entry.slot], entry.texture, entry.texture + plan.tone, bands.tattoo, 0, {
        kind: "skinTone",
        tone: plan.tone,
        colours: entry.colours,
      })
    ) {
      recolour(manifest, out[entry.slot], entry.colours, bands.tattoo);
    }
  }

  const apply = (field: string, entries: readonly LayerSlotEntry[] | undefined | null, base: number, offset = 0) => {
    for (const entry of entries ?? []) {
      if (!entry.texture || !layered(entry.slot)) continue;
      const target = out[entry.slot];
      const kept = (entry.firstRow ?? 0) * target.width;
      const [indices, rgba] = [target.indices.slice(0, kept), target.rgba?.slice(0, kept * scale * scale * 4)];
      if (
        draw(field, entry.slot, target, entry.texture + 1, entry.texture, base, entry.slot === 20 ? offset : 0, {
          kind: "costume",
          colours: entry.colours,
        })
      ) {
        recolour(manifest, target, entry.colours, base);
        target.indices.set(indices);
        if (rgba) target.rgba?.set(rgba);
      }
    }
  };

  const steps = [
    () => apply("ring_attire", plan.layers.ring, bands.ring),
    () => apply("upper_attire", plan.layers.upper, bands.upper),
    () => (plan.layers.wristbands ?? []).forEach((list) => apply("wristband", list, bands.wristbands)),
    () => apply("boots", plan.layers.boots, bands.boots),
    () => apply("masks_etc", plan.layers.masks, bands.mask, plan.maskOffset),
    () => {
      apply("left_elbow_pad", plan.layers.elbowLeft, bands.elbows);
      apply("right_elbow_pad", plan.layers.elbowRight, bands.elbows);
    },
    () => {
      apply("left_knee_pad", plan.layers.kneeLeft, bands.knees);
      apply("right_knee_pad", plan.layers.kneeRight, bands.knees);
    },
    () => apply("gloves", plan.layers.gloves, bands.gloves),
  ];

  for (const step of plan.steps) if (step < steps.length) steps[step]();
  if (plan.entranceBeforeHair) apply("entrance_attire", plan.layers.entrance, bands.entrance);
  if (plan.frontHair && face && plan.frontHair.pixels > 0) {
    draw("front_hair", 20, face, plan.frontHair.pixels, plan.frontHair.palette, bands.hair, 0, {
      kind: "hair",
      hairColour: plan.hairColour,
      colours: [0, 0],
    });
  }
  const hairPalette = t.hair.palettes[plan.hairColour];
  for (const entry of plan.layers.hair ?? []) {
    if (!entry.texture || !layered(entry.slot)) continue;
    if (
      draw("hair_type", entry.slot, out[entry.slot], entry.texture, hairPalette, bands.hair, 0, {
        kind: "hair",
        hairColour: plan.hairColour,
        colours: entry.colours,
      })
    ) {
      recolour(manifest, out[entry.slot], entry.colours, bands.hair);
    }
  }
  if (!plan.entranceBeforeHair) apply("entrance_attire", plan.layers.entrance, bands.entrance);
  if (plan.hatsAllowed) apply("hats_caps", plan.layers.hats, bands.hat);
  return out;
}

/** Composes every active slot tile for a plan in palette-index space. */
export function composeSlots(
  manifest: CharacterManifest,
  plan: CostumePlan,
  store: TileAssetStore,
): Record<number, ComposedTile> {
  return runSlotComposition(manifest, plan, store);
}

/** Composes every active slot tile at 4x HD RGBA resolution alongside N64 palette-index truth. */
export function composeHdSlots(
  manifest: CharacterManifest,
  plan: CostumePlan,
  store: TileAssetStore,
  hdStore: HdTileAssetStore,
): Record<number, ComposedTile> {
  return runSlotComposition(manifest, plan, store, hdStore);
}

/** Collects every picture and palette id that composeSlots will read for `plan`. */
export function filesForPlan(
  manifest: CharacterManifest,
  plan: CostumePlan,
): { pictures: number[]; palettes: number[] } {
  const pictures = new Set<number>();
  const palettes = new Set<number>();
  const empty = new Uint8Array(0);
  const store: TileAssetStore = {
    picture: (id) => {
      pictures.add(id);
      return { width: 0, height: 0, eightBit: true, payload: empty };
    },
    palette: (id) => {
      palettes.add(id);
      return empty;
    },
  };
  composeSlots(manifest, plan, store);
  return { pictures: [...pictures], palettes: [...palettes] };
}
