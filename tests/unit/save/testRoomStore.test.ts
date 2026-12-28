import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_ROOM_KEY, loadFighterChoices, saveFighterChoices, type FighterChoices } from "@/save/testRoomStore";

const fallback: FighterChoices = {
  player: { wrestlerId: "the-rock", costume: 0, hd: true },
  opponent: { wrestlerId: "steve-austin", costume: 0, hd: true },
};

function stubStorage(initial?: unknown) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(TEST_ROOM_KEY, JSON.stringify(initial));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("Test Room choices", () => {
  it("come back after a reload", () => {
    stubStorage();
    const choices = { ...fallback, player: { wrestlerId: "kane", costume: 2, hd: false } };
    saveFighterChoices(choices);
    expect(loadFighterChoices(fallback, () => true)).toEqual(choices);
  });

  it("fall back for a deleted wrestler or a damaged save", () => {
    stubStorage({ player: { wrestlerId: "gone", costume: 0, hd: true }, opponent: { wrestlerId: "kane", costume: -1 } });
    expect(loadFighterChoices(fallback, (id) => id !== "gone")).toEqual(fallback);
    stubStorage("nonsense");
    expect(loadFighterChoices(fallback, () => true)).toEqual(fallback);
  });
});
