import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HdModelIndex, SculptedHeadIndex } from "@/content/characterCatalog";
import { CharacterLookBook, decodePngRgba, type WrestlerCostume } from "@/content/characterLook";
import { compactWrestler, expandWrestler } from "@/content/creatorCatalog";
import { readGlbMeshes, type GlbMeshData } from "@/content/glbReader";
import { CharacterComposer } from "@/render/character/CharacterComposer";
import { bareTriangles, collarSkin, headgearPicture, hexRgb, neckVertices, paintHead, tuckedUnder } from "@/render/character/hdSculptedHead";
import { ROOT, catalog, idOf, loadWrestler, manifest } from "./creatorFiles";

/** The sculpted heads, hairstyles and beard written by scripts/build-sculpted-heads.py, and how the HD creator uses them. */

const CREATOR = path.join(ROOT, "public/assets/characters/creator");
const bytes = (src: string) => new Uint8Array(readFileSync(path.join(CREATOR, src)));
const hd = JSON.parse(readFileSync(path.join(CREATOR, "hd-models.json"), "utf8")) as HdModelIndex;
const sculpted = JSON.parse(readFileSync(path.join(CREATOR, "sculpted/heads.json"), "utf8")) as SculptedHeadIndex;
const heads = Object.entries(sculpted.heads).map(([name, spec]) => ({ name, spec, nodes: readGlbMeshes(bytes(spec.src)) }));
const hairstyles = Object.entries({ ...sculpted.hair, ...sculpted.beards }).map(([name, spec]) => ({ name, spec, nodes: readGlbMeshes(bytes(spec.src)) }));
const originalHeads = Object.values(manifest.tables.head.lists).flatMap((shapes) => Object.keys(shapes as object).map((shape) => `original-${shape}`));

/** The bare original head of a shape: its head and face mesh. */
function originalHead(shape: string): GlbMeshData[] {
  const { male, female } = manifest.tables.head.lists as unknown as Record<string, Record<string, Record<string, number[]>>>;
  const models = male[shape]?.["0"] ?? female[shape]["22"];
  return models.map((model) => readGlbMeshes(bytes(hd.models[String(model)].src)).get(hd.models[String(model)].node)!);
}

const key = (p: ArrayLike<number>, v: number) => [0, 1, 2].map((k) => (p[v * 3 + k] * 1e4).toFixed(0)).join();

/** Places on the open edges of some meshes taken together. */
function openEdge(meshes: readonly GlbMeshData[], within: (x: number, y: number) => boolean): Set<string> {
  const uses = new Map<string, number>();
  for (const { positions, indices } of meshes) {
    for (let t = 0; t < indices.length; t += 3) {
      const corners = [0, 1, 2].map((k) => key(positions, indices[t + k]));
      for (let k = 0; k < 3; k += 1) {
        const [a, b] = [corners[k], corners[(k + 1) % 3]].sort();
        if (a !== b) uses.set(`${a} ${b}`, (uses.get(`${a} ${b}`) ?? 0) + 1);
      }
    }
  }
  const out = new Set<string>();
  for (const [edge, count] of uses) {
    if (count !== 1) continue;
    const ends = edge.split(" ");
    if (ends.every((end) => within(Number(end.split(",")[0]) / 1e4, Number(end.split(",")[1]) / 1e4))) ends.forEach((end) => out.add(end));
  }
  return out;
}

