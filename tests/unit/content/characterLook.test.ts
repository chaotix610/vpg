import { readFileSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  CharacterLookBook,
  composeSlots,
  decodeIndexedPng,
  decodePngRgba,
  dressedSlots,
  filesForPlan,
  heightInches,
  heightScaleFor,
  heightText,
  paletteBytes,
  paintPartTexture,
  pictureOf,
  planCostume,
  rgba5551,
  tileRgba,
  weightPounds,
  weightText,
  type PicturePayload,
} from "@/content/characterLook";
import { CharacterComposer } from "@/render/character/CharacterComposer";
import { loadWrestler, manifest } from "./creatorFiles";

const CREATOR_ROOT = path.resolve(import.meta.dirname, "../../../public/assets/characters/creator");

const creatorBytes = async (src: string): Promise<Uint8Array> =>
  new Uint8Array(readFileSync(path.join(CREATOR_ROOT, src)));

const palettesJson = JSON.parse(readFileSync(path.join(CREATOR_ROOT, "palettes.json"), "utf8")) as {
  palettes: Record<string, string>;
};

describe("character look planning & tile composition", () => {
  it("recolours both mask channels independently and preserves unmasked artwork and alpha", () => {
    const art = new Uint8ClampedArray([119, 119, 119, 255, 119, 119, 119, 144, 80, 160, 40, 255]);
    const mask = new Uint8ClampedArray([1, 1, 1, 255, 2, 2, 2, 255, 0, 0, 0, 255]);
    const source = { width: 3, height: 1, rgba: art };
    const remap = { width: 3, height: 1, rgba: mask };
    const texture = {
      src: "art", mask: "mask",
      palette: {
        1: { channel: "colour1" as const, shade: 8, source: "#777777" },
        2: { channel: "colour2" as const, shade: 8, source: "#777777" },
      },
    };
    const store = { partTexture: (name: string) => name === "art" ? source : remap };
    const paint = (colours: [number, number]) => {
      const buffer = new Uint8ClampedArray(art.length);
      expect(paintPartTexture(manifest, store, texture, buffer, 3, 1, colours, new Uint16Array())).toBe(true);
      return buffer;
    };
    expect(paint([0, 0])).toEqual(art);
    const red = paint([3, 0]);
    const blue = paint([0, 4]);
    const both = paint([3, 4]);
    expect(red.subarray(0, 3)).not.toEqual(art.subarray(0, 3));
    expect(blue.subarray(4, 7)).not.toEqual(art.subarray(4, 7));
    expect(both.subarray(0, 4)).toEqual(red.subarray(0, 4));
    expect(both.subarray(4, 8)).toEqual(blue.subarray(4, 8));
    expect(both[7]).toBe(144);
    expect(both.subarray(8)).toEqual(art.subarray(8));
    texture.palette[1].shade = 0;
    const dark = paint([3, 0]);
    texture.palette[1].shade = 15;
    expect(paint([3, 0])[0]).toBeGreaterThan(dark[0]);
  });

  it("formats heights, weights, and visual height scales", () => {
    expect(heightText(13)).toBe(`6'1"`);
    expect(heightText(38)).toBe("tall");
    expect(heightInches(13)).toBe(73);
    expect(heightScaleFor(13)).toBeCloseTo(1, 5);
    expect(heightScaleFor(0)).toBeCloseTo(0.8219, 3);
    expect(heightScaleFor(35)).toBe(1.25);

    expect(weightText(140)).toBe("240 lb");
    expect(weightText(501)).toBe("heavy");
    expect(weightPounds(140)).toBe(240);
    expect(weightPounds(502)).toBe(380);
  });

  it("enforces women's default top rule and clamps male/female head & hair ranges", () => {
    const look = new CharacterLookBook(manifest);
    const doc = loadWrestler("default");
    const costume = look.normalise(structuredClone(doc.look.costumes[0]));

    // Find a women's build type
    const femaleBuild = manifest.tables.typeToSet.findIndex((set) => set >= manifest.tables.femaleFromSet);
    expect(femaleBuild).toBeGreaterThanOrEqual(0);

    look.setValue(costume, "body_type", femaleBuild);
    look.setValue(costume, "upper_attire", 0);
    expect(costume.female).toBe(true);

    const recipe = look.recipe(costume, { entrance: false });
    expect(recipe.female).toBe(true);
    expect(recipe.plan.upper).toBe(manifest.rules.womenUpperDefault);
    expect(recipe.notes.some((n) => n.includes(`style ${manifest.rules.womenUpperDefault}`))).toBe(true);

    // Switching back to male build clamps head_shape and hair_type back into male ranges
    look.setValue(costume, "body_type", 0);
    expect(costume.female).toBe(false);
    const [headMin, headMax] = look.range(costume, look.field("head_shape")!);
    expect(look.value(costume, "head_shape")).toBeGreaterThanOrEqual(headMin);
    expect(look.value(costume, "head_shape")).toBeLessThanOrEqual(headMax);
  });

  it("plans and composes real indexed-PNG slot tiles for bundled wrestlers", async () => {
    const look = new CharacterLookBook(manifest);
    const rock = loadWrestler("the-rock");
    const costume = look.normalise(structuredClone(rock.look.costumes[0]));
    const plan = planCostume(manifest, look.record(costume), { entrance: false });
    const dressed = dressedSlots(manifest, plan);

    expect(dressed.length).toBeGreaterThanOrEqual(18);

    const needed = filesForPlan(manifest, plan);
    expect(needed.pictures.length).toBeGreaterThan(0);
    expect(needed.palettes.length).toBeGreaterThan(0);

    const pictures = new Map<number, PicturePayload>();
    for (const id of needed.pictures) {
      const entry = manifest.pictures[String(id)];
      expect(entry, `manifest picture ${id}`).toBeDefined();
      const pngBytes = new Uint8Array(readFileSync(path.join(CREATOR_ROOT, entry.src)));
      pictures.set(id, pictureOf(entry, await decodeIndexedPng(pngBytes)));
    }
    const palettes = new Map<number, Uint8Array>();
    for (const id of needed.palettes) {
      const hex = palettesJson.palettes[String(id)];
      expect(hex, `palette ${id}`).toBeDefined();
      palettes.set(id, paletteBytes(hex));
    }

    const tiles = composeSlots(manifest, plan, {
      picture: (id) => pictures.get(id)!,
      palette: (id) => palettes.get(id)!,
    });

    // Every dressed slot should have a composed RGBA tile with visible pixels
    for (const entry of dressed) {
      const tile = tiles[entry.slot];
      expect(tile, `composed tile for slot ${entry.slot}`).toBeDefined();
      const rgba = tileRgba(tile);
      expect(rgba.length).toBe(tile.width * tile.height * 4);
      let opaque = 0;
      for (let i = 3; i < rgba.length; i += 4) if (rgba[i] === 255) opaque += 1;
      expect(opaque).toBeGreaterThan(0);
    }
  });

  it("widens N64 RGBA5551 words accurately", () => {
    // Opaque white: 0xFFFF -> 0xFFFFFFFF
    expect(rgba5551(0xffff)).toBe(0xffffffff);
    // Transparent black: 0x0000 -> 0x00000000
    expect(rgba5551(0x0000)).toBe(0x00000000);
    // Opaque pure red: (31 << 11) | 1 = 0xF801 -> 0xFF0000FF
    expect(rgba5551(0xf801)).toBe(0xff0000ff);
  });

  it("decodes 1/2/4/8-bit indexed (PLTE+tRNS) and truecolour RGB/RGBA PNGs", async () => {
    const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
      for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      return value;
    });
    const chunk = (type: string, body: Uint8Array) => {
      const out = new Uint8Array(body.length + 12);
      const view = new DataView(out.buffer);
      view.setUint32(0, body.length);
      out.set(Buffer.from(type, "ascii"), 4);
      out.set(body, 8);
      let crc = 0xffffffff;
      for (const byte of out.subarray(4, 8 + body.length)) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
      view.setUint32(8 + body.length, crc ^ 0xffffffff);
      return out;
    };
    const buildPng = (
      w: number,
      h: number,
      depth: number,
      colorType: number,
      scanlines: Uint8Array,
      plte?: number[],
      trns?: number[],
    ) => {
      const ihdr = new Uint8Array(13);
      const view = new DataView(ihdr.buffer);
      view.setUint32(0, w);
      view.setUint32(4, h);
      ihdr[8] = depth;
      ihdr[9] = colorType;
      const chunks = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr)];
      if (plte) chunks.push(chunk("PLTE", Uint8Array.from(plte)));
      if (trns) chunks.push(chunk("tRNS", Uint8Array.from(trns)));
      chunks.push(chunk("IDAT", Uint8Array.from(deflateSync(scanlines))));
      chunks.push(chunk("IEND", new Uint8Array()));
      return Buffer.concat(chunks);
    };

    const p1 = await decodePngRgba(buildPng(2, 1, 1, 3, Uint8Array.from([0, 0x40]), [0, 0, 0, 20, 200, 30], [0, 255]));
    expect(Array.from(p1.rgba)).toEqual([0, 0, 0, 0, 20, 200, 30, 255]);

    const p2 = await decodePngRgba(
      buildPng(4, 1, 2, 3, Uint8Array.from([0, 0b00_01_10_11]), [0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255], [0]),
    );
    expect(Array.from(p2.rgba)).toEqual([0, 0, 0, 0, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);

    const p4 = await decodePngRgba(
      buildPng(2, 1, 4, 3, Uint8Array.from([0, 0x12]), [0, 0, 0, 10, 20, 30, 40, 50, 60], [0, 255]),
    );
    expect(Array.from(p4.rgba)).toEqual([10, 20, 30, 255, 40, 50, 60, 255]);

    const p8 = await decodePngRgba(buildPng(2, 1, 8, 3, Uint8Array.from([1, 2, 0]), [0, 0, 0, 1, 2, 3, 11, 22, 33], [0, 100]));
    expect(Array.from(p8.rgba)).toEqual([11, 22, 33, 255, 11, 22, 33, 255]);

    const prgb = await decodePngRgba(buildPng(1, 1, 8, 2, Uint8Array.from([0, 9, 80, 70])));
    expect(Array.from(prgb.rgba)).toEqual([9, 80, 70, 255]);

    const prgba = await decodePngRgba(buildPng(1, 1, 8, 6, Uint8Array.from([0, 9, 80, 70, 128])));
    expect(Array.from(prgba.rgba)).toEqual([9, 80, 70, 128]);
  });

  it("composes 4x HD tiles across wrestlers while preserving logical dimensions and recoloring dynamically", async () => {
    expect(manifest.hd).toMatchObject({ scale: 4, dir: "textures-hd", count: Object.keys(manifest.pictures).length });
    const composer = new CharacterComposer(manifest, creatorBytes);
    const look = new CharacterLookBook(manifest);

    for (const wid of ["steve-austin", "the-rock", "kane", "trish-stratus", "default"]) {
      const wrestler = loadWrestler(wid);
      const costume = look.normalise(structuredClone(wrestler.look.costumes[0]));
      const recipe = look.recipe(costume, { entrance: false });
      const { tiles, problems } = await composer.compose(recipe.plan);
      expect(problems).toEqual([]);
      expect(recipe.dressed.length).toBeGreaterThanOrEqual(18);
      for (const entry of recipe.dressed) {
        const tile = tiles[entry.slot];
        expect(tile, `HD tile for ${wid} slot ${entry.slot}`).toBeDefined();
        expect(tile.pixelWidth).toBe(tile.width * 4);
        expect(tile.pixelHeight).toBe(tile.height * 4);
        expect(tile.rgba.length).toBe(tile.pixelWidth! * tile.pixelHeight! * 4);
      }
      // Neck 8042 is synthesized at 32x32 (logical 8x8) and face at 128x256 (logical 32x64)
      expect(tiles[4]).toMatchObject({ width: 8, height: 8, pixelWidth: 32, pixelHeight: 32 });
      expect(tiles[20]).toMatchObject({ width: 32, height: 64, pixelWidth: 128, pixelHeight: 256 });
    }

    // Verify dynamic recoloring shifts skin & upper attire pixels in 4x HD space
    const austin = loadWrestler("steve-austin");
    const baseCostume = look.normalise(structuredClone(austin.look.costumes[0]));
    const baseTiles = (await composer.compose(look.recipe(baseCostume).plan)).tiles;

    const recoloredCostume = structuredClone(baseCostume);
    look.setValue(recoloredCostume, "skin_color", 6);
    look.setValue(recoloredCostume, "upper_attire", 35);
    look.setValue(recoloredCostume, "upper_attire_color_1", 12);
    const recoloredTiles = (await composer.compose(look.recipe(recoloredCostume).plan)).tiles;

    const faceBase = baseTiles[20];
    const faceRecolored = recoloredTiles[20];
    let faceDiff = 0;
    for (let i = 0; i < faceBase.rgba.length; i += 4) {
      if (faceBase.rgba[i] !== faceRecolored.rgba[i] || faceBase.rgba[i + 1] !== faceRecolored.rgba[i + 1]) {
        faceDiff += 1;
      }
    }
    expect(faceDiff).toBeGreaterThan(1000);

    const torsoBase = baseTiles[3];
    const torsoRecolored = recoloredTiles[3];
    let upperDiff = 0;
    for (let i = 0; i < torsoBase.rgba.length; i += 4) {
      if (torsoBase.rgba[i] !== torsoRecolored.rgba[i] || torsoBase.rgba[i + 2] !== torsoRecolored.rgba[i + 2]) {
        upperDiff += 1;
      }
    }
    expect(upperDiff).toBeGreaterThan(2000);
  });

  it("matches The Rock upper-leg 4x HD skin tone to his 1x N64 palette and surrounding limbs", async () => {
    expect(manifest.pictures["10728"]?.hd).toMatchObject({ source: "extracted", baseSkin: 4 });

    const rock = loadWrestler("the-rock");
    const look = new CharacterLookBook(manifest);
    const costume = look.normalise(structuredClone(rock.look.costumes[0]));
    const recipe = look.recipe(costume, { entrance: false });
    const needed = filesForPlan(manifest, recipe.plan);

    const palettes = new Map(
      Object.entries(palettesJson.palettes).map(([id, hex]) => [Number(id), paletteBytes(hex)]),
    );
    const pics = new Map(
      await Promise.all(
        needed.pictures.map(async (id) => {
          const entry = manifest.pictures[String(id)]!;
          return [id, pictureOf(entry, await decodeIndexedPng(await creatorBytes(entry.src)))] as const;
        }),
      ),
    );
    const tiles1x = composeSlots(manifest, recipe.plan, {
      picture: (id) => pics.get(id)!,
      palette: (id) => palettes.get(id)!,
    });
    const { tiles: tiles4x, problems } = await new CharacterComposer(manifest, creatorBytes).compose(recipe.plan);
    expect(problems).toEqual([]);

    const meanSkinRgb = (slot: number) => {
      const t1 = tiles1x[slot]!;
      const t4 = tiles4x[slot]!;
      const rgba1 = tileRgba(t1);
      const w4 = t4.pixelWidth ?? t4.width;
      let r1 = 0;
      let g1 = 0;
      let b1 = 0;
      let n1 = 0;
      let r4 = 0;
      let g4 = 0;
      let b4 = 0;
      let n4 = 0;
      for (let y = 0; y < t1.height; y += 1) {
        for (let x = 0; x < t1.width; x += 1) {
          const idx = t1.indices[y * t1.width + x];
          if (idx <= 0 || idx >= 16) continue;
          const off1 = (y * t1.width + x) * 4;
          if (rgba1[off1 + 3] > 128) {
            r1 += rgba1[off1];
            g1 += rgba1[off1 + 1];
            b1 += rgba1[off1 + 2];
            n1 += 1;
          }
          for (let dy = 0; dy < 4; dy += 1) {
            for (let dx = 0; dx < 4; dx += 1) {
              const off4 = ((y * 4 + dy) * w4 + (x * 4 + dx)) * 4;
              if (t4.rgba[off4 + 3] > 128) {
                r4 += t4.rgba[off4];
                g4 += t4.rgba[off4 + 1];
                b4 += t4.rgba[off4 + 2];
                n4 += 1;
              }
            }
          }
        }
      }
      return {
        rgb1: [r1 / n1, g1 / n1, b1 / n1] as const,
        rgb4: [r4 / n4, g4 / n4, b4 / n4] as const,
      };
    };

    const dist = (a: readonly [number, number, number], b: readonly [number, number, number]) =>
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

    const leftUpper = meanSkinRgb(7);
    const rightUpper = meanSkinRgb(14);
    const leftLower = meanSkinRgb(6);
    const leftUpperArm = meanSkinRgb(12);

    expect(dist(leftUpper.rgb4, leftUpper.rgb1)).toBeLessThan(15);
    expect(dist(rightUpper.rgb4, rightUpper.rgb1)).toBeLessThan(15);
    expect(dist(leftUpper.rgb4, leftLower.rgb4)).toBeLessThan(20);
    expect(dist(leftUpper.rgb4, leftUpperArm.rgb4)).toBeLessThan(20);
  });
});
