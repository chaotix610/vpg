import { computed, shallowRef } from "vue";
import { bundledCreator2Characters } from "virtual:game-data";
import { type ArenaData, publishBundledArenas } from "@/content/arenas";
import type { Creator2State } from "@/content/creator2Types";
import { projectImageIds, publishCustomImages } from "@/content/customImages";
import {
  GAME_SAVES_ENDPOINT,
  isGameSavesSnapshot,
  slugifyCharacterId,
  type GameSaveRequest,
  type GameSavesSnapshot,
  type SaveDestination,
  type UploadedCustomImage,
} from "@/content/gameSavesEndpoint";
import { readImages } from "./imageStore";
import { referencedImages } from "./images";

/**
 * Client adapter for Save to Game on the local dev server (`/__vpg/game-saves`).
 *
 * Offered only when the endpoint actually answers with a valid JSON snapshot,
 * never inferred from `localhost` (since `vite preview` is local without the
 * write middleware). Production builds read their initial game characters and
 * arenas from `virtual:game-data` and custom images from `virtual:public-assets`.
 */

const DESTINATION_STORAGE_KEY = "vpg.saveDestination";

function readDestinationPreference(): SaveDestination {
  try {
    return localStorage.getItem(DESTINATION_STORAGE_KEY) === "browser" ? "browser" : "game";
  } catch {
    return "game";
  }
}

export const gameSavesAvailable = shallowRef(false);
export const saveDestinationPreference = shallowRef<SaveDestination>(readDestinationPreference());
export const effectiveSaveDestination = computed<SaveDestination>(() =>
  gameSavesAvailable.value ? saveDestinationPreference.value : "browser",
);
export const gameCreator2Records = shallowRef<Record<string, unknown>>({ ...bundledCreator2Characters });
export const gameRevision = shallowRef<string | null>(null);

export function setSaveDestination(next: SaveDestination): void {
  saveDestinationPreference.value = next;
  try {
    localStorage.setItem(DESTINATION_STORAGE_KEY, next);
  } catch {
    // Preference persistence is optional
  }
}

function applySnapshot(snapshot: GameSavesSnapshot): void {
  gameSavesAvailable.value = true;
  gameRevision.value = snapshot.revision;
  gameCreator2Records.value = { ...snapshot.characters };
  publishBundledArenas(Object.values(snapshot.arenas));
  publishCustomImages(snapshot.customImages);
}

/** Probe `/__vpg/game-saves` and refresh live game arenas, characters and custom images. */
export async function refreshGameSaves(): Promise<boolean> {
  try {
    const response = await fetch(GAME_SAVES_ENDPOINT, { cache: "no-store" });
    if (!response.ok) {
      gameSavesAvailable.value = false;
      return false;
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      gameSavesAvailable.value = false;
      return false;
    }
    const data: unknown = await response.json();
    if (!isGameSavesSnapshot(data)) {
      gameSavesAvailable.value = false;
      return false;
    }
    applySnapshot(data);
    return true;
  } catch {
    gameSavesAvailable.value = false;
    return false;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function collectUploads(payload: unknown): Promise<UploadedCustomImage[]> {
  const referenced = [...referencedImages(payload)];
  if (!referenced.length) return [];
  const onDisk = projectImageIds();
  const missing = referenced.filter((id) => !onDisk.has(id));
  if (!missing.length) return [];

  const blobs = await readImages(missing);
  const uploads: UploadedCustomImage[] = [];
  for (const id of missing) {
    const blob = blobs.get(id);
    if (!blob) throw new Error(`Imported image ${id.slice(0, 8)}… is missing from this browser's library.`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    uploads.push({ id, data: bytesToBase64(bytes) });
  }
  return uploads;
}

async function postGameSave(body: GameSaveRequest): Promise<GameSavesSnapshot> {
  const response = await fetch(GAME_SAVES_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Non-JSON error body
  }
  if (!response.ok) {
    const msg =
      parsed && typeof parsed === "object" && "error" in parsed && typeof (parsed as { error: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : `Save to Game failed (${response.status}).`;
    throw new Error(msg);
  }
  if (!isGameSavesSnapshot(parsed)) throw new Error("Unexpected response from Save to Game.");
  applySnapshot(parsed);
  return parsed;
}

async function requireRevision(): Promise<string> {
  if (!gameRevision.value) {
    const ok = await refreshGameSaves();
    if (!ok || !gameRevision.value) throw new Error("Save to Game is not available.");
  }
  return gameRevision.value;
}

/** Write an arena and any referenced custom graphics into the local project. */
export async function saveArenaToGame(arena: ArenaData): Promise<void> {
  const revision = await requireRevision();
  const images = await collectUploads(arena);
  await postGameSave({ kind: "arena", revision, id: arena.id, arena, images });
}

/** Write a Creator 2 wrestler and any referenced custom graphics into `data/creator2/characters/`. */
export async function saveCreator2ToGame(id: string | null, state: Creator2State): Promise<string> {
  const revision = await requireRevision();
  const ownId = id ?? slugifyCharacterId(state.name, Object.keys(gameCreator2Records.value));
  const images = await collectUploads(state);
  await postGameSave({
    kind: "character",
    revision,
    id: ownId,
    character: { ...state, id: ownId },
    images,
  });
  return ownId;
}

/** Delete a game-saved Creator 2 wrestler from `data/creator2/characters/`. */
export async function deleteCreator2FromGame(id: string): Promise<void> {
  const revision = await requireRevision();
  await postGameSave({ kind: "delete-character", revision, id });
}

/** Reset state back to build-time defaults. For tests. */
export function resetGameSavesState(): void {
  gameSavesAvailable.value = false;
  gameRevision.value = null;
  saveDestinationPreference.value = readDestinationPreference();
  gameCreator2Records.value = { ...bundledCreator2Characters };
}