describe("sculpted head files", () => {
  const top = (data: GlbMeshData) => Math.max(...data.positions.filter((_, i) => i % 3 === 1));

  it.each([...heads, ...hairstyles])("$name is skinned to the 71 joints", ({ spec, nodes }) => {
    const names = "heads" in spec ? spec.heads : [spec.skin, ...(spec.details ? [spec.details] : [])];
    expect([...nodes.keys()].sort()).toEqual([...names].sort());
    for (const name of names) {
      const { positions, normals, uvs, joints, weights } = nodes.get(name)!;
      const count = positions.length / 3;
      expect(Math.max(...joints!), name).toBeLessThan(71);
      for (let v = 0; v < count; v += 1) {
        const total = weights![v * 4] + weights![v * 4 + 1] + weights![v * 4 + 2] + weights![v * 4 + 3];
        expect(Math.abs(total - 1)).toBeLessThan(1e-3);
        expect(Math.abs(Math.hypot(normals![v * 3], normals![v * 3 + 1], normals![v * 3 + 2]) - 1)).toBeLessThan(1e-2);
      }
      expect(Math.min(...uvs!), name).toBeGreaterThanOrEqual(0);
      expect(Math.max(...uvs!), name).toBeLessThanOrEqual(1);
    }
  });

  it.each(heads)("$name has the size of an HD head", ({ spec, nodes }) => {
    expect(top(nodes.get(spec.skin)!)).toBeGreaterThan(1.72);
    expect(top(nodes.get(spec.skin)!)).toBeLessThan(1.75);
  });

  it("have hair that covers the crown of every head, sculpted or original", () => {
    const crowns = Object.fromEntries([
      ...heads.map(({ name, spec, nodes }) => [name, top(nodes.get(spec.skin)!)]),
      ...originalHeads.map((name) => [name, Math.max(...originalHead(name.replace("original-", "")).map(top))]),
    ]) as Record<string, number>;
    for (const { name, spec, nodes } of hairstyles.filter((style) => style.name in sculpted.hair)) {
      expect([...spec.heads].sort(), name).toEqual(Object.keys(crowns).sort());
      for (const head of spec.heads) {
        expect(top(nodes.get(head)!), `${name} on ${head}`).toBeGreaterThan(crowns[head]);
        expect(top(nodes.get(head)!), `${name} on ${head}`).toBeLessThan(crowns[head] + 0.08);
      }
    }
  });

  it("have a beard around the chin of every original head", () => {
    for (const { spec, nodes } of hairstyles.filter((style) => style.name in sculpted.beards)) {
      expect([...spec.heads].sort()).toEqual([...originalHeads].sort());
      for (const head of spec.heads) {
        const { positions } = nodes.get(head)!;
        const face = originalHead(head.replace("original-", ""))[1].positions;
        const front = (p: Float32Array) => Math.max(...p.filter((_, i) => i % 3 === 2 && p[i - 1] < 1.54));
        expect(top(nodes.get(head)!), head).toBeLessThan(1.68);
        expect(front(positions) - front(face), head).toBeGreaterThan(0);
        expect(front(positions) - front(face), head).toBeLessThan(0.05);
      }
    }
  });

  it("meet every matching-sex body point for point at the collar", () => {
    const { bodySets, femaleFromSet } = manifest.tables;
    const headItems = new Map(
      catalog.byField.get("head_shape")!.options.filter((o) => o.hd).map((o) => [o.hd!, o]),
    );
    const femaleCollar = (x: number, y: number) => Math.abs(x) < 0.12 && y > 1.43 && y < 1.5;
    const maleCollar = (x: number, y: number) => Math.abs(x) < 0.12 && y > 1.455 && y < 1.515;
    const women = Object.entries(bodySets).filter(([set]) => Number(set) >= femaleFromSet);
    const men = Object.entries(bodySets).filter(([set]) => [0, 1, 2, 3, 5].includes(Number(set)));
    expect(women.length).toBeGreaterThan(0);
    expect(men.length).toBeGreaterThan(0);
    const bodyRims = new Map<string, string[]>();
    for (const { name, spec, nodes } of heads) {
      const isFemale = (headItems.get(name)?.value ?? 7) >= 7;
      const collar = isFemale ? femaleCollar : maleCollar;
      const sets = isFemale ? women : men;
      const rim = openEdge([nodes.get(spec.skin)!], collar);
      expect(rim.size, name).toBeGreaterThan(50);
      for (const [set, parts] of sets) {
        if (!bodyRims.has(set)) {
          const body = (parts as number[]).filter(Boolean).map((model) => {
            const entry = hd.models[String(model)];
            return readGlbMeshes(bytes(entry.src)).get(entry.node)!;
          });
          bodyRims.set(set, [...openEdge(body, collar)].sort());
        }
        expect(bodyRims.get(set), `${name} on body set ${set}`).toEqual([...rim].sort());
      }
    }
  });

  it("has pictures and masks of one size", async () => {
    for (const { name, spec } of heads) {
      const [picture, mask] = await Promise.all([decodePngRgba(bytes(spec.texture)), decodePngRgba(bytes(spec.mask))]);
      expect([mask.width, mask.height], name).toEqual([picture.width, picture.height]);
    }
  });
});

