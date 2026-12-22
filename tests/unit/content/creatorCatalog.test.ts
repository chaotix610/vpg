import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadBundledWrestler,
  loadCreatorRoster,
  wrestlerFileJson,
  wrestlerFromJson,
} from "@/content/characterCatalog";
import { CharacterLookBook, planCostume, type WrestlerDocument } from "@/content/characterLook";
import { partAssetKey } from "@/content/creatorPartAssets";
import {
  compactWrestler,
  expandWrestler,
  isRosterWrestlerFile,
  prettyJson,
  type CostumePartValue,
} from "@/content/creatorCatalog";
import { ROOT, catalog, catalogWith, idOf, loadWrestler, manifest, roster, wrestlerFile } from "./creatorFiles";

const look = new CharacterLookBook(manifest, catalog);
const field = (name: string) => look.field(name)!;
const costumeOf = (id: string, index = 0) => look.normalise(structuredClone(loadWrestler(id).look.costumes[index]));

describe("roster wrestler files", () => {
  it("keeps a cloned item's own identity and assets through browser and roster serialization", () => {
    const id = "custom-blue-tights";
    const key = partAssetKey(manifest.tables.ring.textureSlots[0], manifest.tables.ring.styles[1].textures[0] + 1);
    const texture = { src: "assets/characters/creator/custom/tights.png" };
    const edited = catalogWith((lists) => {
      lists["ring-attire"].items.push({
        id, label: "Blue tights", pack: 1, custom: true, subcategory: "custom", assets: { textures: { [key]: texture } },
      });
    });
    const book = new CharacterLookBook(manifest, edited);
    const doc = structuredClone(loadWrestler("the-rock"));
    const costume = doc.look.costumes[0];
    book.setValue(costume, "ring_attire", 1, id);
    book.setValue(costume, "ring_attire_color_1", 3);
    book.setValue(costume, "ring_attire_color_2", 4);

    const saved = JSON.parse(JSON.stringify(doc)) as WrestlerDocument;
    const recipe = book.recipe(saved.look.costumes[0]);
    expect(recipe.record.ring_attire).toBe(1);
    expect(recipe.plan.assets?.ring_attire?.textures?.[key]).toEqual(texture);
    const file = compactWrestler(saved, edited, (entry) => book.record(entry), idOf);
    expect(file.costumes[0].ringAttire).toEqual({ item: id, colours: ["red", "blue"] });
    const imported = expandWrestler(saved.id, file, edited);
    expect(book.part(imported.look.costumes[0], "ring_attire")?.id).toBe(id);
    expect(edited.byField.get("ring_attire")?.byValue.get(1)?.id).toBe("ring-001");
  });

  it("convert back to exactly the same file", () => {
    for (const id of roster.wrestlers) {
      const doc = loadWrestler(id);
      const back = compactWrestler(doc, catalog, (costume) => look.record(costume), idOf);
      expect(back, id).toEqual(wrestlerFile(id));
    }
  });

  it("load through the app's loader, which writes and reads them unchanged", async () => {
    const index = await loadCreatorRoster();
    expect(index.wrestlers).toEqual(roster.wrestlers);
    expect(index.template).toBe(roster.template);
    expect(index.summaries.map((summary) => summary.id)).toEqual(roster.wrestlers);

    const rock = await loadBundledWrestler("the-rock");
    expect(rock).toEqual(loadWrestler("the-rock"));
    const json = await wrestlerFileJson(rock, look);
    expect(JSON.parse(json)).toEqual(wrestlerFile("the-rock"));
    expect(await wrestlerFromJson("the-rock", JSON.parse(json))).toEqual(rock);
  });

  it("tell roster files from older full documents when pasted", () => {
    expect(isRosterWrestlerFile(wrestlerFile("default"))).toBe(true);
    expect(isRosterWrestlerFile(loadWrestler("default"))).toBe(false);
    expect(isRosterWrestlerFile({ name: "X", costumes: [] })).toBe(false);
  });

  it("reject unknown parts and colours", () => {
    const file = wrestlerFile("default");
    const withPart = (part: Record<string, CostumePartValue>) => ({ ...file, costumes: [{ ...file.costumes[0], ...part }] });
    expect(() => expandWrestler("x", withPart({ ringAttire: "ring-999" }), catalog)).toThrow(/ringAttire "ring-999"/);
    expect(() => expandWrestler("x", withPart({ boots: { item: "boots-01", colours: ["nope"] } }), catalog)).toThrow(/colour "nope"/);
    expect(() => expandWrestler("x", withPart({ cape: "cape-01" }), catalog)).toThrow(/Unknown costume part "cape"/);
  });

  it("keep partner and rival names that are not on the roster", () => {
    const doc = structuredClone(loadWrestler("the-rock"));
    doc.profile.rivals = ["TRIPLE H", "SOMEONE NEW"];
    const file = compactWrestler(doc, catalog, (costume) => look.record(costume), idOf);
    expect(file.rivals).toEqual(["triple-h", "SOMEONE NEW"]);
  });
});

