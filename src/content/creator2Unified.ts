/**
 * Unified Base Mesh engine for HD Character Creator 2.
 *
 * One body, one bald head and any number of standalone garments are assembled on VPG
 * Rig 2.0 by adding stored vertex deltas (`base + delta * amount`). Garments follow the
 * skin they lie on, so no body triangle is ever removed.
 *
 * Pure TypeScript (no Babylon, no DOM): preview, GLB export and Node tests share it.
 *
 * Vertex order. Every index and delta in the unified assets counts glTF vertices exactly
 * as stored in the GLB: the skin primitive(s) first, then the remaining primitives (eyes,
 * teeth) in file order. A head morph may cover the skin only; eyes and teeth then follow it.
 */

import {
  applyBodyMorph,
  applyHeadMorph,
  isBodyMorphActive,
  isHeadMorphActive,
  type Creator2BodyMorph,
  type Creator2HeadMorph,
} from "./creator2Morph";
import {
  BREAST_LENGTH,
  VPG2_INDEX,
  VPG2_TEMPLATE,
  breastBones,
  buildSkeleton,
  readAccessor,
  readGlb,
  setWeights,
  skinBreasts,
  type Vec3,
  type Vpg2AssembledRig,
  type Vpg2ParsedPiece,
  type Vpg2Primitive,
} from "./creator2Rig";
import {
  clampSlider,
  defaultSliders,
  evaluateSliders,
  isSliderKey,
  leftSideWeights,
  moveEyes,
  UNIFIED_SLIDER_KEYS,
  normalizeAsymmetry,
  normalizeSliders,
  type SliderAsymmetry,
  type UnifiedSliderBasis,
  type UnifiedSliders,
} from "./creator2Sliders";

export * from "./creator2Sliders";

// ---------------------------------------------------------------------------
// Asset contract
// ---------------------------------------------------------------------------

export interface UnifiedMorphEntry {
  id: string;
  label: string;
  file: string;
  female?: boolean;
}

export interface UnifiedFileEntry {
  id: string;
  label: string;
  file: string;
}

export interface UnifiedHairEntry extends UnifiedFileEntry {
  category?: string;
}

export interface UnifiedTattooEntry extends UnifiedFileEntry {
  region: string;
}

export interface UnifiedClothingLayerEntry extends UnifiedFileEntry {
  category: string;
  dyeable?: boolean;
}

export interface UnifiedClothingMeshEntry extends UnifiedClothingLayerEntry {
  target: "body" | "head";
}

/** A transparent picture on the head: brows, lashes, makeup or face paint. */
export interface UnifiedOverlayEntry extends UnifiedFileEntry {
  category?: string;
  dyeable?: boolean;
}

/** A rigid model whose origin is put on a joint of the assembled rig. */
export interface UnifiedPropEntry extends UnifiedFileEntry {
  /** VPG Rig 2.0 bone; upper and lower case are the same. */
  bone: string;
  /** From the joint, in metres along the model axes (Y up, Z forward) in the rest pose. */
  offset?: Vec3;
  /** Turns about X, then Y, then Z, in radians. */
  rotation?: Vec3;
  scale?: number;
  dyeable?: boolean;
}

/** Neutral paired fits for comparison. They never replace dressed roster presets. */
export interface CalibrationEntry {
  id: string;
  label: string;
  sex: UnifiedSex;
  morph: string;
  source: "high-poly" | "roster";
  reconstruction?: {
    profile?: "refined" | "proportions" | "highpoly";
    split: "training" | "holdout";
    sliders: Omit<UnifiedSliders, "muscleDefinition">;
  };
}

export interface UnifiedManifest {
  version: number;
  baseBody: string;
  baseHead: string;
  textures: {
    bodySkin: string;
    headSkin: string;
    bodySkinFemale?: string;
    headSkinFemale?: string;
    /** Whole body skins for the ends of the Muscle Definition slider. */
    bodySkinSoft?: string;
    bodySkinRipped?: string;
    bodySkinFemaleSoft?: string;
    bodySkinFemaleRipped?: string;
    /** White (or opaque) where the lips are. */
    lipMask?: string;
    eyes: string;
    teeth: string;
  };
  /** Descriptors of the slider bases. Without them the sliders do not move the meshes. */
  sliders?: { body?: string; head?: string };
  /** Phase 2.5. Stored separately so older saves and dressed presets keep their shapes. */
  calibratedSliders?: { body: string; head: string };
  refinedSliders?: { body: string; head: string };
  proportionSliders?: { body: string; head: string };
  highpolySliders?: { body: string; head: string };
  neckCollar: { bodyVertexIndices: number[]; headVertexIndices: number[] };
  femaleRig: { breast_l: Vec3; breast_r: Vec3 };
  bodyMorphs: UnifiedMorphEntry[];
  headMorphs: UnifiedMorphEntry[];
  hairMeshes: UnifiedHairEntry[];
  clothingLayers: UnifiedClothingLayerEntry[];
  clothingMeshes: UnifiedClothingMeshEntry[];
  faces: UnifiedFileEntry[];
  bodySkins?: UnifiedFileEntry[];
  facialHair: UnifiedFileEntry[];
  hairlines: UnifiedFileEntry[];
  tattoos: UnifiedTattooEntry[];
  // Added in Phase 1.5; absent from older manifests.
  eyeTypes?: UnifiedFileEntry[];
  eyelashes?: UnifiedOverlayEntry[];
  eyebrows?: UnifiedOverlayEntry[];
  makeup?: UnifiedOverlayEntry[];
  facepaint?: UnifiedOverlayEntry[];
  frontHairMeshes?: UnifiedHairEntry[];
  entranceProps?: UnifiedPropEntry[];
  rosterPresets?: UnifiedFileEntry[];
  calibrationRoster?: CalibrationEntry[];
}

const OPTIONAL_TEXTURES = [
  "bodySkinFemale",
  "headSkinFemale",
  "bodySkinSoft",
  "bodySkinRipped",
  "bodySkinFemaleSoft",
  "bodySkinFemaleRipped",
  "lipMask",
] as const;

const OPTIONAL_LISTS = [
  "bodySkins",
  "eyeTypes",
  "eyelashes",
  "eyebrows",
  "makeup",
  "facepaint",
  "frontHairMeshes",
  "entranceProps",
  "rosterPresets",
] as const;

export interface UnifiedMorphDelta {
  id: string;
  target: "body" | "head";
  vertexCount: number;
  female?: boolean;
  /** [dx0, dy0, dz0, ...] in glTF metres, `vertexCount * 3` long. */
  deltas: ArrayLike<number>;
  boneHeadDeltas?: Record<string, Vec3>;
  breastHeads?: { breast_l: Vec3; breast_r: Vec3 };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));

/** A path inside the unified folder: relative, with no way out of it. */
function isAssetPath(v: unknown): v is string {
  return typeof v === "string" && /^[\w-][\w. -]*(\/[\w-][\w. -]*)*$/.test(v);
}

/** The rig's own spelling of a bone name, or undefined for a bone it does not have. */
export function rigBoneName(name: string): string | undefined {
  if (name in VPG2_INDEX) return name;
  return Object.keys(VPG2_INDEX).find((b) => b.toLowerCase() === name.toLowerCase());
}

/** Check a downloaded manifest. Throws with the offending field; missing lists count as empty. */
export function parseUnifiedManifest(raw: unknown): UnifiedManifest {
  const fail = (what: string): never => {
    throw new Error(`Unified manifest: ${what}`);
  };
  if (!isRecord(raw)) return fail("not an object");
  const path = (v: unknown, what: string): string => (isAssetPath(v) ? v : fail(`${what} is not a file path`));
  const vec = (v: unknown, what: string): Vec3 => (isVec3(v) ? v : fail(`${what} is not a position`));
  const indices = (v: unknown, what: string): number[] =>
    Array.isArray(v) && v.length && v.every((n) => Number.isInteger(n) && n >= 0) ? v : fail(`${what} has no vertex indices`);
  const list = <T extends UnifiedFileEntry>(key: string, needs: string[] = []): T[] => {
    const entries = raw[key] ?? [];
    if (!Array.isArray(entries)) return fail(`${key} is not a list`);
    const seen = new Set<string>();
    for (const e of entries) {
      if (!isRecord(e) || typeof e.id !== "string" || !e.id) return fail(`${key} has an entry without an id`);
      if (seen.has(e.id)) return fail(`${key} lists ${e.id} twice`);
      seen.add(e.id);
      path(e.file, `${key}.${e.id}.file`);
      for (const n of ["label", ...needs]) if (typeof e[n] !== "string" || !e[n]) return fail(`${key}.${e.id} has no ${n}`);
      if (needs.includes("target") && e.target !== "body" && e.target !== "head") return fail(`${key}.${e.id} has an unknown target`);
    }
    return entries as T[];
  };
  const tex = isRecord(raw.textures) ? raw.textures : fail("textures are missing");
  const collar = isRecord(raw.neckCollar) ? raw.neckCollar : fail("neckCollar is missing");
  const female = isRecord(raw.femaleRig) ? raw.femaleRig : fail("femaleRig is missing");
  const sliders = raw.sliders ?? null;
  if (sliders !== null && !isRecord(sliders)) return fail("sliders is not an object");
  const bases = Object.fromEntries(
    (["body", "head"] as const).flatMap((k) => (sliders?.[k] != null ? [[k, path(sliders[k], `sliders.${k}`)]] : [])),
  );
  const profile = (key: "calibratedSliders" | "refinedSliders" | "proportionSliders" | "highpolySliders") => {
    const pair = raw[key];
    if (pair == null) return undefined;
    if (!isRecord(pair)) return fail(`${key} is not an object`);
    return { body: path(pair.body, `${key}.body`), head: path(pair.head, `${key}.head`) };
  };
  const calibratedSliders = profile("calibratedSliders");
  const refinedSliders = profile("refinedSliders");
  const proportionSliders = profile("proportionSliders");
  const highpolySliders = profile("highpolySliders");
  const listed = Object.fromEntries(OPTIONAL_LISTS.flatMap((k) => (raw[k] != null ? [[k, list(k)]] : [])));
  const bodyMorphs = list<UnifiedMorphEntry>("bodyMorphs");
  const headMorphs = list<UnifiedMorphEntry>("headMorphs");
  const calibrationRoster: CalibrationEntry[] = [];
  if (raw.calibrationRoster != null) {
    if (!Array.isArray(raw.calibrationRoster)) return fail("calibrationRoster is not a list");
    for (const row of raw.calibrationRoster) {
      if (!isRecord(row)) return fail("invalid calibration entry");
      const { id, label, sex, morph, source } = row;
      if (typeof id !== "string" || !id || typeof label !== "string" || !label || typeof morph !== "string" ||
          (sex !== "male" && sex !== "female") || (source !== "high-poly" && source !== "roster")) {
        return fail("invalid calibration entry");
      }
      if (calibrationRoster.some((e) => e.id === id || e.morph === morph)) return fail(`duplicate calibration entry ${id}`);
      if (![bodyMorphs, headMorphs].every((entries) => entries.some((e) => e.id === morph && !!e.female === (sex === "female")))) {
        return fail(`calibration entry ${id} needs matching head and body morphs`);
      }
      const entry: CalibrationEntry = { id, label, sex, morph, source };
      const fit = row.reconstruction;
      if (fit != null) {
        if (!isRecord(fit) || !isRecord(fit.sliders) ||
            (fit.profile === "highpoly" ? !highpolySliders :
              fit.profile === "proportions" ? !proportionSliders :
              fit.profile === "refined" ? !refinedSliders : fit.profile !== undefined || !calibratedSliders) ||
            (fit.split !== "training" && fit.split !== "holdout")) {
          return fail(`invalid reconstruction for ${id}`);
        }
        const values = fit.sliders;
        const geometry = UNIFIED_SLIDER_KEYS.filter((k) => k !== "muscleDefinition");
        if (Object.keys(values).length !== geometry.length || geometry.some((k) => clampSlider(values[k]) !== values[k])) {
          return fail(`invalid geometry sliders for ${id}`);
        }
        entry.reconstruction = { split: fit.split, sliders: values as Omit<UnifiedSliders, "muscleDefinition"> };
        if (fit.profile === "refined" || fit.profile === "proportions" || fit.profile === "highpoly") {
          entry.reconstruction.profile = fit.profile;
        }
      }
      calibrationRoster.push(entry);
    }
  }
  for (const prop of (listed.entranceProps ?? []) as unknown as Record<string, unknown>[]) {
    const what = `entranceProps.${String(prop.id)}`;
    if (typeof prop.bone !== "string" || !rigBoneName(prop.bone)) return fail(`${what} has an unknown bone`);
    for (const k of ["offset", "rotation"]) if (prop[k] != null) vec(prop[k], `${what}.${k}`);
    if (prop.scale != null && !(Number.isFinite(prop.scale) && (prop.scale as number) > 0)) return fail(`${what} has a bad scale`);
  }
  return {
    version: Number(raw.version) || 1,
    baseBody: path(raw.baseBody, "baseBody"),
    baseHead: path(raw.baseHead, "baseHead"),
    textures: {
      bodySkin: path(tex.bodySkin, "textures.bodySkin"),
      headSkin: path(tex.headSkin, "textures.headSkin"),
      ...Object.fromEntries(OPTIONAL_TEXTURES.flatMap((k) => (tex[k] != null ? [[k, path(tex[k], `textures.${k}`)]] : []))),
      eyes: path(tex.eyes, "textures.eyes"),
      teeth: path(tex.teeth, "textures.teeth"),
    },
    ...(sliders ? { sliders: bases } : {}),
    ...(calibratedSliders ? { calibratedSliders } : {}),
    ...(refinedSliders ? { refinedSliders } : {}),
    ...(proportionSliders ? { proportionSliders } : {}),
    ...(highpolySliders ? { highpolySliders } : {}),
    neckCollar: {
      bodyVertexIndices: indices(collar.bodyVertexIndices, "neckCollar.bodyVertexIndices"),
      headVertexIndices: indices(collar.headVertexIndices, "neckCollar.headVertexIndices"),
    },
    femaleRig: {
      breast_l: vec(female.breast_l, "femaleRig.breast_l"),
      breast_r: vec(female.breast_r, "femaleRig.breast_r"),
    },
    bodyMorphs,
    headMorphs,
    ...(raw.calibrationRoster != null ? { calibrationRoster } : {}),
    hairMeshes: list("hairMeshes"),
    clothingLayers: list("clothingLayers", ["category"]),
    clothingMeshes: list("clothingMeshes", ["category", "target"]),
    faces: list("faces"),
    facialHair: list("facialHair"),
    hairlines: list("hairlines"),
    tattoos: list("tattoos", ["region"]),
    ...listed,
  };
}

