import { shallowRef } from "vue";
import type { WrestlerCostume, WrestlerDocument, WrestlerProfile, WrestlerSummary } from "@/content/characterLook";
import { commit, onPlayerData, recordsOf, type Change } from "./playerData";

/**
 * Browser persistence for created and edited wrestlers, one record each in the
 * save database (playerData.ts). Records that are not valid are skipped and
 * stay stored as they are.
 *
 * Bundled roster wrestlers keep only their edited `profile` and `look` deltas
 * so storage stays compact; newly created wrestlers are stored in full.
 */

export const MAX_CREATED_CHARACTERS = 100;
const MAX_CHANGES = 300;

export interface CharacterChange {
  at: number;
  id: string;
  note: string;
}

export interface BundledWrestlerEdit {
  profile: WrestlerProfile;
  look: { costumes: WrestlerCostume[] };
}

interface StoredCharacters {
  edited: Record<string, BundledWrestlerEdit>;
  created: WrestlerDocument[];
  changes: CharacterChange[];
}

const emptyStore = (): StoredCharacters => ({
  edited: {},
  created: [],
  changes: [],
});

let state: StoredCharacters = emptyStore();

/** Reactive snapshot of saved custom/edited entries so editors and viewers stay in sync. */
export const savedCharactersRevision = shallowRef(0);

/** Deep-clones plain JSON structures safely even when passed a Vue reactive Proxy. */
function plainClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates the minimal structural contract of a wrestler document (for storage and JSON paste/import). */
export function isValidWrestlerDocument(value: unknown): value is WrestlerDocument {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || !value.id.trim()) return false;
  if (!isRecord(value.profile) || typeof value.profile.fullName !== "string") return false;
  if (!isRecord(value.look) || !Array.isArray(value.look.costumes) || value.look.costumes.length === 0) return false;
  return value.look.costumes.every((c) => isRecord(c) && isRecord(c.fields));
}

function isValidEdit(value: unknown): value is BundledWrestlerEdit {
  if (!isRecord(value)) return false;
  if (!isRecord(value.profile) || typeof value.profile.fullName !== "string") return false;
  if (!isRecord(value.look) || !Array.isArray(value.look.costumes) || value.look.costumes.length === 0) return false;
  return value.look.costumes.every((c) => isRecord(c) && isRecord(c.fields));
}

function readStored(): StoredCharacters {
  const edited: Record<string, BundledWrestlerEdit> = {};
  for (const { id, value } of recordsOf("characterEdits")) if (isValidEdit(value)) edited[id] = value;
  const created = recordsOf("characters").flatMap(({ id, value }) =>
    isValidWrestlerDocument(value) && value.id === id ? [value] : []);
  const log = recordsOf("characterLog")[0]?.value;
  const changes = (Array.isArray(log) ? log : []).filter(
    (item): item is CharacterChange =>
      isRecord(item) && typeof item.at === "number" && typeof item.id === "string" && typeof item.note === "string",
  );
  return { edited, created, changes: changes.slice(-MAX_CHANGES) };
}

function refresh(): void {
  state = readStored();
  savedCharactersRevision.value += 1;
}

/** Shown at once and kept for this visit; resolves to false if the browser did not store it. */
function persist(changes: Change[], entry: CharacterChange): Promise<boolean> {
  const log = [...state.changes, entry].slice(-MAX_CHANGES);
  return commit([...changes, { collection: "characterLog", id: "log", value: log }], { optimistic: true }).then(
    () => true,
    (error: Error) => {
      console.warn(`[vpg] Could not save characters: ${error.message}`);
      return false;
    },
  );
}

/** Puts saved created/edited characters in place at startup and keeps them current. */
export function loadSavedCharacters(): void {
  // Every change to a character also writes the log
  onPlayerData(refresh, "characterLog");
  refresh();
}

/** Ids no new wrestler may take, including those of saves that cannot be opened. */
export function takenCharacterIds(): string[] {
  return recordsOf("characters").map((r) => r.id);
}

export function savedBundledEdit(id: string): BundledWrestlerEdit | null {
  const edit = state.edited[id];
  return edit ? plainClone(edit) : null;
}

export function hasBundledEdit(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(state.edited, id);
}

export function savedCreatedWrestlers(): readonly WrestlerDocument[] {
  return state.created;
}

export function savedCreatedById(id: string): WrestlerDocument | null {
  const doc = state.created.find((entry) => entry.id === id);
  return doc ? plainClone(doc) : null;
}

export function characterChanges(): readonly CharacterChange[] {
  return state.changes;
}

export function summaryFromDocument(
  doc: WrestlerDocument,
  flags: { custom?: boolean; edited?: boolean } = {},
): WrestlerSummary {
  const bodyTypes = [...new Set(doc.look.costumes.map((c) => Number(c.fields?.body_type?.value ?? 0)))];
  return {
    id: doc.id,
    rosterIndex: doc.rosterIndex ?? null,
    fullName: doc.profile.fullName || doc.id,
    shortName: doc.profile.shortName ?? "",
    ringName: doc.profile.ringName ?? null,
    heightRaw: Number(doc.profile.heightRaw ?? 13),
    weightRaw: Number(doc.profile.weightRaw ?? 140),
    costumeCount: doc.look.costumes.length,
    bodyTypes,
    custom: flags.custom,
    edited: flags.edited,
  };
}

/** Saves an edit to a bundled roster wrestler or updates an existing created wrestler. */
export function saveWrestler(doc: WrestlerDocument, isCreated: boolean, note: string): Promise<boolean> {
  if (isCreated && !state.created.some((entry) => entry.id === doc.id) && state.created.length >= MAX_CREATED_CHARACTERS) {
    throw new Error(`At most ${MAX_CREATED_CHARACTERS} custom wrestlers can be saved.`);
  }
  const change: Change = isCreated
    ? { collection: "characters", id: doc.id, value: doc }
    : { collection: "characterEdits", id: doc.id, value: { profile: doc.profile, look: doc.look } };
  return persist([change], { at: Date.now(), id: doc.id, note });
}

/** Deletes a user-created wrestler. Bundled wrestlers cannot be deleted (use revertBundledWrestler). */
export async function deleteCreatedWrestler(id: string, note?: string): Promise<boolean> {
  const existing = state.created.find((entry) => entry.id === id);
  if (!existing) return false;
  return persist([{ collection: "characters", id }], { at: Date.now(), id, note: note ?? `${existing.profile.fullName} deleted` });
}

/** Reverts browser edits to a bundled roster wrestler back to its shipped JSON. */
export async function revertBundledWrestler(id: string, note?: string): Promise<boolean> {
  if (!hasBundledEdit(id)) return false;
  return persist([{ collection: "characterEdits", id }], { at: Date.now(), id, note: note ?? `${id} reverted to bundled version` });
}

/** Returns all custom and edited wrestler ids currently stored (for Animation Viewer integration). */
export function savedCustomCharactersForViewer(): { id: string; name: string; custom: boolean }[] {
  const out: { id: string; name: string; custom: boolean }[] = [];
  for (const doc of state.created) {
    out.push({ id: doc.id, name: doc.profile.fullName || doc.id, custom: true });
  }
  for (const [id, edit] of Object.entries(state.edited)) {
    out.push({ id, name: edit.profile.fullName || id, custom: false });
  }
  return out;
}