const EXTRACTED = path.join(ROOT, "local/roster/extracted/wrestlers");

// Checks scripts/convert-creator-roster.mjs against the extracted originals. Run it right after a
// conversion with VPG_CHECK_CONVERSION=1: once wrestler files are edited they differ on purpose.
describe.runIf(process.env.VPG_CHECK_CONVERSION && existsSync(EXTRACTED))("conversion from the extracted roster", () => {
  type Extracted = WrestlerDocument & { moveset: { slots: { slot: number; move: string | null }[] } };
  const original = (id: string) => JSON.parse(readFileSync(path.join(EXTRACTED, `${id}.json`), "utf8")) as Extracted;
  const onRoster = new Set(roster.wrestlers.map((id) => wrestlerFile(id).name));

  it("draws every costume exactly as before", () => {
    const plain = new CharacterLookBook(manifest);
    for (const id of roster.wrestlers) {
      const before = original(id).look.costumes;
      const after = loadWrestler(id).look.costumes;
      expect(after.length, id).toBe(before.length);
      before.forEach((costume, index) => {
        const was = plain.record(costume);
        expect(plain.record(after[index]), `${id} costume ${index + 1}`).toEqual(was);
        for (const entrance of [false, true]) {
          expect(planCostume(manifest, plain.record(after[index]), { entrance })).toEqual(planCostume(manifest, was, { entrance }));
        }
      });
    }
  });

  // The height and weight text is left out: the editor always shows heightText/weightText of the raw values.
  it("keeps each profile, apart from rivals who are not on the roster", () => {
    for (const id of roster.wrestlers) {
      const was = original(id).profile;
      const now = loadWrestler(id).profile;
      expect(
        {
          fullName: now.fullName,
          shortName: now.shortName,
          ringName: now.ringName,
          heightRaw: now.heightRaw,
          weightRaw: now.weightRaw,
          attributes: now.attributes,
          style: now.style,
          partner: now.partner,
          rivals: now.rivals,
        },
        id,
      ).toEqual({
        fullName: was.fullName,
        shortName: was.shortName,
        ringName: was.ringName,
        heightRaw: was.heightRaw,
        weightRaw: was.weightRaw,
        attributes: { ...was.attributes, specificWeapon: was.attributes.specificWeapon ?? 0 },
        style: was.style,
        partner: was.partner && onRoster.has(was.partner) ? was.partner : null,
        rivals: (was.rivals ?? []).filter((name) => onRoster.has(name)),
      });
    }
  });

  it("puts each named move in the slot the extracted moveset filled", () => {
    const moveKey = (name: string | null) => (name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    const moves = JSON.parse(readFileSync(path.join(ROOT, "data/combat/MOVES.json"), "utf8")).moves as { move_id: string; name: string }[];
    const nameOf = new Map(moves.map((move) => [move.move_id, move.name]));
    const catalogNames = new Set(moves.map((move) => moveKey(move.name)));
    for (const id of roster.wrestlers) {
      const filled = new Map(original(id).moveset.slots.filter((s) => s.move && s.move !== "NONE").map((s) => [String(s.slot), s.move]));
      for (const [slot, move] of Object.entries(wrestlerFile(id).moves ?? {})) {
        expect(filled.has(slot), `${id} slot ${slot} is empty in the original`).toBe(true);
        const was = filled.get(slot)!;
        // A move chosen by hand for a name MOVES.json lacks may be named differently.
        if (catalogNames.has(moveKey(was))) expect(moveKey(nameOf.get(move) ?? ""), `${id} slot ${slot}`).toBe(moveKey(was));
      }
    }
  });
});

describe("Character Creator menus from the catalog", () => {
  it("show item labels, None for parts that can be left off, and colour names", () => {
    expect(look.label(field("ring_attire"), 37)).toBe("Style 37");
    expect(look.label(field("facial_hair"), 0)).toBe("None");
    expect(look.label(field("ring_attire_color_1"), 3)).toBe("Red");
    expect(look.label(field("ring_attire_color_1"), 0)).toBe("Drawn");
    expect(look.label(field("skin_color"), 4)).toBe("Tan");

    const renamed = new CharacterLookBook(
      manifest,
      catalogWith((lists) => {
        lists["ring-attire"].items[37].label = "Black trunks";
      }),
    );
    expect(renamed.label(field("ring_attire"), 37)).toBe("Black trunks");
    const facial = renamed.options(costumeOf("the-rock"), field("facial_hair"));
    expect(facial[0]).toEqual({ value: 0, label: "None" });
  });

  it("offer only the head shapes and hair styles of the costume's build", () => {
    const costume = costumeOf("the-rock");
    expect(look.options(costume, field("head_shape")).map((o) => o.value)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const women = catalog.lists.get("builds")!.options.find((o) => o.frame === "female")!;
    look.setValue(costume, "body_type", women.value);
    expect(look.options(costume, field("head_shape")).map((o) => o.value)).toEqual([7, 8, 9]);
    expect(look.options(costume, field("hair_type")).every((o) => o.value >= 22)).toBe(true);
  });

  it("follow the list's order and skip hidden items, except the one being worn", () => {
    const edited = new CharacterLookBook(
      manifest,
      catalogWith((lists) => {
        const items = lists["ring-attire"].items;
        items.reverse();
        for (const item of items) if (item.pack === 1) item.hidden = true;
      }),
    );
    const costume = costumeOf("the-rock"); // ring attire 1
    expect(edited.value(costume, "ring_attire")).toBe(1);
    const worn = edited.options(costume, field("ring_attire")).map((o) => o.value);
    expect(worn.slice(0, 3)).toEqual([127, 126, 125]);
    expect(worn).toContain(1);

    expect(edited.stepValue(costume, field("ring_attire"), 1)).toBe(0);
    edited.setValue(costume, "ring_attire", 2);
    expect(edited.options(costume, field("ring_attire")).map((o) => o.value)).not.toContain(1);
    expect(edited.stepValue(costume, field("ring_attire"), 1)).toBe(0);
    expect(edited.stepValue(costume, field("ring_attire"), -1)).toBe(3);

    for (let i = 0; i < 50; i += 1) {
      edited.randomize(costume);
      expect(edited.value(costume, "ring_attire")).not.toBe(1);
    }
  });

  it("offers every value by number without a catalog, as the Animation Viewer uses it", () => {
    const plain = new CharacterLookBook(manifest);
    const options = plain.options(costumeOf("the-rock"), field("ring_attire"));
    expect(options).toHaveLength(128);
    expect(options[37]).toEqual({ value: 37, label: "Style 37" });
  });
});

describe("prettyJson", () => {
  it("keeps small flat values on one line and expands the rest", () => {
    const text = prettyJson({
      name: "TEST",
      attributes: { speed: 2, attack: { head: 1, body: 2 } },
      rivals: ["a", "b"],
      costumes: [{ build: "build-00", hair: { item: "hair-01", colours: ["black"] } }],
    });
    expect(text).toBe(
      [
        "{",
        '  "name": "TEST",',
        '  "attributes": {',
        '    "speed": 2,',
        '    "attack": { "head": 1, "body": 2 }',
        "  },",
        '  "rivals": ["a", "b"],',
        '  "costumes": [',
        "    {",
        '      "build": "build-00",',
        '      "hair": { "item": "hair-01", "colours": ["black"] }',
        "    }",
        "  ]",
        "}",
        "",
      ].join("\n"),
    );
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(JSON.parse(text))));
  });
});