export function parseUnifiedMorph(raw: unknown): UnifiedMorphDelta {
  if (!isRecord(raw)) throw new Error("Unified morph is not an object");
  const id = String(raw.id ?? "?");
  const { deltas, vertexCount } = raw;
  if (raw.target !== "body" && raw.target !== "head") throw new Error(`Unified morph ${id} has no target`);
  if (!Array.isArray(deltas) || deltas.length !== Number(vertexCount) * 3 || !deltas.every((n) => Number.isFinite(n))) {
    throw new Error(`Unified morph ${id} needs ${Number(vertexCount) * 3} finite delta values`);
  }
  const bones = isRecord(raw.boneHeadDeltas) ? raw.boneHeadDeltas : {};
  for (const [name, v] of Object.entries(bones)) {
    if (!(name in VPG2_INDEX) || !isVec3(v)) throw new Error(`Unified morph ${id} has a bad bone offset for ${name}`);
  }
  const breasts = raw.breastHeads;
  if (breasts != null && !(isRecord(breasts) && isVec3(breasts.breast_l) && isVec3(breasts.breast_r))) {
    throw new Error(`Unified morph ${id} has bad breast joints`);
  }
  return {
    id,
    target: raw.target,
    vertexCount: Number(vertexCount),
    female: raw.female === true,
    deltas: Float32Array.from(deltas),
    boneHeadDeltas: bones as Record<string, Vec3>,
    breastHeads: (breasts ?? undefined) as UnifiedMorphDelta["breastHeads"],
  };
}

// ---------------------------------------------------------------------------
// Wrestler state
// ---------------------------------------------------------------------------

export type UnifiedSex = "male" | "female";

export interface UnifiedPick {
  id: string;
  color: string | null;
}

/** `hair` value for a painted hairline or buzz cut worn without a 3D hair mesh. */
export const PAINTED_HAIR = "__painted__";

export interface Creator2UnifiedState {
  sex: UnifiedSex;
  /** Absent on legacy characters. Slider numbers are specific to their basis. */
  sliderProfile?: "calibrated" | "refined" | "proportions" | "highpoly";
  /** Wrestler build and head shape; null keeps the base mesh. */
  bodyMorph: string | null;
  bodyAmount: number;
  headMorph: string | null;
  headAmount: number;
  /** "" is bald, `PAINTED_HAIR` shows only the hairline, anything else is a hair mesh id. */
  hair: string;
  hairline: string;
  /** "" is the base head skin. */
  face: string;
  bodySkin: string;
  facialHair: string;
  tattoos: string[];
  layers: UnifiedPick[];
  meshes: UnifiedPick[];
  /** All 75 sliders, -100 to 100. */
  sliders: UnifiedSliders;
  /** Left and right differences from Face or Body Sculpt. */
  asymmetry: SliderAsymmetry;
  /** A front hair mesh or a painted hairline; "" is none. */
  frontHair: string;
  /** "" is the base eye. In the other fields "" is none, and a null colour the picture's own. */
  eyeType: string;
  eyelashes: string;
  eyelashesColor: string | null;
  /** Without a colour of their own, eyebrows and facial hair take the hair colour. */
  eyebrows: string;
  eyebrowsColor: string | null;
  makeup: string;
  makeupColor: string | null;
  mouthColor: string | null;
  facialHairColor: string | null;
  facepaint: string;
  facepaintColor: string | null;
  /** A clothing mesh. */
  hat: string;
  hatColor: string | null;
  /** Clothing layers or meshes, and props, worn only while `previewEntrance` is on. */
  entranceAttire: UnifiedPick[];
  entranceProps: UnifiedPick[];
  previewEntrance: boolean;
}

export function newUnifiedState(sex: UnifiedSex = "male"): Creator2UnifiedState {
  return {
    sex,
    bodyMorph: null,
    bodyAmount: 1,
    headMorph: null,
    headAmount: 1,
    hair: "",
    hairline: "",
    face: "",
    bodySkin: "",
    facialHair: "",
    tattoos: [],
    layers: [],
    meshes: [],
    sliders: defaultSliders(),
    asymmetry: {},
    frontHair: "",
    eyeType: "",
    eyelashes: "",
    eyelashesColor: null,
    eyebrows: "",
    eyebrowsColor: null,
    makeup: "",
    makeupColor: null,
    mouthColor: null,
    facialHairColor: null,
    facepaint: "",
    facepaintColor: null,
    hat: "",
    hatColor: null,
    entranceAttire: [],
    entranceProps: [],
    previewEntrance: false,
  };
}

const DEFAULT_ATTIRE: Readonly<Record<UnifiedSex, string>> = { male: "trunks_black_classic", female: "female_base_attire" };
const DEFAULT_EYEBROWS = "brows_natural";

/** A base as the creator offers it: wearing its ring attire and eyebrows, where those are installed. */
export function newUnifiedBase(sex: UnifiedSex, manifest: UnifiedManifest | null): Creator2UnifiedState {
  const u = newUnifiedState(sex);
  if (manifest?.highpolySliders) u.sliderProfile = "highpoly";
  else if (manifest?.refinedSliders) u.sliderProfile = "refined";
  else if (manifest?.calibratedSliders) u.sliderProfile = "calibrated";
  const attire = DEFAULT_ATTIRE[sex];
  if (manifest?.clothingLayers.some((e) => e.id === attire)) u.layers = [{ id: attire, color: null }];
  if (manifest?.eyebrows?.some((e) => e.id === DEFAULT_EYEBROWS)) u.eyebrows = DEFAULT_EYEBROWS;
  return u;
}

export function sliderFiles(manifest: UnifiedManifest, profile: Creator2UnifiedState["sliderProfile"]) {
  switch (profile) {
    case "highpoly": return manifest.highpolySliders;
    case "proportions": return manifest.proportionSliders;
    case "refined": return manifest.refinedSliders;
    case "calibrated": return manifest.calibratedSliders;
    default: return manifest.sliders;
  }
}

/** Use exactly one source of shape. The female base is still applied by planUnifiedMorphs. */
export function calibrationState(fit: CalibrationEntry, manifest: UnifiedManifest, slidersOnly: boolean): Creator2UnifiedState {
  const u = newUnifiedBase(fit.sex, manifest);
  if (slidersOnly) {
    const profile = fit.reconstruction?.profile ?? "calibrated";
    if (!fit.reconstruction || !sliderFiles(manifest, profile)) {
      throw new Error(`Missing reconstruction for ${fit.id}`);
    }
    u.sliderProfile = profile;
    Object.assign(u.sliders, fit.reconstruction.sliders);
  } else {
    u.headMorph = u.bodyMorph = fit.morph;
  }
  return u;
}

/** Turn a wrestler into the other base, swapping the default attire if it is still worn. */
export function switchUnifiedSex(u: Creator2UnifiedState, manifest: UnifiedManifest | null): void {
  const from = DEFAULT_ATTIRE[u.sex];
  u.sex = u.sex === "male" ? "female" : "male";
  const to = DEFAULT_ATTIRE[u.sex];
  if (!manifest?.clothingLayers.some((e) => e.id === to)) return;
  u.layers = u.layers.map((p) => (p.id === from ? { ...p, id: to } : p));
}

const HEX = /^#[0-9a-f]{6}$/i;

