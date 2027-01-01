import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { arenaById, availableArenas, publishUserArenas } from "@/content/arenas";
import { cloneArena } from "@/content/arenaDraft";
import { clearDraft, deleteArena, loadSavedArenas, readDraft, saveArena, savedArenas, writeDraft } from "@/save/arenaStore";
import { commit, recordsOf, startPlayerData, stopPlayerData } from "@/save/playerData";
import { freshSaves, refuseWrites } from "./saves";

beforeEach(async () => {
  freshSaves();
  await start();
});

afterEach(() => {
  stopPlayerData();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  publishUserArenas([]);
});

const start = async () => {
  stopPlayerData();
  publishUserArenas([]);
  await startPlayerData();
  await loadSavedArenas();
};
/** Put arenas in storage as an earlier version might have left them. */
const put = (arenas: unknown[]) => commit(arenas.map((value, i) => ({
  collection: "arenas" as const, id: (value as { id?: string } | null)?.id ?? `saved-${i}`, value,
})));
const stored = () => recordsOf("arenas").map((r) => r.value);

const mine = (id = "mine") => ({ id, displayName: "Mine", stage: "raw_is_war" });
const IMAGE = "b".repeat(64);
const legacy = () => ({
  ...mine(), stage: "monday_nitro",
  floor: "assets/environments/arenas/shared/models/floor/arena_floor.glb",
  barricade: "assets/environments/arenas/shared/models/barricade/barricade.glb",
  outer: "assets/environments/arenas/shared/models/outer/nitro_outer.glb",
});
const namedPieces = { floor: "standard_floor", barricade: "standard_barricade", outer: "nitro_outer" };

it("saves, lists and reloads an arena", async () => {
  expect(await saveArena(mine(), new Set())).toEqual({ created: true });
  expect(await saveArena({ ...mine(), displayName: "Renamed" }, new Set())).toEqual({ created: false });
  expect(arenaById("mine")?.displayName).toBe("Renamed");
  expect(availableArenas().find((arena) => arena.id === "mine")?.custom).toBe(true);
  await start();
  expect(savedArenas().map((arena) => arena.id)).toEqual(["mine"]);
});

it("stores old paths as ids on startup, once, and keeps skipped records", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const textures = {
    mat_canvas: "assets/environments/arenas/shared/ring/textures/canvas/canvas_raw.png",
    mat_apron: `user-image:${IMAGE}`, ropeColor: "#f00",
  };
  const broken = { ...legacy(), id: "broken", floor: "missing_floor" };
  await put([{ ...legacy(), hidden: true, ringTextures: textures }, mine("other"), broken, null]);
  await start();
  const now = {
    ...legacy(), ...namedPieces, hidden: true,
    ringTextures: { ...textures, mat_canvas: "assets/environments/ring/textures/canvas/canvas_raw.png" },
  };
  expect(savedArenas()).toEqual([now, mine("other")]);
  expect(stored()).toEqual([now, mine("other"), broken, null]);
  const write = refuseWrites();
  await start();
  expect(arenaById("mine")?.outer).toBe("nitro_outer");
  expect(write).not.toHaveBeenCalled();
});

it("keeps arenas usable if old paths cannot be rewritten, and retries", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await put([legacy()]);
  const write = refuseWrites();
  await start();
  expect(arenaById("mine")).toEqual({ ...legacy(), ...namedPieces });
  expect(stored()).toEqual([legacy()]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not store migrated arena references"));
  write.mockRestore();
  await start();
  expect(stored()).toEqual([{ ...legacy(), ...namedPieces }]);
});

it("normalizes references on save without mutating the supplied arena", async () => {
  const arena = legacy();
  await saveArena(arena, new Set());
  expect(stored()).toEqual([{ ...arena, ...namedPieces }]);
  expect(arena).toEqual(legacy());
});

it("refuses bundled ids, invalid arenas and ids of arenas it cannot open", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(saveArena({ ...mine(), id: "raw" }, new Set())).rejects.toThrow(/bundled/);
  await expect(saveArena({ ...mine(), stage: "nowhere" }, new Set())).rejects.toThrow(/Unknown stage/);
  expect(stored()).toEqual([]);
  await put([{ ...mine("old"), stage: "gone" }]);
  await expect(saveArena(mine("old"), new Set())).rejects.toThrow(/cannot open/);
});

it("reports a failed write instead of losing the arena silently", async () => {
  refuseWrites();
  await expect(saveArena(mine(), new Set())).rejects.toThrow(/storage is full/);
  expect(arenaById("mine")).toBeNull();
});

it("checks imported images on save but not on load", async () => {
  const arena = { ...mine(), ringTextures: { mat_canvas: `user-image:${IMAGE}` } };
  await expect(saveArena(arena, new Set())).rejects.toThrow(/no longer stored/);
  await saveArena(arena, new Set([IMAGE]));
  await start();
  expect(savedArenas()).toHaveLength(1);
});

it("deletes an arena", async () => {
  await saveArena(mine(), new Set());
  await deleteArena("mine");
  expect(arenaById("mine")).toBeNull();
  await expect(deleteArena("mine")).rejects.toThrow(/No saved arena/);
});

it("parks and recovers a draft, resuming a deleted arena's draft as a new one", async () => {
  const draft = cloneArena(arenaById("raw")!, "mine", "Mine");
  draft.arenaTextures.mat_floor_ringside = `user-image:${IMAGE}`;
  expect(await writeDraft({ editingId: null, draft })).toBe(true);
  await start();
  expect(readDraft()).toEqual({ editingId: null, draft });
  await writeDraft({ editingId: "mine", draft });
  expect(readDraft()?.editingId).toBeNull();
  await saveArena(mine(), new Set());
  expect(readDraft()?.editingId).toBe("mine");
  await clearDraft();
  expect(readDraft()).toBeNull();
});