describe("the HD creator's look book", () => {
  const book = new CharacterLookBook(manifest, catalog, { hd: true });
  const classic = new CharacterLookBook(manifest, catalog);
  const costume = (id = "trish-stratus") => book.normalise(structuredClone(loadWrestler(id).look.costumes[0]));
  const ids = (from: CharacterLookBook, c: WrestlerCostume, field: string) => from.options(c, from.field(field)!).map((option) => option.partId);
  const choose = (c: WrestlerCostume, field: string, id: string) => {
    const option = catalog.byField.get(field)!.byId.get(id)!;
    book.setValue(c, field, option.value, id);
  };

  it("offers sculpted heads to women, and sculpted hair to everybody, in the HD creator only", () => {
    expect(ids(book, costume(), "head_shape")).toContain("head-superhero");
    expect(ids(book, costume("the-rock"), "head_shape")).not.toContain("head-superhero");
    expect(ids(book, costume(), "hair_type")).toEqual(expect.arrayContaining(["hair-28", "hair-long", "hair-bob-fringe"]));
    expect(ids(book, costume("the-rock"), "hair_type")).toEqual(expect.arrayContaining(["hair-men-long", "hair-men-buns", "hair-men-parted", "hair-men-buzzed"]));
    expect(ids(book, costume("the-rock"), "hair_type")).not.toContain("hair-long");
    expect(ids(book, costume("the-rock"), "facial_hair")).toContain("facial-hair-beard");
    for (const [field, id] of [["head_shape", "head-superhero"], ["hair_type", "hair-long"], ["facial_hair", "facial-hair-beard"]]) {
      expect(ids(classic, costume(), field)).not.toContain(id);
    }
    for (const [field, known] of Object.entries({ head_shape: sculpted.heads, hair_type: { ...sculpted.hair, bald: true }, facial_hair: sculpted.beards })) {
      const items = catalog.byField.get(field)!.options.filter((option) => option.hd);
      expect([...new Set(items.map((item) => item.hd))].sort()).toEqual(Object.keys(known).sort());
    }
  });

  it("gives a sculpted head sculpted hair, and lets every head wear it", () => {
    const c = costume();
    choose(c, "head_shape", "head-generic-01");
    expect(book.part(c, "hair_type")?.hd).toBeTruthy();
    expect(book.part(c, "hair_type")?.hd).not.toBe("bald");
    expect(ids(book, c, "hair_type")).toContain("hair-long");
    expect(ids(book, c, "hair_type")).not.toContain("hair-28");

    choose(c, "hair_type", "hair-buns");
    book.setValue(c, "hair_color", 4);
    expect(book.recipe(c).hd).toEqual({ head: "vpg-female-01", hair: "buns", hairColour: book.swatches.hair[4] });
    choose(c, "head_shape", "head-generic-02");
    expect(book.part(c, "hair_type")?.id).toBe("hair-buns");

    choose(c, "head_shape", "head-08");
    expect(book.recipe(c).hd).toEqual({ hair: "buns", hairColour: book.swatches.hair[4], skull: expect.any(Number) });
    choose(c, "hair_type", "hair-28");
    expect(book.recipe(c).hd).toBeUndefined();
  });

  it("puts sculpted hair and the beard on a bare original head", () => {
    const c = costume("the-rock");
    book.setValue(c, "front_hair", 3);
    choose(c, "hair_type", "hair-men-long");
    choose(c, "facial_hair", "facial-hair-beard");
    const { hd: look, plan, dressed, record } = book.recipe(c);
    expect(look).toMatchObject({ hair: "long", beard: "beard", skull: dressed.find((entry) => entry.slot === 5)!.model });
    expect([plan.layers.hair, plan.frontHair, plan.facial]).toEqual([[], null, null]);
    const bare = (manifest.tables.head.lists as unknown as { male: number[][][] }).male[record.head_shape][0];
    expect([5, 20].map((slot) => dressed.find((entry) => entry.slot === slot)!.model)).toEqual(bare);
    expect(["face_number", "front_hair", "facial_hair"].map((name) => book.builtIn(c, name))).toEqual([null, "hairstyle", null]);

    book.setValue(c, "masks_etc", 5);
    expect(book.recipe(c).hd).toEqual({ hair: "long", hairColour: expect.any(String), skull: expect.any(Number) });
    expect(classic.recipe(c).hd).toBeUndefined();
  });

  it("copies a look field by field in any order", () => {
    const from = costume();
    choose(from, "head_shape", "head-superhero");
    choose(from, "hair_type", "hair-buzzed");
    for (const fields of [["head_shape", "hair_type"], ["hair_type", "head_shape"]]) {
      const to = costume("lita");
      for (const name of fields) book.setValue(to, name, book.value(from, name), book.part(from, name)?.id);
      expect(book.recipe(to).hd).toMatchObject({ head: "superhero-female", hair: "buzzed" });
    }
  });

  it("leaves out what is painted on the original heads, and says why a mask needs one", () => {
    const c = costume();
    expect(book.builtIn(c, "face_number")).toBeNull();
    choose(c, "head_shape", "head-superhero");
    expect(["face_number", "front_hair", "facial_hair", "hats_caps"].map((name) => book.builtIn(c, name))).toEqual(["head", "head", "head", null]);
    expect(book.recipe(c).plan.layers.hair).toEqual([]);
    expect(book.recipe(c).notes.join()).not.toContain("mask");

    book.setValue(c, "masks_etc", 5);
    expect(book.recipe(c).hd?.head).toBeUndefined();
    expect(book.recipe(c).hd?.hair).toBeTruthy();
    expect(book.recipe(c).notes.join()).toContain("mask");
    expect(book.builtIn(c, "face_number")).toBeNull();
  });

  it("shows the look of its pack in the classic creator", () => {
    const c = costume();
    choose(c, "head_shape", "head-superhero");
    const recipe = classic.recipe(c);
    expect(recipe.hd).toBeUndefined();
    expect(recipe.record.head_shape).toBe(catalog.byField.get("head_shape")!.byId.get("head-superhero")!.value);
    expect(recipe.dressed.some((entry) => entry.slot === 5 && entry.model)).toBe(true);
  });

  it("survives a wrestler file", () => {
    const doc = structuredClone(loadWrestler("trish-stratus"));
    choose(doc.look.costumes[0], "head_shape", "head-generic-02");
    choose(doc.look.costumes[0], "hair_type", "hair-bob-parted");
    const file = compactWrestler(doc, catalog, (entry) => book.record(entry), idOf);
    expect(file.costumes[0]).toMatchObject({ head: "head-generic-02" });
    const back = expandWrestler(doc.id, file, catalog);
    expect(book.recipe(back.look.costumes[0]).hd).toMatchObject({ head: "vpg-female-02", hair: "bob-parted" });
  });
});