/** Clean up a saved or imported unified block; null when the wrestler is not a unified one. */
export function normalizeUnifiedState(raw: unknown): Creator2UnifiedState | null {
  if (!isRecord(raw)) return null;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const amount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);
  const colour = (v: unknown) => (HEX.test(text(v)) ? text(v) : null);
  const picks = (v: unknown): UnifiedPick[] =>
    (Array.isArray(v) ? v : [])
      .map((p) => (typeof p === "string" ? { id: p } : p))
      .filter((p) => isRecord(p) && typeof p.id === "string" && p.id)
      .map((p) => ({ id: p.id, color: HEX.test(text(p.color)) ? p.color : null }));
  return {
    sex: raw.sex === "female" ? "female" : "male",
    ...(raw.sliderProfile === "calibrated" || raw.sliderProfile === "refined" || raw.sliderProfile === "proportions" || raw.sliderProfile === "highpoly" ? { sliderProfile: raw.sliderProfile } : {}),
    bodyMorph: text(raw.bodyMorph) || null,
    bodyAmount: amount(raw.bodyAmount),
    headMorph: text(raw.headMorph) || null,
    headAmount: amount(raw.headAmount),
    hair: text(raw.hair),
    hairline: text(raw.hairline),
    face: text(raw.face),
    bodySkin: text(raw.bodySkin),
    facialHair: text(raw.facialHair),
    tattoos: (Array.isArray(raw.tattoos) ? raw.tattoos : []).filter((t): t is string => typeof t === "string" && t !== ""),
    layers: picks(raw.layers),
    meshes: picks(raw.meshes),
    sliders: normalizeSliders(raw.sliders),
    asymmetry: normalizeAsymmetry(raw.asymmetry),
    frontHair: text(raw.frontHair),
    eyeType: text(raw.eyeType),
    eyelashes: text(raw.eyelashes),
    eyelashesColor: colour(raw.eyelashesColor),
    eyebrows: text(raw.eyebrows),
    eyebrowsColor: colour(raw.eyebrowsColor),
    makeup: text(raw.makeup),
    makeupColor: colour(raw.makeupColor),
    mouthColor: colour(raw.mouthColor),
    facialHairColor: colour(raw.facialHairColor),
    facepaint: text(raw.facepaint),
    facepaintColor: colour(raw.facepaintColor),
    hat: text(raw.hat),
    hatColor: colour(raw.hatColor),
    entranceAttire: picks(raw.entranceAttire),
    entranceProps: picks(raw.entranceProps),
    previewEntrance: raw.previewEntrance === true,
  };
}

// ---------------------------------------------------------------------------
// Roster presets
// ---------------------------------------------------------------------------

/** A roster wrestler rebuilt from the unified parts (`unified/roster_presets/<id>.json`). */
export interface UnifiedRosterPreset {
  /** The original pilots predate calibration. Leave those on the authored basis. */
  sliderProfile?: Creator2UnifiedState["sliderProfile"];
  version: number;
  /** Catalog id such as `2010_Jeff`, or a standalone unified id such as `goldberg`. */
  id: string;
  name: string;
  sex: UnifiedSex;
  skin: string | null;
  eyeColor: string | null;
  hairColor: string;
  /** Any of the 75 sliders; the rest are 0. */
  sliders: Partial<UnifiedSliders>;
  bodyMorph?: string;
  headMorph?: string;
  face?: string;
  bodySkin?: string;
  hair?: string;
  frontHair?: string;
  hairline?: string;
  eyeType?: string;
  eyebrows?: string;
  eyebrowsColor?: string | null;
  eyelashes?: string;
  eyelashesColor?: string | null;
  makeup?: string;
  makeupColor?: string | null;
  mouthColor?: string | null;
  facialHair?: string;
  facialHairColor?: string | null;
  facepaint?: string;
  facepaintColor?: string | null;
  hat?: string;
  hatColor?: string | null;
  tattoos?: string[];
  layers?: UnifiedPick[];
  meshes?: UnifiedPick[];
  entranceAttire?: UnifiedPick[];
  entranceProps?: UnifiedPick[];
}

const PRESET_PARTS = [
  "bodyMorph", "headMorph", "face", "bodySkin", "hair", "frontHair", "hairline", "eyeType", "eyebrows", "eyelashes", "makeup", "facialHair", "facepaint", "hat",
] as const;
const PRESET_COLOURS = [
  "eyebrowsColor", "eyelashesColor", "makeupColor", "mouthColor", "facialHairColor", "facepaintColor", "hatColor",
] as const;
const PRESET_PICKS = ["layers", "meshes", "entranceAttire", "entranceProps"] as const;

/** Check a downloaded roster preset. Throws with the offending field; fields it does not know are left out. */
export function parseUnifiedRosterPreset(raw: unknown): UnifiedRosterPreset {
  if (!isRecord(raw)) throw new Error("Roster preset: not an object");
  const fail = (what: string): never => {
    throw new Error(`Roster preset ${typeof raw.id === "string" && raw.id ? raw.id : "?"}: ${what}`);
  };
  const text = (v: unknown, what: string): string => (typeof v === "string" && v.trim() ? v : fail(`${what} is missing`));
  const colour = (v: unknown, what: string): string | null => {
    if (v == null) return null;
    return typeof v === "string" && HEX.test(v) ? v.toLowerCase() : fail(`${what} is not a #rrggbb colour`);
  };
  const { sex, sliders: values } = raw;
  const version = raw.version ?? 1;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) return fail("version is not a whole number");
  const id = text(raw.id, "id");
  const name = text(raw.name, "name");
  if (sex !== "male" && sex !== "female") return fail("sex is neither male nor female");
  if (!isRecord(values)) return fail("sliders are missing");
  const sliders: Partial<UnifiedSliders> = {};
  for (const [key, v] of Object.entries(values)) {
    if (!isSliderKey(key)) return fail(`${key} is not a slider`);
    if (typeof v !== "number" || !Number.isFinite(v)) return fail(`sliders.${key} is not a number`);
    sliders[key] = clampSlider(v);
  }
  const out: UnifiedRosterPreset = {
    version,
    id,
    name,
    sex,
    skin: colour(raw.skin, "skin"),
    eyeColor: colour(raw.eyeColor, "eyeColor"),
    hairColor: colour(raw.hairColor, "hairColor") ?? fail("hairColor is missing"),
    sliders,
  };
  if (raw.sliderProfile !== undefined) {
    if (raw.sliderProfile !== "calibrated" && raw.sliderProfile !== "refined" && raw.sliderProfile !== "proportions" && raw.sliderProfile !== "highpoly") {
      return fail("unknown slider profile");
    }
    out.sliderProfile = raw.sliderProfile;
  }
  for (const key of PRESET_PARTS) {
    const v = raw[key];
    if (v == null) continue;
    out[key] = typeof v === "string" ? v : fail(`${key} is not a part id`);
  }
  for (const key of PRESET_COLOURS) if (raw[key] !== undefined) out[key] = colour(raw[key], key);
  if (raw.tattoos != null) {
    if (!Array.isArray(raw.tattoos)) return fail("tattoos is not a list");
    out.tattoos = raw.tattoos.map((t, i) => text(t, `tattoos[${i}]`));
  }
  for (const key of PRESET_PICKS) {
    const list = raw[key];
    if (list == null) continue;
    if (!Array.isArray(list)) return fail(`${key} is not a list`);
    out[key] = list.map((pick: unknown, i): UnifiedPick => {
      const what = `${key}[${i}]`;
      if (!isRecord(pick)) return fail(`${what} is not an object`);
      return { id: text(pick.id, `${what}.id`), color: colour(pick.color, `${what}.color`) };
    });
  }
  return out;
}

/** The look of a roster preset. Parts the manifest does not list are left off. */
export function unifiedStateFromPreset(
  preset: UnifiedRosterPreset,
  manifest: UnifiedManifest,
): { name: string; skin: string | null; eyeColor: string | null; hairColor: string; unified: Creator2UnifiedState } {
  type List = ReadonlyArray<{ id: string }> | undefined;
  const listed = (id: string, ...lists: List[]) => lists.some((list) => list?.some((e) => e.id === id));
  const part = (id: string | undefined, ...lists: List[]) => (id && listed(id, ...lists) ? id : "");
  const picks = (from: readonly UnifiedPick[] | undefined, ...lists: List[]) =>
    (from ?? []).filter((p, i, all) => listed(p.id, ...lists) && all.findIndex((q) => q.id === p.id) === i);

  const hairline = part(preset.hairline, manifest.hairlines);
  let hair = part(preset.hair, manifest.hairMeshes);
  // Also when the 3D hair is not installed yet; an empty `hair` says bald
  if (!hair && hairline && preset.hair !== "") hair = PAINTED_HAIR;

  // The HATS menu only knows `hat`, so that is where a hat belongs
  const isHat = (id: string) => manifest.clothingMeshes.some((e) => e.id === id && e.category === "hats_caps");
  let meshes = picks(preset.meshes, manifest.clothingMeshes);
  let hat = part(preset.hat, manifest.clothingMeshes);
  let hatColor = preset.hatColor ?? null;
  const loose = hat ? undefined : meshes.find((p) => isHat(p.id));
  if (loose) ({ id: hat, color: hatColor } = loose);
  meshes = meshes.filter((p) => p.id !== hat);

  const bodyMorph = part(preset.bodyMorph, manifest.bodyMorphs) || null;
  const headMorph = part(preset.headMorph, manifest.headMorphs) || null;

  if (preset.sliderProfile && !sliderFiles(manifest, preset.sliderProfile)) {
    throw new Error(`Missing ${preset.sliderProfile} slider basis for ${preset.id}`);
  }
  const unified: Creator2UnifiedState = {
    ...newUnifiedState(preset.sex),
    sliderProfile: preset.sliderProfile,
    bodyMorph,
    headMorph,
    sliders: normalizeSliders(preset.sliders),
    face: part(preset.face, manifest.faces),
    bodySkin: part(preset.bodySkin, manifest.bodySkins),
    hair,
    hairline,
    frontHair: part(preset.frontHair, manifest.frontHairMeshes, manifest.hairlines),
    eyeType: part(preset.eyeType, manifest.eyeTypes),
    eyebrows: part(preset.eyebrows, manifest.eyebrows),
    eyelashes: part(preset.eyelashes, manifest.eyelashes),
    makeup: part(preset.makeup, manifest.makeup),
    facialHair: part(preset.facialHair, manifest.facialHair),
    facepaint: part(preset.facepaint, manifest.facepaint),
    ...Object.fromEntries(PRESET_COLOURS.map((k) => [k, preset[k] ?? null])),
    hat,
    hatColor,
    tattoos: [...new Set(preset.tattoos)].filter((id) => listed(id, manifest.tattoos)),
    layers: picks(preset.layers, manifest.clothingLayers),
    meshes,
    entranceAttire: picks(preset.entranceAttire, manifest.clothingMeshes, manifest.clothingLayers),
    entranceProps: picks(preset.entranceProps, manifest.entranceProps),
  };
  const { name, skin, eyeColor, hairColor } = preset;
  return { name, skin, eyeColor, hairColor, unified: normalizeUnifiedState(unified)! };
}

/** Find a wrestler by id (`2010_Jeff`) or by name (`jeff_hardy`, `jeff`), in any case. An id goes first. */
export function findRosterEntry<T extends { id: string }>(
  entries: readonly T[],
  wanted: string,
  namesOf: (entry: T) => ReadonlyArray<string | undefined>,
): T | undefined {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const key = slug(wanted);
  if (!key) return undefined;
  return (
    entries.find((e) => slug(e.id) === key) ??
    entries.find((e) => namesOf(e).some((name) => name && slug(name) === key)) ??
    entries.find((e) => slug(e.id).replace(/^\d{4}_/, "") === key)
  );
}

export interface UnifiedMorphPick {
  entry: UnifiedMorphEntry;
  amount: number;
}

/**
 * Morphs to stack for one part. A wrestler's morph is measured from the base mesh, so it
 * replaces the female base in the same proportion as it is blended in.
 */
