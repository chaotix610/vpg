import { publicAssetUrl } from "./assetPaths";
import type { CharacterLookBook, CharacterManifest, WrestlerDocument, WrestlerSummary } from "./characterLook";
import {
  compactWrestler,
  expandWrestler,
  isRosterWrestlerFile,
  prettyJson,
  summaryOf,
  CreatorCatalog,
} from "./creatorCatalog";
import { CREATOR_PARTS_ENDPOINT, isCreatorLocalHost, type CreatorPartsSnapshot } from "./creatorPartsEndpoint";

/**
 * Lazy loader for the modular Character Creator: the engine data and models
 * under `public/assets/characters/creator/`, and the catalog and roster in
 * `data/creator/` and `data/roster/`.
 *
 * Nothing here is imported by the Main Menu chunk: everything loads on demand
 * when the Character Editor opens (or when Animation Viewer renders a saved
 * custom wrestler). The HD Character Editor additionally loads `hd-models.json`.
 */

export const CREATOR_ASSET_DIR = "assets/characters/creator/";

export interface CreatorRosterIndex {
  readonly version: number;
  /** Roster order. */
  readonly wrestlers: readonly string[];
  readonly summaries: readonly WrestlerSummary[];
  /** The wrestler copied when a player creates a new one. */
  readonly template: string;
}

export interface PreviewAnimationPreset {
  readonly id: string;
  readonly label: string;
  /** Path relative to public/assets/animations/, or null for pure VPG Rig 2.0 T-Pose. */
  readonly clip: string | null;
}

/** Curated VPG Rig 2.0 animations verified to exist under public/assets/animations/. */
export const CREATOR_PREVIEW_ANIMATIONS: readonly PreviewAnimationPreset[] = [
  { id: "stance-0", label: "Idle Stance 1", clip: "shared/standing/stances/standing-movement-style-0.glb" },
  { id: "stance-1", label: "Idle Stance 2", clip: "shared/standing/stances/standing-movement-style-1.glb" },
  { id: "stance-2", label: "Idle Stance 3", clip: "shared/standing/stances/standing-movement-style-2.glb" },
  { id: "stance-3", label: "Idle Stance 4", clip: "shared/standing/stances/standing-movement-style-3.glb" },
  { id: "stance-4", label: "Idle Stance 5", clip: "shared/standing/stances/standing-movement-style-4.glb" },
  { id: "stance-5", label: "Idle Stance 6", clip: "shared/standing/stances/standing-movement-style-5.glb" },
  { id: "stance-6", label: "Idle Stance 7", clip: "shared/standing/stances/standing-movement-style-6.glb" },
  { id: "walk-forward", label: "Walk Forward", clip: "shared/standing/walking/walk-forward.glb" },
  { id: "dazed", label: "Dazed Stance", clip: "shared/standing/stances/dazed-on-the-feet-kind-1.glb" },
  { id: "t-pose", label: "T-Pose (VPG Rig 2.0 Rest)", clip: null },
];

export function creatorAssetUrl(relativePath: string): string {
  if (relativePath.startsWith("blob:")) return relativePath;
  if (relativePath.startsWith(CREATOR_ASSET_DIR)) {
    const base = relativePath.endsWith(".glb") && !import.meta.env.DEV ? import.meta.env.VITE_ASSET_BASE || import.meta.env.BASE_URL : import.meta.env.BASE_URL;
    return publicAssetUrl(relativePath, base);
  }
  const isGlb = /\.glb$/i.test(relativePath);
  const base = isGlb ? import.meta.env.VITE_ASSET_BASE || import.meta.env.BASE_URL : import.meta.env.BASE_URL;
  return publicAssetUrl(`${CREATOR_ASSET_DIR}${relativePath}`, base);
}

/** One HD part: the node of an HD GLB that replaces a manifest model. */
export interface HdModelEntry {
  /** Path relative to the creator folder, e.g. `meshes-hd/bodies/set-00.glb`. */
  readonly src: string;
  readonly node: string;
  /** How the part was made: body, attire, boot, head, keep (bare hands, feet and throat) or rigid. */
  readonly mode: string;
  /** The neck part only: the node of the throat that fits under a female jaw. */
  readonly femaleNode?: string;
  /** A face on the smaller female jaw. */
  readonly female?: boolean;
}

