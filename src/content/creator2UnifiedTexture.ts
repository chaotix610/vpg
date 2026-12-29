/**
 * 512x512 texture stacks for the unified body and head of HD Character Creator 2.
 * Planning and blending are pure, so they are tested in Node; `creator2UnifiedStore.ts`
 * supplies the pictures.
 */

import { dyePixels, tintEyePixels, tintSkinPixels, type ComposedCreator2Image } from "./creator2Data";
import type { Creator2State } from "./creator2Types";
import type { UnifiedFileEntry, UnifiedManifest, UnifiedSurface } from "./creator2Unified";
import type { PixelImage } from "./creator2UnifiedStore";

export const UNIFIED_CANVAS = 512;

export interface UnifiedTextureLayer {
  file: string;
  tint: "none" | "skin" | "hair" | "dye" | "iris";
  color: string | null;
}

export type UnifiedPaintState = Pick<Creator2State, "skin" | "eyeColor" | "hairColor" | "inkOver" | "unified">;

/** Clothing painted on the skin, from the lowest layer to the highest. */
export const UNIFIED_LAYER_ORDER: readonly string[] = [
  "ring_attire",
  "upper_body",
  "feet",
  "knee_pad",
  "elbow_pad",
  "wristband",
  "gloves",
];

function fileOf(list: readonly UnifiedFileEntry[], id: string): string | undefined {
  return id ? list.find((e) => e.id === id)?.file : undefined;
}

/** The picture stack for one surface of the base meshes. Only skin sees the skin colour, only irises the eye colour. */
export function planUnifiedLayers(
  part: "body" | "head",
  surface: UnifiedSurface,
  state: UnifiedPaintState,
  manifest: UnifiedManifest,
): UnifiedTextureLayer[] {
  const u = state.unified;
  if (surface === "eyes") return [{ file: manifest.textures.eyes, tint: "iris", color: state.eyeColor }];
  if (surface === "teeth") return [{ file: manifest.textures.teeth, tint: "none", color: null }];
  if (!u) return [];

  const out: UnifiedTextureLayer[] = [];
  const add = (file: string | undefined, tint: UnifiedTextureLayer["tint"], color: string | null) => {
    if (file) out.push({ file, tint, color });
  };

  const isFemale = u.sex === "female";

  if (part === "head") {
    const defaultHead = (isFemale && manifest.textures.headSkinFemale) || manifest.textures.headSkin;
    add(fileOf(manifest.faces, u.face) ?? defaultHead, "skin", state.skin);
    if (u.hair) add(fileOf(manifest.hairlines, u.hairline), "hair", state.hairColor);
    add(fileOf(manifest.facialHair, u.facialHair), "hair", state.hairColor);
    return out;
  }

  const defaultBody = (isFemale && manifest.textures.bodySkinFemale) || manifest.textures.bodySkin;
  add(defaultBody, "skin", state.skin);
  const ink = () => u.tattoos.forEach((id) => add(fileOf(manifest.tattoos, id), "none", null));
  const rank = (category: string) => {
    const at = UNIFIED_LAYER_ORDER.indexOf(category);
    return at < 0 ? UNIFIED_LAYER_ORDER.length : at;
  };
  if (!state.inkOver) ink();
  u.layers
    .flatMap((pick) => {
      const entry = manifest.clothingLayers.find((e) => e.id === pick.id);
      return entry ? [{ entry, pick }] : [];
    })
    .sort((a, b) => rank(a.entry.category) - rank(b.entry.category))
    .forEach(({ entry, pick }) => add(entry.file, "dye", entry.dyeable === false ? null : pick.color));
  if (state.inkOver) ink();
  return out;
}

/** Dye the garment's main hue; cloth without one (white, grey, black) is dyed as a whole. */
export function dyeCloth(data: Uint8ClampedArray, color: string): Uint8ClampedArray {
  const dyed = dyePixels(data, color, false);
  return dyed === data ? dyePixels(data, color, true) : dyed;
}

function tinted(im: PixelImage, layer: UnifiedTextureLayer): Uint8ClampedArray {
  if (!layer.color) return im.data;
  switch (layer.tint) {
    case "skin":
      return tintSkinPixels(im.data, layer.color);
    case "iris":
      return tintEyePixels(im.data, layer.color);
    case "hair":
      return dyePixels(im.data, layer.color, true);
    case "dye":
      return dyeCloth(im.data, layer.color);
    default:
      return im.data;
  }
}

/** Stack pictures bottom to top on a `w` x `h` canvas. The base skin is always opaque. */
export function composeUnifiedLayers(
  stack: ReadonlyArray<{ image: PixelImage; layer: UnifiedTextureLayer }>,
  w = UNIFIED_CANVAS,
  h = UNIFIED_CANVAS,
): ComposedCreator2Image {
  const out = new Uint8ClampedArray(w * h * 4);
  stack.forEach(({ image, layer }, depth) => {
    const d = tinted(image, layer);
    for (let y = 0; y < h; y += 1) {
      const row = Math.floor((y * image.h) / h) * image.w;
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        const j = (row + Math.floor((x * image.w) / w)) * 4;
        const a = depth === 0 ? 1 : d[j + 3] / 255;
        if (!a) continue;
        for (let k = 0; k < 3; k += 1) out[i + k] = d[j + k] * a + out[i + k] * (1 - a);
        out[i + 3] = 255;
      }
    }
  });
  return { w, h, data: out, alpha: "OPAQUE", wrap: "CC", smooth: true };
}