export function planUnifiedMorphs(
  state: Creator2UnifiedState,
  manifest: Pick<UnifiedManifest, "bodyMorphs" | "headMorphs">,
  target: "body" | "head",
): UnifiedMorphPick[] {
  const list = target === "body" ? manifest.bodyMorphs : manifest.headMorphs;
  const id = target === "body" ? state.bodyMorph : state.headMorph;
  const picked = id ? list.find((m) => m.id === id) : undefined;
  const amount = picked ? (target === "body" ? state.bodyAmount : state.headAmount) : 0;
  const out: UnifiedMorphPick[] = [];
  if (state.sex === "female") {
    const base = femaleBaseMorph(manifest, target);
    if (base && base !== picked && amount < 1) out.push({ entry: base, amount: 1 - amount });
    else if (base && base === picked) return [{ entry: base, amount: 1 }];
  }
  if (picked && amount > 0) out.push({ entry: picked, amount });
  return out;
}

/** The morph that turns the base mesh into the female base; heads may not have one. */
export function femaleBaseMorph(
  manifest: Pick<UnifiedManifest, "bodyMorphs" | "headMorphs">,
  target: "body" | "head",
): UnifiedMorphEntry | undefined {
  const list = target === "body" ? manifest.bodyMorphs : manifest.headMorphs;
  return list.find((m) => /female/i.test(m.id)) ?? (target === "body" ? list.find((m) => m.female) : undefined);
}

/** What the address asks for. A part that is "" or an empty list is taken off; one that is missing stays as it was. */
export interface UnifiedQuery {
  /** A unified base, or null where `preset` or `roster` names a wrestler. */
  sex: UnifiedSex | null;
  /** Id or name of a roster wrestler, as a unified preset. */
  preset?: string;
  /** Id or name of a roster wrestler, as their row in the roster shows them. */
  roster?: string;
  /** Neutral paired head and body for inspecting a calibration target. */
  calibration?: string;
  slidersOnly?: boolean;
  /** Show roster wrestlers as the original SvR models even where they have a preset. */
  legacy: boolean;
  hair?: string;
  hairline?: string;
  face?: string;
  bodySkin?: string;
  facialHair?: string;
  bodyMorph?: string;
  headMorph?: string;
  tattoos?: string[];
  /** Layers, meshes and entrance attire together. */
  clothing?: string[];
  view?: string;
  cam?: "body" | "face";
  skin?: string;
  eyes?: string;
  hairColor?: string;
  /** Only the sliders named in the address. */
  sliders: Partial<UnifiedSliders>;
  entrance: boolean;
  props?: string[];
  frontHair?: string;
  eyeType?: string;
  eyelashes?: string;
  eyebrows?: string;
  makeup?: string;
  facepaint?: string;
  hat?: string;
  mouthColor?: string;
}

/**
 * Read `?unified=female&hair=…&view=clay&cam=face&skin=86502f&sliders=height:50,chestWidth:40&entrance=1`,
 * `?preset=2010_Jeff&hair=&tattoos=` or `?roster=2010_Jeff&legacy=1` for previews and Playwright.
 */
export function parseUnifiedQuery(search: string): UnifiedQuery | null {
  const q = new URLSearchParams(search);
  const base = q.get("unified");
  const preset = q.get("preset")?.trim() || undefined;
  const roster = q.get("roster")?.trim() || undefined;
  const calibration = !preset && !roster ? q.get("calibration")?.trim() || undefined : undefined;
  const sex = !preset && !roster && !calibration && (base === "male" || base === "female") ? base : null;
  if (!sex && !preset && !roster && !calibration) return null;
  const text = (k: string) => q.get(k) ?? undefined;
  const on = (k: string) => q.get(k) === "1" || q.get(k) === "true";
  const colour = (k: string) => {
    const v = `#${(q.get(k) ?? "").replace(/^#/, "")}`;
    return HEX.test(v) ? v.toLowerCase() : undefined;
  };
  const many = (k: string) => q.get(k)?.split(",").filter(Boolean);
  const cam = q.get("cam");
  const sliders: Partial<UnifiedSliders> = {};
  for (const part of many("sliders") ?? []) {
    const [key, value] = part.split(":");
    if (isSliderKey(key)) sliders[key] = clampSlider(Number(value));
  }
  return {
    sex,
    preset,
    roster,
    calibration,
    ...((calibration || preset) && (q.get("fit") === "sliders" || q.get("fit") === "reference")
      ? { slidersOnly: q.get("fit") === "sliders" } : {}),
    legacy: on("legacy"),
    hair: text("hair"),
    hairline: text("hairline"),
    face: text("face"),
    bodySkin: text("bodySkin"),
    facialHair: text("facialHair"),
    bodyMorph: text("bodyMorph"),
    headMorph: text("headMorph"),
    tattoos: many("tattoos"),
    clothing: many("clothing"),
    view: text("view"),
    cam: cam === "face" || cam === "body" ? cam : undefined,
    skin: colour("skin"),
    eyes: colour("eyes"),
    hairColor: colour("hairColor"),
    sliders,
    entrance: on("entrance"),
    props: many("props"),
    frontHair: text("frontHair"),
    eyeType: text("eyeType"),
    eyelashes: text("eyelashes"),
    eyebrows: text("eyebrows"),
    makeup: text("makeup"),
    facepaint: text("facepaint"),
    hat: text("hat"),
    mouthColor: colour("mouthColor"),
  };
}

/** Change a base or a roster preset, in place, by what the address names. */
export function applyUnifiedQuery(u: Creator2UnifiedState, q: UnifiedQuery, manifest: UnifiedManifest | null): void {
  for (const key of [
    "face", "bodySkin", "facialHair", "hairline", "hair", "frontHair", "eyeType", "eyelashes", "eyebrows", "makeup", "facepaint", "hat", "mouthColor",
  ] as const) {
    const v = q[key];
    if (v !== undefined) u[key] = v;
  }
  if (q.hair === "") {
    // Bald all the way, unless the address also asks for one of these
    u.hairline = q.hairline ?? "";
    u.frontHair = q.frontHair ?? "";
  } else if (q.hairline && !u.hair) u.hair = PAINTED_HAIR;
  if (q.bodyMorph !== undefined) u.bodyMorph = q.bodyMorph || null;
  if (q.headMorph !== undefined) u.headMorph = q.headMorph || null;
  if (q.tattoos) u.tattoos = q.tattoos;
  // On a base, `clothing=` without ids has always meant its default attire
  if (q.clothing && (q.clothing.length || !q.sex)) {
    const worn = [...u.layers, ...u.meshes, ...u.entranceAttire];
    const [layers, meshes] = [manifest?.clothingLayers ?? [], manifest?.clothingMeshes ?? []];
    const entrance = (id: string) => [...layers, ...meshes].some((e) => e.id === id && e.category === "entrance_attire");
    const picks = (ids: string[]) => ids.map((id): UnifiedPick => ({ id, color: worn.find((p) => p.id === id)?.color ?? null }));
    const ring = q.clothing.filter((id) => !entrance(id));
    u.layers = picks(ring.filter((id) => layers.some((e) => e.id === id)));
    u.meshes = picks(ring.filter((id) => meshes.some((e) => e.id === id)));
    u.entranceAttire = picks(q.clothing.filter(entrance));
  }
  if (q.props) u.entranceProps = q.props.map((id) => ({ id, color: null }));
  Object.assign(u.sliders, q.sliders);
  u.previewEntrance = q.entrance;
}

// ---------------------------------------------------------------------------
// GLB reading (vertex order and count are kept, unlike `parsePieceGlb`)
// ---------------------------------------------------------------------------

export type UnifiedSurface = "skin" | "eyes" | "teeth" | "part";

export interface UnifiedPrimitive extends Vpg2Primitive {
  surface: UnifiedSurface;
  /** The file has no weights for it. */
  unskinned: boolean;
}

export interface UnifiedParsedPiece extends Vpg2ParsedPiece {
  prims: UnifiedPrimitive[];
}

type Mat4 = number[];
const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      for (let k = 0; k < 4; k += 1) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    }
  }
  return o;
}

