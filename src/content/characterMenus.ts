import menusFile from "#data/creator/menus.json";
import type { StageViewPreset } from "@/render/character/CharacterStage";

/**
 * Pure menu hierarchy and D-Pad navigation layout for VPG's game-style
 * Character Creator (matching the console mockups).
 *
 * Kept free of Vue and Babylon so every menu path, category mapping, and
 * 2D D-Pad transition can be unit-tested deterministically.
 */

export type CharacterOptionId =
  | "profile"
  | "appearance"
  | "moves"
  | "fightingStyle"
  | "parameter"
  | "allyEnemy";

export interface CharacterOptionEntry {
  readonly id: CharacterOptionId;
  readonly label: string;
}

export const CHARACTER_OPTIONS_ITEMS: readonly CharacterOptionEntry[] = [
  { id: "profile", label: "PROFILE" },
  { id: "appearance", label: "APPEARANCE" },
  { id: "moves", label: "MOVES" },
  { id: "fightingStyle", label: "FIGHTING STYLE" },
  { id: "parameter", label: "PARAMETER" },
  { id: "allyEnemy", label: "ALLY / ENEMY" },
] as const;

/** A category id from `data/creator/menus.json`. */
export type AppearanceCategoryId = string;

export interface AppearanceCategorySpec {
  readonly id: AppearanceCategoryId;
  readonly label: string;
  readonly column: "left" | "right";
  /** Row index inside its column. */
  readonly row: number;
  /** Visual spacing break above this item (right column: Entrance Attire sits below a gap). */
  readonly gapBefore?: boolean;
  /** Look field names from manifest.json edited in this category. */
  readonly fields: readonly string[];
  /** Where the Creator Parts preview looks for this category. The editors keep their camera still. */
  readonly camera: StageViewPreset;
  /** Switches preview into Entrance attire while editing. */
  readonly entrance?: boolean;
}

interface MenuCategoryFile {
  readonly id: string;
  readonly label: string;
  readonly gapBefore?: boolean;
  readonly camera: StageViewPreset;
  readonly entrance?: boolean;
  readonly fields: readonly { readonly field: string; readonly label: string }[];
}

interface MenusFile {
  readonly appearance: { readonly left: readonly MenuCategoryFile[]; readonly right: readonly MenuCategoryFile[] };
}

const menus = menusFile as unknown as MenusFile;

const appearanceColumn = (column: "left" | "right", list: readonly MenuCategoryFile[]): AppearanceCategorySpec[] =>
  list.map((category, row) => ({
    id: category.id,
    label: category.label,
    column,
    row,
    ...(category.gapBefore ? { gapBefore: true } : {}),
    fields: category.fields.map((entry) => entry.field),
    camera: category.camera,
    ...(category.entrance ? { entrance: true } : {}),
  }));

/** The APPEARANCE hub's columns, top to bottom, from `data/creator/menus.json`. */
export const APPEARANCE_LEFT_CATEGORIES: readonly AppearanceCategorySpec[] = appearanceColumn("left", menus.appearance.left);
export const APPEARANCE_RIGHT_CATEGORIES: readonly AppearanceCategorySpec[] = appearanceColumn("right", menus.appearance.right);

export const ALL_APPEARANCE_CATEGORIES: readonly AppearanceCategorySpec[] = [
  ...APPEARANCE_LEFT_CATEGORIES,
  ...APPEARANCE_RIGHT_CATEGORIES,
];

const FIELD_LABELS = new Map(
  [...menus.appearance.left, ...menus.appearance.right].flatMap((category) =>
    category.fields.map((entry) => [entry.field, entry.label] as const),
  ),
);

/** The on-screen name of a look field's row, from `data/creator/menus.json`. */
export function appearanceFieldLabel(field: string): string | undefined {
  return FIELD_LABELS.get(field);
}

export type AppearanceFocus =
  | { zone: "left"; index: number }
  | { zone: "right"; index: number }
  | { zone: "back" };

/** Each category's on-screen row: its index plus the gaps drawn above it. */
function visualRows(list: readonly AppearanceCategorySpec[]): number[] {
  let gaps = 0;
  return list.map((category, index) => {
    if (category.gapBefore) gaps += 1;
    return index + gaps;
  });
}

/** The index in `rows` nearest to `row`; a tie goes to the upper one. */
function nearestRow(row: number, rows: readonly number[]): number {
  let best = 0;
  rows.forEach((candidate, index) => {
    if (Math.abs(candidate - row) < Math.abs(rows[best] - row)) best = index;
  });
  return best;
}

/**
 * Deterministic 2D D-Pad transitions across the two-column Appearance hub and
 * its top-right BACK (matching Mockups 4, 5, 6). Crossing columns keeps the
 * on-screen row, so gaps (above Entrance Attire) line up.
 */
