import { afterEach, expect, it, vi } from "vitest";
import { UNFINISHED_CREATOR2_KEY, deleteImage, imageLibrary, imageUsage, loadImageLibrary, readImages } from "@/save/imageStore";
import { LEGACY_KEYS, legacyRecords } from "@/save/legacySaves";
import { commit, database, done, onPlayerData, recordsOf, startPlayerData, stopPlayerData } from "@/save/playerData";
import { freshSaves, refuseWrites } from "./saves";

afterEach(() => {
  stopPlayerData();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const IMAGE = "a".repeat(64);
const OTHER = "b".repeat(64);
const image = (id: string) => ({
  id, mime: "image/png", width: 1, height: 1, byteLength: 3, name: id[0], importedAt: "2027-01-01", blob: new Blob(["abc"], { type: "image/png" }),
});
const arena = { id: "mine", displayName: "Mine", stage: "raw_is_war", ringTextures: { mat_canvas: `user-image:${IMAGE}` } };
const legacy = {
  [LEGACY_KEYS.creator2]: JSON.stringify([{ name: "A" }, { name: "B", id: "b" }, { name: "B again", id: "b" }, 7]),
  [LEGACY_KEYS.arenas]: JSON.stringify({ version: 1, arenas: [arena, null] }),
  [LEGACY_KEYS.draft]: JSON.stringify({ editingId: null, draft: { id: "d" } }),
  [LEGACY_KEYS.characters]: JSON.stringify({
    version: 1, created: [{ id: "created-1" }], edited: { edge: { look: 1 } }, changes: [{ at: 1, id: "edge", note: "n" }],
  }),
};

async function addOldImages(): Promise<void> {
  await new Promise<void>((resolve) => {
    const open = indexedDB.open("vpg-images", 1);
    open.onupgradeneeded = () => void open.result.createObjectStore("images", { keyPath: "id" }).put(image(IMAGE));
    open.onsuccess = () => {
      open.result.close();
      resolve();
    };
  });
}

async function addImage(id: string): Promise<void> {
  const tx = database().transaction("images", "readwrite");
  tx.objectStore("images").put(image(id));
  await done(tx);
}

it("moves every kind of earlier save in once and leaves the originals", async () => {
  const store = freshSaves(legacy);
  await addOldImages();
  await startPlayerData();
  const ids = recordsOf("creator2").map((r) => r.id);
  expect(new Set(ids).size).toBe(4);
  expect(ids[1]).toBe("b");
  expect(recordsOf("creator2").map((r) => r.value)).toEqual(JSON.parse(legacy[LEGACY_KEYS.creator2]));
  expect(recordsOf("arenas").map((r) => r.value)).toEqual([arena, null]);
  expect(recordsOf("drafts")[0].value).toEqual({ editingId: null, draft: { id: "d" } });
  expect(recordsOf("characters")).toMatchObject([{ id: "created-1" }]);
  expect(recordsOf("characterEdits")).toMatchObject([{ id: "edge", value: { look: 1 } }]);
  expect(recordsOf("characterLog")[0].value).toHaveLength(1);
  expect([...(await readImages([IMAGE])).keys()]).toEqual([IMAGE]);
  expect(Object.fromEntries(store)).toEqual(legacy);

  // Deleting a moved save is final: it does not come back from the original
  await commit([{ collection: "arenas", id: "mine" }]);
  stopPlayerData();
  await startPlayerData();
  expect(recordsOf("arenas").map((r) => r.value)).toEqual([null]);
});

it("moves nothing if anything fails, and tries again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  freshSaves(legacy);
  const write = refuseWrites();
  await startPlayerData();
  // Shown, but not stored
  expect(recordsOf("creator2")).toHaveLength(4);
  await expect(commit([{ collection: "creator2", id: "x", value: 1 }])).rejects.toThrow();
  write.mockRestore();
  stopPlayerData();
  await startPlayerData();
  expect(recordsOf("creator2")).toHaveLength(4);
  await commit([{ collection: "creator2", id: "x", value: 1 }]);
});

it("keeps damaged values whole", () => {
  const values: Record<string, string> = { [LEGACY_KEYS.creator2]: "[{broken", [LEGACY_KEYS.characters]: '{"version":9}' };
  expect(legacyRecords((key) => values[key] ?? null)).toEqual([
    { collection: "creator2", id: "damaged", order: 0, value: { name: "Damaged saves", damaged: "[{broken" } },
    { collection: "characters", id: "damaged", order: 0, value: { name: "Damaged saves", damaged: '{"version":9}' } },
  ]);
});

it("starts without IndexedDB, showing earlier saves and refusing new ones", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  freshSaves(legacy);
  vi.stubGlobal("indexedDB", undefined);
  await startPlayerData();
  expect(recordsOf("arenas")).toHaveLength(2);
  await expect(commit([{ collection: "arenas", id: "x", value: {} }])).rejects.toThrow("Browser storage is unavailable.");
});

it("stores a group of changes together or not at all", async () => {
  freshSaves();
  await startPlayerData();
  await commit([{ collection: "arenas", id: "a", value: 1 }]);
  refuseWrites();
  await expect(commit([{ collection: "arenas", id: "a" }, { collection: "arenas", id: "b", value: 2 }])).rejects.toThrow(/full/);
  vi.restoreAllMocks();
  stopPlayerData();
  await startPlayerData();
  expect(recordsOf("arenas").map((r) => r.id)).toEqual(["a"]);
});

it("picks up what another tab saves and keeps it through its own saves", async () => {
  freshSaves();
  await startPlayerData();
  const heard = vi.fn();
  onPlayerData(heard, "creator2");
  const tx = database().transaction("records", "readwrite");
  tx.objectStore("records").put({ collection: "creator2", id: "theirs", order: 0, value: { name: "Theirs" } });
  await done(tx);
  await commit([{ collection: "creator2", id: "ours", value: { name: "Ours" } }]);
  const other = new BroadcastChannel("vpg-saves");
  other.postMessage("changed");
  await vi.waitFor(() => expect(recordsOf("creator2").map((r) => r.id).sort()).toEqual(["ours", "theirs"]));
  other.close();
  expect(heard).toHaveBeenCalled();
});

it("never deletes an image that any save names, readable or not", async () => {
  const store = freshSaves();
  await startPlayerData();
  await addImage(IMAGE);
  await addImage(OTHER);
  await commit([
    { collection: "arenas", id: "mine", value: arena },
    { collection: "creator2", id: "w", value: { name: "Future", unknown: [{ art: `user-image:${IMAGE}` }] } },
  ]);
  store.set(UNFINISHED_CREATOR2_KEY, JSON.stringify({ state: { art: `user-image:${OTHER}` } }));
  expect(Object.fromEntries(await imageUsage())).toEqual({ [IMAGE]: ["Mine", "Future"], [OTHER]: ["Unfinished wrestler"] });
  await expect(deleteImage(IMAGE)).rejects.toThrow("used by Mine, Future");
  await expect(deleteImage(OTHER)).rejects.toThrow("Unfinished wrestler");
  store.clear();
  await deleteImage(OTHER);
  await loadImageLibrary();
  expect(imageLibrary.value.map((i) => i.id)).toEqual([IMAGE]);
});
