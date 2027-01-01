/**
 * Deduplicated roster & structured Creator Parts 2 catalog for HD Character Creator 2.
 *
 * Organizes all Creator 2 meshes, textures and layers into the
 * exact 17 Appearance categories used by VPG's original & HD Character Creators
 * (`data/creator/menus.json`), while allowing the user to rename, hide, re-folder,
 * and re-categorize every item from the `Creator Parts 2` settings page.
 */

import { ALL_APPEARANCE_CATEGORIES } from "./characterMenus";
import { BODY_PRESETS, HEAD_PRESETS } from "./creator2Morph";
import {
  JACKET_NAMES,
  PANTS_NAMES,
  type Creator2Catalog,
  type Creator2KitId,
  type Creator2RosterEntry,
} from "./creator2Types";
import { CREATOR2_PARTS_ENDPOINT, type Creator2PartsSnapshot } from "./creator2PartsEndpoint";
import type { UnifiedClothingLayerEntry, UnifiedFileEntry, UnifiedManifest } from "./creator2Unified";
import { isCreatorLocalHost } from "./creatorPartsEndpoint";
import bundledPartsCatalog from "#data/creator2/parts-catalog.json";

export interface Creator2PartFolder {
  id: string;
  label: string;
}

export type Creator2PartKind =
  | "body-preset"
  | "head-preset"
  | "roster-body"
  | "roster-head"
  | "roster-face"
  | "roster-hair"
  | "layer"
  | "hair-mesh"
  | "jacket-mesh"
  | "jacket-texture"
  | "pants-mesh"
  | "pants-texture"
  | "accessory"
  | "mascot-head"
  | "mascot-suit"
  | UnifiedPartKind;

/** Parts of the unified base meshes, listed in `unified/manifest.json`. */
export type UnifiedPartKind =
  | "unified-body-morph"
  | "unified-head-morph"
  | "unified-body-skin"
  | "unified-face"
  | "unified-facial-hair"
  | "unified-hairline"
  | "unified-tattoo"
  | "unified-clothing-layer"
  | "unified-clothing-mesh"
  | "unified-hair-mesh"
  | "unified-front-hair"
  | "unified-eye-type"
  | "unified-eyelashes"
  | "unified-eyebrows"
  | "unified-makeup"
  | "unified-facepaint"
  | "unified-entrance-prop";

export interface Creator2PartItem {
  id: string;
  label: string;
  category: string;
  subcategory?: string;
  kind: Creator2PartKind;
  kit: "10" | "09" | "r" | "preset" | "u";
  layerKey?: string;
  optionId?: string;
  meshRef?: string;
  textureRef?: string;
  thumbKey?: string;
  year?: number;
  wrestlerName?: string;
  hidden?: boolean;
}

export interface Creator2PartsCatalogFile {
  $schema: string;
  version: number;
  folders: Record<string, Creator2PartFolder[]>;
  items: Creator2PartItem[];
}

export interface DeduplicatedRosterWrestler {
  /** Normalized key (lowercase trimmed wrestler name). */
  key: string;
  /** Display name (from newest version). */
  name: string;
  /** The newest version. Older ones are not offered anywhere. */
  primary: Creator2RosterEntry;
}

export const MASCOT_HEAD_LABELS: readonly string[] = [
  "Pumpkin Head",
  "Bear Head",
  "Panda Head",
  "Tiger Head",
];

export const MASCOT_SUIT_DEFS: ReadonlyArray<{ id: "mk1" | "mk2" | "mk3"; label: string; head: string }> = [
  { id: "mk1", label: "Bear Suit", head: "e42" },
  { id: "mk2", label: "Panda Suit", head: "e43" },
  { id: "mk3", label: "Tiger Suit", head: "e44" },
];

