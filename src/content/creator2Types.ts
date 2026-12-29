/**
 * Pure domain types, catalog schema, state validation, piece planning,
 * texture-compositing recipes, and randomizer for HD Character Creator 2.
 */

import type { Vec3 } from "./creator2Rig";
import {
  defaultBodyMorph,
  defaultHeadMorph,
  type Creator2BodyMorph,
  type Creator2HeadMorph,
} from "./creator2Morph";

export type Creator2KitId = "09" | "10";
export type Creator2BodySize = "ms" | "mm" | "ml" | "mx";
export type Creator2MascotId = "mk1" | "mk2" | "mk3";
export type Creator2ViewId = "tex" | "texlit" | "wire" | "clay" | "claylit";
export type Creator2CamMode = "body" | "face";
export type Creator2TabId = "roster" | "head" | "body" | "outfit" | "gear" | "ink" | "extras";
export type Creator2DyeKind = "main" | "hair" | "skin" | "eye" | "none";

export interface Creator2Option {
  readonly id: string;
  readonly tex: Readonly<Record<string, string>>;
}

export interface Creator2Category {
  readonly key: string;
  readonly label: string;
  readonly group: string;
  readonly options: readonly Creator2Option[];
  readonly required?: boolean;
  readonly dye?: "main" | "hair";
  readonly skin?: boolean;
}

export interface Creator2HairEntry {
  readonly id: string;
  readonly face?: string;
}

export interface Creator2Kit {
  readonly cats: readonly Creator2Category[];
  readonly skin: Readonly<Record<string, string>>;
  readonly hair: readonly Creator2HairEntry[];
  readonly hairMesh: readonly string[];
  readonly special: readonly string[];
  readonly acc: readonly string[];
  readonly jackets: Readonly<Record<string, readonly string[]>>;
  readonly pants: Readonly<Record<string, readonly string[]>>;
}

export interface Creator2RosterEntry {
  readonly id: string;
  readonly year: number;
  readonly name: string;
  readonly neck: Vec3;
  readonly female?: boolean;
}

export interface Creator2Catalog {
  readonly kits: Readonly<Record<Creator2KitId, Creator2Kit>>;
  readonly roster: readonly Creator2RosterEntry[];
}

export interface Creator2LayerPick {
  id: string;
  color: string | null;
}

export interface Creator2BodyState {
  src: string;
  size?: Creator2BodySize;
  jacket?: string;
  jacketKit?: Creator2KitId;
  jtex?: string;
  jcolor?: string | null;
  pants?: string;
  pantsKit?: Creator2KitId;
  ptex?: string;
  pcolor?: string | null;
  layers: Record<string, Creator2LayerPick>;
}

export interface Creator2HeadState {
  src: string;
  hair?: string;
  special?: string;
  layers: Record<string, Creator2LayerPick>;
}

export interface Creator2Accessory {
  kit: Creator2KitId;
  id: string;
  color: string | null;
}

export interface Creator2State {
  name: string;
  body: Creator2BodyState;
  head: Creator2HeadState;
  /** Optional clothing-only attire overlay extracted from any roster wrestler (ZERO skin meshes/textures!). */
  attire: string | null;
  skin: string | null;
  eyeColor: string | null;
  hairColor: string;
  inkOver: boolean;
  acc: Creator2Accessory[];
  height: number;
  bulk: number;
  bodyMorph: Creator2BodyMorph;
  headMorph: Creator2HeadMorph;
}

export type ParsedHairSpec =
  | { kind: "bald" }
  | { kind: "orig" }
  | { kind: "kit"; kit: Creator2KitId; id: string }
  | { kind: "roster"; rosterId: string };

export interface PlannedPiece {
  role: "body" | "head" | "hair" | "acc" | "clothing";
  id: string;
  kit?: Creator2KitId;
  neck?: Vec3;
  attach?: boolean;
  special?: boolean;
  color?: string | null;
  /** Strip built-in 3D hair primitives from a roster head when replaced with Bald or another hair. */
  stripRosterHair?: boolean;
  /** Keep ONLY hair primitives when extracting a 2010 or roster hairstyle onto another head. */
  hairOnly?: "10" | "r";
  /** Keep ONLY clothing/attire primitives (ZERO skin meshes or skin textures!) conformed onto the active body. */
  attireOnly?: boolean;
  /** Keep ONLY jacket (`j:*`) or pants (`p:*`) clothing overlay primitives from a kit body GLB. */
  clothingOnly?: "jacket" | "pants";
  /** Clean hairless roster face ID projected onto the universal closed bald head (`10_mm_H`). */
  rosterFace?: string;
  /** Optional separated hairline/buzzcut texture ID composited ONLY when wearing matching hair (NEVER when Bald!). */
  rosterHairline?: string;
  /** Optional same-character alternate attire GLB ID whose clothing textures transfer directly onto this 2010 body mesh. */
  attireTextureSrc?: string;
}