function localMatrix(n: { matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }): Mat4 {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

const transform = (m: Mat4, x: number, y: number, z: number, w: 0 | 1): Vec3 => [
  m[0] * x + m[4] * y + m[8] * z + m[12] * w,
  m[1] * x + m[5] * y + m[9] * z + m[13] * w,
  m[2] * x + m[6] * y + m[10] * z + m[14] * w,
];

/** Where a joint sits in mesh space: the point its inverse bind matrix sends to the origin. */
function jointHead(m: ArrayLike<number>): Vec3 {
  const at = (axis: number): number => {
    const o = axis * 4;
    const len = m[o] ** 2 + m[o + 1] ** 2 + m[o + 2] ** 2 || 1;
    return -(m[o] * m[12] + m[o + 1] * m[13] + m[o + 2] * m[14]) / len;
  };
  return [at(0), at(1), at(2)];
}

export function parseUnifiedGlb(u8: Uint8Array, kind: "base" | "part" = "base"): UnifiedParsedPiece {
  const glb = readGlb(u8);
  const { j } = glb;
  const parents = new Map<number, number>();
  j.nodes.forEach((n, i) => n.children?.forEach((c) => parents.set(c, i)));
  const world = (i: number): Mat4 => {
    const up = parents.get(i);
    return multiply(up == null ? IDENTITY : world(up), localMatrix(j.nodes[i]));
  };

  const joints: Record<string, Vec3> = {};
  const prims: UnifiedPrimitive[] = [];
  let skinned = false;

  j.nodes.forEach((node, nodeIndex) => {
    if (node.mesh == null) return;
    const mesh = j.meshes[node.mesh];
    const skin = node.skin != null ? j.skins?.[node.skin] : undefined;
    const lookup: number[] = [];
    if (skin) {
      const inverse = readAccessor(glb, skin.inverseBindMatrices);
      skin.joints.forEach((joint, i) => {
        const name = j.nodes[joint].name ?? "";
        const bone = VPG2_INDEX[name];
        if (bone == null) throw new Error(`"${name}" is not a VPG Rig 2.0 bone`);
        lookup.push(bone);
        joints[name] ??= jointHead(inverse.subarray(i * 16, i * 16 + 16));
      });
    }
    // glTF ignores the node transform of a skinned mesh.
    const place = skin ? IDENTITY : world(nodeIndex);

    for (const { attributes: A, indices, material } of mesh.primitives) {
      const at = readAccessor(glb, A.POSITION);
      const nv = at.length / 3;
      const names = `${node.name ?? ""} ${mesh.name ?? ""} ${j.materials?.[material]?.name ?? ""}`;
      const surface: UnifiedSurface =
        kind === "part" ? "part" : /eyes|eyeball/i.test(names) ? "eyes" : /teeth|tooth/i.test(names) ? "teeth" : "skin";
      const positions = new Float32Array(nv * 3);
      const normals = new Float32Array(nv * 3);
      const n = A.NORMAL != null ? readAccessor(glb, A.NORMAL) : null;
      for (let i = 0; i < at.length; i += 3) {
        positions.set(transform(place, at[i], at[i + 1], at[i + 2], 1), i);
        if (n) {
          const [x, y, z] = transform(place, n[i], n[i + 1], n[i + 2], 0);
          const l = Math.hypot(x, y, z) || 1;
          normals.set([x / l, y / l, z / l], i);
        }
      }
      const ix =
        indices != null ? Uint16Array.from(readAccessor(glb, indices)) : Uint16Array.from({ length: nv }, (_, i) => i);
      if (nv > 65535) throw new Error(`${mesh.name ?? "Mesh"} has more than 65535 vertices`);
      const prim: UnifiedPrimitive = {
        material: material ?? -1,
        positions,
        normals: n ? normals : recomputeUnifiedNormals(positions, ix),
        uvs: A.TEXCOORD_0 != null ? Float32Array.from(readAccessor(glb, A.TEXCOORD_0)) : new Float32Array(nv * 2),
        indices: ix,
        joints: new Uint8Array(nv * 4),
        weights: new Float32Array(nv * 4),
        colors: null,
        surface,
        unskinned: !(skin && A.JOINTS_0 != null && A.WEIGHTS_0 != null),
      };
      if (A.COLOR_0 != null) {
        const c = readAccessor(glb, A.COLOR_0);
        const width = c.length / nv;
        prim.colors = Float32Array.from({ length: nv * 4 }, (_, i) => (i % 4 < width ? c[(i >> 2) * width + (i % 4)] : 1));
      }
      if (prim.unskinned) {
        for (let v = 0; v < nv; v += 1) setWeights(prim, v, new Map([[VPG2_INDEX.Head, 1]]));
      } else {
        skinned = true;
        const J = readAccessor(glb, A.JOINTS_0);
        const W = readAccessor(glb, A.WEIGHTS_0);
        for (let v = 0; v < nv; v += 1) {
          const w = new Map<number, number>();
          for (let c = v * 4; c < v * 4 + 4; c += 1) {
            if (W[c] > 0) w.set(lookup[J[c]], (w.get(lookup[J[c]]) ?? 0) + W[c]);
          }
          if (!w.size) throw new Error(`${mesh.name ?? "Mesh"} vertex ${v} has no weights`);
          setWeights(prim, v, w);
        }
      }
      prims.push(prim);
    }
  });
  if (!prims.length) throw new Error("GLB has no mesh");
  // Stable sort: skin first, everything else in file order.
  prims.sort((a, b) => Number(a.surface !== "skin") - Number(b.surface !== "skin"));
  return { glb, skinned, joints, prims };
}

// ---------------------------------------------------------------------------
// Vertex maths
// ---------------------------------------------------------------------------

/** `base + delta * amount`. Pass the previous result as `basePositions` (and `out`) to stack morphs. */
export function applyVertexDeltaMorph(
  basePositions: Float32Array,
  deltas: ArrayLike<number>,
  amount: number,
  out: Float32Array = new Float32Array(basePositions.length),
): Float32Array {
  if (deltas.length !== basePositions.length || out.length !== basePositions.length) {
    throw new Error(`Morph covers ${deltas.length / 3} vertices, the mesh has ${basePositions.length / 3}`);
  }
  for (let i = 0; i < basePositions.length; i += 1) out[i] = basePositions[i] + deltas[i] * amount;
  return out;
}

/**
 * Smooth area-weighted normals. Vertices split by a UV seam share a normal; faces that
 * point the other way (two-sided cloth, closed lips) are kept apart.
 */
export function recomputeUnifiedNormals(positions: Float32Array, indices: Uint16Array | Uint32Array): Float32Array {
  const own = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const wx = positions[c] - positions[a];
    const wy = positions[c + 1] - positions[a + 1];
    const wz = positions[c + 2] - positions[a + 2];
    const n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
    for (const i of [a, b, c]) for (let k = 0; k < 3; k += 1) own[i + k] += n[k];
  }
  const groups = groupByPosition(positions);
  const out = new Float32Array(positions.length);
  for (const group of groups) {
    for (const v of group) {
      let x = 0;
      let y = 0;
      let z = 0;
      for (const u of group) {
        const dot = own[u * 3] * own[v * 3] + own[u * 3 + 1] * own[v * 3 + 1] + own[u * 3 + 2] * own[v * 3 + 2];
        if (dot < 0) continue;
        x += own[u * 3];
        y += own[u * 3 + 1];
        z += own[u * 3 + 2];
      }
      const l = Math.hypot(x, y, z);
      out.set(l ? [x / l, y / l, z / l] : [0, 1, 0], v * 3);
    }
  }
  return out;
}

function groupByPosition(p: Float32Array, among?: readonly number[]): number[][] {
  const by = new Map<string, number[]>();
  const add = (v: number) => {
    const key = `${Math.round(p[v * 3] * 1e5)},${Math.round(p[v * 3 + 1] * 1e5)},${Math.round(p[v * 3 + 2] * 1e5)}`;
    const list = by.get(key);
    if (list) list.push(v);
    else by.set(key, [v]);
  };
  if (among) among.forEach(add);
  else for (let v = 0; v < p.length / 3; v += 1) add(v);
  return [...by.values()];
}

const distance = (a: Float32Array, i: number, b: Float32Array, k: number): number =>
  Math.hypot(a[i * 3] - b[k * 3], a[i * 3 + 1] - b[k * 3 + 1], a[i * 3 + 2] - b[k * 3 + 2]);

function nearestOf(p: Float32Array, v: number, q: Float32Array, among: readonly number[]): number {
  let best = among[0];
  let far = Infinity;
  for (const u of among) {
    const d = distance(p, v, q, u);
    if (d < far) {
      far = d;
      best = u;
    }
  }
  return best;
}

/** Vertices of the body and the head that are one point of the neck ring. */
export interface CollarPoint {
  body: number[];
  head: number[];
}

/** Match both rings by position, since UV seams can split them into different vertex counts. */
export function pairNeckCollar(
  bodyPositions: Float32Array,
  bodyCollarIndices: readonly number[],
  headPositions: Float32Array,
  headCollarIndices: readonly number[],
): CollarPoint[] {
  const points = groupByPosition(bodyPositions, bodyCollarIndices).map((body): CollarPoint => ({ body, head: [] }));
  const of = new Map(points.flatMap((p) => p.body.map((v) => [v, p] as const)));
  for (const h of headCollarIndices) of.get(nearestOf(headPositions, h, bodyPositions, bodyCollarIndices))!.head.push(h);
  return points;
}

/**
 * Give both sides of the neck seam one shared normal, in place. Without `pairs` the two
 * index lists are matched entry by entry.
 */
export function weldSharedCollarNormals(
  bodyNormals: Float32Array,
  bodyCollarIndices: readonly number[],
  headNormals: Float32Array,
  headCollarIndices: readonly number[],
  pairs?: readonly CollarPoint[],
): void {
  if (!pairs && bodyCollarIndices.length !== headCollarIndices.length) {
    throw new Error("Neck rings of different lengths need explicit pairs");
  }
  const points = pairs ?? bodyCollarIndices.map((b, i) => ({ body: [b], head: [headCollarIndices[i]] }));
  for (const { body, head } of points) {
    if (!head.length) continue;
    const sum = [0, 0, 0];
    // Average each side first, so a UV-split vertex does not count twice.
    for (const [normals, list] of [[bodyNormals, body], [headNormals, head]] as const) {
      for (const v of list) for (let k = 0; k < 3; k += 1) sum[k] += normals[v * 3 + k] / list.length;
    }
    const l = Math.hypot(sum[0], sum[1], sum[2]);
    if (!l) continue;
    const n = sum.map((x) => x / l);
    for (const v of body) bodyNormals.set(n, v * 3);
    for (const v of head) headNormals.set(n, v * 3);
  }
}

/** Largest distance (metres) from any neck ring vertex to the other part's ring. */
export function computeNeckCollarMaxGap(
  bodyPositions: Float32Array,
  bodyCollarIndices: readonly number[],
  headPositions: Float32Array,
  headCollarIndices: readonly number[],
): number {
  if (!bodyCollarIndices.length || !headCollarIndices.length) return Infinity;
  let gap = 0;
  for (const h of headCollarIndices) {
    gap = Math.max(gap, distance(headPositions, h, bodyPositions, nearestOf(headPositions, h, bodyPositions, bodyCollarIndices)));
  }
  for (const b of bodyCollarIndices) {
    gap = Math.max(gap, distance(bodyPositions, b, headPositions, nearestOf(bodyPositions, b, headPositions, headCollarIndices)));
  }
  return gap;
}

export interface SurfaceBinding {
  neighbours: number;
  /** `neighbours` base vertices per garment vertex, with weights that add up to 1. */
  indices: Uint32Array;
  weights: Float32Array;
}

/** Tie every garment vertex to the skin vertices closest to it on the undeformed base mesh. */
export function bindMeshToSurface(
  garmentPositions: Float32Array,
  basePositions: Float32Array,
  kNearest = 4,
): SurfaceBinding {
  const nb = basePositions.length / 3;
  const ng = garmentPositions.length / 3;
  if (!nb) throw new Error("Cannot bind a garment to an empty mesh");
  const k = Math.max(1, Math.min(Math.floor(kNearest), nb));
  const indices = new Uint32Array(ng * k);
  const weights = new Float32Array(ng * k);
  const near = new Float64Array(k);
  const who = new Uint32Array(k);
  for (let g = 0; g < ng; g += 1) {
    near.fill(Infinity);
    const x = garmentPositions[g * 3];
    const y = garmentPositions[g * 3 + 1];
    const z = garmentPositions[g * 3 + 2];
    for (let b = 0; b < nb; b += 1) {
      const d =
        (basePositions[b * 3] - x) ** 2 + (basePositions[b * 3 + 1] - y) ** 2 + (basePositions[b * 3 + 2] - z) ** 2;
      if (d >= near[k - 1]) continue;
      let at = k - 1;
      while (at > 0 && near[at - 1] > d) {
        near[at] = near[at - 1];
        who[at] = who[at - 1];
        at -= 1;
      }
      near[at] = d;
      who[at] = b;
    }
    let sum = 0;
    for (let c = 0; c < k; c += 1) sum += 1 / (near[c] + 1e-10);
    for (let c = 0; c < k; c += 1) {
      indices[g * k + c] = who[c];
      weights[g * k + c] = 1 / (near[c] + 1e-10) / sum;
    }
  }
  return { neighbours: k, indices, weights };
}

