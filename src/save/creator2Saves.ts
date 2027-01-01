import type { Creator2State } from "@/content/creator2Types";

/**
 * Saved HD Character Creator 2 wrestlers, kept in localStorage as one list.
 *
 * Every change reads the stored list, touches one entry and writes the rest
 * back exactly as it was. Entries this version cannot open (a removed part, a
 * newer file) therefore survive, and so does what another tab has saved.
 */
export const CREATOR2_SAVES_KEY = "vpg.creator2.mine";
const NAME_LENGTH = 28;

export interface SavedCreator2 {
  /** Permanent: renaming or editing the wrestler keeps it. */
  id: string;
  name: string;
  /** Null when this version cannot open the entry. */
  state: Creator2State | null;
  /** The entry as stored, for downloading one that cannot be opened. */
  raw: unknown;
}

type StoredEntry = Record<string, unknown> & { id: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The stored list, each entry with an id. Saves from before ids existed take one
 * from their place in the list, which stays the same until a write stores it.
 */
function readEntries(): StoredEntry[] {
  const text = localStorage.getItem(CREATOR2_SAVES_KEY);
  if (text === null) return [];
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    list = null;
  }
  // Keep damaged text as an entry of its own, or the next save would replace it
  if (!Array.isArray(list)) list = [{ name: "Damaged saves", damaged: text }];
  const entries = (list as unknown[]).map((raw) => (isRecord(raw) ? raw : { name: "Damaged save", damaged: raw }));
  const taken = new Set(entries.map((e) => e.id));
  const used = new Set<string>();
  return entries.map((entry, index) => {
    let id = typeof entry.id === "string" ? entry.id : "";
    if (!id || used.has(id)) {
      let n = index;
      do id = `saved-${n++}`;
      while (taken.has(id) || used.has(id));
    }
    used.add(id);
    return { ...entry, id };
  });
}

function write(entries: readonly StoredEntry[]): void {
  localStorage.setItem(CREATOR2_SAVES_KEY, JSON.stringify(entries));
}

function newId(): string {
  // `randomUUID` is missing on plain http addresses other than localhost
  return globalThis.crypto?.randomUUID?.() ?? `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Every saved wrestler in list order. `open` returns null for one this version cannot show. */
export function readSavedCreator2(open: (raw: unknown) => Creator2State | null): SavedCreator2[] {
  let entries: StoredEntry[];
  try {
    entries = readEntries();
  } catch {
    return [];
  }
  return entries.map((raw) => {
    const state = open(raw);
    const name = typeof raw.name === "string" && raw.name.trim() ? raw.name : "Unnamed wrestler";
    return { id: raw.id, name: state?.name ?? name.slice(0, NAME_LENGTH), state, raw };
  });
}

/** Store a wrestler under `id`, or as a new one at the top. Null if the browser refused; nothing has changed then. */
export function writeSavedCreator2(id: string | null, state: Creator2State): string | null {
  try {
    const entries = readEntries();
    const entry = { ...state, id: id ?? newId() };
    const at = entries.findIndex((e) => e.id === entry.id);
    if (at < 0) entries.unshift(entry);
    else entries[at] = entry;
    write(entries);
    return entry.id;
  } catch {
    return null;
  }
}

/** False if the browser refused; the wrestler is still saved then. */
export function removeSavedCreator2(id: string): boolean {
  try {
    write(readEntries().filter((e) => e.id !== id));
    return true;
  } catch {
    return false;
  }
}

const key = (name: string) => name.trim().toLowerCase();

export type SavePlan =
  | { kind: "new" }
  | { kind: "update"; id: string }
  /** The open wrestler has another name than its save. */
  | { kind: "renamed"; id: string; from: string }
  /** Another saved wrestler has this name. */
  | { kind: "clash"; id: string; name: string };

/** What saving `name` would do. Only `new` and `update` may go ahead without asking. */
export function planCreator2Save(saved: readonly SavedCreator2[], openId: string | null, name: string): SavePlan {
  const open = openId ? saved.find((e) => e.id === openId) : undefined;
  if (open && key(open.name) === key(name)) return { kind: "update", id: open.id };
  const clash = saved.find((e) => e.state && key(e.name) === key(name));
  if (clash) return { kind: "clash", id: clash.id, name: clash.name };
  return open ? { kind: "renamed", id: open.id, from: open.name } : { kind: "new" };
}

/** `name`, numbered if a saved wrestler already has it. */
export function freeCreator2Name(saved: readonly SavedCreator2[], name: string): string {
  const taken = new Set(saved.map((e) => key(e.name)));
  if (!taken.has(key(name))) return name;
  for (let n = 2; ; n += 1) {
    const end = ` ${n}`;
    const next = name.trim().slice(0, NAME_LENGTH - end.length).trimEnd() + end;
    if (!taken.has(key(next))) return next;
  }
}