export interface PlanPiecesOptions {
  /** When true, transfer compatible alternate-year clothing textures directly onto the active 2010 body mesh. */
  directAttireTransfer?: boolean;
  /** When true, render roster faces on the single universal closed bald head (`10_mm_H`) using clean hairless face PNGs. */
  useUniversalHead?: boolean;
  /** Optional callback to check whether a roster character has a separated hairline PNG. */
  hasRosterHairline?: (rosterId: string) => boolean;
}

export type RecipeLayer = [textureName: string, color?: string | null, kind?: Creator2DyeKind];

export const NECK_DEFAULT: Vec3 = [0, 16.738, 0];

export const SIZES: Readonly<Record<Creator2BodySize, string>> = {
  ms: "Lean",
  mm: "Medium",
  ml: "Large",
  mx: "Super heavy",
};

export const HEAD_CATS: readonly string[] = ["face", "eye", "lip", "paint", "brow", "beard", "mask"];

export const CUTS: Readonly<Record<Creator2KitId, Readonly<Record<string, string>>>> = {
  "10": {
    "02": "Full",
    "03": "Crew neck",
    "04": "Cropped",
    "05": "High neck",
    "06": "Singlet",
    "07": "Low singlet",
    "08": "Open front",
    "09": "Low cut",
  },
  "09": {
    "1": "Cut A",
    "2": "Full",
    "3": "Cut B",
    "4": "Cut C",
    "5": "Cut D",
    "6": "Cut E",
    "7": "Cut F",
  },
};

export const YEARS = [2010, 2009, 2008] as const;

export const TABS: ReadonlyArray<{ id: Creator2TabId; label: string }> = [
  { id: "roster", label: "Roster" },
  { id: "head", label: "Head" },
  { id: "body", label: "Body" },
  { id: "outfit", label: "Outfit" },
  { id: "gear", label: "Gear" },
  { id: "ink", label: "Ink" },
  { id: "extras", label: "Extras" },
];

export const VIEWS: ReadonlyArray<{ id: Creator2ViewId; label: string }> = [
  { id: "tex", label: "Textured" },
  { id: "texlit", label: "Lit" },
  { id: "wire", label: "Wire" },
  { id: "clay", label: "Clay" },
  { id: "claylit", label: "Clay Lit" },
];

export const SWATCH_COLOURS = [
  "#1a1a1c",
  "#f2f2f2",
  "#7d8287",
  "#b01522",
  "#e2611c",
  "#e8b91f",
  "#27843b",
  "#1f51b5",
  "#5c2d91",
  "#d8489a",
  "#5b3a20",
] as const;

export const SKIN_COLOURS = [
  "#f3c9a8",
  "#dfa984",
  "#c4846d",
  "#a96a4a",
  "#86502f",
  "#62371f",
  "#40241a",
] as const;

export const EYE_COLOURS = [
  "#3b78c8",
  "#73bdf0",
  "#4a8c50",
  "#8e763e",
  "#b88030",
  "#6c4223",
  "#382214",
  "#8a95a0",
  "#c63232",
  "#e6ecee",
] as const;

export const HAIR_COLOURS = [
  "#17130f",
  "#4a2f1d",
  "#7a4a24",
  "#b98a45",
  "#e3c97a",
  "#a33a17",
  "#9a9a9a",
  "#ececec",
  "#b01522",
  "#2b58c8",
  "#d8489a",
] as const;

export const MASCOT_HEAD_FOR: Readonly<Record<Creator2MascotId, string>> = {
  mk1: "e42",
  mk2: "e43",
  mk3: "e44",
};

export const SPECIAL_HEAD_LABELS = ["Pumpkin", "Bear", "Panda", "Tiger"] as const;
export const JACKET_NAMES = ["Short sleeve", "Long sleeve", "Loose sleeve"] as const;
export const PANTS_NAMES = ["Shorts", "Knee length", "Trousers", "Wide leg"] as const;

export const isKit = (src: string): src is Creator2KitId => src === "10" || src === "09";
export const isMascot = (src: string): src is Creator2MascotId => /^mk[1-3]$/.test(src);

export function rosterById(catalog: Creator2Catalog, id: string): Creator2RosterEntry | undefined {
  return catalog.roster.find((r) => r.id === id);
}