/** Move a bound garment by what its skin moved (`baseDeltaPositions` = deformed - base). */
export function deformBoundMesh(
  garmentBasePositions: Float32Array,
  binding: SurfaceBinding,
  baseDeltaPositions: ArrayLike<number>,
): Float32Array {
  const out = new Float32Array(garmentBasePositions);
  const { neighbours: k, indices, weights } = binding;
  for (let g = 0; g < out.length / 3; g += 1) {
    for (let c = g * k; c < g * k + k; c += 1) {
      const b = indices[c] * 3;
      for (let a = 0; a < 3; a += 1) out[g * 3 + a] += baseDeltaPositions[b + a] * weights[c];
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

export interface UnifiedAppliedMorph {
  delta: UnifiedMorphDelta;
  amount: number;
}

export interface UnifiedAttachment {
  src: UnifiedParsedPiece;
  target: "body" | "head";
}

export interface UnifiedPropAttachment {
  src: UnifiedParsedPiece;
  bone: string;
  offset?: Vec3;
  rotation?: Vec3;
  scale?: number;
}

export interface UnifiedAssembleInput {
  manifest: Pick<UnifiedManifest, "neckCollar" | "femaleRig">;
  body: UnifiedParsedPiece;
  head: UnifiedParsedPiece;
  attachments?: readonly UnifiedAttachment[];
  bodyMorphs?: readonly UnifiedAppliedMorph[];
  headMorphs?: readonly UnifiedAppliedMorph[];
  /** Optional fine-tuning sliders, applied on top of the morphs. */
  bodySliders?: Creator2BodyMorph;
  headSliders?: Creator2HeadMorph;
  /** The 75 pure sliders, applied last. A slider without a basis has no effect. */
  sliders?: Readonly<Partial<UnifiedSliders>>;
  /** Left and right differences on top of `sliders`. */
  asymmetry?: Readonly<SliderAsymmetry>;
  sliderBasis?: { body?: UnifiedSliderBasis | null; head?: UnifiedSliderBasis | null };
  /** Whether sliders use their female side; by default, whether the morphs add up to a female body. */
  sex?: UnifiedSex;
  props?: readonly UnifiedPropAttachment[];
  height?: number;
  bulk?: number;
}

/** `pieces` are the body, the head, the attachments, then the props, each in the order given. */
export interface UnifiedAssembledRig extends Vpg2AssembledRig {
  female: boolean;
  /** Neck seam gap in metres, in the files and after all morphs. */
  baseCollarGap: number;
  collarGap: number;
  /** Height of the lowest body vertex in metres. */
  ground: number;
}

interface FlatPiece {
  positions: Float32Array;
  skinCount: number;
}

const flats = new WeakMap<UnifiedParsedPiece, FlatPiece>();
const bindings = new WeakMap<Float32Array, WeakMap<Float32Array, SurfaceBinding>>();
const restNormals = new WeakMap<Float32Array, Float32Array>();

function flatten(piece: UnifiedParsedPiece): FlatPiece {
  let flat = flats.get(piece);
  if (!flat) {
    const positions = new Float32Array(piece.prims.reduce((n, p) => n + p.positions.length, 0));
    let at = 0;
    let skinCount = 0;
    for (const p of piece.prims) {
      positions.set(p.positions, at);
      at += p.positions.length;
      if (p.surface === "skin") skinCount += p.positions.length / 3;
    }
    flat = { positions, skinCount };
    flats.set(piece, flat);
  }
  return flat;
}

function bindingFor(garment: Float32Array, base: Float32Array, k?: number): SurfaceBinding {
  let known = bindings.get(garment);
  if (!known) bindings.set(garment, (known = new WeakMap()));
  let binding = known.get(base);
  if (!binding) known.set(base, (binding = bindMeshToSurface(garment, base, k)));
  return binding;
}

/** Turn the authored normals by as much as the surface turned, so hard edges survive a morph. */
function followNormals(rest: UnifiedPrimitive, positions: Float32Array): Float32Array {
  let before = restNormals.get(rest.positions);
  if (!before) {
    before = recomputeUnifiedNormals(rest.positions, rest.indices);
    restNormals.set(rest.positions, before);
  }
  const after = recomputeUnifiedNormals(positions, rest.indices);
  const out = new Float32Array(after.length);
  for (let i = 0; i < out.length; i += 3) {
    const x = rest.normals[i] + after[i] - before[i];
    const y = rest.normals[i + 1] + after[i + 1] - before[i + 1];
    const z = rest.normals[i + 2] + after[i + 2] - before[i + 2];
    const l = Math.hypot(x, y, z);
    out.set(l > 0.05 ? [x / l, y / l, z / l] : after.subarray(i, i + 3), i);
  }
  return out;
}

/** Copies of the primitives whose positions are windows into one flat array. */
function windows(piece: UnifiedParsedPiece, flat: Float32Array): UnifiedPrimitive[] {
  let at = 0;
  return piece.prims.map((p) => {
    const positions = flat.subarray(at, at + p.positions.length);
    at += p.positions.length;
    return { ...p, positions, joints: p.joints.slice(), weights: p.weights.slice() };
  });
}

function morphPiece(piece: UnifiedParsedPiece, morphs: readonly UnifiedAppliedMorph[]): Float32Array {
  const base = flatten(piece);
  const out = base.positions.slice();
  const count = out.length / 3;
  for (const { delta, amount } of morphs) {
    if (delta.vertexCount === count) {
      applyVertexDeltaMorph(out, delta.deltas, amount, out);
    } else if (delta.vertexCount === base.skinCount) {
      const skin = out.subarray(0, base.skinCount * 3);
      applyVertexDeltaMorph(skin, delta.deltas, amount, skin);
      const baseSkin = skinOf(piece);
      const moved = Float32Array.from({ length: baseSkin.length }, (_, i) => delta.deltas[i] * amount);
      let at = 0;
      for (const p of piece.prims) {
        if (p.surface !== "skin") {
          const still = out.slice(at, at + p.positions.length);
          out.set(deformBoundMesh(still, bindingFor(p.positions, baseSkin, 12), moved), at);
        }
        at += p.positions.length;
      }
    } else {
      throw new Error(
        `Morph ${delta.id} has ${delta.vertexCount} vertices; the ${delta.target} has ${count} (${base.skinCount} skin)`,
      );
    }
  }
  return out;
}

const skins = new WeakMap<UnifiedParsedPiece, Float32Array>();
/** The undeformed skin alone. The same array every time, so bindings to it can be cached. */
function skinOf(piece: UnifiedParsedPiece): Float32Array {
  let skin = skins.get(piece);
  if (!skin) {
    const flat = flatten(piece);
    skin = flat.positions.subarray(0, flat.skinCount * 3);
    skins.set(piece, skin);
  }
  return skin;
}

const minus = (a: Float32Array, b: Float32Array): Float32Array => a.map((x, i) => x - b[i]);

/** How far up the neck (metres) the head adapts to a collar that changed shape. */
const COLLAR_FADE = 0.07;

/**
 * Set the head on the morphed body. A head morph may be authored in place on its own body
 * (its ring then already moved with it) or with the ring locked; either way only the
 * difference between the two rings is carried over. The head moves by the average of that,
 * and the lower neck takes up the rest. Ring vertices end exactly where the body's do, so a
 * closed seam stays closed. Returns the average difference and the average body movement.
 */
function carryHead(
  head: Float32Array,
  headBase: Float32Array,
  body: Float32Array,
  bodyBase: Float32Array,
  collar: readonly CollarPoint[],
  /** Extra movement of the head beyond the average of the ring. */
  extra: Readonly<Vec3>,
): { lift: Vec3; ring: Vec3 } {
  const bodyDelta = minus(body, bodyBase);
  const points = collar.filter((p) => p.head.length);
  const mean: Vec3 = [0, 0, 0];
  const bodyMean: Vec3 = [0, 0, 0];
  const missing = ({ body: [b], head: [h] }: CollarPoint, k: number) =>
    bodyDelta[b * 3 + k] - (head[h * 3 + k] - headBase[h * 3 + k]);
  for (const p of points) {
    for (let k = 0; k < 3; k += 1) {
      mean[k] += missing(p, k) / points.length;
      bodyMean[k] += bodyDelta[p.body[0] * 3 + k] / points.length;
    }
  }
  if (points.length) for (let k = 0; k < 3; k += 1) mean[k] += extra[k];
  const ring = Float32Array.from(points.flatMap(({ head: [h] }) => [...headBase.subarray(h * 3, h * 3 + 3)]));
  const rest = Float32Array.from(points.flatMap((p) => [0, 1, 2].map((k) => missing(p, k) - mean[k])));
  const uneven = rest.some((x) => Math.abs(x) > 1e-7);
  let low = Infinity;
  let high = -Infinity;
  for (let i = 1; i < ring.length; i += 3) {
    low = Math.min(low, ring[i]);
    high = Math.max(high, ring[i]);
  }
  for (let v = 0; v < head.length / 3; v += 1) {
    for (let k = 0; k < 3; k += 1) head[v * 3 + k] += mean[k];
    const y = headBase[v * 3 + 1];
    if (!uneven || y > high + COLLAR_FADE) continue;
    const t = Math.min(1, Math.max(0, (y - low) / (high + COLLAR_FADE - low)));
    const fade = 1 - t * t * (3 - 2 * t);
    const near = bindMeshToSurface(headBase.subarray(v * 3, v * 3 + 3), ring, 3);
    head.set(deformBoundMesh(head.subarray(v * 3, v * 3 + 3), near, rest.map((x) => x * fade)), v * 3);
  }
  for (const { body: [b], head: list } of points) {
    for (const h of list) {
      for (let k = 0; k < 3; k += 1) {
        const apart = headBase[h * 3 + k] - bodyBase[b * 3 + k];
        // Copied rather than added up where the files agree, so rounding cannot open the seam.
        head[h * 3 + k] = Math.abs(apart) < 1e-6 ? body[b * 3 + k] : body[b * 3 + k] + apart;
      }
    }
  }
  return { lift: mean, ring: bodyMean };
}

function moveBreastWeights(p: Vpg2Primitive): void {
  for (let v = 0; v < p.weights.length / 4; v += 1) {
    const w = new Map<number, number>();
    let found = false;
    for (let c = v * 4; c < v * 4 + 4; c += 1) {
      if (!p.weights[c]) continue;
      const breast = p.joints[c] >= VPG2_TEMPLATE.length;
      found ||= breast;
      const bone = breast ? VPG2_INDEX.spine_03 : p.joints[c];
      w.set(bone, (w.get(bone) ?? 0) + p.weights[c]);
    }
    if (found) setWeights(p, v, w);
  }
}

const hasBreastWeights = (p: Vpg2Primitive): boolean =>
  p.joints.some((bone, c) => bone >= VPG2_TEMPLATE.length && p.weights[c] > 0);

/** Weights for a garment that came without any, taken from the skin it lies on. */
function borrowWeights(p: Vpg2Primitive, binding: SurfaceBinding, skin: readonly Vpg2Primitive[]): void {
  const at = (v: number): [Vpg2Primitive, number] => {
    for (const s of skin) {
      if (v < s.positions.length / 3) return [s, v];
      v -= s.positions.length / 3;
    }
    throw new Error("Garment is bound to a missing vertex");
  };
  const k = binding.neighbours;
  for (let g = 0; g < p.positions.length / 3; g += 1) {
    const w = new Map<number, number>();
    for (let c = g * k; c < g * k + k; c += 1) {
      const [s, v] = at(binding.indices[c]);
      for (let i = v * 4; i < v * 4 + 4; i += 1) {
        if (s.weights[i]) w.set(s.joints[i], (w.get(s.joints[i]) ?? 0) + s.weights[i] * binding.weights[c]);
      }
    }
    setWeights(p, g, w);
  }
}

/** How close to the skin (metres) sliders may bring cloth or hair that was made further away. */
const CLEARANCE = 0.003;

/** The point of the skin nearest to each garment vertex: three skin vertices and their shares. */
interface TriangleBinding {
  indices: Uint32Array;
  weights: Float32Array;
}

const triangleBindings = new WeakMap<Float32Array, WeakMap<UnifiedParsedPiece, TriangleBinding>>();
const trianglesOf = new WeakMap<UnifiedParsedPiece, number[][]>();

/** Triangles around every skin vertex, as flat lists of three vertices each. */
function skinTriangles(piece: UnifiedParsedPiece): number[][] {
  let around = trianglesOf.get(piece);
  if (around) return around;
  around = Array.from({ length: flatten(piece).skinCount }, () => []);
  let first = 0;
  for (const p of piece.prims) {
    if (p.surface !== "skin") continue;
    for (let t = 0; t < p.indices.length; t += 3) {
      const corners = [first + p.indices[t], first + p.indices[t + 1], first + p.indices[t + 2]];
      for (const v of corners) around[v].push(...corners);
    }
    first += p.positions.length / 3;
  }
  trianglesOf.set(piece, around);
  return around;
}

/** Shares of a triangle's corners in its point nearest to `p` (Ericson, Real-Time Collision Detection). */
function nearestInTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const sub = (u: Vec3, v: Vec3): Vec3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const [ab, ac, ap, bp, cp] = [sub(b, a), sub(c, a), sub(p, a), sub(p, b), sub(p, c)];
  const [d1, d2, d3, d4, d5, d6] = [dot(ab, ap), dot(ac, ap), dot(ab, bp), dot(ac, bp), dot(ab, cp), dot(ac, cp)];
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return [1 - d1 / (d1 - d3), d1 / (d1 - d3), 0];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return [1 - d2 / (d2 - d6), 0, d2 / (d2 - d6)];
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [0, 1 - w, w];
  }
  const sum = va + vb + vc;
  return sum ? [va / sum, vb / sum, vc / sum] : [1, 0, 0];
}

function triangleBindingFor(garment: Float32Array, piece: UnifiedParsedPiece): TriangleBinding {
  let known = triangleBindings.get(garment);
  if (!known) triangleBindings.set(garment, (known = new WeakMap()));
  const cached = known.get(piece);
  if (cached) return cached;
  const base = skinOf(piece);
  const around = skinTriangles(piece);
  const near = bindingFor(garment, base);
  const at = (from: Float32Array, v: number): Vec3 => [from[v * 3], from[v * 3 + 1], from[v * 3 + 2]];
  const out = { indices: new Uint32Array(garment.length), weights: new Float32Array(garment.length) };
  for (let g = 0; g < garment.length / 3; g += 1) {
    const p = at(garment, g);
    let far = Infinity;
    for (let n = g * near.neighbours; n < (g + 1) * near.neighbours; n += 1) {
      const list = around[near.indices[n]];
      for (let t = 0; t < list.length; t += 3) {
        const corners = [at(base, list[t]), at(base, list[t + 1]), at(base, list[t + 2])];
        const w = nearestInTriangle(p, corners[0], corners[1], corners[2]);
        let d = 0;
        for (let k = 0; k < 3; k += 1) d += (p[k] - corners[0][k] * w[0] - corners[1][k] * w[1] - corners[2][k] * w[2]) ** 2;
        if (d >= far) continue;
        far = d;
        out.indices.set([list[t], list[t + 1], list[t + 2]], g * 3);
        out.weights.set(w, g * 3);
      }
    }
  }
  known.set(piece, out);
  return out;
}

/**
 * Push garment vertices back out where sliders brought them nearer to the skin than they were
 * made, or than `CLEARANCE` for those made further away. In place.
 */
function keepClear(
  garment: Float32Array,
  garmentRest: Float32Array,
  binding: TriangleBinding,
  skinRest: Float32Array,
  skin: Float32Array,
  among: (v: number) => boolean = () => true,
): void {
  const { indices, weights } = binding;
  const n = [0, 0, 0];
  /** Height over the bound triangle, whose normal is left in `n`; NaN for a triangle without area. */
  const over = (g: Float32Array, v: number, s: Float32Array): number => {
    const [a, b, c] = [indices[v * 3] * 3, indices[v * 3 + 1] * 3, indices[v * 3 + 2] * 3];
    const [ux, uy, uz] = [s[b] - s[a], s[b + 1] - s[a + 1], s[b + 2] - s[a + 2]];
    const [wx, wy, wz] = [s[c] - s[a], s[c + 1] - s[a + 1], s[c + 2] - s[a + 2]];
    n[0] = uy * wz - uz * wy;
    n[1] = uz * wx - ux * wz;
    n[2] = ux * wy - uy * wx;
    const l = Math.hypot(n[0], n[1], n[2]);
    let d = 0;
    for (let k = 0; k < 3; k += 1) {
      n[k] /= l;
      const foot = s[a + k] * weights[v * 3] + s[b + k] * weights[v * 3 + 1] + s[c + k] * weights[v * 3 + 2];
      d += (g[v * 3 + k] - foot) * n[k];
    }
    return d;
  };
  for (let v = 0; v < garment.length / 3; v += 1) {
    if (!among(v)) continue;
    const need = Math.min(over(garmentRest, v, skinRest), CLEARANCE);
    const push = need - over(garment, v, skin);
    if (push > 0) for (let k = 0; k < 3; k += 1) garment[v * 3 + k] += n[k] * push;
  }
}

interface GarmentMesh {
  /** Vertices at one point, such as both sides of a UV seam. */
  points: number[][];
  /** Point pairs joined by an edge, and the length of each edge in the file. */
  edges: number[];
  lengths: number[];
}

const garmentMeshes = new WeakMap<Float32Array, GarmentMesh>();

function garmentMesh(p: UnifiedPrimitive): GarmentMesh {
  let mesh = garmentMeshes.get(p.positions);
  if (mesh) return mesh;
  const points = groupByPosition(p.positions);
  const of = new Uint32Array(p.positions.length / 3);
  points.forEach((list, i) => list.forEach((v) => (of[v] = i)));
  mesh = { points, edges: [], lengths: [] };
  const seen = new Set<number>();
  for (let t = 0; t < p.indices.length; t += 3) {
    for (let k = 0; k < 3; k += 1) {
      const a = of[p.indices[t + k]];
      const b = of[p.indices[t + ((k + 1) % 3)]];
      const key = Math.min(a, b) * points.length + Math.max(a, b);
      if (a === b || seen.has(key)) continue;
      seen.add(key);
      mesh.edges.push(a, b);
      mesh.lengths.push(distance(p.positions, points[a][0], p.positions, points[b][0]));
    }
  }
  garmentMeshes.set(p.positions, mesh);
  return mesh;
}

/**
 * Even out cloth that hangs between two parts of the skin, such as the crotch of loose
 * trousers: neighbours there may lie on different legs, which sliders move apart. Only edges
 * that would grow by more than their own length are eased, into the cloth around them.
 */
function easeTears(p: UnifiedPrimitive, before: Float32Array, positions: Float32Array): void {
  const { points, edges, lengths } = garmentMesh(p);
  const move = Float32Array.from(points.flatMap(([v]) => [0, 1, 2].map((k) => positions[v * 3 + k] - before[v * 3 + k])));
  const eased = new Uint8Array(points.length);
  for (let pass = 0; pass < 40; pass += 1) {
    let torn = false;
    for (let e = 0; e < lengths.length; e += 1) {
      const [a, b] = [edges[e * 2], edges[e * 2 + 1]];
      if (distance(move, a, move, b) > lengths[e]) {
        torn = true;
        eased[a] = eased[b] = 1;
      }
    }
    if (!torn) break;
    const sum = move.slice();
    const count = new Uint16Array(points.length).fill(1);
    for (let e = 0; e < edges.length; e += 2) {
      for (const [a, b] of [[edges[e], edges[e + 1]], [edges[e + 1], edges[e]]]) {
        if (!eased[a]) continue;
        for (let k = 0; k < 3; k += 1) sum[a * 3 + k] += move[b * 3 + k];
        count[a] += 1;
      }
    }
    for (let i = 0; i < points.length; i += 1) if (eased[i]) for (let k = 0; k < 3; k += 1) move[i * 3 + k] = sum[i * 3 + k] / count[i];
  }
  points.forEach((list, i) => {
    if (eased[i]) for (const v of list) for (let k = 0; k < 3; k += 1) positions[v * 3 + k] = before[v * 3 + k] + move[i * 3 + k];
  });
}

function placeProp(prop: UnifiedPropAttachment, joints: Readonly<Record<string, Vec3>>): UnifiedPrimitive[] {
  const bone = rigBoneName(prop.bone);
  const joint = bone ? joints[bone] : undefined;
  if (!bone || !joint) throw new Error(`Prop is attached to a missing bone: ${prop.bone}`);
  const [x, y, z] = prop.rotation ?? [0, 0, 0];
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(x), Math.sin(x), Math.cos(y), Math.sin(y), Math.cos(z), Math.sin(z)];
  const offset = prop.offset ?? [0, 0, 0];
  const k = prop.scale ?? 1;
  // About X first, then Y, then Z
  const turn: Mat4 = [
    cz * cy, sz * cy, -sy, 0,
    cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx, 0,
    cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx, 0,
    0, 0, 0, 1,
  ];
  return prop.src.prims.map((p) => {
    const nv = p.positions.length / 3;
    const out = {
      ...p,
      positions: new Float32Array(nv * 3),
      normals: new Float32Array(nv * 3),
      joints: new Uint8Array(nv * 4),
      weights: new Float32Array(nv * 4),
    };
    for (let v = 0; v < nv; v += 1) {
      const i = v * 3;
      const at = transform(turn, p.positions[i], p.positions[i + 1], p.positions[i + 2], 0);
      out.positions.set(at.map((c, a) => c * k + offset[a] + joint[a]), i);
      out.normals.set(transform(turn, p.normals[i], p.normals[i + 1], p.normals[i + 2], 0), i);
      out.joints[v * 4] = VPG2_INDEX[bone];
      out.weights[v * 4] = 1;
    }
    return out;
  });
}

