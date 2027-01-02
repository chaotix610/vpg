import { type ArenaData, arenaById, isBundledArena, publishUserArenas } from "@/content/arenas";
import { type ArenaDraft, parseDraft } from "@/content/arenaDraft";
import { type ImageScope, validateArena } from "@/content/arenaValidation";
import { resolveArenaPiece } from "@/content/arenaPieces";
import { currentAssetPath } from "@/content/assetPaths";
import { commit, onPlayerData, recordsOf, type Change } from "./playerData";

/**
 * Player arenas and the editor's unfinished draft, kept as records in the
 * save database (playerData.ts). Everything read back is validated, and an
 * arena that no longer validates (a bundled texture was renamed, say) is
 * skipped with a console warning and stays stored as it is.
 */

/** Keeps the store from growing without bound in one origin's storage quota. */
export const MAX_USER_ARENAS = 100;

/** An editor draft parked for recovery after a reload. */
export interface ArenaRecovery {
  /** The saved arena being edited, or null while creating a new one. */
  editingId: string | null;
  /** Whether the arena being edited came from the game or this browser. */
  editingSource?: "game" | "browser" | null;
  draft: ArenaDraft;
}

const DRAFT = "arena";

let arenas: ArenaData[] = [];

/** Replaces only model references, preserving the rest of a validated save. */
function withPieceIds(arena: ArenaData): ArenaData {
  const normalized = { ...arena };
  for (const kind of ["floor", "barricade", "outer"] as const) {
    const reference = arena[kind];
    if (reference !== undefined) normalized[kind] = resolveArenaPiece(kind, reference)?.id ?? reference;
  }
  return normalized;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Points textures saved under a since-moved asset folder at where they live
 * now, before validation would reject them. Returns the same object when
 * nothing moved, so callers can tell whether the save needs rewriting.
 */
function withCurrentTextures(value: unknown): unknown {
  if (!isRecord(value)) return value;
  let out = value;
  for (const map of ["arenaTextures", "ringTextures"]) {
    const textures = value[map];
    if (!isRecord(textures)) continue;
    const current = Object.fromEntries(
      Object.entries(textures).map(([key, path]) => [key, typeof path === "string" ? currentAssetPath(path) : path])
    );
    if (Object.keys(current).some((key) => current[key] !== textures[key])) out = { ...out, [map]: current };
  }
  return out;
}

/** Arenas with something wrong are reported once, not on every change to the saves. */
const reported = new Set<string>();

function readStored(): { arenas: ArenaData[]; moved: Change[] } {
  const out: ArenaData[] = [];
  const moved: Change[] = [];
  for (const { id, value: stored } of recordsOf("arenas")) {
    try {
      const candidate = withCurrentTextures(stored);
      validateArena(candidate, "any");
      if (isBundledArena(candidate.id) || candidate.id !== id) throw new Error(`id ${candidate.id} is already taken`);
      const normalized = withPieceIds(candidate);
      out.push(normalized);
      const piecesChanged =
        normalized.floor !== candidate.floor || normalized.barricade !== candidate.barricade || normalized.outer !== candidate.outer;
      if (candidate !== stored || piecesChanged) moved.push({ collection: "arenas", id, value: normalized });
    } catch (error) {
      if (reported.has(id)) continue;
      reported.add(id);
      console.warn(`[vpg] Skipping a saved arena: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { arenas: out, moved };
}

function refresh(): Change[] {
  const stored = readStored();
  arenas = stored.arenas;
  publishUserArenas(arenas);
  return stored.moved;
}

/**
 * Puts saved arenas in the menus and keeps them current. Old piece paths are
 * stored as ids and moved textures under their new path; if that cannot be
 * written, the arenas still work and the next start tries again.
 */
export async function loadSavedArenas(): Promise<void> {
  reported.clear();
  onPlayerData(refresh, "arenas");
  const moved = refresh();
  if (!moved.length) return;
  await commit(moved).catch((error: Error) => {
    console.warn(`[vpg] Could not store migrated arena references: ${error.message}`);
  });
}

export function savedArenas(): readonly ArenaData[] {
  return arenas;
}

/**
 * Validates and stores an arena, replacing one with the same id.
 *
 * Bundled ids are refused: the editor clones a bundled arena under a new id
 * rather than shadowing the original.
 */
export async function saveArena(arena: ArenaData, images: ImageScope): Promise<{ created: boolean }> {
  validateArena(arena, images);
  if (isBundledArena(arena.id)) throw new Error(`"${arena.id}" is a bundled arena. Clone it under a new id.`);
  const index = arenas.findIndex((candidate) => candidate.id === arena.id);
  if (index < 0 && arenas.length >= MAX_USER_ARENAS) throw new Error(`At most ${MAX_USER_ARENAS} arenas can be saved.`);
  if (index < 0 && recordsOf("arenas").some((r) => r.id === arena.id)) {
    throw new Error(`"${arena.id}" belongs to a saved arena this version cannot open. Use another id.`);
  }
  await commit([{ collection: "arenas", id: arena.id, value: withPieceIds(arena) }]);
  return { created: index < 0 };
}

export async function deleteArena(id: string): Promise<void> {
  if (!arenas.some((arena) => arena.id === id)) throw new Error(`No saved arena "${id}".`);
  await commit([{ collection: "arenas", id }]);
}

export function readDraft(): ArenaRecovery | null {
  const raw = recordsOf("drafts").find((r) => r.id === DRAFT)?.value as {
    editingId?: unknown;
    editingSource?: unknown;
    draft?: unknown;
  } | null;
  const draft = parseDraft(structuredClone(raw?.draft));
  if (!draft) return null;
  const editingId = typeof raw?.editingId === "string" ? raw.editingId : null;
  const editingSource = raw?.editingSource === "game" || raw?.editingSource === "browser" ? raw.editingSource : null;
  if (editingSource === "game") {
    const stillGame = editingId !== null && isBundledArena(editingId);
    if (stillGame) draft.id = editingId;
    return { editingId: stillGame ? editingId : null, ...(stillGame ? { editingSource: "game" as const } : {}), draft };
  }
  // A draft for an arena that has since been deleted resumes as a new arena.
  const stillSaved = editingId !== null && !isBundledArena(editingId) && arenaById(editingId) !== null;
  if (stillSaved) draft.id = editingId;
  return { editingId: stillSaved ? editingId : null, ...(stillSaved && editingSource ? { editingSource } : {}), draft };
}

/** Best effort: a lost recovery copy must not interrupt editing. False when it was not stored. */
export function writeDraft(recovery: ArenaRecovery): Promise<boolean> {
  return commit([{ collection: "drafts", id: DRAFT, value: recovery }], { optimistic: true }).then(() => true, () => false);
}

export function clearDraft(): Promise<boolean> {
  return commit([{ collection: "drafts", id: DRAFT }], { optimistic: true }).then(() => true, () => false);
}