export function customBody(kit: Creator2KitId = "10"): Creator2BodyState {
  return {
    src: kit,
    size: "mm",
    jacket: "",
    jtex: "",
    jcolor: null,
    pants: "",
    ptex: "",
    pcolor: null,
    layers: {},
  };
}

export function customHead(kit: Creator2KitId = "10"): Creator2HeadState {
  return {
    src: kit,
    hair: kit === "10" ? "10:a01" : "09:h001",
    special: "",
    layers: {},
  };
}

export function newState(): Creator2State {
  return {
    name: "New challenger",
    body: customBody(),
    head: customHead(),
    attire: null,
    skin: null,
    eyeColor: null,
    hairColor: "#4a2f1d",
    inkOver: false,
    acc: [],
    height: 1,
    bulk: 1,
    bodyMorph: defaultBodyMorph(),
    headMorph: defaultHeadMorph(),
  };
}

export function parseHairSpec(hair: string | undefined, headSrc: string): ParsedHairSpec {
  if (!hair) return { kind: "bald" };
  if (hair === "orig") return isKit(headSrc) ? { kind: "bald" } : { kind: "orig" };
  if (hair.startsWith("10:")) return { kind: "kit", kit: "10", id: hair.slice(3) };
  if (hair.startsWith("09:")) return { kind: "kit", kit: "09", id: hair.slice(3) };
  if (hair.startsWith("r:")) return { kind: "roster", rosterId: hair.slice(2) };
  // Backwards compatibility for legacy bare IDs ("a01", "e19", "h001")
  if (hair === "e19" || /^a\d+/.test(hair)) return { kind: "kit", kit: "10", id: hair };
  if (/^h\d+/.test(hair)) return { kind: "kit", kit: "09", id: hair };
  return isKit(headSrc) ? { kind: "kit", kit: headSrc, id: hair } : { kind: "orig" };
}

/**
 * Identify whether a roster head material represents removable 3D hair (never scalp, face,
 * eyes, teeth `Ha`, eyelashes `_matsu`, beards `_hige`/`_bear`, glasses, or earrings).
 */
export function rosterMaterialIsHair(matName: string | undefined, alphaMode?: string): boolean {
  const name = matName ?? "";
  if (/eye|face|tooth|teeth|^ha\d*$|neck|lash|matsu|brow|beard|hige|bear|glass|lenz|earring|acce|tatto|torso|feet|body/i.test(name)) {
    return false;
  }
  if (/hair|kami|dread|braid|pony|mohawk|_ke\b/i.test(name)) return true;
  // Generic alpha-blended hair layers on SvR female/male heads (e.g. Eve's `Material5(BLEND)`)
  if (alphaMode === "BLEND" && /^Material\d*$/i.test(name)) return true;
  return false;
}

export type RosterHeadPartKind = "hair" | "eye" | "tooth" | "skin" | "other";

/**
 * Classify a roster head primitive/material using both its name and (when generic `Material*`)
 * its SvR-space geometry bounds so eyes and teeth are NEVER tinted by skin colour and eyes
 * respond cleanly to `state.eyeColor`.
 */
export function classifyRosterHeadPart(
  matName: string | undefined,
  alphaMode?: string,
  positions?: Float32Array,
): RosterHeadPartKind {
  const name = matName ?? "";
  if (/eye/i.test(name)) return "eye";
  if (/tooth|teeth|^ha\d*$/i.test(name)) return "tooth";
  if (rosterMaterialIsHair(name, alphaMode)) return "hair";
  if (/lash|matsu|glass|lenz|earring|acce|belt|shirt|tank|top|mask/i.test(name)) return "other";

  // Generic `Material*` opaque primitives on SvR 2009/2010 roster heads (e.g. Christian,
  // Evan Bourne, Undertaker 09, Vickie, Eve, Kelly Kelly): separate eyes & teeth from face skin.
  if (/^Material\d*(?:_copy\d*)?$/i.test(name) && positions && positions.length >= 9) {
    const nv = positions.length / 3;
    let minY = Infinity, maxY = -Infinity, minZ = Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      const y = positions[i + 1];
      const z = positions[i + 2];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
    }
    if (nv <= 64 && minY >= 17.75 && maxY <= 18.9 && minZ >= 0.85) return "eye";
    if (nv <= 64 && minY >= 17.05 && maxY <= 17.95 && minZ >= 0.78) return "tooth";
    if (alphaMode !== "BLEND" && (nv >= 80 || (minY <= 16.85 && maxY <= 17.75))) return "skin";
    return "other";
  }

  if (/face|neck|head|body|skin|torso/i.test(name)) return "skin";
  return "other";
}

