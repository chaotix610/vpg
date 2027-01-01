import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newState, type Creator2State } from "@/content/creator2Types";
import { freeCreator2Name, planCreator2Save, readSavedCreator2, removeSavedCreator2, writeSavedCreator2 } from "@/save/creator2Saves";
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
  expect(list().map((e) => [e.id, e.name])).toEqual([[b, "B"], [a, "A2"]]);
});

it("keeps entries it cannot open, unchanged, through saves and deletions", async () => {
  const lost = { name: "Hornswoggle", future: { parts: [1, 2] } };
  await put({ x: lost, y: 7 });
  const id = await writeSavedCreator2(null, wrestler("B"));
  expect(list().map((e) => [e.name, e.state !== null])).toEqual([["B", true], ["Hornswoggle", false], ["Unnamed wrestler", false]]);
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

it("asks before a save would replace or rename another", async () => {
  await put({ e: wrestler("Edge"), k: wrestler("Kane"), u: { name: "Gone" } });
  const saved = list();
  expect(planCreator2Save(saved, null, "New")).toEqual({ kind: "new" });
  expect(planCreator2Save(saved, "e", "Edge")).toEqual({ kind: "update", id: "e" });
  expect(planCreator2Save(saved, null, " edge ")).toEqual({ kind: "clash", id: "e", name: "Edge" });
  expect(planCreator2Save(saved, "e", "Kane")).toEqual({ kind: "clash", id: "k", name: "Kane" });
  expect(planCreator2Save(saved, "e", "Rated R")).toEqual({ kind: "renamed", id: "e", from: "Edge" });
  expect(planCreator2Save(saved, null, "Gone")).toEqual({ kind: "new" });
  expect(planCreator2Save(saved, "deleted", "Solo")).toEqual({ kind: "new" });
});

it("numbers a copy within the name limit", async () => {
  await put({ a: wrestler("Edge"), b: wrestler("Edge 2"), c: wrestler("A".repeat(28)) });
  expect(freeCreator2Name(list(), "Edge")).toBe("Edge 3");
  expect(freeCreator2Name(list(), "Kane")).toBe("Kane");
  expect(freeCreator2Name(list(), "A".repeat(28))).toBe(`${"A".repeat(26)} 2`);
});
