import type { Creator2State } from "@/content/creator2Types";
import { isRecord } from "./legacySaves";
import { commit, newId, recordsOf } from "./playerData";

/** Saved HD Character Creator 2 wrestlers, from browser storage or project game files. */
const NAME_LENGTH = 28;

export type Creator2SaveSource = "game" | "browser";

export interface SavedCreator2Ref {
  id: string;
  source: Creator2SaveSource;
}

export interface SavedCreator2 {
  /** Permanent: renaming or editing the wrestler keeps it. */
  id: string;
  name: string;
  /** Whether this wrestler lives in `data/creator2/characters/` or in this browser's saves. */
  source: Creator2SaveSource;
  /** Null when this version cannot open the entry. */
  state: Creator2State | null;
  /** The entry as stored, for downloading one that cannot be opened. */
  raw: unknown;
}

function toSavedEntry(
  id: string,
  raw: unknown,
  source: Creator2SaveSource,
  open: (raw: unknown) => Creator2State | null,
): SavedCreator2 {
  const state = open(raw);
  const name = isRecord(raw) && typeof raw.name === "string" && raw.name.trim() ? raw.name : "Unnamed wrestler";
  return { id, name: state?.name ?? name.slice(0, NAME_LENGTH), source, state, raw };
}

/** Every browser-saved wrestler in list order. `open` returns null for one this version cannot show. */
export function readSavedCreator2(open: (raw: unknown) => Creator2State | null): SavedCreator2[] {
  return recordsOf("creator2").map(({ id, value: raw }) => toSavedEntry(id, raw, "browser", open));
}

/** Every game-saved wrestler from `data/creator2/characters/*.json`, ordered by name. */
export function readGameCreator2(
  records: Readonly<Record<string, unknown>>,
  open: (raw: unknown) => Creator2State | null,
): SavedCreator2[] {
  return Object.entries(records)
    .map(([id, raw]) => toSavedEntry(id, raw, "game", open))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Store a wrestler under `id`, or as a new one at the top, and return its id. Rejects if the browser refuses. */
export async function writeSavedCreator2(id: string | null, state: Creator2State): Promise<string> {
  const own = id ?? newId();
  await commit([{ collection: "creator2", id: own, value: { ...state, id: own }, first: true }]);
  return own;
}

export function removeSavedCreator2(id: string): Promise<void> {
  return commit([{ collection: "creator2", id }]);
}

const key = (name: string) => name.trim().toLowerCase();

export type SavePlan =
  | { kind: "new" }
  | { kind: "update"; id: string; source: Creator2SaveSource }
  /** The open wrestler has another name than its save in the same store. */
  | { kind: "renamed"; id: string; source: Creator2SaveSource; from: string }
  /** Another saved wrestler (in the target store or the other store) has this name. */
  | { kind: "clash"; id: string; source: Creator2SaveSource; name: string; replaceable: boolean };

/**
 * What saving `name` to `destination` would do.
 *
 * Covers both game and browser saves:
 * - Only entries in `destination` can be updated, renamed or replaced.
 * - Editing a game wrestler and saving to the browser gives the player their own copy.
 * - Only `new` and `update` may go ahead without asking.
 */
export function planCreator2Save(
  saved: readonly SavedCreator2[],
  open: string | SavedCreator2Ref | null,
  name: string,
  destination: Creator2SaveSource = "browser",
): SavePlan {
  const openRef: SavedCreator2Ref | null =
    typeof open === "string" ? { id: open, source: destination } : open;
  const targetStore = saved.filter((e) => e.source === destination);
  const openInTarget =
    openRef && openRef.source === destination
      ? targetStore.find((e) => e.id === openRef.id)
      : undefined;

  if (openInTarget && key(openInTarget.name) === key(name)) {
    return { kind: "update", id: openInTarget.id, source: destination };
  }

  const targetClash = targetStore.find((e) => e.state && e.id !== openInTarget?.id && key(e.name) === key(name));
  if (targetClash) {
    return { kind: "clash", id: targetClash.id, source: destination, name: targetClash.name, replaceable: true };
  }

  const otherClash = saved.find((e) => e.source !== destination && e.state && key(e.name) === key(name));
  if (otherClash) {
    // Editing a wrestler from the other store (e.g. an online player editing a game wrestler)
    // without clashing in the target store creates their own copy cleanly.
    if (openRef && openRef.source === otherClash.source && openRef.id === otherClash.id) {
      return { kind: "new" };
    }
    return { kind: "clash", id: otherClash.id, source: otherClash.source, name: otherClash.name, replaceable: false };
  }

  return openInTarget
    ? { kind: "renamed", id: openInTarget.id, source: destination, from: openInTarget.name }
    : { kind: "new" };
}

/** `name`, numbered if any saved wrestler (game or browser) already has it. */
export function freeCreator2Name(saved: readonly SavedCreator2[], name: string): string {
  const taken = new Set(saved.map((e) => key(e.name)));
  if (!taken.has(key(name))) return name;
  for (let n = 2; ; n += 1) {
    const end = ` ${n}`;
    const next = name.trim().slice(0, NAME_LENGTH - end.length).trimEnd() + end;
    if (!taken.has(key(next))) return next;
  }
}
