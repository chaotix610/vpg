import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newState, type Creator2State } from "@/content/creator2Types";
import {
  CREATOR2_SAVES_KEY as KEY, freeCreator2Name, planCreator2Save, readSavedCreator2, removeSavedCreator2, writeSavedCreator2,
} from "@/save/creator2Saves";

const data = new Map<string, string>();
const put = (value: unknown) => data.set(KEY, JSON.stringify(value));
const stored = () => JSON.parse(data.get(KEY)!);
const wrestler = (name: string): Creator2State => ({ ...newState(), name });
const open = (raw: unknown) => ((raw as { body?: unknown }).body ? (raw as Creator2State) : null);
const list = () => readSavedCreator2(open);

beforeEach(() => {
  data.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("gives older saves a steady id and keeps it through edits and renames", () => {
  put([wrestler("A"), wrestler("B")]);
  const [a, b] = list();
  expect(list().map((e) => e.id)).toEqual([a.id, b.id]);
  expect(writeSavedCreator2(b.id, wrestler("B2"))).toBe(b.id);
  writeSavedCreator2(null, wrestler("C"));
  expect(list().map((e) => e.name)).toEqual(["C", "A", "B2"]);
  expect(list().slice(1).map((e) => e.id)).toEqual([a.id, b.id]);
});

it("keeps entries it cannot open, unchanged, through saves and deletions", () => {
  const lost = { id: "x", name: "Hornswoggle", future: { parts: [1, 2] } };
  put([wrestler("A"), lost, 7]);
  expect(list().map((e) => e.state !== null)).toEqual([true, false, false]);
  const id = writeSavedCreator2(null, wrestler("B"))!;
  removeSavedCreator2(id);
  removeSavedCreator2(list()[0].id);
  expect(stored()).toEqual([lost, { id: expect.any(String), name: "Damaged save", damaged: 7 }]);
});

it("keeps a damaged list as an entry instead of replacing it", () => {
  data.set(KEY, "[{broken");
  writeSavedCreator2(null, wrestler("A"));
  expect(stored()).toHaveLength(2);
  expect(stored()[1].damaged).toBe("[{broken");
});

it("gives repeated ids one each", () => {
  put([{ ...wrestler("A"), id: "same" }, { ...wrestler("B"), id: "same" }, { ...wrestler("C"), id: "saved-1" }]);
  const ids = list().map((e) => e.id);
  expect(new Set(ids).size).toBe(3);
  expect(ids[2]).toBe("saved-1");
});

it("reports a refused write and leaves the list alone", () => {
  put([wrestler("A")]);
  const before = data.get(KEY);
  vi.stubGlobal("localStorage", { getItem: () => before, setItem: () => { throw new Error("full"); } });
  expect(writeSavedCreator2(null, wrestler("B"))).toBeNull();
  expect(removeSavedCreator2(list()[0].id)).toBe(false);
  expect(list()).toHaveLength(1);
});

it("asks before a save would replace or rename another", () => {
  put([{ ...wrestler("Edge"), id: "e" }, { ...wrestler("Kane"), id: "k" }, { id: "u", name: "Gone" }]);
  const saved = list();
  expect(planCreator2Save(saved, null, "New")).toEqual({ kind: "new" });
  expect(planCreator2Save(saved, "e", "Edge")).toEqual({ kind: "update", id: "e" });
  expect(planCreator2Save(saved, null, " edge ")).toEqual({ kind: "clash", id: "e", name: "Edge" });
  expect(planCreator2Save(saved, "e", "Kane")).toEqual({ kind: "clash", id: "k", name: "Kane" });
  expect(planCreator2Save(saved, "e", "Rated R")).toEqual({ kind: "renamed", id: "e", from: "Edge" });
  expect(planCreator2Save(saved, null, "Gone")).toEqual({ kind: "new" });
  expect(planCreator2Save(saved, "deleted", "Solo")).toEqual({ kind: "new" });
});

it("numbers a copy within the name limit", () => {
  put([wrestler("Edge"), wrestler("Edge 2"), wrestler("A".repeat(28))]);
  expect(freeCreator2Name(list(), "Edge")).toBe("Edge 3");
  expect(freeCreator2Name(list(), "Kane")).toBe("Kane");
  expect(freeCreator2Name(list(), "A".repeat(28))).toBe(`${"A".repeat(26)} 2`);
});