/** Identify whether a roster material is skin that should respond to `state.skin` tinting. */
export function rosterMaterialIsSkin(
  matName: string | undefined,
  role?: "body" | "head" | "acc",
  alphaMode?: string,
  positions?: Float32Array,
): boolean {
  if (role === "head") {
    return classifyRosterHeadPart(matName, alphaMode, positions) === "skin";
  }
  const name = matName ?? "";
  if (
    /hair|kami|dread|braid|eye|tooth|teeth|^ha\d*$|lash|matsu|glass|lenz|earring|belt|jean|shoe|boot|pant|short|trunk|wrist|tape|glove|shirt|jacket|vest|mask|pad|knee|hiji|elbow/i.test(
      name,
    )
  ) {
    return false;
  }
  return /face|neck|head|body|arm|hand|leg|skin|torso|momo|koshi|tatto|sune|ude|kata/i.test(name);
}

export function layerMapOf(state: Creator2State, catKey: string): Record<string, Creator2LayerPick> {
  return HEAD_CATS.includes(catKey) ? state.head.layers : state.body.layers;
}

export function slugifyName(name: string): string {
  return name.trim().replace(/[^\w-]+/g, "_") || "wrestler";
}

function clampNum(v: unknown, lo: number, hi: number, def: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
}

export function validateState(raw: unknown, catalog: Creator2Catalog): Creator2State | null {
  try {
    if (!raw || typeof raw !== "object") return null;
    const s = raw as Partial<Creator2State>;
    const ok = (x: unknown): x is string =>
      typeof x === "string" && (isKit(x) || isMascot(x) || Boolean(rosterById(catalog, x)));
    if (!s.body || !s.head || !ok(s.body.src) || !ok(s.head.src) || isMascot(s.head.src)) return null;
    const n = newState();
    const rawBm = (s.bodyMorph ?? {}) as Partial<Creator2BodyMorph>;
    const rawHm = (s.headMorph ?? {}) as Partial<Creator2HeadMorph>;
    const defBm = defaultBodyMorph();
    const defHm = defaultHeadMorph();

    const rawHair = s.head.hair;
    let normalizedHair: string;
    if (rawHair === undefined) {
      normalizedHair = isKit(s.head.src) ? "" : "orig";
    } else {
      const parsed = parseHairSpec(rawHair, s.head.src);
      normalizedHair =
        parsed.kind === "bald"
          ? ""
          : parsed.kind === "orig"
            ? "orig"
            : parsed.kind === "roster"
              ? rosterById(catalog, parsed.rosterId)
                ? `r:${parsed.rosterId}`
                : ""
              : `${parsed.kit}:${parsed.id}`;
    }

    const r: Creator2State = {
      ...n,
      ...s,
      name: String(s.name ?? n.name).slice(0, 28),
      attire: typeof s.attire === "string" && rosterById(catalog, s.attire) ? s.attire : null,
      eyeColor: typeof s.eyeColor === "string" ? s.eyeColor : null,
      body: { ...s.body, layers: { ...(s.body.layers ?? {}) } },
      head: { ...s.head, hair: normalizedHair, layers: { ...(s.head.layers ?? {}) } },
      acc: (Array.isArray(s.acc) ? s.acc : []).filter(
        (a): a is Creator2Accessory => Boolean(a && isKit(a.kit) && catalog.kits[a.kit]?.acc.includes(a.id)),
      ),
      height: Math.min(1.2, Math.max(0.8, Number(s.height) || 1)),
      bulk: Math.min(1.2, Math.max(0.8, Number(s.bulk) || 1)),
      bodyMorph: {
        preset: typeof rawBm.preset === "string" ? rawBm.preset : defBm.preset,
        shapeSrc: typeof rawBm.shapeSrc === "string" && rosterById(catalog, rawBm.shapeSrc) ? rawBm.shapeSrc : null,
        shapeAmount: clampNum(rawBm.shapeAmount, 0, 1, defBm.shapeAmount),
        shoulders: clampNum(rawBm.shoulders, -1, 1, defBm.shoulders),
        chest: clampNum(rawBm.chest, -1, 1, defBm.chest),
        abdomen: clampNum(rawBm.abdomen, -1, 1, defBm.abdomen),
        waist: clampNum(rawBm.waist, -1, 1, defBm.waist),
        hips: clampNum(rawBm.hips, -1, 1, defBm.hips),
        arms: clampNum(rawBm.arms, -1, 1, defBm.arms),
        legs: clampNum(rawBm.legs, -1, 1, defBm.legs),
        neck: clampNum(rawBm.neck, -1, 1, defBm.neck),
        feminine: clampNum(rawBm.feminine, 0, 1, defBm.feminine),
      },
      headMorph: {
        preset: typeof rawHm.preset === "string" ? rawHm.preset : defHm.preset,
        shapeSrc: typeof rawHm.shapeSrc === "string" && rosterById(catalog, rawHm.shapeSrc) ? rawHm.shapeSrc : null,
        shapeAmount: clampNum(rawHm.shapeAmount, 0, 1, defHm.shapeAmount),
        size: clampNum(rawHm.size, -1, 1, defHm.size),
        width: clampNum(rawHm.width, -1, 1, defHm.width),
        length: clampNum(rawHm.length, -1, 1, defHm.length),
        jaw: clampNum(rawHm.jaw, -1, 1, defHm.jaw),
        chin: clampNum(rawHm.chin, -1, 1, defHm.chin),
        cheeks: clampNum(rawHm.cheeks, -1, 1, defHm.cheeks),
        brow: clampNum(rawHm.brow, -1, 1, defHm.brow),
        nose: clampNum(rawHm.nose, -1, 1, defHm.nose),
        cranium: clampNum(rawHm.cranium, -1, 1, defHm.cranium),
      },
    };
    // Ensure body.size is supported by the chosen kit (e.g. 2009 kit has no 'mx')
    if (isKit(r.body.src)) {
      const skinMap = catalog.kits[r.body.src].skin;
      if (!r.body.size || !(r.body.size in skinMap)) {
        r.body.size = "mm";
      }
    }
    return r;
  } catch {
    return null;
  }
}

