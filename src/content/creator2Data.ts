/**
 * On-demand asset loader and runtime texture compositor for HD Character Creator 2.
 *
 * Loads the plain-JS data payloads under `public/assets/characters/creator2/` via
 * `fetch()` into isolated caches (without polluting `window`), decodes base64 GLBs
 * and PNGs on demand, and composites skin-tinted and HSV-dyed texture layers.
 */

import {
  recipeForSlot,
  type Creator2Catalog,
  type Creator2KitId,
  type Creator2State,
  type PlannedPiece,
} from "./creator2Types";

export interface ComposedCreator2Image {
  w: number;
  h: number;
  data: Uint8ClampedArray;
  alpha: "OPAQUE" | "MASK" | "BLEND";
}

interface DataSink {
  catalog?: Creator2Catalog;
  thumbs?: Record<string, string>;
  asset: (id: string, b64: string) => void;
  textures: (kit: Creator2KitId, map: Record<string, string>) => void;
}

const SKIN_REF: readonly [number, number, number] = [196, 132, 109];

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function hexRgb(h: string): [number, number, number] {
  return [
    Number.parseInt(h.slice(1, 3), 16) / 255,
    Number.parseInt(h.slice(3, 5), 16) / 255,
    Number.parseInt(h.slice(5, 7), 16) / 255,
  ];
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const M = Math.max(r, g, b);
  const m = Math.min(r, g, b);
  const D = M - m;
  const v = M / 255;
  const s = M > 0 ? D / M : 0;
  let h = 0;
  if (D > 0) {
    h = (M === r ? ((g - b) / D + 6) % 6 : M === g ? (b - r) / D + 2 : (r - g) / D + 4) / 6;
  }
  return [h, s, v];
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const k = (h * 6) % 6;
  const i = Math.floor(k);
  const f = k - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const [r, g, b] =
    i === 0 ? [v, t, p]
      : i === 1 ? [q, v, p]
        : i === 2 ? [p, v, t]
          : i === 3 ? [p, q, v]
            : i === 4 ? [t, p, v]
              : [v, p, q];
  return [r * 255, g * 255, b * 255];
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0 || 1e-6));
  return t * t * (3 - 2 * t);
}

/**
 * Tint skin pixels toward `color`. When `protectEyesAndTeeth` is true (face/head textures),
 * bright white sclera/teeth, deep pupils/lashes, and cool blue/green/cyan iris hues are
 * protected so skin-tone changes ONLY affect skin!
 */
export function tintSkinPixels(
  d: Uint8ClampedArray,
  color: string,
  protectEyesAndTeeth = false,
): Uint8ClampedArray {
  const rgb = hexRgb(color);
  const t0 = (rgb[0] * 255) / SKIN_REF[0];
  const t1 = (rgb[1] * 255) / SKIN_REF[1];
  const t2 = (rgb[2] * 255) / SKIN_REF[2];
  const o = new Uint8ClampedArray(d);

  for (let i = 0; i < o.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];

    let weight = 1;
    if (protectEyesAndTeeth) {
      const [h, s, v] = rgbToHsv(r, g, b);
      // Protect bright white/neutral sclera & teeth
      const whiteProtect = smoothstep(0.56, 0.72, v) * (1 - smoothstep(0.12, 0.24, s));
      // Protect cool iris hues (green / cyan / blue / violet: H in 0.20..0.82)
      const coolHue = smoothstep(0.17, 0.25, h) * (1 - smoothstep(0.78, 0.86, h));
      const coolProtect = coolHue * smoothstep(0.10, 0.22, s);
      // Protect near-black pupils & eyelashes
      const darkProtect = 1 - smoothstep(0.08, 0.16, v);
      weight = clamp01(1 - Math.max(whiteProtect, coolProtect, darkProtect));
    }

    if (weight > 0.001) {
      const tr = Math.min(255, r * t0);
      const tg = Math.min(255, g * t1);
      const tb = Math.min(255, b * t2);
      o[i] = r + (tr - r) * weight;
      o[i + 1] = g + (tg - g) * weight;
      o[i + 2] = b + (tb - b) * weight;
    }
  }
  return o;
}

