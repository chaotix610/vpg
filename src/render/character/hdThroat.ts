import type { ComposedTile, WrapMode } from "@/content/characterLook";
import type { GlbMeshData } from "@/content/glbReader";

/**
 * Paints the HD throat.
 *
 * The classic neck is a hidden card drawn in one pale colour for every wrestler, so it has no
 * picture for the HD throat, which is in plain view between the jaw, the sides of the neck and
 * the chest. The builder unwraps the throat over the whole neck tile, and the tile is painted
 * here: every vertex on the throat's edge takes the skin colour of the part it meets, and the
 * colours blend across the throat. Hair, collars and masks are not skin, so they are left out.
 */

export type Rgb = [number, number, number];

export interface TexturedPart {
  readonly data: Pick<GlbMeshData, "positions" | "uvs">;
  readonly tile: Pick<ComposedTile, "width" | "height" | "pixelWidth" | "pixelHeight"> & { readonly rgba: Uint8ClampedArray };
  readonly wrap: readonly [WrapMode, WrapMode];
  /** RGB factors on the tile's colours, one per vertex. */
  readonly factors?: Float32Array;
}

/** Pixels per side of the painted throat tile. */
const TILE_SIZE = 64;
/** How far from the throat's edge a neighbouring vertex may be to lend its colour, in metres. */
const REACH = 0.03;
const BLEND_STEPS = 400;

/** The skin of the throat fills the neck tile down to this row; the flap behind the jaw lies below it. */
const SKIN_ROWS = 6;

/** The vertices of the throat's flap, which goes on out of sight behind the jaw and in the neck. */
export function flapVertices(uvs: ArrayLike<number>): Uint8Array {
  return Uint8Array.from({ length: uvs.length / 2 }, (_, v) => (uvs[v * 2 + 1] > SKIN_ROWS + 0.5 ? 1 : 0));
}

const wrapCoordinate = (value: number, size: number, mode: WrapMode): number => {
  const i = Math.floor(value);
  if (mode === "clamp") return Math.min(Math.max(i, 0), size - 1);
  const period = mode === "mirror" ? size * 2 : size;
  let k = ((i % period) + period) % period;
  if (k >= size) k = period - 1 - k;
  return k;
};

/** Averages a composed tile at texel-unit UVs, following the picture's wrap modes. */
export function averageTileColour(
  tile: TexturedPart["tile"],
  texelUvs: readonly (readonly [number, number])[],
  wrap: readonly [WrapMode, WrapMode],
): Rgb | null {
  const pw = tile.pixelWidth ?? tile.width;
  const ph = tile.pixelHeight ?? tile.height;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (const [u, v] of texelUvs) {
    const x = wrapCoordinate(((u + 2 * tile.width) / tile.width) * pw, pw, wrap[0]);
    const y = wrapCoordinate(((v + 2 * tile.height) / tile.height) * ph, ph, wrap[1]);
    const at = (y * pw + x) * 4;
    if (tile.rgba[at + 3] < 128) continue;
    r += tile.rgba[at];
    g += tile.rgba[at + 1];
    b += tile.rgba[at + 2];
    n += 1;
  }
  return n ? [r / n, g / n, b / n] : null;
}

/** The wrestler's skin colour: the middle of the light half of the skin ramp in the neck's palette. */
export function skinColour(colours: ArrayLike<number>): Rgb {
  const out: Rgb = [0, 0, 0];
  for (const word of [colours[2], colours[3]]) {
    out[0] += (((word >> 11) & 31) * 255) / 31 / 2;
    out[1] += (((word >> 6) & 31) * 255) / 31 / 2;
    out[2] += (((word >> 1) & 31) * 255) / 31 / 2;
  }
  return out;
}

/** Whether a texel looks like a lit or shaded patch of that skin, not hair or cloth. */
export function looksLikeSkin(colour: Rgb, skin: Rgb): boolean {
  const length = (c: Rgb) => Math.hypot(c[0], c[1], c[2]);
  const [a, b] = [length(colour), length(skin)];
  if (a < 1 || b < 1) return false;
  const cosine = (colour[0] * skin[0] + colour[1] * skin[1] + colour[2] * skin[2]) / (a * b);
  return cosine > 0.985 && a / b > 0.5 && a / b < 1.5;
}

