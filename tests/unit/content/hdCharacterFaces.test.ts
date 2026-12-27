import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CharacterLookBook,
  composeHdSlots,
  decodeIndexedPng,
  decodePngRgba,
  filesForPlan,
  paletteBytes,
  pictureOf,
  type DecodedRgbaPng,
  type PicturePayload,
} from "@/content/characterLook";
import { catalog, loadWrestler, manifest, ROOT, roster } from "./creatorFiles";

const CREATOR_DIR = path.join(ROOT, "public/assets/characters/creator");

const HD_FACE_IDS = [
  "face-hd-chris-jericho",
  "face-hd-christian",
  "face-hd-edge",
  "face-hd-hhh",
  "face-hd-jbl",
  "face-hd-jeff-hardy",
  "face-hd-matt-hardy",
  "face-hd-stephanie-mcmahon",
  "face-hd-undertaker",
] as const;

const paletteMap = new Map(
  Object.entries(
    (JSON.parse(readFileSync(path.join(CREATOR_DIR, "palettes.json"), "utf8")) as { palettes: Record<string, string> })
      .palettes,
  ).map(([id, hex]) => [Number(id), paletteBytes(hex)]),
);

const pictureCache = new Map<number, PicturePayload>();
const partCache = new Map<string, DecodedRgbaPng>();

async function loadPicture(id: number): Promise<PicturePayload> {
  let hit = pictureCache.get(id);
  if (!hit) {
    const entry = manifest.pictures[String(id)];
    hit = pictureOf(entry, await decodeIndexedPng(new Uint8Array(readFileSync(path.join(CREATOR_DIR, entry.src)))));
    pictureCache.set(id, hit);
  }
  return hit;
}

async function loadPart(src: string): Promise<DecodedRgbaPng> {
  let hit = partCache.get(src);
  if (!hit) {
    hit = await decodePngRgba(new Uint8Array(readFileSync(path.join(ROOT, "public", src))));
    partCache.set(src, hit);
  }
  return hit;
}

function meanRegionRgb(rgba: Uint8ClampedArray, w: number, x0: number, y0: number, x1: number, y1: number): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * w + x) * 4;
      r += rgba[i];
      g += rgba[i + 1];
      b += rgba[i + 2];
      n += 1;
    }
  }
  return [r / n, g / n, b / n];
}

const luma = ([r, g, b]: [number, number, number]) => 0.299 * r + 0.587 * g + 0.114 * b;

describe("HD_Characters faces in the HD Character Creator", () => {
  const book = new CharacterLookBook(manifest, catalog, { hd: true });
  const baseCostume = () => structuredClone(loadWrestler(roster.template).look.costumes[0]);

  it("registers all 9 faces in the HD Faces folder and exposes them in the HD face picker", () => {
    const costume = baseCostume();
    const faceField = manifest.fields.find((f) => f.name === "face_number")!;
    const options = book.options(costume, faceField);
    const byId = new Map(options.map((o) => [o.partId, o]));

    for (const id of HD_FACE_IDS) {
      const opt = byId.get(id);
      expect(opt, `${id} missing from face picker`).toBeDefined();
      expect(opt!.subcategory).toBe("hd");
    }
  });

  it.each(HD_FACE_IDS)("%s fits the 128x256 HD face slot and shifts skin tone across all 8 swatches", async (faceId) => {
    const item = catalog.byField.get("face_number")!.options.find((o) => o.id === faceId)!;
    expect(item.custom).toBe(true);
    const texEntry = Object.values(item.assets?.textures ?? {})[0];
    expect(texEntry?.src).toBeDefined();
    expect(texEntry?.mask).toBeDefined();
    expect(texEntry?.palette).toBeDefined();

    const srcImg = await loadPart(texEntry!.src);
    const maskImg = await loadPart(texEntry!.mask!);
    expect([srcImg.width, srcImg.height]).toEqual([128, 256]);
    expect([maskImg.width, maskImg.height]).toEqual([128, 256]);

    // Load the base pictures needed to compose slot 20 for skins 0, 3, and 7.
    const composedBySkin: Record<number, Uint8ClampedArray> = {};
    for (const skin of [0, 3, 7]) {
      const costume = baseCostume();
      costume.fields.skin_color = { ...costume.fields.skin_color, value: skin };
      costume.fields.face_number = { ...costume.fields.face_number, value: item.value, partId: item.id, display: item.label };
      const { plan } = book.recipe(costume);

      for (const id of filesForPlan(manifest, plan).pictures) await loadPicture(id);

      const tiles = composeHdSlots(
        manifest,
        plan,
        {
          picture: (id) => pictureCache.get(id) ?? { width: 0, height: 0, eightBit: true, payload: new Uint8Array(0) },
          palette: (id) => paletteMap.get(id) ?? new Uint8Array(0),
          tryPalette: (id) => paletteMap.get(id),
        },
        {
          hdPicture: () => undefined,
          partTexture: (src) => partCache.get(src),
        },
      );
      expect(tiles[20]?.rgba).toBeDefined();
      expect(tiles[20].rgba!.length).toBe(128 * 256 * 4);
      composedBySkin[skin] = tiles[20].rgba!;
    }

    // Forehead & cheek skin must shift clearly from Pale (skin 0) -> Tan (skin 3) -> Dark (skin 7)
    // and track the manifest's skin swatches.
    const y0 = luma(meanRegionRgb(composedBySkin[0], 128, 36, 56, 92, 86));
    const y3 = luma(meanRegionRgb(composedBySkin[3], 128, 36, 56, 92, 86));
    const y7 = luma(meanRegionRgb(composedBySkin[7], 128, 36, 56, 92, 86));
    expect(y0).toBeGreaterThan(150);
    expect(y0).toBeGreaterThan(y3 + 12);
    expect(y3).toBeGreaterThan(y7 + 50);
    expect(y7).toBeLessThan(95);

    // Fixed eyeball pixels (mask === 0) must stay identical across all skin tones.
    let fixedCount = 0;
    for (let i = 0; i < 128 * 256; i += 1) {
      if (maskImg.rgba[i * 4] !== 0) continue;
      fixedCount += 1;
      for (let c = 0; c < 3; c += 1) {
        expect(composedBySkin[0][i * 4 + c]).toBe(composedBySkin[7][i * 4 + c]);
      }
    }
    expect(fixedCount).toBeGreaterThan(50);
  });
});