/**
 * Recolor ONLY iris pixels on an eye texture (or baked eye area) toward `color`,
 * keeping white sclera and dark pupils crisp and natural.
 */
export function tintEyePixels(d: Uint8ClampedArray, color: string): Uint8ClampedArray {
  const [cr, cg, cb] = hexRgb(color);
  const [th, ts, tv] = rgbToHsv(cr * 255, cg * 255, cb * 255);
  const o = new Uint8ClampedArray(d);

  for (let i = 0; i < o.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const [h, s, v] = rgbToHsv(r, g, b);

    // Exclude bright white sclera (high value + low saturation) and black pupil (very low value)
    const notPupil = smoothstep(0.11, 0.22, v);
    const notSclera = 1 - smoothstep(0.58, 0.76, v) * (1 - smoothstep(0.14, 0.28, s));
    // Also exclude warm skin eyelids if any appear along the border of an eye texture
    const isWarmSkin = (h < 0.11 || h > 0.94) && v > 0.50 && s > 0.20 && s < 0.52;
    const irisWeight = isWarmSkin ? 0 : clamp01(notPupil * notSclera);

    if (irisWeight > 0.01) {
      // Preserve natural iris shading & catchlights while adopting target hue/saturation
      const outV = clamp01(v * (0.45 + 0.85 * tv));
      const outS = clamp01(ts * (0.55 + 0.45 * Math.min(1, s * 2.2 + 0.35)));
      const [nr, ng, nb] = hsvToRgb(th, outS, outV);
      o[i] = r + (nr - r) * irisWeight;
      o[i + 1] = g + (ng - g) * irisWeight;
      o[i + 2] = b + (nb - b) * irisWeight;
    }
  }
  return o;
}

export function dyePixels(d: Uint8ClampedArray, color: string, hair: boolean): Uint8ClampedArray {
  const c = hexRgb(color);
  const n = d.length / 4;
  const V = new Float32Array(n);
  const Sx = new Float32Array(n);
  const H = new Float32Array(n);
  const hist = new Float32Array(24);

  for (let i = 0; i < n; i += 1) {
    if (!d[i * 4 + 3]) continue;
    const r = d[i * 4];
    const g = d[i * 4 + 1];
    const b = d[i * 4 + 2];
    const M = Math.max(r, g, b);
    const m = Math.min(r, g, b);
    const D = M - m;
    V[i] = M / 255;
    Sx[i] = M ? D / M : 0;
    H[i] = D
      ? (M === r ? ((g - b) / D + 6) % 6 : M === g ? (b - r) / D + 2 : (r - g) / D + 4) / 6
      : 0;
    hist[Math.floor(H[i] * 24) % 24] += Sx[i] * V[i];
  }

  let maxHist = -1;
  let maxIdx = 0;
  for (let i = 0; i < hist.length; i += 1) {
    if (hist[i] > maxHist) {
      maxHist = hist[i];
      maxIdx = i;
    }
  }
  const main = (maxIdx + 0.5) / 24;
  const vs: number[] = [];
  const hit = (i: number) =>
    hair
      ? 1
      : Math.abs(((H[i] - main + 1.5) % 1) - 0.5) < 0.085
        ? Math.min(1, Math.max(0, (Sx[i] - 0.08) * 2.2))
        : 0;

  for (let i = 0; i < n; i += 1) {
    if (d[i * 4 + 3] && hit(i) > 0.4) vs.push(V[i]);
  }
  if (!vs.length) return d;

  vs.sort((a, b) => a - b);
  const top = vs[Math.floor(vs.length * 0.9)] || 1;
  const o = new Uint8ClampedArray(d);
  for (let i = 0; i < n; i += 1) {
    if (!d[i * 4 + 3]) continue;
    const w = hit(i);
    if (!w) continue;
    const v = V[i] / top;
    for (let k = 0; k < 3; k += 1) {
      let x = c[k] * Math.min(v, 1);
      if (v > 1) x += (1 - x) * Math.min(0.5, (v - 1) * 0.5);
      o[i * 4 + k] = d[i * 4 + k] * (1 - w) + x * 255 * w;
    }
  }
  return o;
}