const TOP_CUT_LABELS: Record<string, string> = {
  "01": "Singlets",
  "02": "Tank Tops",
  "03": "T-Shirts",
  "04": "Vests & Gear",
  "05": "Jerseys & Sleeves",
  "06": "Special Tops",
  "1": "Singlets",
  "2": "Tank Tops",
  "3": "T-Shirts",
  "4": "Vests & Gear",
  "5": "Jerseys & Sleeves",
  "6": "Special Tops",
};

/** One entry per wrestler of the SvR 2008/2009/2010 rosters: their newest version. */
export function deduplicateRoster(catalog: Creator2Catalog): DeduplicatedRosterWrestler[] {
  const newest = new Map<string, Creator2RosterEntry>();
  for (const r of catalog.roster) {
    const key = r.name.trim().toLowerCase();
    const best = newest.get(key);
    if (!best || r.year > best.year || (r.year === best.year && r.id.localeCompare(best.id) < 0)) newest.set(key, r);
  }
  return [...newest]
    .map(([key, primary]) => ({ key, name: primary.name, primary }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Default folder taxonomy per Appearance category (matching original Character Creator). */
export function defaultCreator2Folders(): Record<string, Creator2PartFolder[]> {
  const folders: Record<string, Creator2PartFolder[]> = {
    body: [
      { id: "male", label: "Male Builds" },
      { id: "female", label: "Female Builds" },
      { id: "roster-builds", label: "Roster Silhouettes" },
    ],
    head: [
      { id: "presets", label: "Head Presets" },
      { id: "roster-heads", label: "Roster Shapes" },
      { id: "mascot-heads", label: "Mascot Heads" },
    ],
    face: [
      { id: "roster-faces", label: "Roster Faces" },
      { id: "faces-2010", label: "Custom Faces (2010)" },
      { id: "faces-2009", label: "Custom Faces (2009)" },
      { id: "eyes", label: "Eye Shapes" },
      { id: "brows", label: "Eyebrows" },
      { id: "lips", label: "Lips" },
      { id: "paint", label: "Face Paint" },
    ],
    hair: [
      { id: "hair-2010", label: "2010 Hair Styles" },
      { id: "hair-2009", label: "2009 Hair Styles" },
      { id: "roster-hair", label: "Roster Hair" },
    ],
    facial_hair: [
      { id: "beard-2010", label: "2010 Facial Hair" },
      { id: "beard-2009", label: "2009 Facial Hair" },
    ],
    masks_etc: [
      { id: "masks-2010", label: "2010 Masks" },
      { id: "masks-2009", label: "2009 Masks" },
      { id: "glasses-face", label: "Glasses & Face Gear" },
    ],
    hats_caps: [
      { id: "hats-2010", label: "2010 Headgear" },
      { id: "hats-2009", label: "2009 Headgear" },
    ],
    ring_attire: [
      { id: "trunks", label: "Trunks & Tights" },
      { id: "pants-meshes", label: "Pants & Shorts Meshes" },
      { id: "pants-textures", label: "Pants & Shorts Textures" },
      { id: "leggings", label: "Leggings" },
      { id: "belts", label: "Belts" },
      { id: "straps", label: "Straps & Ties" },
      { id: "mascot-suits", label: "Mascot Suits" },
    ],
    upper_body: [
      { id: "tops-2010", label: "2010 Tops" },
      { id: "tops-2009", label: "2009 Tops" },
      { id: "sleeves", label: "Sleeves" },
    ],
    tattoo: [
      { id: "tat-chest", label: "Chest Tattoos" },
      { id: "tat-back", label: "Back Tattoos" },
      { id: "tat-arm", label: "Arm Tattoos" },
      { id: "tat-leg", label: "Leg Tattoos" },
      { id: "tat-trunks", label: "Trunks Graphics" },
    ],
    gloves: [
      { id: "gloves-2010", label: "2010 Gloves" },
      { id: "gloves-2009", label: "2009 Gloves" },
    ],
    wristband: [
      { id: "wrist-2010", label: "2010 Wristbands" },
      { id: "wrist-2009", label: "2009 Wristbands" },
    ],
    elbow_pad: [
      { id: "elbow-2010", label: "2010 Elbow Pads" },
      { id: "elbow-2009", label: "2009 Elbow Pads" },
    ],
    knee_pad: [
      { id: "knee-2010", label: "2010 Knee Pads" },
      { id: "knee-2009", label: "2009 Knee Pads" },
    ],
    feet: [
      { id: "boots-2010", label: "2010 Boots" },
      { id: "boots-2009", label: "2009 Boots" },
    ],
    entrance_attire: [
      { id: "jacket-meshes", label: "Jacket & Coat Meshes" },
      { id: "jacket-textures", label: "Jacket & Coat Textures" },
    ],
    weapons_props: [
      { id: "props-2010", label: "2010 Props" },
      { id: "props-2009", label: "2009 Props" },
    ],
  };
  for (const list of Object.values(folders)) list.push({ id: UNIFIED_FOLDER, label: "Unified" });
  return folders;
}

/** Folder that new unified parts start in, in every category. */
export const UNIFIED_FOLDER = "unified";

/** Id of a unified part in the parts catalog. */
export function unifiedPartId(kind: UnifiedPartKind, id: string): string {
  return `u:${kind.slice("unified-".length)}:${id}`;
}

/** Catalog items for everything `unified/manifest.json` lists. */
export function unifiedPartItems(manifest: UnifiedManifest): Creator2PartItem[] {
  const items: Creator2PartItem[] = [];
  const add = (
    kind: UnifiedPartKind,
    list: ReadonlyArray<UnifiedFileEntry & { region?: string }>,
    category: string | ((entry: UnifiedFileEntry) => string),
    ref: "meshRef" | "textureRef",
  ) => {
    for (const entry of list) {
      items.push({
        id: unifiedPartId(kind, entry.id),
        label: entry.label,
        category: typeof category === "string" ? category : category(entry),
        subcategory: UNIFIED_FOLDER,
        kind,
        kit: "u",
        ...(entry.region ? { layerKey: entry.region } : {}),
        optionId: entry.id,
        [ref]: `unified/${entry.file}`,
      });
    }
  };
  const own = (entry: UnifiedFileEntry) => (entry as UnifiedClothingLayerEntry).category;
  add("unified-body-morph", manifest.bodyMorphs, "body", "meshRef");
  add("unified-head-morph", manifest.headMorphs, "head", "meshRef");
  add("unified-body-skin", manifest.bodySkins ?? [], "body", "textureRef");
  add("unified-face", manifest.faces, "face", "textureRef");
  add("unified-eye-type", manifest.eyeTypes ?? [], "face", "textureRef");
  add("unified-eyelashes", manifest.eyelashes ?? [], "face", "textureRef");
  add("unified-eyebrows", manifest.eyebrows ?? [], "face", "textureRef");
  add("unified-makeup", manifest.makeup ?? [], "face", "textureRef");
  add("unified-facepaint", manifest.facepaint ?? [], "masks_etc", "textureRef");
  add("unified-hair-mesh", manifest.hairMeshes, "hair", "meshRef");
  add("unified-front-hair", manifest.frontHairMeshes ?? [], "hair", "meshRef");
  add("unified-hairline", manifest.hairlines, "hair", "textureRef");
  add("unified-facial-hair", manifest.facialHair, "facial_hair", "textureRef");
  add("unified-tattoo", manifest.tattoos, "tattoo", "textureRef");
  add("unified-clothing-layer", manifest.clothingLayers, own, "textureRef");
  add("unified-clothing-mesh", manifest.clothingMeshes, own, "meshRef");
  add("unified-entrance-prop", manifest.entranceProps ?? [], "weapons_props", "meshRef");
  return items;
}

/**
 * Generate the complete default Creator Parts 2 catalog from the runtime Creator 2 `catalog.js`,
 * organizing every mesh, texture, layer, and deduplicated roster asset cleanly.
 */
export function buildDefaultCreator2PartsCatalog(
  catalog: Creator2Catalog,
  unified: UnifiedManifest | null = null,
): Creator2PartsCatalogFile {
  const dedup = deduplicateRoster(catalog);
  const items: Creator2PartItem[] = [];

  // 1. BODY: presets + deduplicated roster silhouettes
  for (const preset of BODY_PRESETS) {
    items.push({
      id: `preset:body:${preset.id}`,
      label: preset.label,
      category: "body",
      subcategory: preset.values.feminine >= 0.5 ? "female" : "male",
      kind: "body-preset",
      kit: "preset",
      optionId: preset.id,
    });
  }
  for (const w of dedup) {
    items.push({
      id: `r:${w.primary.id}:body-shape`,
      label: `${w.name} Build`,
      category: "body",
      subcategory: "roster-builds",
      kind: "roster-body",
      kit: "r",
      optionId: w.primary.id,
      meshRef: `r/${w.primary.id}_B`,
      thumbKey: w.primary.id,
      year: w.primary.year,
      wrestlerName: w.name,
    });
  }

  // 2. HEAD: presets + deduplicated roster head shapes + mascot heads
  for (const preset of HEAD_PRESETS) {
    items.push({
      id: `preset:head:${preset.id}`,
      label: preset.label,
      category: "head",
      subcategory: "presets",
      kind: "head-preset",
      kit: "preset",
      optionId: preset.id,
    });
  }
  for (const w of dedup) {
    items.push({
      id: `r:${w.primary.id}:head-shape`,
      label: `${w.name} Head Shape`,
      category: "head",
      subcategory: "roster-heads",
      kind: "roster-head",
      kit: "r",
      optionId: w.primary.id,
      meshRef: `r/${w.primary.id}_H`,
      thumbKey: w.primary.id,
      year: w.primary.year,
      wrestlerName: w.name,
    });
  }
  catalog.kits["10"].special.forEach((sid, idx) => {
    items.push({
      id: `10:special:${sid}`,
      label: MASCOT_HEAD_LABELS[idx] ?? `Mascot Head ${idx + 1}`,
      category: "head",
      subcategory: "mascot-heads",
      kind: "mascot-head",
      kit: "10",
      optionId: sid,
      meshRef: `m/10_${sid}`,
      thumbKey: `10_${sid}`,
    });
  });

  // 3. FACE: deduplicated roster faces + custom 2010/2009 face/eye/brow/lip/paint layers
  for (const w of dedup) {
    items.push({
      id: `r:${w.primary.id}:face`,
      label: w.name,
      category: "face",
      subcategory: "roster-faces",
      kind: "roster-face",
      kit: "r",
      optionId: w.primary.id,
      meshRef: `r/${w.primary.id}_H`,
      thumbKey: w.primary.id,
      year: w.primary.year,
      wrestlerName: w.name,
    });
  }

  // 4. HAIR: 2010 hair meshes + 2009 hair meshes + deduplicated roster hair
  catalog.kits["10"].hair.forEach((h, idx) => {
    const meshId = h.id === "e19" ? "m/10_e19" : `m/10_${h.id}_mm_H`;
    items.push({
      id: `10:hair:${h.id}`,
      label: `2010 Hair ${String(idx + 1).padStart(2, "0")}`,
      category: "hair",
      subcategory: "hair-2010",
      kind: "hair-mesh",
      kit: "10",
      optionId: h.id,
      meshRef: meshId,
      textureRef: h.face ? `10:${h.face}` : undefined,
      thumbKey: h.id === "e19" ? "10_e19" : `10_${h.id}_mm_H`,
    });
  });
  catalog.kits["09"].hairMesh.forEach((hid, idx) => {
    items.push({
      id: `09:hair:${hid}`,
      label: `2009 Hair ${String(idx + 1).padStart(2, "0")}`,
      category: "hair",
      subcategory: "hair-2009",
      kind: "hair-mesh",
      kit: "09",
      optionId: hid,
      meshRef: `m/09_${hid}`,
      thumbKey: `09_${hid}`,
    });
  });
  for (const w of dedup) {
    items.push({
      id: `r:${w.primary.id}:hair`,
      label: `${w.name} Hair`,
      category: "hair",
      subcategory: "roster-hair",
      kind: "roster-hair",
      kit: "r",
      optionId: w.primary.id,
      meshRef: `r/${w.primary.id}_H`,
      thumbKey: w.primary.id,
      year: w.primary.year,
      wrestlerName: w.name,
    });
  }

  // 5. MASCOT SUITS
  for (const m of MASCOT_SUIT_DEFS) {
    items.push({
      id: `10:mascot:${m.id}`,
      label: m.label,
      category: "ring_attire",
      subcategory: "mascot-suits",
      kind: "mascot-suit",
      kit: "10",
      optionId: m.id,
      meshRef: `m/10_${m.id}_B`,
      thumbKey: `10_${m.head}`,
    });
  }

  // 6. KIT LAYERS, JACKET MESHES/TEXTURES, PANTS MESHES/TEXTURES, ACCESSORIES (2010 & 2009)
  const kitLayerMapping: Record<string, { category: string; folder: (kit: Creator2KitId) => string; prefix: string }> = {
    face: { category: "face", folder: (k) => (k === "10" ? "faces-2010" : "faces-2009"), prefix: "Face" },
    eye: { category: "face", folder: () => "eyes", prefix: "Eyes" },
    brow: { category: "face", folder: () => "brows", prefix: "Eyebrows" },
    lip: { category: "face", folder: () => "lips", prefix: "Lips" },
    paint: { category: "face", folder: () => "paint", prefix: "Face Paint" },
    beard: { category: "facial_hair", folder: (k) => (k === "10" ? "beard-2010" : "beard-2009"), prefix: "Facial Hair" },
    mask: { category: "masks_etc", folder: (k) => (k === "10" ? "masks-2010" : "masks-2009"), prefix: "Mask" },
    trunks: { category: "ring_attire", folder: () => "trunks", prefix: "Trunks" },
    legs: { category: "ring_attire", folder: () => "leggings", prefix: "Leggings" },
    belt: { category: "ring_attire", folder: () => "belts", prefix: "Belt" },
    strap: { category: "ring_attire", folder: () => "straps", prefix: "Straps & Ties" },
    top: { category: "upper_body", folder: (k) => (k === "10" ? "tops-2010" : "tops-2009"), prefix: "Top" },
    sleeves: { category: "upper_body", folder: () => "sleeves", prefix: "Sleeves" },
    tatfront: { category: "tattoo", folder: () => "tat-chest", prefix: "Chest Tattoo" },
    tatback: { category: "tattoo", folder: () => "tat-back", prefix: "Back Tattoo" },
    tatarm: { category: "tattoo", folder: () => "tat-arm", prefix: "Arm Tattoo" },
    tatleg: { category: "tattoo", folder: () => "tat-leg", prefix: "Leg Tattoo" },
    tattrunk: { category: "tattoo", folder: () => "tat-trunks", prefix: "Trunks Graphic" },
    glove: { category: "gloves", folder: (k) => (k === "10" ? "gloves-2010" : "gloves-2009"), prefix: "Gloves" },
    wrist: { category: "wristband", folder: (k) => (k === "10" ? "wrist-2010" : "wrist-2009"), prefix: "Wristband" },
    elbow: { category: "elbow_pad", folder: (k) => (k === "10" ? "elbow-2010" : "elbow-2009"), prefix: "Elbow Pad" },
    knee: { category: "knee_pad", folder: (k) => (k === "10" ? "knee-2010" : "knee-2009"), prefix: "Knee Pad" },
    boot: { category: "feet", folder: (k) => (k === "10" ? "boots-2010" : "boots-2009"), prefix: "Boots" },
  };

  for (const kit of ["10", "09"] as const) {
    const K = catalog.kits[kit];
    const yr = kit === "10" ? "2010" : "2009";

    // Separated Pants Meshes & Pants Textures (under RING ATTIRE)
    Object.entries(K.pants).forEach(([pk, texList], idx) => {
      const cutLabel = PANTS_NAMES[idx] ?? `Pants ${pk}`;
      items.push({
        id: `${kit}:pants-mesh:${pk}`,
        label: `${yr} ${cutLabel} Mesh`,
        category: "ring_attire",
        subcategory: "pants-meshes",
        kind: "pants-mesh",
        kit,
        optionId: pk,
        meshRef: `m/${kit}_mm_p${pk}_B`,
        thumbKey: texList[0] ? `${kit}_p${pk}_${texList[0]}` : undefined,
      });
      texList.forEach((tex, tidx) => {
        items.push({
          id: `${kit}:pants-tex:${pk}:${tex}`,
          label: `${yr} ${cutLabel} Pattern ${String(tidx + 1).padStart(2, "0")}`,
          category: "ring_attire",
          subcategory: "pants-textures",
          kind: "pants-texture",
          kit,
          layerKey: pk,
          optionId: tex,
          meshRef: `m/${kit}_mm_p${pk}_B`,
          textureRef: `${kit}:p${pk}_${tex}`,
          thumbKey: `${kit}_p${pk}_${tex}`,
        });
      });
    });

    // Separated Jacket Meshes & Jacket Textures (under ENTRANCE ATTIRE)
    Object.entries(K.jackets).forEach(([jk, texList], idx) => {
      const cutLabel = JACKET_NAMES[idx] ?? `Jacket ${jk}`;
      items.push({
        id: `${kit}:jacket-mesh:${jk}`,
        label: `${yr} ${cutLabel} Jacket Mesh`,
        category: "entrance_attire",
        subcategory: "jacket-meshes",
        kind: "jacket-mesh",
        kit,
        optionId: jk,
        meshRef: `m/${kit}_mm_j${jk}_B`,
        thumbKey: texList[0] ? `${kit}_j${jk}_${texList[0]}` : undefined,
      });
      texList.forEach((tex, tidx) => {
        items.push({
          id: `${kit}:jacket-tex:${jk}:${tex}`,
          label: `${yr} ${cutLabel} Jacket Pattern ${String(tidx + 1).padStart(2, "0")}`,
          category: "entrance_attire",
          subcategory: "jacket-textures",
          kind: "jacket-texture",
          kit,
          layerKey: jk,
          optionId: tex,
          meshRef: `m/${kit}_mm_j${jk}_B`,
          textureRef: `${kit}:j${jk}_${tex}`,
          thumbKey: `${kit}_j${jk}_${tex}`,
        });
      });
    });

    // Texture Layers (Faces, Eyes, Brows, Lips, Paint, Beards, Masks, Trunks, Tops, Sleeves, Tattoos, Gear, Boots)
    for (const cat of K.cats) {
      const map = kitLayerMapping[cat.key];
      if (!map) continue;
      const prefixLen = kit === "10" ? 2 : 1;
      cat.options.forEach((opt, idx) => {
        const texValues = Object.values(opt.tex);
        const primaryTex = texValues[0];
        let label = `${yr} ${map.prefix} ${String(idx + 1).padStart(2, "0")}`;
        if (cat.key === "top") {
          const cutCode = opt.id.slice(0, prefixLen);
          const cutName = TOP_CUT_LABELS[cutCode] ?? `Cut ${cutCode}`;
          label = `${yr} ${cutName} ${opt.id}`;
        }
        items.push({
          id: `${kit}:${cat.key}:${opt.id}`,
          label,
          category: map.category,
          subcategory: map.folder(kit),
          kind: "layer",
          kit,
          layerKey: cat.key,
          optionId: opt.id,
          textureRef: primaryTex ? `${kit}:${primaryTex}` : undefined,
          thumbKey: primaryTex ? `${kit}_${primaryTex}` : undefined,
        });
      });
    }

    // Accessories (default placed in HATS / CAPS so user can organize between Hats, Masks/Etc, Weapons/Props in Creator Parts 2!)
    K.acc.forEach((aid, idx) => {
      items.push({
        id: `${kit}:acc:${aid}`,
        label: `${yr} Headgear ${String(idx + 1).padStart(2, "0")} (${aid})`,
        category: "hats_caps",
        subcategory: kit === "10" ? "hats-2010" : "hats-2009",
        kind: "accessory",
        kit,
        optionId: aid,
        meshRef: `m/${kit}_${aid}`,
        thumbKey: `${kit}_${aid}`,
      });
    });
  }

  if (unified) items.push(...unifiedPartItems(unified));

  return {
    $schema: "../../schemas/creator2-parts-catalog.schema.json",
    version: 1,
    folders: defaultCreator2Folders(),
    items,
  };
}

/** Merge user edits from `data/creator2/parts-catalog.json` on top of the runtime default catalog. */
export function mergeCreator2PartsCatalog(
  defaults: Creator2PartsCatalogFile,
  saved: Creator2PartsCatalogFile | null | undefined,
): Creator2PartsCatalogFile {
  if (!saved) return defaults;
  const savedById = new Map(saved.items.map((item) => [item.id, item]));
  const folders: Record<string, Creator2PartFolder[]> = {};
  for (const cat of ALL_APPEARANCE_CATEGORIES) {
    folders[cat.id] = saved.folders?.[cat.id]
      ? saved.folders[cat.id].map((f) => ({ ...f }))
      : (defaults.folders[cat.id] ?? []).map((f) => ({ ...f }));
  }
  const items = defaults.items.map((def) => {
    const custom = savedById.get(def.id);
    if (!custom) return def;
    return {
      ...def,
      label: custom.label || def.label,
      category: custom.category || def.category,
      subcategory: custom.subcategory,
      hidden: custom.hidden === true ? true : undefined,
    };
  });
  // Keep the names of unified parts while their files are not installed.
  const known = new Set(items.map((item) => item.id));
  items.push(...saved.items.filter((item) => item.kit === "u" && !known.has(item.id)));
  return {
    $schema: defaults.$schema,
    version: saved.version || defaults.version,
    folders,
    items,
  };
}

/** Load the saved Creator Parts 2 catalog (prefers live Vite dev endpoint on localhost so edits apply immediately). */
export async function loadCreator2PartsCatalog(
  runtimeCatalog: Creator2Catalog,
  unified: UnifiedManifest | null = null,
): Promise<Creator2PartsCatalogFile> {
  const defaults = buildDefaultCreator2PartsCatalog(runtimeCatalog, unified);
  const bundled = bundledPartsCatalog as unknown as Creator2PartsCatalogFile;

  if (import.meta.env.DEV && typeof location !== "undefined" && isCreatorLocalHost(location.hostname)) {
    try {
      const res = await fetch(CREATOR2_PARTS_ENDPOINT, { cache: "no-store" });
      if (res.ok) {
        const snap = (await res.json()) as Creator2PartsSnapshot;
        if (snap?.catalog?.items) {
          return mergeCreator2PartsCatalog(defaults, snap.catalog);
        }
      }
    } catch {
      // Fall back to bundled JSON if dev middleware is unavailable
    }
  }
  return mergeCreator2PartsCatalog(defaults, bundled);
}

/** Index a parts catalog by item ID for fast label/visibility lookup. */
export function indexCreator2Parts(parts: Creator2PartsCatalogFile): Map<string, Creator2PartItem> {
  return new Map(parts.items.map((item) => [item.id, item]));
}
