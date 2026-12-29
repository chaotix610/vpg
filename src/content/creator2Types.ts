/**
 * Pure domain types, catalog schema, state validation, piece planning,
 * texture-compositing recipes, and randomizer for HD Character Creator 2.
 */

import type { Vec3 } from "./creator2Rig";

export type Creator2KitId = "09" | "10";
export type Creator2BodySize = "ms" | "mm" | "ml" | "mx";
export type Creator2MascotId = "mk1" | "mk2" | "mk3";
export type Creator2PoseId = "stand" | "guard" | "victory" | "tpose";
export type Creator2ViewId = "tex" | "texlit" | "wire" | "clay" | "claylit";
export type Creator2CamMode = "body" | "face";
export type Creator2TabId = "roster" | "head" | "body" | "outfit" | "gear" | "ink" | "extras";
export type Creator2DyeKind = "main" | "hair" | "skin" | "none";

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
  jtex?: string;
  jcolor?: string | null;
  pants?: string;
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
  skin: string | null;
  hairColor: string;
  inkOver: boolean;
  acc: Creator2Accessory[];
  height: number;
  bulk: number;
}

export interface PlannedPiece {
  role: "body" | "head" | "hair" | "acc";
  id: string;
  kit?: Creator2KitId;
  neck?: Vec3;
  attach?: boolean;
  special?: boolean;
  color?: string | null;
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

export interface PoseDef {
  readonly label: string;
  readonly upperarm?: Vec3;
  readonly lowerarm?: Vec3;
  readonly thigh?: Vec3;
  readonly calf?: Vec3;
}

export const POSES: Readonly<Record<Creator2PoseId, PoseDef>> = {
  stand: { label: "Stand", upperarm: [0, 0, -66], lowerarm: [0, -22, 0], thigh: [0, 0, 5] },
  guard: { label: "Guard", upperarm: [0, -55, -38], lowerarm: [0, -88, 18], thigh: [-14, 0, 9], calf: [20, 0, 0] },
  victory: { label: "Victory", upperarm: [0, 0, 48], lowerarm: [0, 0, 22], thigh: [0, 0, 8] },
  tpose: { label: "T-Pose" },
};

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
    hair: kit === "10" ? "a01" : "h001",
    special: "",
    layers: {},
  };
}

export function newState(): Creator2State {
  return {
    name: "New challenger",
    body: customBody(),
    head: customHead(),
    skin: null,
    hairColor: "#4a2f1d",
    inkOver: false,
    acc: [],
    height: 1,
    bulk: 1,
  };
}

export function layerMapOf(state: Creator2State, catKey: string): Record<string, Creator2LayerPick> {
  return HEAD_CATS.includes(catKey) ? state.head.layers : state.body.layers;
}

export function slugifyName(name: string): string {
  return name.trim().replace(/[^\w-]+/g, "_") || "wrestler";
}

export function validateState(raw: unknown, catalog: Creator2Catalog): Creator2State | null {
  try {
    if (!raw || typeof raw !== "object") return null;
    const s = raw as Partial<Creator2State>;
    const ok = (x: unknown): x is string =>
      typeof x === "string" && (isKit(x) || isMascot(x) || Boolean(rosterById(catalog, x)));
    if (!s.body || !s.head || !ok(s.body.src) || !ok(s.head.src) || isMascot(s.head.src)) return null;
    const n = newState();
    const r: Creator2State = {
      ...n,
      ...s,
      name: String(s.name ?? n.name).slice(0, 28),
      body: { ...s.body, layers: { ...(s.body.layers ?? {}) } },
      head: { ...s.head, layers: { ...(s.head.layers ?? {}) } },
      acc: (Array.isArray(s.acc) ? s.acc : []).filter(
        (a): a is Creator2Accessory => Boolean(a && isKit(a.kit) && catalog.kits[a.kit]?.acc.includes(a.id)),
      ),
      height: Math.min(1.2, Math.max(0.8, Number(s.height) || 1)),
      bulk: Math.min(1.2, Math.max(0.8, Number(s.bulk) || 1)),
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

export function planPieces(state: Creator2State, catalog: Creator2Catalog): PlannedPiece[] {
  const B = state.body;
  const H = state.head;
  const list: PlannedPiece[] = [];
  const size = B.size ?? "mm";
  const big = isKit(B.src) && /m[lx]/.test(size) ? "ml" : "mm";

  if (isMascot(B.src)) {
    list.push({ role: "body", id: `10_${B.src}_B`, kit: "10", neck: NECK_DEFAULT });
  } else if (isKit(B.src)) {
    const j = B.jacket ? `j${B.jacket}` : "";
    const p = B.pants ? `p${B.pants}` : "";
    const suffix = j || p ? `_${j}${p}` : "";
    list.push({ role: "body", id: `${B.src}_${size}${suffix}_B`, kit: B.src, neck: NECK_DEFAULT });
  } else {
    const entry = rosterById(catalog, B.src);
    list.push({ role: "body", id: `${B.src}_B`, neck: entry?.neck ?? NECK_DEFAULT });
  }

  if (H.src === "10") {
    list.push({
      role: "head",
      kit: "10",
      neck: NECK_DEFAULT,
      special: Boolean(H.special),
      id: H.special
        ? `10_${H.special}`
        : H.hair === "e19"
          ? "10_e19"
          : H.hair
            ? `10_${H.hair}_${big}_H`
            : `10_${big}_H`,
    });
  } else if (H.src === "09") {
    list.push({ role: "head", kit: "09", neck: NECK_DEFAULT, id: `09_${big}_H` });
    if (H.hair && catalog.kits["09"].hairMesh.includes(H.hair)) {
      list.push({ role: "hair", attach: true, kit: "09", id: `09_${H.hair}` });
    }
  } else {
    const entry = rosterById(catalog, H.src);
    list.push({ role: "head", id: `${H.src}_H`, neck: entry?.neck ?? NECK_DEFAULT });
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
  piece: Pick<PlannedPiece, "role" | "color" | "special">,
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
        kind === "hair" ? state.hairColor : kind === "skin" ? state.skin : pick?.color ?? null,
        kind,
      ]);
    }
  };

  if (cls === "h") {
    if (part.startsWith("eye")) {
      add("eye");
      add("paint");
      add("mask");
      return out.slice(-1);
    }
    if (!part.startsWith("face")) return [[def]];
    add("face", "skin");
    add("lip", "skin");
    add("paint");
    {
      const c = cat.cats.find((entry) => entry.key === "brow");
      const o = c?.options.find((opt) => opt.id === H.layers.brow?.id);
      if (o) out.push([Object.values(o.tex)[0], state.hairColor, "hair"]);
    }
    {
      const c = cat.cats.find((entry) => entry.key === "beard");
      const o = c?.options.find((opt) => opt.id === H.layers.beard?.id);
      if (o) out.push([Object.values(o.tex)[0], state.hairColor, "hair"]);
    }
    if (part.startsWith("face")) {
      const c = cat.cats.find((entry) => entry.key === "lip");
      const o = c?.options.find((opt) => opt.id === H.layers.lip?.id);
      if (o) out.splice(1, 0, [Object.values(o.tex)[0], state.skin, "skin"]);
    }
    const line = cat.hair.find((h) => h.id === H.hair)?.face;
    if (line && !H.special) out.push([line, state.hairColor, "hair"]);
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
  s.head.hair = any(K.hair).id;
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
