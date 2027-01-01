import type { Creator2State } from "@/content/creator2Types";
import { isRecord } from "./legacySaves";
import { commit, newId, recordsOf } from "./playerData";

/** Saved HD Character Creator 2 wrestlers, one database record each. */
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

/** Every saved wrestler in list order. `open` returns null for one this version cannot show. */
export function readSavedCreator2(open: (raw: unknown) => Creator2State | null): SavedCreator2[] {
  return recordsOf("creator2").map(({ id, value: raw }) => {
    const state = open(raw);
    const name = isRecord(raw) && typeof raw.name === "string" && raw.name.trim() ? raw.name : "Unnamed wrestler";
    return { id, name: state?.name ?? name.slice(0, NAME_LENGTH), state, raw };
  });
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