/** Colour of each throat vertex: taken from the neighbours along the edge, blended in between. */
export function throatColours(
  throat: Pick<GlbMeshData, "positions" | "indices">,
  neighbours: readonly TexturedPart[],
  skin: Rgb,
): Float32Array {
  const { positions, indices } = throat;
  const count = positions.length / 3;
  const uses = new Map<number, number>();
  const links: Set<number>[] = Array.from({ length: count }, () => new Set());
  for (let t = 0; t < indices.length; t += 3) {
    for (let k = 0; k < 3; k += 1) {
      const a = indices[t + k];
      const b = indices[t + ((k + 1) % 3)];
      links[a].add(b);
      links[b].add(a);
      const key = Math.min(a, b) * count + Math.max(a, b);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  const edge = new Set<number>();
  for (const [key, n] of uses) {
    if (n === 1) edge.add(Math.floor(key / count)).add(key % count);
  }

  const colours = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) colours.set(skin, i * 3);
  const fixed = new Uint8Array(count);
  for (const v of edge) {
    const sum: Rgb = [0, 0, 0];
    let weight = 0;
    for (const part of neighbours) {
      const { positions: near, uvs } = part.data;
      if (!uvs) continue;
      let best = REACH * REACH;
      let at = -1;
      for (let i = 0; i < near.length / 3; i += 1) {
        const dx = near[i * 3] - positions[v * 3];
        const dy = near[i * 3 + 1] - positions[v * 3 + 1];
        const dz = near[i * 3 + 2] - positions[v * 3 + 2];
        const d = dx * dx + dy * dy + dz * dz;
        if (d < best) [best, at] = [d, i];
      }
      if (at < 0) continue;
      const around: [number, number][] = [];
      for (const du of [-0.5, 0, 0.5]) for (const dv of [-0.5, 0, 0.5]) around.push([uvs[at * 2] + du, uvs[at * 2 + 1] + dv]);
      const colour = averageTileColour(part.tile, around, part.wrap);
      if (!colour || !looksLikeSkin(colour, skin)) continue;
      const w = 1 / (Math.sqrt(best) + 0.002);
      for (let c = 0; c < 3; c += 1) sum[c] += colour[c] * (part.factors?.[at * 3 + c] ?? 1) * w;
      weight += w;
    }
    if (!weight) continue;
    for (let c = 0; c < 3; c += 1) colours[v * 3 + c] = sum[c] / weight;
    fixed[v] = 1;
  }
  if (!fixed.includes(1)) return colours;

  let from = colours;
  let to = new Float32Array(colours);
  for (let step = 0; step < BLEND_STEPS; step += 1) {
    for (let i = 0; i < count; i += 1) {
      if (fixed[i] || !links[i].size) continue;
      for (let c = 0; c < 3; c += 1) {
        let sum = 0;
        for (const j of links[i]) sum += from[j * 3 + c];
        to[i * 3 + c] = sum / links[i].size;
      }
    }
    [from, to] = [to, from];
  }
  return from;
}

/** The painted throat tile, for the throat's texel UVs over the 8 x 8 classic neck picture. */
export function paintThroat<T extends ComposedTile>(
  throat: Pick<GlbMeshData, "positions" | "uvs" | "indices">,
  tile: T,
  neighbours: readonly TexturedPart[],
  skin: Rgb,
): T & { pixelWidth: number; pixelHeight: number; rgba: Uint8ClampedArray } {
  const colours = throatColours(throat, neighbours, skin);
  const size = TILE_SIZE;
  const uvs = throat.uvs!;
  const rgba = new Uint8ClampedArray(size * size * 4);
  const filled = new Uint8Array(size * size);
  const px = (v: number) => (uvs[v * 2] / tile.width) * size - 0.5;
  const py = (v: number) => (uvs[v * 2 + 1] / tile.height) * size - 0.5;
  for (let t = 0; t < throat.indices.length; t += 3) {
    const [a, b, c] = [throat.indices[t], throat.indices[t + 1], throat.indices[t + 2]];
    const [ax, ay, bx, by, cx, cy] = [px(a), py(a), px(b), py(b), px(c), py(c)];
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-9) continue;
    for (let y = Math.max(0, Math.ceil(Math.min(ay, by, cy))); y <= Math.min(size - 1, Math.max(ay, by, cy)); y += 1) {
      for (let x = Math.max(0, Math.ceil(Math.min(ax, bx, cx))); x <= Math.min(size - 1, Math.max(ax, bx, cx)); x += 1) {
        const wb = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / area;
        const wc = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / area;
        const wa = 1 - wb - wc;
        if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
        const at = y * size + x;
        for (let k = 0; k < 3; k += 1) rgba[at * 4 + k] = colours[a * 3 + k] * wa + colours[b * 3 + k] * wb + colours[c * 3 + k] * wc;
        rgba[at * 4 + 3] = 255;
        filled[at] = 1;
      }
    }
  }
  // Spread the paint past the throat's outline, so filtering never picks up an empty texel.
  for (let grown = true; grown; ) {
    grown = false;
    const before = filled.slice();
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const at = y * size + x;
        if (before[at]) continue;
        const near = [x > 0 ? at - 1 : -1, x < size - 1 ? at + 1 : -1, y > 0 ? at - size : -1, y < size - 1 ? at + size : -1].find(
          (k) => k >= 0 && before[k],
        );
        if (near === undefined) continue;
        rgba.set(rgba.subarray(near * 4, near * 4 + 4), at * 4);
        filled[at] = 1;
        grown = true;
      }
    }
  }
  return { ...tile, pixelWidth: size, pixelHeight: size, rgba };
}