describe("colouring", () => {
  const paint = { skin: hexRgb("#6f5546"), hair: hexRgb("#402010"), paintedSkin: hexRgb("#deaa8c"), grey: 128 };

  it("turns painted skin and grey hair into the wrestler's colours and leaves eyes alone", () => {
    const picture = { width: 3, height: 1, rgba: new Uint8ClampedArray([222, 170, 140, 255, 128, 128, 128, 200, 10, 90, 200, 255]) };
    const mask = { width: 3, height: 1, rgba: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 0, 255]) };
    expect([...paintHead(picture, mask, paint)]).toEqual([111, 85, 70, 255, 64, 32, 16, 200, 10, 90, 200, 255]);
    expect([...paintHead(picture, null, paint)].slice(4, 8)).toEqual([64, 32, 16, 200]);
  });

  it("takes the skin colour the body really has at the collar", () => {
    const skin = [200, 150, 120] as const;
    const part = (colour: number[], y: number) => ({
      data: { positions: new Float32Array(Array.from({ length: 10 }, (_, v) => [v * 0.01, y, 0]).flat()), uvs: new Float32Array(20) },
      tile: { width: 1, height: 1, rgba: new Uint8ClampedArray([...colour, 255]) },
      wrap: ["repeat", "repeat"] as const,
    });
    expect(collarSkin([part([190, 140, 110], 1.45)], [...skin])).toEqual([190, 140, 110]);
    expect(collarSkin([part([190, 140, 110], 1.2)], [...skin])).toEqual(skin);
    expect(collarSkin([part([20, 20, 200], 1.45)], [...skin])).toEqual(skin);
    expect([...neckVertices([0, 1.45, 0, 0, 1.6, 0])]).toEqual([1, 0]);
  });
});