export function planPieces(
  state: Creator2State,
  catalog: Creator2Catalog,
  opts: PlanPiecesOptions = {},
): PlannedPiece[] {
  const B = state.body;
  const H = state.head;
  const list: PlannedPiece[] = [];
  const size = B.size ?? "mm";
  const big = isKit(B.src) && /m[lx]/.test(size) ? "ml" : "mm";

  // When a clothing-only attire overlay is active from another wrestler (or an older year version):
  // - If `opts.directAttireTransfer` is true (compatible 2009 -> 2010 mesh on the same wrestler),
  //   keep the wrestler's native 2010 body mesh and swap ONLY clothing textures directly onto it!
  // - Otherwise dress the unified bare base body (`10_mm_B`) + extracted clothing-only overlay so
  //   ZERO duplicate skin meshes/textures or conflicting baked-in clothes appear underneath!
  const hasAttire = Boolean(state.attire && rosterById(catalog, state.attire));
  const useDirectTransfer = hasAttire && Boolean(opts.directAttireTransfer) && !isKit(B.src) && !isMascot(B.src);
  const hasAttireOverlay = hasAttire && !useDirectTransfer;

  if (isMascot(B.src)) {
    list.push({ role: "body", id: `10_${B.src}_B`, kit: "10", neck: NECK_DEFAULT });
  } else if (hasAttireOverlay) {
    const baseKit: Creator2KitId = isKit(B.src) ? B.src : "10";
    const baseSize = baseKit === "09" && size === "mx" ? "ml" : size;
    list.push({ role: "body", id: `${baseKit}_${baseSize}_B`, kit: baseKit, neck: NECK_DEFAULT });
    const attireEntry = rosterById(catalog, state.attire!);
    list.push({
      role: "clothing",
      id: `${state.attire}_B`,
      neck: attireEntry?.neck ?? NECK_DEFAULT,
      attireOnly: true,
    });
    if (B.jacket) {
      const jk = B.jacketKit ?? baseKit;
      list.push({ role: "clothing", kit: jk, id: `${jk}_mm_j${B.jacket}_B`, clothingOnly: "jacket" });
    }
    if (B.pants) {
      const pk = B.pantsKit ?? baseKit;
      list.push({ role: "clothing", kit: pk, id: `${pk}_mm_p${B.pants}_B`, clothingOnly: "pants" });
    }
  } else if (isKit(B.src)) {
    const sameJacket = Boolean(B.jacket && (!B.jacketKit || B.jacketKit === B.src));
    const samePants = Boolean(B.pants && (!B.pantsKit || B.pantsKit === B.src));
    const j = sameJacket ? `j${B.jacket}` : "";
    const p = samePants ? `p${B.pants}` : "";
    const suffix = j || p ? `_${j}${p}` : "";
    list.push({ role: "body", id: `${B.src}_${size}${suffix}_B`, kit: B.src, neck: NECK_DEFAULT });
    if (B.jacket && !sameJacket) {
      const jk = B.jacketKit!;
      list.push({ role: "clothing", kit: jk, id: `${jk}_mm_j${B.jacket}_B`, clothingOnly: "jacket" });
    }
    if (B.pants && !samePants) {
      const pk = B.pantsKit!;
      list.push({ role: "clothing", kit: pk, id: `${pk}_mm_p${B.pants}_B`, clothingOnly: "pants" });
    }
  } else {
    const entry = rosterById(catalog, B.src);
    list.push({
      role: "body",
      id: `${B.src}_B`,
      neck: entry?.neck ?? NECK_DEFAULT,
      attireTextureSrc: useDirectTransfer ? state.attire! : undefined,
    });
    // Standalone 2010/2009 Jacket & Pants meshes overlay directly onto ANY roster body!
    if (B.jacket) {
      const jk = B.jacketKit ?? "10";
      list.push({ role: "clothing", kit: jk, id: `${jk}_mm_j${B.jacket}_B`, clothingOnly: "jacket" });
    }
    if (B.pants) {
      const pk = B.pantsKit ?? "10";
      list.push({ role: "clothing", kit: pk, id: `${pk}_mm_p${B.pants}_B`, clothingOnly: "pants" });
    }
  }

  const hair = parseHairSpec(H.hair, H.src);

  if (H.special) {
    // Mascot head works on any character regardless of head.src
    list.push({
      role: "head",
      kit: "10",
      neck: NECK_DEFAULT,
      special: true,
      id: `10_${H.special}`,
    });
  } else if (H.src === "10" || (!isKit(H.src) && opts.useUniversalHead)) {
    const isRosterUniversal = !isKit(H.src);
    const native10Hair = hair.kind === "kit" && hair.kit === "10" ? hair.id : "";
    // Separated roster hairline/buzzcut ONLY renders when wearing that wrestler's hair (NEVER when Bald!)
    const rosterHairline =
      hair.kind === "orig" && isRosterUniversal
        ? opts.hasRosterHairline?.(H.src)
          ? H.src
          : undefined
        : hair.kind === "roster" && opts.hasRosterHairline?.(hair.rosterId)
          ? hair.rosterId
          : undefined;
    list.push({
      role: "head",
      kit: "10",
      neck: NECK_DEFAULT,
      rosterFace: isRosterUniversal ? H.src : undefined,
      rosterHairline,
      id: native10Hair === "e19"
        ? "10_e19"
        : native10Hair
          ? `10_${native10Hair}_${big}_H`
          : `10_${big}_H`,
    });
    if (hair.kind === "kit" && hair.kit === "09" && catalog.kits["09"].hairMesh.includes(hair.id)) {
      list.push({ role: "hair", attach: true, kit: "09", id: `09_${hair.id}` });
    } else if (hair.kind === "orig" && isRosterUniversal) {
      // Extract ONLY the character's 3D hair mesh onto the universal closed bald head!
      list.push({ role: "hair", attach: true, hairOnly: "r", id: `${H.src}_H` });
    } else if (hair.kind === "roster" && rosterById(catalog, hair.rosterId)) {
      list.push({ role: "hair", attach: true, hairOnly: "r", id: `${hair.rosterId}_H` });
    }
  } else if (H.src === "09") {
    list.push({ role: "head", kit: "09", neck: NECK_DEFAULT, id: `09_${big}_H` });
    if (hair.kind === "kit" && hair.kit === "09" && catalog.kits["09"].hairMesh.includes(hair.id)) {
      list.push({ role: "hair", attach: true, kit: "09", id: `09_${hair.id}` });
    } else if (hair.kind === "kit" && hair.kit === "10" && hair.id) {
      list.push({
        role: "hair",
        attach: true,
        kit: "10",
        hairOnly: "10",
        id: hair.id === "e19" ? "10_e19" : `10_${hair.id}_mm_H`,
      });
    } else if (hair.kind === "roster" && rosterById(catalog, hair.rosterId)) {
      list.push({ role: "hair", attach: true, hairOnly: "r", id: `${hair.rosterId}_H` });
    }
  } else {
    const entry = rosterById(catalog, H.src);
    list.push({
      role: "head",
      id: `${H.src}_H`,
      neck: entry?.neck ?? NECK_DEFAULT,
      stripRosterHair: hair.kind !== "orig",
    });
    if (hair.kind === "kit" && hair.kit === "09" && catalog.kits["09"].hairMesh.includes(hair.id)) {
      list.push({ role: "hair", attach: true, kit: "09", id: `09_${hair.id}` });
    } else if (hair.kind === "kit" && hair.kit === "10" && hair.id) {
      list.push({
        role: "hair",
        attach: true,
        kit: "10",
        hairOnly: "10",
        id: hair.id === "e19" ? "10_e19" : `10_${hair.id}_mm_H`,
      });
    } else if (hair.kind === "roster" && hair.rosterId !== H.src && rosterById(catalog, hair.rosterId)) {
      list.push({ role: "hair", attach: true, hairOnly: "r", id: `${hair.rosterId}_H` });
    }
  }

  for (const a of state.acc) {
    list.push({ role: "acc", attach: true, kit: a.kit, id: `${a.kit}_${a.id}`, color: a.color });
  }
  return list;
}