export interface Creator2FaceManifestEntry {
  readonly id: string;
  readonly name: string;
  readonly female: boolean;
  readonly face: string;
  readonly facialHair: string | null;
  readonly hairline: string | null;
}

export interface Creator2FaceManifest {
  readonly version: number;
  readonly size: number;
  readonly faces: Readonly<Record<string, Creator2FaceManifestEntry>>;
}

export class Creator2DataStore {
  readonly baseUrl: string;
  catalog: Creator2Catalog | null = null;
  faceManifest: Creator2FaceManifest | null = null;
  thumbs: Record<string, string> = {};
  readonly bytes = new Map<string, Uint8Array>();
  readonly tex: Partial<Record<Creator2KitId, Record<string, string>>> = {};

  private readonly pending = new Map<string, Promise<void>>();
  private readonly pixels = new Map<string, ImageData>();
  private readonly sink: DataSink;

  constructor(baseUrl = `${import.meta.env.BASE_URL}assets/characters/creator2/`) {
    this.baseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    this.sink = {
      asset: (id, b64) => {
        this.bytes.set(id, decodeBase64(b64));
      },
      textures: (kit, map) => {
        this.tex[kit] = map;
      },
    };
  }

  private loadScript(relPath: string): Promise<void> {
    const existing = this.pending.get(relPath);
    if (existing) return existing;
    const job = (async () => {
      const url = `${this.baseUrl}${relPath}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Could not load ${relPath} (${res.status})`);
      const code = await res.text();
      // Execute the static data wrapper with our isolated sink instead of touching window.CC.
      const run = new Function("CC", code) as (cc: DataSink) => void;
      run(this.sink);
      if (this.sink.catalog) this.catalog = this.sink.catalog;
      if (this.sink.thumbs) this.thumbs = this.sink.thumbs;
    })().catch((err) => {
      this.pending.delete(relPath);
      throw err;
    });
    this.pending.set(relPath, job);
    return job;
  }

  async init(): Promise<Creator2Catalog> {
    await Promise.all([
      this.loadScript("catalog.js"),
      this.loadScript("thumbs.js"),
      this.loadKit("10"),
      this.loadFaceManifest(),
    ]);
    if (!this.catalog) throw new Error("Creator 2 catalog failed to load");
    return this.catalog;
  }

  private async loadFaceManifest(): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}faces/manifest.json`);
      if (res.ok) {
        this.faceManifest = (await res.json()) as Creator2FaceManifest;
      }
    } catch {
      // Optional asset manifest — gracefully falls back if unavailable
    }
  }

  async loadPngPixels(relPath: string): Promise<ImageData | null> {
    const key = `url:${relPath}`;
    const cached = this.pixels.get(key);
    if (cached) return cached;
    try {
      const res = await fetch(`${this.baseUrl}${relPath}`);
      if (!res.ok) return null;
      const blob = await res.blob();
      const bmp = await createImageBitmap(blob);
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      const g = c.getContext("2d", { willReadFrequently: true });
      if (!g) {
        bmp.close();
        return null;
      }
      g.drawImage(bmp, 0, 0);
      bmp.close();
      const data = g.getImageData(0, 0, c.width, c.height);
      this.pixels.set(key, data);
      return data;
    } catch {
      return null;
    }
  }

  loadKit(kit: Creator2KitId): Promise<void> {
    return this.loadScript(`tex${kit}.js`);
  }

  async loadBytes(id: string): Promise<Uint8Array> {
    const cached = this.bytes.get(id);
    if (cached) return cached;
    await this.loadScript(`${/^20/.test(id) ? "r" : "m"}/${id}.js`);
    const loaded = this.bytes.get(id);
    if (!loaded) throw new Error(`Asset ${id} did not register payload`);
    return loaded;
  }

  hasTexture(kit: Creator2KitId, name: string): boolean {
    return Boolean(this.tex[kit]?.[name]);
  }

  textureDataUrl(kit: Creator2KitId, name: string | undefined): string | null {
    if (!name) return null;
    const b64 = this.tex[kit]?.[name];
    return b64 ? `data:image/png;base64,${b64}` : null;
  }

  thumbDataUrl(id: string): string | null {
    const b64 = this.thumbs[id];
    return b64 ? `data:image/webp;base64,${b64}` : null;
  }

  async loadTexturePixels(kit: Creator2KitId, name: string): Promise<ImageData | null> {
    const key = `${kit}:${name}`;
    const cached = this.pixels.get(key);
    if (cached) return cached;
    const b64 = this.tex[kit]?.[name];
    if (!b64) return null;
    const im = new Image();
    im.src = `data:image/png;base64,${b64}`;
    await im.decode();
    const c = document.createElement("canvas");
    c.width = im.width;
    c.height = im.height;
    const g = c.getContext("2d", { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(im, 0, 0);
    const data = g.getImageData(0, 0, im.width, im.height);
    this.pixels.set(key, data);
    return data;
  }

  async composeSlot(
    state: Creator2State,
    kit: Creator2KitId,
    slot: string,
    def: string,
    piece: Pick<PlannedPiece, "role" | "color" | "special" | "rosterFace" | "rosterHairline">,
  ): Promise<ComposedCreator2Image | null> {
    if (!this.catalog) return null;
    const layers = recipeForSlot(
      state,
      this.catalog,
      (k, n) => this.hasTexture(k, n),
      kit,
      slot,
      def,
      piece,
    );
    let out: { w: number; h: number; data: Uint8ClampedArray } | null = null;
    for (const [name, color, kind] of layers) {
      let im = name.startsWith("url:")
        ? await this.loadPngPixels(name.slice(4))
        : await this.loadTexturePixels(kit, name);
      if (!im) im = out ? null : await this.loadTexturePixels(kit, def);
      if (!im) continue;
      let d: Uint8ClampedArray = im.data;
      if (color && kind && kind !== "none") {
        d =
          kind === "eye"
            ? tintEyePixels(d, color)
            : kind === "skin"
              ? tintSkinPixels(d, color, slot.startsWith("h:"))
              : dyePixels(d, color, kind === "hair");
      }
      if (!out) {
        out = { w: im.width, h: im.height, data: new Uint8ClampedArray(d) };
        continue;
      }
      const o = out.data;
      for (let y = 0; y < out.h; y += 1) {
        const sy = Math.floor((y * im.height) / out.h) * im.width;
        for (let x = 0; x < out.w; x += 1) {
          const i = (y * out.w + x) * 4;
          const j = (sy + Math.floor((x * im.width) / out.w)) * 4;
          const a = d[j + 3] / 255;
          if (!a) continue;
          const b = o[i + 3] / 255;
          const na = a + b * (1 - a);
          for (let k = 0; k < 3; k += 1) {
            o[i + k] = (d[j + k] * a + o[i + k] * b * (1 - a)) / na;
          }
          o[i + 3] = na * 255;
        }
      }
    }
    if (!out) return null;
    let soft = 0;
    let clear = 0;
    for (let i = 3; i < out.data.length; i += 4) {
      if (out.data[i] === 0) clear += 1;
      else if (out.data[i] < 250) soft += 1;
    }
    const alpha: ComposedCreator2Image["alpha"] =
      soft > (out.data.length / 4) * 0.01 ? "BLEND" : clear + soft ? "MASK" : "OPAQUE";
    return { ...out, alpha };
  }
}
