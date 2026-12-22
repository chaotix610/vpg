import { planCostume, type CharacterManifest, type CostumePlan, type LayerSlotEntry } from "./characterLook";
import type { CatalogItemFile } from "./creatorCatalog";
import { partAssetKey, WEAPON_FIELD, type PartShade } from "./creatorPartAssets";

export interface PartTarget {
  key: string;
  slot: number;
  original: number;
  label: string;
}

export interface PartSample {
  field: string;
  record: Record<string, number>;
}

function validOptions(manifest: CharacterManifest, name: string, female: boolean): number[] {
  const field = manifest.fields.find((entry) => entry.name === name)!;
  const { first, last } = female && field.female ? field.female : field;
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

export function partSamples(manifest: CharacterManifest, fields: readonly string[], item: CatalogItemFile, variants: boolean): PartSample[] {
  if (fields.includes(WEAPON_FIELD)) return [{ field: WEAPON_FIELD, record: {} }];
  const defaults = Object.fromEntries(manifest.fields.map((field) => [field.name, field.first]));
  return fields.flatMap((field) => {
    const typeToSet = manifest.tables.typeToSet;
    let builds = field === "body_type" ? [item.pack] : typeToSet.flatMap((set, pack) => {
      const frame = set >= manifest.tables.femaleFromSet ? "female" : "male";
      return item.frame && item.frame !== frame ? [] : [pack];
    });
    if (!variants) builds = builds.slice(0, 1);
    if (field === "head_shape" || field === "hair_type" || field === "hats_caps" || field === "front_hair") {
      builds = builds.filter((pack, index) => builds.findIndex((other) =>
        (typeToSet[other] >= manifest.tables.femaleFromSet) === (typeToSet[pack] >= manifest.tables.femaleFromSet)) === index);
    }
    return builds.flatMap((build) => {
      const female = typeToSet[build] >= manifest.tables.femaleFromSet;
      const heads = validOptions(manifest, "head_shape", female);
      const hairstyles = validOptions(manifest, "hair_type", female);
      const hair = field === "front_hair"
        ? [hairstyles.find((value) => (manifest.tables.hair.frontLimit[value] ?? 0) > item.pack) ?? hairstyles[0]]
        : variants && ["head_shape", "hats_caps"].includes(field) ? hairstyles : hairstyles.slice(0, 1);
      const head = variants && ["hair_type", "hats_caps"].includes(field) ? heads : heads.slice(0, 1);
      const hats = variants && ["head_shape", "hair_type"].includes(field) ? [0, ...validOptions(manifest, "hats_caps", female).filter(Boolean)] : [0];
      return hair.flatMap((style) => head.flatMap((shape) => hats.map((hat) => ({
        field,
        record: { ...defaults, body_type: build, head_shape: shape, hair_type: style, hats_caps: hat, [field]: item.pack },
      }))));
    });
  });
}

function textureLayers(plan: CostumePlan, field: string): readonly LayerSlotEntry[] {
  const { layers } = plan;
  switch (field) {
    case "ring_attire": return layers.ring ?? [];
    case "upper_attire": return layers.upper ?? [];
    case "entrance_attire": return [...(layers.entrance ?? []), ...(layers.entranceHat ?? [])];
    case "wristband": return layers.wristbands?.flat() ?? [];
    case "boots": return layers.boots ?? [];
    case "masks_etc": return layers.masks ?? [];
    case "left_elbow_pad": return layers.elbowLeft ?? [];
    case "right_elbow_pad": return layers.elbowRight ?? [];
    case "left_knee_pad": return layers.kneeLeft ?? [];
    case "right_knee_pad": return layers.kneeRight ?? [];
    case "gloves": return layers.gloves ?? [];
    case "hats_caps": return layers.hats ?? [];
    case "hair_type": return layers.hair ?? [];
    case "tattoo": return layers.tattoo ?? [];
    default: return [];
  }
}

export function targetsInSample(manifest: CharacterManifest, sample: PartSample): { meshes: PartTarget[]; textures: PartTarget[] } {
  const { field, record } = sample;
  const make = (slot: number, original: number): PartTarget => ({
    key: partAssetKey(slot, original),
    slot,
    original,
    label: (field === WEAPON_FIELD ? "Right hand" : manifest.slots.names[slot] ?? `Slot ${slot}`).replaceAll("_", " "),
  });
  if (field === WEAPON_FIELD) return { meshes: [make(17, 0)], textures: [make(17, 0)] };
  const plan = planCostume(manifest, record, { entrance: field === "entrance_attire" });
  const meshes: PartTarget[] = [];
  const textures: PartTarget[] = [];
  plan.slots.forEach((entry, slot) => {
    if (entry.model && entry.modelFields?.includes(field)) meshes.push(make(slot, entry.model));
    if (entry.pixels && entry.textureField === field) textures.push(make(slot, entry.pixels));
  });
  const delta = field === "hair_type" || field === "tattoo" ? 0 : 1;
  for (const entry of textureLayers(plan, field)) {
    if (entry.texture) textures.push(make(entry.slot, entry.texture + delta));
  }
  if (field === "facial_hair" && plan.facial) textures.push(make(20, plan.facial.pixels));
  if (field === "front_hair" && plan.frontHair?.pixels) textures.push(make(20, plan.frontHair.pixels));
  return { meshes, textures };
}

export function channelsForPart(field: string, colourFields: readonly string[]): PartShade["channel"][] {
  if (["hair_type", "front_hair"].includes(field)) return ["hair"];
  if (["body_type", "head_shape", "face_number", "facial_hair", "tattoo"].includes(field)) return ["skin"];
  if (colourFields.length > 1) return ["colour1", "colour2"];
  return colourFields.length ? ["colour1"] : [];
}