/** Skin vertices of a base mesh, which a slider basis has to cover. */
export const skinVertexCount = (piece: UnifiedParsedPiece): number => flatten(piece).skinCount;

/** Whether the morphs add up to a female body, which needs the 73-bone rig. */
export function isFemaleBuild(morphs: readonly UnifiedAppliedMorph[]): boolean {
  return morphs.reduce((sum, m) => sum + (m.delta.female ? m.amount : 0), 0) >= 0.5;
}

export function assembleUnifiedRig(input: UnifiedAssembleInput): UnifiedAssembledRig {
  const { manifest, body, head, attachments = [], bodyMorphs = [], headMorphs = [], height = 1, bulk = 1 } = input;
  if (!body.skinned) throw new Error("The unified base body has no VPG Rig 2.0 skin");
  const bodyBase = flatten(body).positions;
  const headBase = flatten(head).positions;
  const { bodyVertexIndices, headVertexIndices } = manifest.neckCollar;
  const outside = (list: readonly number[], count: number) => list.some((v) => v >= count);
  if (outside(bodyVertexIndices, bodyBase.length / 3) || outside(headVertexIndices, headBase.length / 3)) {
    throw new Error("Unified manifest: neckCollar names vertices the meshes do not have");
  }
  const collar = pairNeckCollar(bodyBase, bodyVertexIndices, headBase, headVertexIndices);
  const female = isFemaleBuild(bodyMorphs);

  // Sliders
  const slide = (part: "body" | "head", ring?: number[]) => {
    const basis = input.sliderBasis?.[part];
    if (!basis || !input.sliders) return null;
    const count = skinVertexCount(part === "body" ? body : head);
    if (basis.manifest.vertexCount !== count) {
      throw new Error(`The ${part} slider basis has ${basis.manifest.vertexCount} vertices; the ${part} skin has ${count}`);
    }
    const sex = input.sex ? input.sex === "female" : female;
    if (!input.asymmetry || !Object.keys(input.asymmetry).some((key) => basis.manifest.sliders[key])) {
      return evaluateSliders(basis, input.sliders, sex, ring);
    }
    const weights = part === "body" ? leftSideWeights(bodyBase, count, .055) : leftSideWeights(headBase, count);
    return evaluateSliders(basis, input.sliders, sex, ring, input.asymmetry, weights);
  };
  const ringOf = collar.filter((p) => p.head.length).map((p) => p.body[0]);
  const bodySlide = slide("body", ringOf);
  const headSlide = slide("head");
  const slideOf = (name: string): Vec3 => bodySlide?.bones[name] ?? [0, 0, 0];

  // Joints, moved by the morphs
  const N: Record<string, Vec3> = {};
  for (const b of VPG2_TEMPLATE) N[b.name] = [...(body.joints[b.name] ?? head.joints[b.name] ?? b.head)] as Vec3;
  const plus = (a: Vec3, d: Readonly<Vec3>, k = 1): Vec3 => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
  /** Total offset the morphs give a joint, or null when none of them names it. */
  const offset = (morphs: readonly UnifiedAppliedMorph[], name: string): Vec3 | null =>
    morphs.reduce<Vec3 | null>((sum, { delta, amount }) => {
      const d = delta.boneHeadDeltas?.[name];
      return d ? plus(sum ?? [0, 0, 0], d, amount) : sum;
    }, null);
  const baseHeadJoint = N.Head;
  const baseNeckJoint = N.neck_01;

  // Head shape first, in the base pose: its sliders are placed relative to the base neck
  const headFlat = morphPiece(head, headMorphs);
  const headPrims = windows(head, headFlat);
  if (input.headSliders && isHeadMorphActive(input.headSliders)) {
    applyHeadMorph(headPrims, headPrims, N, { ...input.headSliders, shapeSrc: null, shapeAmount: 0 });
  }
  /** The head before the sliders, like `bodyPlain` below. */
  const headPlain = headFlat.slice();
  if (headSlide) {
    headSlide.deltas.forEach((d, i) => (headFlat[i] += d));
    for (const p of headPrims) {
      if (p.surface === "eyes") moveEyes(p.positions, headSlide.eye);
      else if (p.surface === "teeth") p.positions.forEach((_, i) => (p.positions[i] += headSlide.teeth[i % 3]));
    }
  }

  // Body
  for (const name of Object.keys(N)) N[name] = plus(N[name], offset(bodyMorphs, name) ?? [0, 0, 0]);
  const bodyFlat = morphPiece(body, bodyMorphs);
  const bodyPrims = windows(body, bodyFlat);
  if (input.bodySliders) {
    // The female build is a morph here, never the slider.
    const sliders = { ...input.bodySliders, shapeSrc: null, shapeAmount: 0, feminine: 0 };
    if (isBodyMorphActive(sliders)) applyBodyMorph(bodyPrims, N, sliders);
  }
  /** The body before the sliders: breast weights must not depend on them. */
  const bodyPlain = bodySlide ? bodyFlat.slice() : bodyFlat;
  /** Mean movement of the neck ring by the sliders alone. */
  const ringSlide: Vec3 = [0, 0, 0];
  if (bodySlide) {
    bodySlide.deltas.forEach((d, i) => (bodyFlat[i] += d));
    for (const { body: [first, ...copies] } of collar) {
      for (const v of copies) bodyFlat.copyWithin(v * 3, first * 3, first * 3 + 3);
    }
    for (const v of ringOf) {
      for (let k = 0; k < 3; k += 1) ringSlide[k] += (bodyFlat[v * 3 + k] - bodyPlain[v * 3 + k]) / ringOf.length;
    }
    for (const name of Object.keys(N)) N[name] = plus(N[name], slideOf(name));
  }
  const extra = plus(bodySlide?.headShift ?? [0, 0, 0], ringSlide, bodySlide ? -1 : 0);
  const { lift, ring } = carryHead(headFlat, headBase, bodyFlat, bodyBase, collar, extra);
  // Both files may name these two joints, for the same movement: the skull follows the head
  // morph first, the neck the body morph. Sliders come on top, so they are taken out of the
  // movement of the ring here.
  const liftPlain = plus(plus(lift, ringSlide, -1), extra, -1);
  const ringPlain = plus(ring, ringSlide, -1);
  const headOwn = (name: string): Vec3 | null => {
    const d = offset(headMorphs, name);
    return d && plus(d, liftPlain);
  };
  const settle = (joint: Vec3, name: string, morphed: Vec3): Vec3 =>
    plus(plus(plus(joint, morphed), slideOf(name)), headSlide?.bones[name] ?? [0, 0, 0]);
  N.Head = settle(baseHeadJoint, "Head", headOwn("Head") ?? offset(bodyMorphs, "Head") ?? ringPlain);
  N.neck_01 = settle(baseNeckJoint, "neck_01", offset(bodyMorphs, "neck_01") ?? headOwn("neck_01") ?? ringPlain);

  // Feet stay on the floor
  const lowest = (p: Float32Array): number => {
    let low = Infinity;
    for (let i = 1; i < p.length; i += 3) low = Math.min(low, p[i]);
    return low;
  };
  const rise = bodySlide ? -lowest(bodyFlat) : 0;
  if (bodySlide) {
    for (const p of [bodyFlat, headFlat]) for (let i = 1; i < p.length; i += 3) p[i] += rise;
    for (const b of VPG2_TEMPLATE) {
      // The root and the sockets mark the floor under the wrestler
      if (b.head.some((x) => Math.abs(x) > 1e-6)) N[b.name] = plus(N[b.name], [0, rise, 0]);
      const real = /^ik_(hand|foot)_[lr]$/.test(b.name) ? b.name.slice(3) : null;
      if (real && !bodySlide.bones[b.name]) N[b.name] = plus(N[b.name], slideOf(real));
    }
  }

  // Normals
  const bodyNormals = new Float32Array(bodyFlat.length);
  const headNormals = new Float32Array(headFlat.length);
  const shade = (piece: UnifiedParsedPiece, prims: UnifiedPrimitive[], into: Float32Array) => {
    let at = 0;
    prims.forEach((p, i) => {
      into.set(followNormals(piece.prims[i], p.positions), at);
      p.normals = into.subarray(at, at + p.positions.length);
      at += p.positions.length;
    });
  };
  shade(body, bodyPrims, bodyNormals);
  shade(head, headPrims, headNormals);
  weldSharedCollarNormals(bodyNormals, bodyVertexIndices, headNormals, headVertexIndices, collar);

  // Garments follow the skin: through the morphs by the vertices around them, as they always
  // have, and through the sliders by the very point they lie on.
  const slid = Boolean(bodySlide || headSlide);
  if (slid) carryHead(headPlain, headBase, bodyPlain, bodyBase, collar, [0, 0, 0]);
  const surfaces = {
    body: { piece: body, now: bodyFlat, delta: minus(slid ? bodyPlain : bodyFlat, bodyBase), slide: minus(bodyFlat, bodyPlain) },
    head: { piece: head, now: headFlat, delta: minus(slid ? headPlain : headFlat, headBase), slide: minus(headFlat, headPlain) },
  };
  let shoulders = -Infinity;
  for (const v of headVertexIndices) shoulders = Math.max(shoulders, headBase[v * 3 + 1]);
  const moved = (delta: Float32Array) => delta.some((x) => x !== 0);
  const extras = attachments.map(({ src, target }) => {
    const { piece, now, delta, slide } = surfaces[target];
    const base = skinOf(piece);
    return src.prims.map((p): UnifiedPrimitive => {
      const still = !moved(delta);
      const borrow = p.unskinned && target === "body";
      const binding = still && !borrow ? null : bindingFor(p.positions, base);
      let positions = still ? p.positions.slice() : deformBoundMesh(p.positions, binding!, delta);
      if (slid) {
        const spot = triangleBindingFor(p.positions, piece);
        const before = positions;
        positions = deformBoundMesh(before, { neighbours: 3, ...spot }, slide);
        easeTears(p, before, positions);
        keepClear(positions, p.positions, spot, base, now);
        // Long hair also has to stay off the shoulders and the back
        const hangs = (v: number) => p.positions[v * 3 + 1] < shoulders;
        if (target === "head" && p.positions.some((y, i) => i % 3 === 1 && y < shoulders)) {
          keepClear(positions, p.positions, triangleBindingFor(p.positions, body), skinOf(body), bodyFlat, hangs);
        }
      }
      const out = { ...p, positions, joints: p.joints.slice(), weights: p.weights.slice() };
      if (borrow) borrowWeights(out, binding!, bodyPrims.filter((s) => s.surface === "skin"));
      return out;
    });
  });
  extras.forEach((prims, a) => {
    prims.forEach((p, i) => {
      p.normals = followNormals(attachments[a].src.prims[i], p.positions);
    });
  });

  // Female rig
  const pieces = [bodyPrims, headPrims, ...extras];
  let bones: ReturnType<typeof breastBones> = [];
  if (female) {
    const lead = bodyMorphs.reduce<UnifiedAppliedMorph | null>(
      (best, m) => (m.delta.female && m.delta.breastHeads && m.amount > (best?.amount ?? 0) ? m : best),
      null,
    );
    const at = lead?.delta.breastHeads ?? manifest.femaleRig;
    const joint = (name: "breast_l" | "breast_r") => plus(plus(at[name], slideOf(name)), [0, rise, 0]);
    bones = breastBones(joint("breast_l"), joint("breast_r"));
    let top = 0;
    for (let i = 1; i < headFlat.length; i += 3) top = Math.max(top, headFlat[i] - rise - ringSlide[1]);
    const plain = bodySlide && minus(bodyPlain, bodyBase);
    const plainBody = windows(body, bodyPlain);
    const chest = pieces
      .flatMap((prims, i) => {
        if (i === 1 || (i > 1 && attachments[i - 2].target !== "body")) return [];
        // Same joints and weights, seen where the vertices were before the sliders
        return prims.map((p, k): Vpg2Primitive => {
          if (!plain) return p;
          if (i === 0) return { ...p, positions: plainBody[k].positions };
          const rest = attachments[i - 2].src.prims[k].positions;
          return { ...p, positions: deformBoundMesh(rest, bindingFor(rest, skinOf(body)), plain) };
        });
      })
      .filter((p) => !hasBreastWeights(p));
    skinBreasts(chest, [at.breast_l[0], at.breast_l[1], at.breast_l[2] + BREAST_LENGTH], top);
  } else {
    pieces.flat().forEach(moveBreastWeights);
  }

  // WIDTH slider: `scale` below covers all three axes, so only the difference goes here
  const wide = bulk / height;
  if (wide !== 1) {
    for (const p of pieces.flat()) {
      for (let i = 0; i < p.positions.length; i += 3) {
        p.positions[i] *= wide;
        p.positions[i + 2] *= wide;
        const y = p.normals[i + 1] * wide;
        const l = Math.hypot(p.normals[i], y, p.normals[i + 2]) || 1;
        p.normals.set([p.normals[i] / l, y / l, p.normals[i + 2] / l], i);
      }
    }
    for (const at of [...Object.values(N), ...bones.map((b) => b.head)]) {
      at[0] *= wide;
      at[2] *= wide;
    }
  }

  // Props are rigid, so they only need the finished joints
  const joints = { ...N, ...Object.fromEntries(bones.map((b) => [b.name, b.head])) };
  for (const prop of input.props ?? []) pieces.push(placeProp(prop, joints));

  return {
    bones: buildSkeleton(N, bones),
    pieces,
    scale: height,
    female,
    baseCollarGap: computeNeckCollarMaxGap(bodyBase, bodyVertexIndices, headBase, headVertexIndices),
    collarGap: computeNeckCollarMaxGap(bodyFlat, bodyVertexIndices, headFlat, headVertexIndices),
    ground: lowest(bodyFlat),
  };
}