/** Where the HD body differs from the classic layout. */
export interface HdRig {
  readonly soleY: number;
  readonly scale: number;
  /** World head position of all 71 bones in the T-pose: the HD body's own joints. */
  readonly heads: Readonly<Record<string, readonly [number, number, number]>>;
  /** Puts something worn on the classic head onto the HD head: position * scale + offset. */
  readonly head: { readonly scale: readonly [number, number, number]; readonly offset: readonly [number, number, number] };
  /**
   * Boots are wider than the bare ankle. With a boot on, the lower leg is scaled by `scale` around
   * the ankle's `centre` (x of the left leg, z) at height `from`, fading out at height `to`.
   */
  readonly bootShaft: { readonly centre: readonly [number, number]; readonly from: number; readonly to: number; readonly scale: number };
  /** Height of the level border between the abdomen and the pelvis. */
  readonly waistY: number;
}

/**
 * `hd-models.json`: the HD Character Creator's parts, written by
 * scripts/blender/build_hd_creator_parts.py from the Quaternius base male.
 *
 * Every manifest model id maps to a skinned VPG Rig 2.0 mesh in the default
 * T-pose (soles at y = 0 for flat boots), with UVs in the same texel units as
 * the classic part, so the classic composed slot tiles texture it unchanged.
 */
export interface HdModelIndex {
  /** Heads with a sculpted face of their own, and hair for every head, from `sculpted/heads.json`. */
  readonly sculpted?: SculptedHeadIndex;
  /** Additional women's bodies, from `sculpted/bodies.json`. */
  readonly bodies?: SculptedBodyIndex;
  readonly version: number;
  readonly kind: "hd";
  readonly base: string;
  readonly rig: HdRig;
  readonly models: Readonly<Record<string, HdModelEntry>>;
}

export const HD_MODEL_INDEX = "hd-models.json";
export const SCULPTED_HEAD_INDEX = "sculpted/heads.json";
export const SCULPTED_BODY_INDEX = "sculpted/bodies.json";

/** One sculpted head. Its GLB is skinned to VPG Rig 2.0 at the HD body's joints, with UVs from 0 to 1. */
export interface SculptedHead {
  readonly src: string;
  readonly texture: string;
  /** Red marks skin and green marks hair: what takes the wrestler's colours. */
  readonly mask: string;
  /** Node of the head from the crown to the collar line of the HD women's bodies, with eyes. */
  readonly skin: string;
  /** Node of see-through details, such as eyelashes. */
  readonly details?: string;
}

/** One hairstyle or beard, with a node of its GLB for every head that it was fitted to. */
export interface SculptedHair {
  readonly src: string;
  readonly texture: string;
  /** Sculpted heads by name, and the original head shapes as `original-<head_shape>`. */
  readonly heads: readonly string[];
}

/** `sculpted/heads.json`, written by scripts/build-sculpted-heads.py. */
export interface SculptedHeadIndex {
  readonly version: number;
  readonly kind: "sculpted-heads";
  /** Hex skin colour that every head picture is painted in. */
  readonly skin: string;
  /** The middle shade of every hair picture. */
  readonly grey: number;
  readonly heads: Readonly<Record<string, SculptedHead>>;
  readonly hair: Readonly<Record<string, SculptedHair>>;
  readonly beards: Readonly<Record<string, SculptedHair>>;
}

/** `sculpted/bodies.json`, written by scripts/blender/build_sculpted_bodies.py and build_hd_male_bodies.py. */
export interface SculptedBodyIndex {
  readonly version: number;
  readonly kind: "sculpted-bodies";
  /** The body set whose HD parts the custom women's bodies are made from; an item in builds.json needs a `pack` of this set. */
  readonly set: number;
  readonly bodies: Readonly<Record<string, SculptedBody>>;
  /** Per-build HD body shapes applied automatically to built-in builds by `body_type` pack value. */
  readonly variants?: Readonly<Record<string, SculptedBodyVariant>>;
}

export interface SculptedBody {
  /** GLB whose nodes `from` and `to` are the skin of the set's HD body before and after. */
  readonly src: string;
  /** World head position of all bones (73 on the female rig, 71 on standard male builds) in the T-pose. */
  readonly heads: Readonly<Record<string, readonly [number, number, number]>>;
}

export interface SculptedBodyVariant extends SculptedBody {
  /** Body set (meshes-hd/bodies/set-XX.glb) whose surface `from` was built from. */
  readonly set: number;
  /** Built-in `body_type` pack values that automatically use this HD body shape. */
  readonly packs: readonly number[];
}

let manifestPromise: Promise<CharacterManifest> | null = null;
let hdIndexPromise: Promise<HdModelIndex> | null = null;
const wrestlerCache = new Map<string, WrestlerDocument>();
let localCatalog: { revision: string; catalog: CreatorCatalog } | undefined;