export function moveAppearanceFocus(
  current: AppearanceFocus,
  dir: "up" | "down" | "left" | "right",
): AppearanceFocus {
  const leftCount = APPEARANCE_LEFT_CATEGORIES.length;
  const rightCount = APPEARANCE_RIGHT_CATEGORIES.length;

  if (current.zone === "back") {
    if (dir === "down") return { zone: "right", index: 0 };
    if (dir === "left") return { zone: "left", index: 0 };
    if (dir === "up") return { zone: "right", index: rightCount - 1 };
    return current;
  }

  const leftRows = visualRows(APPEARANCE_LEFT_CATEGORIES);
  const rightRows = visualRows(APPEARANCE_RIGHT_CATEGORIES);

  if (current.zone === "left") {
    if (dir === "up") {
      return current.index === 0 ? { zone: "back" } : { zone: "left", index: current.index - 1 };
    }
    if (dir === "down") {
      return { zone: "left", index: (current.index + 1) % leftCount };
    }
    if (dir === "right") {
      return { zone: "right", index: nearestRow(leftRows[current.index] ?? 0, rightRows) };
    }
    return current;
  }

  // current.zone === "right"
  if (dir === "up") {
    return current.index === 0 ? { zone: "back" } : { zone: "right", index: current.index - 1 };
  }
  if (dir === "down") {
    return { zone: "right", index: (current.index + 1) % rightCount };
  }
  if (dir === "left") {
    return { zone: "left", index: nearestRow(rightRows[current.index] ?? 0, leftRows) };
  }
  if (dir === "right") {
    return { zone: "back" };
  }
  return current;
}

export const PARAMETER_PARTS = ["head", "body", "arms", "legs", "flying"] as const;
export type ParameterPart = (typeof PARAMETER_PARTS)[number];

export type ParameterFocus =
  | { zone: "offense"; index: number }
  | { zone: "defense"; index: number }
  | { zone: "back" };

/**
 * Deterministic D-Pad vertical & L/R column transitions for the 2-column
 * OFFENSE (5) / DEFENSE (5) / top-right BACK Parameters screen.
 */
export function moveParameterFocus(
  current: ParameterFocus,
  dir: "up" | "down" | "column" | "leftFromBack",
): ParameterFocus {
  const count = PARAMETER_PARTS.length; // 5

  if (dir === "leftFromBack") {
    return current.zone === "back" ? { zone: "offense", index: 0 } : current;
  }

  if (dir === "column") {
    if (current.zone === "offense") return { zone: "defense", index: current.index };
    if (current.zone === "defense") return { zone: "offense", index: current.index };
    return { zone: "offense", index: 0 };
  }

  if (current.zone === "back") {
    if (dir === "down") return { zone: "defense", index: 0 };
    return { zone: "defense", index: count - 1 };
  }

  if (dir === "up") {
    return current.index === 0 ? { zone: "back" } : { zone: current.zone, index: current.index - 1 };
  }

  // dir === "down": walk down current column, then smoothly cross into the opposite column.
  if (current.index < count - 1) {
    return { zone: current.zone, index: current.index + 1 };
  }
  return { zone: current.zone === "offense" ? "defense" : "offense", index: 0 };
}

export interface MoveCategorySpec {
  readonly id: string;
  readonly label: string;
  /** Prefix inside public/assets/animations/ */
  readonly prefix: string;
}

/** Exact 10 move categories shown in Mockups 2, 3, 11, 12 mapped 1:1 to VPG's animation folders. */
export const MOVES_CATEGORIES: readonly MoveCategorySpec[] = [
  { id: "grappling", label: "GRAPPLING", prefix: "moves/grappling/" },
  { id: "standing", label: "STANDING", prefix: "moves/standing/" },
  { id: "running", label: "RUNNING", prefix: "moves/running/" },
  { id: "ground", label: "GROUND", prefix: "moves/ground/" },
  { id: "turnbuckle", label: "TURNBUCKLE", prefix: "moves/turnbuckle/" },
  { id: "ringside", label: "RINGSIDE", prefix: "moves/ringside/" },
  { id: "apron", label: "APRON", prefix: "moves/apron/" },
  { id: "irish_whip", label: "IRISH WHIP", prefix: "moves/irish-whip/" },
  { id: "taunt", label: "TAUNT", prefix: "moves/taunts/" },
  { id: "double_team", label: "DOUBLE TEAM", prefix: "moves/double-team/" },
] as const;

export const FIGHTING_STYLE_NAMES: readonly string[] = [
  "Wrestling",
  "Brawler",
  "High Flyer",
  "Technician",
  "Powerhouse",
  "Martial Arts",
  "Hardcore",
  "Showman",
] as const;

/** Formats an animation clip filename into a crisp retro move label. */
export function formatMoveClipName(path: string, categoryPrefix: string): string {
  const rel = path.startsWith(categoryPrefix) ? path.slice(categoryPrefix.length) : path;
  const noExt = rel.replace(/\.glb$/i, "");
  const parts = noExt.split("/");
  const leaf = parts[parts.length - 1] ?? noExt;
  return leaf.replace(/[-_]+/g, " ").toUpperCase();
}

/** Filters VPG's animation list to actor clips belonging to a Moves category. */
export function clipsForMoveCategory(allClips: readonly string[], prefix: string): string[] {
  return allClips.filter((clip) => clip.startsWith(prefix) && !/-target\.glb$/i.test(clip));
}
