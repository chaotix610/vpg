import type { ArenaData } from "./arenas";

export const GAME_SAVES_ENDPOINT = "/__vpg/game-saves";

export type SaveDestination = "game" | "browser";

/** Map from 64-hex SHA-256 to file extension in public/assets/textures/custom/. */
export type CustomImageMap = Record<string, "png" | "jpg">;

export interface GameSavesSnapshot {
  revision: string;
  arenas: Record<string, ArenaData>;
  characters: Record<string, unknown>;
  customImages: CustomImageMap;
}

export interface UploadedCustomImage {
  /** 64-char lowercase hex SHA-256 of the stored PNG or JPEG bytes. */
  id: string;
  /** Base64-encoded PNG or JPEG bytes. */
  data: string;
}

export type GameSaveRequest =
  | {
      kind: "arena";
      revision: string;
      id: string;
      arena: ArenaData;
      images: UploadedCustomImage[];
    }
  | {
      kind: "character";
      revision: string;
      id: string;
      character: unknown;
      images: UploadedCustomImage[];
    }
  | {
      kind: "delete-character";
      revision: string;
      id: string;
    };

export const ARENA_ID_PATTERN = /^[a-z][a-z0-9_]{0,79}$/;
export const CHARACTER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,79}$/;
export const CUSTOM_IMAGE_ID_PATTERN = /^[a-f0-9]{64}$/;

/** Build a filesystem-safe lowercase id for a new Creator 2 game character. */
export function slugifyCharacterId(name: string, taken: Iterable<string>): string {
  const takenSet = new Set(taken);
  const raw = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  const base = raw && /^[a-z0-9]/.test(raw) ? raw : "wrestler";
  if (!takenSet.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base.slice(0, 80 - String(n).length - 1)}_${n}`;
    if (!takenSet.has(candidate)) return candidate;
  }
}

export function isGameSavesSnapshot(value: unknown): value is GameSavesSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.revision === "string" &&
    v.revision.length > 0 &&
    typeof v.arenas === "object" &&
    v.arenas !== null &&
    !Array.isArray(v.arenas) &&
    typeof v.characters === "object" &&
    v.characters !== null &&
    !Array.isArray(v.characters) &&
    typeof v.customImages === "object" &&
    v.customImages !== null &&
    !Array.isArray(v.customImages)
  );
}
