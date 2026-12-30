/**
 * Downloads and caches the unified assets in `public/assets/characters/creator2/unified/`.
 * Everything is optional: without a manifest the creator carries on with the SvR parts.
 */

import type { GltfDocument, ParsedGlbChunks } from "./creator2Rig";
import {
  parseUnifiedGlb,
  parseUnifiedManifest,
  parseUnifiedMorph,
  parseUnifiedRosterPreset,
  parseSliderManifest,
  readSliderBasis,
  type UnifiedManifest,
  type UnifiedMorphDelta,
  type UnifiedParsedPiece,
  type UnifiedRosterPreset,
  type UnifiedSliderBasis,
} from "./creator2Unified";

export interface PixelImage {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

async function decodeImage(bytes: Uint8Array, mimeType: string): Promise<PixelImage> {
  const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeType }));
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("Could not create a 2D canvas");
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { w: canvas.width, h: canvas.height, data: g.getImageData(0, 0, canvas.width, canvas.height).data };
}

async function readGlbImage(glb: ParsedGlbChunks, textureIndex: number): Promise<PixelImage | null> {
  const texture = glb.j.textures?.[textureIndex];
  const image = texture ? glb.j.images?.[texture.source] : undefined;
  if (image?.bufferView == null) return null;
  const view = glb.j.bufferViews[image.bufferView];
  const at = view.byteOffset ?? 0;
  return decodeImage(glb.b.slice(at, at + view.byteLength), image.mimeType ?? "image/png");
}

/** Normal map of a GLB material and its strength, if it has one. */
export async function readGlbNormalMap(
  glb: ParsedGlbChunks,
  materialIndex: number,
): Promise<{ image: PixelImage; strength: number } | null> {
  const map = glb.j.materials?.[materialIndex]?.normalTexture as { index: number; scale?: number } | undefined;
  const image = map ? await readGlbImage(glb, map.index) : null;
  return image && { image, strength: map?.scale ?? 1 };
}

const GLTF_WRAP: Record<number, string> = { 33071: "C", 33648: "M" };

/** Base colour picture of a GLB material: its texture, or a small tile of its plain colour. */
export async function readGlbBaseColor(
  glb: ParsedGlbChunks,
  materialIndex: number,
): Promise<PixelImage & { wrap: string }> {
  const j: GltfDocument = glb.j;
  const pbr = j.materials?.[materialIndex]?.pbrMetallicRoughness;
  const texture = pbr?.baseColorTexture ? j.textures?.[pbr.baseColorTexture.index] : undefined;
  const pixels = pbr?.baseColorTexture ? await readGlbImage(glb, pbr.baseColorTexture.index) : null;
  if (texture && pixels) {
    const sampler = j.samplers?.[texture.sampler] as { wrapS?: number; wrapT?: number } | undefined;
    return { ...pixels, wrap: [sampler?.wrapS, sampler?.wrapT].map((w) => GLTF_WRAP[w ?? 0] ?? "R").join("") };
  }
  const [r, g, b, a] = pbr?.baseColorFactor ?? [1, 1, 1, 1];
  const srgb = (x: number) => 255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
  const data = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([srgb(r), srgb(g), srgb(b), a * 255], i);
  return { w: 4, h: 4, data, wrap: "CC" };
}

export class Creator2UnifiedStore {
  /** Why the unified assets cannot be used although a manifest is there. */
  problem: string | null = null;

  private manifestJob: Promise<UnifiedManifest | null> | null = null;
  private readonly files = new Map<string, Promise<unknown>>();

  constructor(readonly baseUrl: string) {}

  /** The manifest, or null when the assets are not installed or their manifest is broken. */
  manifest(): Promise<UnifiedManifest | null> {
    this.manifestJob ??= (async () => {
      try {
        const res = await fetch(`${this.baseUrl}manifest.json`);
        const text = res.ok ? await res.text() : "";
        // The dev server answers a missing file with the app's HTML page.
        if (!text.trimStart().startsWith("{")) return null;
        return parseUnifiedManifest(JSON.parse(text));
      } catch (err) {
        this.problem = err instanceof Error ? err.message : String(err);
        console.error("Unified assets were not loaded:", err);
        return null;
      }
    })();
    return this.manifestJob;
  }

  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    const cached = this.files.get(key) as Promise<T> | undefined;
    if (cached) return cached;
    const job = load().catch((err) => {
      this.files.delete(key);
      throw err;
    });
    this.files.set(key, job);
    return job;
  }

  /** Download a file and check that it is one, rather than the dev server's HTML page. */
  private async bytes(file: string, magic: readonly number[]): Promise<Uint8Array> {
    const res = await fetch(this.baseUrl + file.split("/").map(encodeURIComponent).join("/"));
    const bytes = res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    if (!bytes || magic.some((m, i) => bytes[i] !== m)) throw new Error(`Unified asset ${file} is missing`);
    return bytes;
  }

  private async json(file: string): Promise<unknown> {
    const text = new TextDecoder().decode(await this.bytes(file, []));
    if (!text.trimStart().startsWith("{")) throw new Error(`Unified asset ${file} is missing`);
    return JSON.parse(text);
  }

  piece(file: string, kind: "base" | "part"): Promise<UnifiedParsedPiece> {
    return this.once(`${kind}:${file}`, async () => parseUnifiedGlb(await this.bytes(file, [0x67, 0x6c, 0x54, 0x46]), kind));
  }

  morph(file: string): Promise<UnifiedMorphDelta> {
    return this.once(`morph:${file}`, async () => parseUnifiedMorph(await this.json(file)));
  }

  /** A roster wrestler as unified parts, or null for one the manifest has no preset for. */
  async loadRosterPreset(id: string): Promise<UnifiedRosterPreset | null> {
    const entry = (await this.manifest())?.rosterPresets?.find((e) => e.id === id);
    if (!entry) return null;
    return this.once(`preset:${id}`, async () => {
      const preset = parseUnifiedRosterPreset(await this.json(entry.file));
      if (preset.id !== id) throw new Error(`Roster preset ${entry.file} is for ${preset.id}, not ${id}`);
      return preset;
    });
  }

  /** A slider descriptor together with its .bin file. */
  sliderBasis(file: string): Promise<UnifiedSliderBasis> {
    return this.once(`sliders:${file}`, async () => {
      const manifest = parseSliderManifest(await this.json(file));
      return readSliderBasis(manifest, await this.bytes(manifest.binFile, []));
    });
  }

  pixels(file: string): Promise<PixelImage> {
    return this.once(`png:${file}`, async () => decodeImage(await this.bytes(file, [0x89, 0x50, 0x4e, 0x47]), "image/png"));
  }
}
