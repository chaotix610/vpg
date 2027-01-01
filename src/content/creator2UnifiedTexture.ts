/**
 * 512x512 texture stacks for the unified body and head of HD Character Creator 2.
 * Planning and blending are pure, so they are tested in Node; `creator2UnifiedStore.ts`
 * supplies the pictures.
 */

import { dyePixels, tintEyePixels, tintSkinPixels, type ComposedCreator2Image } from "./creator2Data";
import type { Creator2State } from "./creator2Types";
import type { UnifiedFileEntry, UnifiedManifest, UnifiedOverlayEntry, UnifiedSurface } from "./creator2Unified";
import type { PixelImage } from "./creator2UnifiedStore";

export const UNIFIED_CANVAS = 512;

export interface UnifiedTextureLayer {
  file: string;
  /** `lips` colours what is already there, where the picture is white. */
  tint: "none" | "skin" | "hair" | "dye" | "iris" | "lips";
  color: string | null;
  /** A second picture blended in, by 0..1, before tinting. */
  mix?: { file: string; amount: number };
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
  "entrance_attire",
];

/** Tattoo regions on the head's texture; every other region is on the body's. */
const HEAD_TATTOOS: ReadonlySet<string> = new Set(["head", "neck"]);

const MUSCLE_NORMALS = { soft: 0.05, ripped: 0.45 };

/** Strength of the body's normal map at a Muscle Definition setting; `base` is the file's own. */
export function muscleNormalStrength(muscleDefinition: number, base: number): number {
  const t = Math.min(1, Math.abs(muscleDefinition) / 100);
  return base + ((muscleDefinition < 0 ? MUSCLE_NORMALS.soft : MUSCLE_NORMALS.ripped) - base) * t;
}

/** The soft or ripped body skin a Muscle Definition setting blends in, if it is installed. */
function muscleMix(muscleDefinition: number, female: boolean, t: UnifiedManifest["textures"]): UnifiedTextureLayer["mix"] {
  if (!muscleDefinition) return undefined;
  const soft = muscleDefinition < 0;
  // A male skin must not show through on a female body that has a skin of its own
  const own = female && t.bodySkinFemale;
  const file = own ? (soft ? t.bodySkinFemaleSoft : t.bodySkinFemaleRipped) : soft ? t.bodySkinSoft : t.bodySkinRipped;
  return file ? { file, amount: Math.min(1, Math.abs(muscleDefinition) / 100) } : undefined;
}

function fileOf(list: readonly UnifiedFileEntry[] | undefined, id: string): string | undefined {
  return id ? list?.find((e) => e.id === id)?.file : undefined;
}