/** The HD part index, loaded once when the HD Character Editor opens. */
export function loadHdModelIndex(): Promise<HdModelIndex> {
  hdIndexPromise ??= (async () => {
    const [index, sculpted, bodies] = await Promise.all(
      [HD_MODEL_INDEX, SCULPTED_HEAD_INDEX, SCULPTED_BODY_INDEX].map(async (file) => {
        const response = await fetch(creatorAssetUrl(file));
        if (!response.ok) throw new Error(`HD character parts could not be loaded (${file}: ${response.status})`);
        return response.json();
      }),
    ) as [HdModelIndex, SculptedHeadIndex, SculptedBodyIndex];
    if (index.kind !== "hd" || !index.models) throw new Error(`${HD_MODEL_INDEX} is not an HD part index`);
    if (sculpted.kind !== "sculpted-heads") throw new Error(`${SCULPTED_HEAD_INDEX} is not a sculpted head index`);
    if (bodies.kind !== "sculpted-bodies") throw new Error(`${SCULPTED_BODY_INDEX} is not a sculpted body index`);
    return { ...index, sculpted, bodies };
  })().catch((err) => {
    hdIndexPromise = null;
    throw err;
  });
  return hdIndexPromise;
}

const creatorData = () => import("./creatorData");

export function loadCreatorManifest(): Promise<CharacterManifest> {
  manifestPromise ??= (async () => {
    const url = creatorAssetUrl("manifest.json");
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Character manifest could not be loaded (${response.status})`);
    return (await response.json()) as CharacterManifest;
  })().catch((err) => {
    manifestPromise = null;
    throw err;
  });
  return manifestPromise;
}

/** Part lists and colours from `data/creator/`. */
export async function loadCreatorCatalog(): Promise<CreatorCatalog> {
  const data = await creatorData();
  if (!import.meta.env.DEV || typeof location === "undefined" || !isCreatorLocalHost(location.hostname)) return data.creatorCatalog;
  const response = await fetch(CREATOR_PARTS_ENDPOINT);
  if (!response.ok) throw new Error("Could not read the local Creator Parts catalog.");
  const snapshot: CreatorPartsSnapshot = await response.json();
  if (localCatalog?.revision !== snapshot.revision) {
    localCatalog = {
      revision: snapshot.revision,
      catalog: new CreatorCatalog(data.creatorCostumeLayout, snapshot.lists, data.creatorColours, snapshot.folders.categories),
    };
    wrestlerCache.clear();
  }
  return localCatalog.catalog;
}

export async function loadCreatorRoster(): Promise<CreatorRosterIndex> {
  const [{ rosterFile, rosterWrestlers }, creatorCatalog] = await Promise.all([creatorData(), loadCreatorCatalog()]);
  const summaries = rosterFile.wrestlers.flatMap((id) => {
    const file = rosterWrestlers.get(id);
    return file ? [summaryOf(id, file, creatorCatalog)] : [];
  });
  return { version: 2, wrestlers: rosterFile.wrestlers, summaries, template: rosterFile.template };
}

/** A bundled roster wrestler as the editor's document. The same object is returned each time: clone before editing. */
export async function loadBundledWrestler(id: string): Promise<WrestlerDocument> {
  const creatorCatalog = await loadCreatorCatalog();
  const cached = wrestlerCache.get(id);
  if (cached) return cached;
  const { rosterWrestlers } = await creatorData();
  const file = rosterWrestlers.get(id);
  if (!file) throw new Error(`Wrestler "${id}" is not on the roster`);
  const doc = expandWrestler(id, file, creatorCatalog, (other) => rosterWrestlers.get(other)?.name);
  wrestlerCache.set(id, doc);
  return doc;
}

/** The wrestler as a `data/roster/wrestlers/<id>.json` file. */
export async function wrestlerFileJson(doc: WrestlerDocument, look: CharacterLookBook): Promise<string> {
  const { rosterWrestlers } = await creatorData();
  const creatorCatalog = look.catalog ?? await loadCreatorCatalog();
  const idOf = (name: string) => [...rosterWrestlers].find(([, file]) => file.name === name)?.[0];
  return prettyJson(compactWrestler(doc, creatorCatalog, (costume) => look.record(costume), idOf));
}

/**
 * Reads pasted wrestler JSON: a roster wrestler file, or a full document as
 * older versions wrote it. Returns null for anything else; throws when a
 * roster file names unknown parts.
 */
export async function wrestlerFromJson(id: string, value: unknown): Promise<WrestlerDocument | null> {
  if (isRosterWrestlerFile(value)) {
    const [{ rosterWrestlers }, creatorCatalog] = await Promise.all([creatorData(), loadCreatorCatalog()]);
    return expandWrestler(id, value, creatorCatalog, (other) => rosterWrestlers.get(other)?.name);
  }
  return null;
}
