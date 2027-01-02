import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newState, type Creator2State } from "@/content/creator2Types";
import {
  freeCreator2Name,
  planCreator2Save,
  readGameCreator2,
  readSavedCreator2,
  removeSavedCreator2,
  writeSavedCreator2,
} from "@/save/creator2Saves";
import { commit, startPlayerData, stopPlayerData } from "@/save/playerData";
import { freshSaves, refuseWrites } from "./saves";

const wrestler = (name: string): Creator2State => ({ ...newState(), name });
const put = (entries: Record<string, unknown>) =>
  commit(Object.entries(entries).map(([id, value]) => ({ collection: "creator2" as const, id, value })));
const open = (raw: unknown) => ((raw as { body?: unknown } | null)?.body ? (raw as Creator2State) : null);
const list = () => readSavedCreator2(open);
const reload = async () => {
  stopPlayerData();
  await startPlayerData();
};

beforeEach(async () => {
  freshSaves();
  await reload();
});
afterEach(() => {
  stopPlayerData();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps a wrestler's id and place through edits and renames", async () => {
  const a = await writeSavedCreator2(null, wrestler("A"));
  const b = await writeSavedCreator2(null, wrestler("B"));
  expect(await writeSavedCreator2(a, wrestler("A2"))).toBe(a);
  await reload();
  expect(list().map((e) => [e.id, e.name, e.source])).toEqual([
    [b, "B", "browser"],
    [a, "A2", "browser"],
  ]);
});

it("keeps entries it cannot open, unchanged, through saves and deletions", async () => {
  const lost = { name: "Hornswoggle", future: { parts: [1, 2] } };
  await put({ x: lost, y: 7 });
  const id = await writeSavedCreator2(null, wrestler("B"));
  expect(list().map((e) => [e.name, e.state !== null])).toEqual([
    ["B", true],
    ["Hornswoggle", false],
    ["Unnamed wrestler", false],
  ]);
  await removeSavedCreator2(id);
  await reload();
  expect(list().map((e) => e.raw)).toEqual([lost, 7]);
});

it("reports a refused write and leaves the list alone", async () => {
  await put({ a: wrestler("A") });
  refuseWrites();
  await expect(writeSavedCreator2("a", wrestler("B"))).rejects.toThrow("Browser storage is full.");
  expect(list().map((e) => e.name)).toEqual(["A"]);
});

it("asks before a save would replace or rename another, covering both game and browser saves", async () => {
  await put({ e: wrestler("Edge"), k: wrestler("Kane"), u: { name: "Gone" } });
  const browser = list();
  const game = readGameCreator2({ g1: wrestler("Stone Cold"), g2: wrestler("Rock"), bad: { name: "Broken" } }, open);
  const all = [...browser, ...game];

  // Browser saves
  expect(planCreator2Save(all, null, "New", "browser")).toEqual({ kind: "new" });
  expect(planCreator2Save(all, "e", "Edge", "browser")).toEqual({ kind: "update", id: "e", source: "browser" });
  expect(planCreator2Save(all, null, " edge ", "browser")).toEqual({
    kind: "clash",
    id: "e",
    source: "browser",
    name: "Edge",
    replaceable: true,
  });
  expect(planCreator2Save(all, "e", "Kane", "browser")).toEqual({
    kind: "clash",
    id: "k",
    source: "browser",
    name: "Kane",
    replaceable: true,
  });
  expect(planCreator2Save(all, "e", "Rated R", "browser")).toEqual({
    kind: "renamed",
    id: "e",
    source: "browser",
    from: "Edge",
  });
  expect(planCreator2Save(all, null, "Gone", "browser")).toEqual({ kind: "new" });
  expect(planCreator2Save(all, "deleted", "Solo", "browser")).toEqual({ kind: "new" });

  // Game saves
  expect(planCreator2Save(all, { id: "g1", source: "game" }, "Stone Cold", "game")).toEqual({
    kind: "update",
    id: "g1",
    source: "game",
  });
  expect(planCreator2Save(all, { id: "g1", source: "game" }, "Rattlesnake", "game")).toEqual({
    kind: "renamed",
    id: "g1",
    source: "game",
    from: "Stone Cold",
  });
  expect(planCreator2Save(all, { id: "g1", source: "game" }, "Rock", "game")).toEqual({
    kind: "clash",
    id: "g2",
    source: "game",
    name: "Rock",
    replaceable: true,
  });

  // Cross-store clashes cannot replace the other store
  expect(planCreator2Save(all, null, "Stone Cold", "browser")).toEqual({
    kind: "clash",
    id: "g1",
    source: "game",
    name: "Stone Cold",
    replaceable: false,
  });
  expect(planCreator2Save(all, { id: "g1", source: "game" }, "Edge", "game")).toEqual({
    kind: "clash",
    id: "e",
    source: "browser",
    name: "Edge",
    replaceable: false,
  });

  // An online player editing a game wrestler gets their own browser copy without a clash
  expect(planCreator2Save(all, { id: "g1", source: "game" }, "Stone Cold", "browser")).toEqual({ kind: "new" });
  // Unless they already have a browser save with the same name
  await put({ copy: wrestler("Stone Cold") });
  expect(planCreator2Save([...list(), ...game], { id: "g1", source: "game" }, "Stone Cold", "browser")).toEqual({
    kind: "clash",
    id: "copy",
    source: "browser",
    name: "Stone Cold",
    replaceable: true,
  });
});

it("numbers a copy within the name limit across both game and browser saves", async () => {
  await put({ a: wrestler("Edge"), c: wrestler("A".repeat(28)) });
  const game = readGameCreator2({ b: wrestler("Edge 2") }, open);
  const all = [...list(), ...game];
  expect(freeCreator2Name(all, "Edge")).toBe("Edge 3");
  expect(freeCreator2Name(all, "Kane")).toBe("Kane");
  expect(freeCreator2Name(all, "A".repeat(28))).toBe(`${"A".repeat(26)} 2`);
});