/** The picture stack for one surface of the base meshes. Only skin sees the skin colour, only irises the eye colour. */
export function planUnifiedLayers(
  part: "body" | "head",
  surface: UnifiedSurface,
  state: UnifiedPaintState,
  manifest: UnifiedManifest,
): UnifiedTextureLayer[] {
  const u = state.unified;
  if (surface === "eyes") {
    const file = fileOf(manifest.eyeTypes, u?.eyeType ?? "") ?? manifest.textures.eyes;
    return [{ file, tint: "iris", color: state.eyeColor }];
  }
  if (surface === "teeth") return [{ file: manifest.textures.teeth, tint: "none", color: null }];
  if (!u) return [];

  const out: UnifiedTextureLayer[] = [];
  const add = (file: string | undefined, tint: UnifiedTextureLayer["tint"], color: string | null) => {
    if (file) out.push({ file, tint, color });
  };

  const isFemale = u.sex === "female";
  /** Tattoos drawn on this part: the neck above the collar ring belongs to the head's texture. */
  const ink = () => {
    for (const id of u.tattoos) {
      const entry = manifest.tattoos.find((t) => t.id === id);
      if (entry && HEAD_TATTOOS.has(entry.region) === (part === "head")) add(entry.file, "none", null);
    }
  };

  if (part === "head") {
    const defaultHead = (isFemale && manifest.textures.headSkinFemale) || manifest.textures.headSkin;
    add(fileOf(manifest.faces, u.face) ?? defaultHead, "skin", state.skin);
    ink();
    const overlay = (
      list: readonly UnifiedOverlayEntry[] | undefined,
      id: string,
      tint: UnifiedTextureLayer["tint"],
      color: string | null,
    ) => {
      const entry = id ? list?.find((e) => e.id === id) : undefined;
      add(entry?.file, tint, entry?.dyeable === false ? null : color);
    };
    if (u.mouthColor) add(manifest.textures.lipMask, "lips", u.mouthColor);
    overlay(manifest.makeup, u.makeup, "dye", u.makeupColor);
    overlay(manifest.eyebrows, u.eyebrows, "hair", u.eyebrowsColor ?? state.hairColor);
    overlay(manifest.eyelashes, u.eyelashes, "hair", u.eyelashesColor);
    overlay(manifest.facepaint, u.facepaint, "dye", u.facepaintColor);
    // Bald hides the hairline of a hairstyle, but not one chosen as the front hair
    if (u.hair && u.hairline !== u.frontHair) add(fileOf(manifest.hairlines, u.hairline), "hair", state.hairColor);
    add(fileOf(manifest.hairlines, u.frontHair), "hair", state.hairColor);
    add(fileOf(manifest.facialHair, u.facialHair), "hair", u.facialHairColor ?? state.hairColor);
    return out;
  }

  const defaultBody = (isFemale && manifest.textures.bodySkinFemale) || manifest.textures.bodySkin;
  const mix = muscleMix(u.sliders.muscleDefinition, isFemale, manifest.textures);
  out.push({ file: fileOf(manifest.bodySkins, u.bodySkin) ?? defaultBody, tint: "skin", color: state.skin, ...(mix ? { mix } : {}) });
  const rank = (category: string) => {
    const at = UNIFIED_LAYER_ORDER.indexOf(category);
    return at < 0 ? UNIFIED_LAYER_ORDER.length : at;
  };
  if (!state.inkOver) ink();
  [...u.layers, ...(u.previewEntrance ? u.entranceAttire : [])]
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

/** `a` with `amount` (0..1) of `b`, which may have another size. */
export function mixPixels(a: PixelImage, b: PixelImage, amount: number): PixelImage {
  const data = new Uint8ClampedArray(a.data);
  for (let y = 0; y < a.h; y += 1) {
    const row = Math.floor((y * b.h) / a.h) * b.w;
    for (let x = 0; x < a.w; x += 1) {
      const i = (y * a.w + x) * 4;
      const j = (row + Math.floor((x * b.w) / a.w)) * 4;
      for (let k = 0; k < 4; k += 1) data[i + k] = a.data[i + k] + (b.data[j + k] - a.data[i + k]) * amount;
    }
  }
  return { w: a.w, h: a.h, data };
}

const luma = (d: Uint8ClampedArray, i: number): number => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/**
 * Colour the lips of a finished face, in place, keeping their shading. The mask counts by
 * brightness times opacity, so it may be white on black or white on nothing.
 */
export function tintLips(face: Uint8ClampedArray, w: number, h: number, mask: PixelImage, color: string): void {
  const rgb = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16));
  const weights = new Float32Array(w * h);
  let light = 0;
  let sum = 0;
  for (let y = 0; y < h; y += 1) {
    const row = Math.floor((y * mask.h) / h) * mask.w;
    for (let x = 0; x < w; x += 1) {
      const j = (row + Math.floor((x * mask.w) / w)) * 4;
      const at = y * w + x;
      weights[at] = (luma(mask.data, j) / 255) * (mask.data[j + 3] / 255);
      light += weights[at] * luma(face, at * 4);
      sum += weights[at];
    }
  }
  const mean = sum ? light / sum : 0;
  for (let at = 0; at < weights.length; at += 1) {
    const a = weights[at];
    if (!a) continue;
    const shade = mean > 1 ? Math.min(1.6, Math.max(0.35, luma(face, at * 4) / mean)) : 1;
    for (let k = 0; k < 3; k += 1) face[at * 4 + k] += (Math.min(255, rgb[k] * shade) - face[at * 4 + k]) * a;
  }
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
  stack: ReadonlyArray<{
    image: PixelImage;
    layer: UnifiedTextureLayer;
    /** The picture named by `layer.mix`. */
    mix?: PixelImage | null;
  }>,
  w = UNIFIED_CANVAS,
  h = UNIFIED_CANVAS,
): ComposedCreator2Image {
  const out = new Uint8ClampedArray(w * h * 4);
  stack.forEach(({ image: own, layer, mix }, depth) => {
    if (layer.tint === "lips") {
      if (layer.color) tintLips(out, w, h, own, layer.color);
      return;
    }
    const image = mix && layer.mix ? mixPixels(own, mix, layer.mix.amount) : own;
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
