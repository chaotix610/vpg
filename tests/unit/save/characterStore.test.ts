import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WrestlerDocument } from "@/content/characterLook";
import {
  characterChanges,
  deleteCreatedWrestler,
  hasBundledEdit,
  isValidWrestlerDocument,
  loadSavedCharacters,
  revertBundledWrestler,
  saveWrestler,
  savedBundledEdit,
  savedCreatedById,
  savedCreatedWrestlers,
  savedCustomCharactersForViewer,
  takenCharacterIds,
} from "@/save/characterStore";
import { commit, recordsOf, startPlayerData, stopPlayerData } from "@/save/playerData";
import { freshSaves, refuseWrites } from "./saves";

function sampleWrestler(id: string, fullName: string): WrestlerDocument {
  return {
    id,
    rosterIndex: null,
    profile: {
      fullName,
      shortName: fullName.slice(0, 6),
      ringName: null,
      height: `6'1"`,
      weight: "240 lb",
      heightRaw: 13,
      weightRaw: 140,
      attributes: {
        speed: 3,
        attack: { head: 4, body: 4, arms: 4, legs: 4, flying: 4 },
        defence: { head: 4, body: 4, arms: 4, legs: 4, flying: 4 },
      },
    },
    look: {
      costumes: [
        {
          fields: {
            body_type: { label: "Build", group: "Body", value: 0 },
            ring_attire: { label: "Ring attire", group: "Attire", value: 5 },
          },
        },
      ],
    },
  };
}

const start = async () => {
  stopPlayerData();
  await startPlayerData();
  loadSavedCharacters();
};

describe("characterStore", () => {
  beforeEach(async () => {
    freshSaves();
    await start();
  });
  afterEach(() => {
    stopPlayerData();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("saves, reloads, lists for viewer, and deletes custom wrestlers", async () => {
    expect(await saveWrestler(sampleWrestler("created-66", "VPG HERO"), true, "VPG HERO created")).toBe(true);
    expect(savedCreatedById("created-66")?.profile.fullName).toBe("VPG HERO");
    await start();
    expect(savedCreatedWrestlers()).toHaveLength(1);
    expect(savedCustomCharactersForViewer()).toEqual([{ id: "created-66", name: "VPG HERO", custom: true }]);
    expect(await deleteCreatedWrestler("created-66")).toBe(true);
    expect(savedCreatedWrestlers()).toHaveLength(0);
    expect(characterChanges()).toHaveLength(2);
  });

  it("stores and reverts bundled wrestler edits separately from created wrestlers", async () => {
    await saveWrestler(sampleWrestler("the-rock", "THE ROCK CUSTOM"), false, "edited the rock");
    await start();
    expect(savedBundledEdit("the-rock")?.profile.fullName).toBe("THE ROCK CUSTOM");
    expect(savedCreatedWrestlers()).toHaveLength(0);
    expect(await revertBundledWrestler("the-rock")).toBe(true);
    expect(hasBundledEdit("the-rock")).toBe(false);
  });

  it("keeps wrestlers it cannot read, and their ids, through other saves", async () => {
    const lost = { id: "created-67", profile: "from a newer version" };
    await commit([{ collection: "characters", id: "created-67", value: lost }]);
    await saveWrestler(sampleWrestler("created-68", "NEW"), true, "created");
    await start();
    expect(savedCreatedWrestlers().map((d) => d.id)).toEqual(["created-68"]);
    expect(recordsOf("characters")[0].value).toEqual(lost);
    expect(takenCharacterIds()).toContain("created-67");
  });

  it("shows quick edits at once, in order, and keeps one that could not be stored for this visit", async () => {
    const first = saveWrestler(sampleWrestler("created-70", "ONE"), true, "one");
    const second = saveWrestler(sampleWrestler("created-70", "TWO"), true, "two");
    expect(savedCreatedById("created-70")?.profile.fullName).toBe("TWO");
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(savedCreatedById("created-70")?.profile.fullName).toBe("TWO");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    refuseWrites();
    expect(await saveWrestler(sampleWrestler("created-70", "THREE"), true, "three")).toBe(false);
    expect(savedCreatedById("created-70")?.profile.fullName).toBe("THREE");
  });

  it("validates wrestler documents for JSON import/paste", () => {
    expect(isValidWrestlerDocument(sampleWrestler("x", "VALID"))).toBe(true);
    expect(isValidWrestlerDocument({ id: "x", profile: {} })).toBe(false);
    expect(isValidWrestlerDocument(null)).toBe(false);
  });
});