export function recipeForSlot(
  state: Creator2State,
  catalog: Creator2Catalog,
  hasTexture: (kit: Creator2KitId, name: string) => boolean,
  kit: Creator2KitId,
  slot: string,
  def: string,
  piece: Pick<PlannedPiece, "role" | "color" | "special" | "rosterFace" | "rosterHairline">,
): RecipeLayer[] {
  const cat = catalog.kits[kit];
  const [cls, part] = slot.split(":");
  const B = state.body;
  const H = state.head;
  const out: RecipeLayer[] = [];

  const add = (key: string, kind: Creator2DyeKind = "main") => {
    const c = cat.cats.find((entry) => entry.key === key);
    if (!c) return;
    const pick = layerMapOf(state, key)[key];
    let id = pick?.id;
    if (!id && c.required) id = c.options[0]?.id;
    const o = id ? c.options.find((opt) => opt.id === id) : undefined;
    if (o?.tex[part]) {
      out.push([
        o.tex[part],
        kind === "hair"
          ? state.hairColor
          : kind === "skin"
            ? state.skin
            : kind === "eye"
              ? state.eyeColor
              : pick?.color ?? null,
        kind,
      ]);
    }
  };

  if (cls === "h") {
    if (part.startsWith("eye")) {
      add("eye", "eye");
      add("paint");
      add("mask");
      return out.slice(-1);
    }
    if (!part.startsWith("face")) return [[def]];
    // Clean hairless & facial-hair-free roster face projected into canonical `10_mm_H` UV space
    if (piece.rosterFace) {
      out.push([`url:faces/${piece.rosterFace}.png`, state.skin, "skin"]);
    } else {
      add("face", "skin");
    }
    add("lip", "skin");
    add("paint");
    {
      const c = cat.cats.find((entry) => entry.key === "brow");
      const o = c?.options.find((opt) => opt.id === H.layers.brow?.id);
      if (o) out.push([Object.values(o.tex)[0], state.hairColor, "hair"]);
    }
    {
      const beardPick = H.layers.beard;
      if (beardPick?.id?.startsWith("rfh:")) {
        const fhId = beardPick.id.slice(4);
        out.push([
          `url:facial_hair/${fhId}.png`,
          beardPick.color ?? null,
          beardPick.color ? "hair" : "none",
        ]);
      } else {
        const c = cat.cats.find((entry) => entry.key === "beard");
        const o = c?.options.find((opt) => opt.id === beardPick?.id);
        if (o) out.push([Object.values(o.tex)[0], beardPick?.color ?? state.hairColor, "hair"]);
      }
    }
    if (part.startsWith("face")) {
      const c = cat.cats.find((entry) => entry.key === "lip");
      const o = c?.options.find((opt) => opt.id === H.layers.lip?.id);
      if (o) out.splice(1, 0, [Object.values(o.tex)[0], state.skin, "skin"]);
    }
    const parsedHair = parseHairSpec(H.hair, H.src);
    const nativeHairId = parsedHair.kind === "kit" && parsedHair.kit === kit ? parsedHair.id : "";
    const line = nativeHairId ? cat.hair.find((h) => h.id === nativeHairId)?.face : undefined;
    if (line && !H.special) {
      out.push([line, state.hairColor, "hair"]);
    } else if (piece.rosterHairline && !H.special) {
      // Separated hairline/buzzcut texture — ONLY composited when wearing matching roster hair!
      out.push([`url:hairlines/${piece.rosterHairline}.png`, null, "none"]);
    }
    add("mask");
    return out;
  }

  if (cls === "b") {
    const trunks = /pants|shorts/.test(part);
    const ink = () => ["tatfront", "tatback", "tatarm", "tatleg"].forEach((k) => add(k));
    if (trunks) {
      add("trunks");
      add("tattrunk");
      add("belt");
      return out;
    }
    const size = B.size ?? "mm";
    const base = kit === "10" ? `b${cat.skin[size]}_${part}` : `a${cat.skin[size]}_${part}`;
    out.push([hasTexture(kit, base) ? base : def, state.skin, "skin"]);
    if (!state.inkOver) ink();
    ["top", "sleeves", "legs"].forEach((k) => add(k));
    if (state.inkOver) ink();
    ["strap", "elbow", "wrist", "glove", "knee", "boot"].forEach((k) => add(k));
    return out;
  }

  if (cls === "j") {
    out.push([def.replace(/_\d+_/, `_${B.jtex ?? ""}_`), B.jcolor ?? null, "main"]);
    if (state.inkOver && part.startsWith("body")) {
      for (const k of ["tatfront", "tatback"]) {
        const p = B.layers[k];
        const o = p && cat.cats.find((c) => c.key === k)?.options.find((opt) => opt.id === p.id);
        if (o) out.push([Object.values(o.tex)[0], p.color, "main"]);
      }
    }
    return out;
  }

  if (cls === "p") {
    out.push([def.replace(/_\d+_/, `_${B.ptex ?? ""}_`), B.pcolor ?? null, "main"]);
    const p = B.layers.belt;
    const o = p && cat.cats.find((c) => c.key === "belt")?.options.find((opt) => opt.id === p.id);
    if (o && B.pants !== "01") out.push([Object.values(o.tex)[0], p.color, "main"]);
    return out;
  }

  if (cls === "k") {
    return [[def, B.jcolor ?? null, "main"]];
  }

  return [
    [
      def,
      piece.role === "acc" ? (piece.color ?? null) : piece.special ? null : state.hairColor,
      piece.role === "acc" ? "main" : /^e/.test(def) && piece.role !== "hair" ? "none" : "hair",
    ],
  ];
}