describe("hats on sculpted heads", () => {
  const composer = new CharacterComposer(manifest, async (src) => bytes(src));
  const book = new CharacterLookBook(manifest, catalog, { hd: true });
  const plan = (hat: number) => {
    const c = book.normalise(structuredClone(loadWrestler("trish-stratus").look.costumes[0]));
    book.setValue(c, "head_shape", 7, "head-superhero");
    book.setValue(c, "hats_caps", hat);
    return book.recipe(c).plan;
  };

  it("lifts a cap that is painted on the original face, and nothing else of that face", async () => {
    const bandana = plan(4);
    const [worn, bare] = await Promise.all([composer.compose(bandana), composer.compose({ ...bandana, layers: { ...bandana.layers, hats: [] } })]);
    const picture = headgearPicture(worn.tiles[20], bare.tiles[20])!;
    const { indices } = worn.tiles[20];
    const share = picture.filter((value, i) => i % 4 === 3 && value > 127).length / (picture.length / 4);
    const changed = indices.filter((index, i) => index !== bare.tiles[20].indices[i]).length / indices.length;
    expect(share).toBeGreaterThan(0.2);
    expect(Math.abs(share - changed)).toBeLessThan(0.02);
    expect(headgearPicture(bare.tiles[20], bare.tiles[20])).toBeNull();
  });

  /** A closed ball of `radius` around the middle of the head, or its upper part. */
  const ball = (radius: number, from = -Math.PI / 2) => {
    const [rows, columns] = [24, 48];
    const positions: number[] = [];
    const indices: number[] = [];
    for (let r = 0; r <= rows; r += 1) {
      const up = Math.PI / 2 - ((Math.PI / 2 - from) * r) / rows;
      for (let c = 0; c < columns; c += 1) {
        const turn = (c / columns) * 2 * Math.PI;
        positions.push(radius * Math.cos(up) * Math.sin(turn), 1.64 + radius * Math.sin(up), -0.012 + radius * Math.cos(up) * Math.cos(turn));
        if (r === rows) continue;
        const [a, b] = [r * columns + c, r * columns + ((c + 1) % columns)];
        indices.push(a, b, a + columns, b, b + columns, a + columns);
      }
    }
    return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
  };
  const far = (p: Float32Array) => Array.from({ length: p.length / 3 }, (_, v) => Math.hypot(p[v * 3], p[v * 3 + 1] - 1.64, p[v * 3 + 2] + 0.012));
  const cap = (alpha: number) => {
    const shape = ball(0.1, 0);
    return { ...shape, uvs: new Float32Array((shape.positions.length / 3) * 2), rgba: [0, 0, 0, alpha], width: 1, height: 1 };
  };

  it("keeps skin inside hair and hair inside the hat, and lets go of both below it", () => {
    const [head, hair] = [ball(0.11), ball(0.14)];
    const fitted = tuckedUnder([cap(255)], head, hair);
    const [skinFar, hairFar] = [far(fitted.head), far(fitted.hair!)];
    const height = (v: number) => (hair.positions[v * 3 + 1] - 1.64) / 0.14;
    hairFar.forEach((value, v) => {
      expect(skinFar[v]).toBeLessThan(value);
      if (height(v) > 0.02) expect(value).toBeLessThan(0.1);
      if (height(v) < -0.6) expect(value).toBeCloseTo(0.14, 4);
      if (height(v) < -0.95) expect(skinFar[v]).toBeCloseTo(0.11, 4);
    });
  });

  it("leaves a head as it is where the hat is painted on it, and hides the hair below", () => {
    const [head, hair] = [ball(0.1), ball(0.14)];
    const fitted = tuckedUnder([{ ...cap(255), painted: true }], head, hair);
    head.positions.forEach((value, i) => {
      if (head.positions[i - (i % 3) + 1] > 1.66) expect(fitted.head[i]).toBeCloseTo(value, 6);
    });
    far(fitted.hair!).forEach((value, v) => {
      expect(value).toBeGreaterThan(0.08);
      if (hair.positions[v * 3 + 1] > 1.645) expect(value).toBeLessThan(0.1);
    });
  });

  it("shrinks a hat's own larger head to the one the hair was made for", () => {
    const [head, hair, skull] = [ball(0.13), ball(0.12), ball(0.1)];
    const fitted = tuckedUnder([cap(0)], head, hair, skull);
    far(fitted.head).forEach((value, v) => {
      if (head.positions[v * 3 + 1] > 1.55) expect(value).toBeLessThan(0.1001);
    });
  });

  it("makes room for a hat over a head with original hair", () => {
    const head = ball(0.11);
    const fitted = tuckedUnder([cap(255)], head, null);
    expect(fitted.hair).toBeNull();
    far(fitted.head).forEach((value, v) => {
      if (head.positions[v * 3 + 1] > 1.645) expect(value).toBeLessThan(0.1);
      if (head.positions[v * 3 + 1] < 1.55) expect(value).toBeCloseTo(0.11, 4);
    });
  });

  it("leaves out what is wholly under a hat, but not what one sees when looking in", () => {
    const head = ball(0.09);
    const highest = (indices: ArrayLike<number>) => Math.max(...Array.from(indices, (v) => head.positions[v * 3 + 1]));
    const kept = bareTriangles(head, [cap(255)]);
    const below = head.indices.filter((v) => head.positions[v * 3 + 1] < 1.65).length;
    expect(highest(kept)).toBeLessThan(1.68);
    expect(kept.filter((v) => head.positions[v * 3 + 1] < 1.65)).toHaveLength(below);
    expect(bareTriangles(head, [cap(0)])).toEqual(head.indices);
  });

  it("ignores the see-through parts of a hat", () => {
    const [head, hair] = [ball(0.11), ball(0.14)];
    const fitted = tuckedUnder([cap(0)], head, hair);
    expect(far(fitted.head).every((value) => Math.abs(value - 0.11) < 1e-4)).toBe(true);
    expect(far(fitted.hair!).every((value) => Math.abs(value - 0.14) < 1e-4)).toBe(true);
  });
});