export function randomizeState(catalog: Creator2Catalog, rand: () => number = Math.random): Creator2State {
  const any = <T,>(a: readonly T[]): T => a[Math.floor(rand() * a.length)];
  const maybe = (p: number) => rand() < p;
  const s = newState();
  const K = catalog.kits["10"];
  const opt = (k: string) => any(K.cats.find((c) => c.key === k)!.options).id;
  const A = any(SWATCH_COLOURS);
  const C = any(SWATCH_COLOURS);
  const pickLayer = (layers: Record<string, Creator2LayerPick>, k: string, p: number, c: string | null = null) => {
    if (maybe(p)) layers[k] = { id: opt(k), color: c };
  };

  s.name = `${any(["Iron", "Mad", "Kid", "Doctor", "El", "King", "Razor", "Captain", "Atomic", "Lonesome"])} ${any([
    "Voltage",
    "Malone",
    "Tormenta",
    "Bruiser",
    "Granite",
    "Diablo",
    "Avalanche",
    "Hawkins",
    "Sledge",
    "Comet",
  ])}`;
  s.skin = any(SKIN_COLOURS);
  s.hairColor = any(HAIR_COLOURS);
  s.head.hair = `10:${any(K.hair).id}`;
  s.body.size = any(Object.keys(K.skin) as Creator2BodySize[]);

  pickLayer(s.head.layers, "face", 1);
  pickLayer(s.head.layers, "eye", 1);
  pickLayer(s.head.layers, "brow", 0.9);
  pickLayer(s.head.layers, "lip", 0.4);
  pickLayer(s.head.layers, "beard", 0.5);
  pickLayer(s.head.layers, "paint", 0.15);
  pickLayer(s.head.layers, "mask", 0.12, A);

  pickLayer(s.body.layers, "trunks", 1, A);
  pickLayer(s.body.layers, "top", 0.35, A);
  pickLayer(s.body.layers, "legs", 0.2, A);
  pickLayer(s.body.layers, "elbow", 0.6, C);
  pickLayer(s.body.layers, "wrist", 0.5, C);
  pickLayer(s.body.layers, "glove", 0.3, C);
  pickLayer(s.body.layers, "belt", 0.25);
  pickLayer(s.body.layers, "knee", 0.6, C);
  pickLayer(s.body.layers, "boot", 0.9, C);
  pickLayer(s.body.layers, "tatarm", 0.3);
  pickLayer(s.body.layers, "tatback", 0.25);

  if (maybe(0.35)) {
    const pKey = any(Object.keys(K.pants));
    s.body.pants = pKey;
    s.body.ptex = any(K.pants[pKey]);
    s.body.pcolor = A;
  }
  if (maybe(0.12)) {
    const jKey = any(Object.keys(K.jackets));
    s.body.jacket = jKey;
    s.body.jtex = any(K.jackets[jKey]);
    s.body.jcolor = C;
  }
  return s;
}
