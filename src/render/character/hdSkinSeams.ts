import { averageTileColour, looksLikeSkin, type Rgb, type TexturedPart } from "./hdThroat";

/**
 * Evens out the skin where HD parts meet.
 *
 * Every classic part was painted on its own, with its own shading, so bare skin changes tone at
 * the knees, ankles, elbows, wrists and shoulders. On the smooth HD body those steps read as
 * rings. Here every pair of vertices that meet across such a border gets one common colour, and
 * the correction fades out over the skin around it. Cloth, boots and hair are never touched:
 * both sides of a border must be skin.
 */

/** Distance over which a correction fades, in metres. */
const FADE = 0.075;
/** Vertices this close (metres) are the same point of the body. */
const TOUCH = 0.004;

/** Skin of one wrestler differs in tone, not in hue: a larger angle (cosine) is a print or a trim. */
const SAME_HUE = 0.995;

const sameHue = (a: Rgb, b: Rgb) =>
  (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b)) > SAME_HUE;

const cellOf = (x: number, y: number, z: number) => `${Math.round(x / TOUCH)},${Math.round(y / TOUCH)},${Math.round(z / TOUCH)}`;

interface SeamPoint {
  readonly at: Rgb;
  readonly factor: Rgb;
}

/**
 * RGB factors (at most 1) for every vertex of every part, or null for a part that needs none.
 * The darker of the two colours wins on each channel, so the factors only ever darken.
 */
export function skinSeamFactors(parts: readonly TexturedPart[], skin: Rgb): (Float32Array | null)[] {
  const cells = new Map<string, { part: number; vertex: number }[]>();
  parts.forEach((part, index) => {
    const pos = part.data.positions;
    for (let v = 0; v < pos.length / 3; v += 1) {
      const key = cellOf(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
      const cell = cells.get(key);
      if (cell) cell.push({ part: index, vertex: v });
      else cells.set(key, [{ part: index, vertex: v }]);
    }
  });

  const colourAt = (part: TexturedPart, vertex: number): Rgb | null => {
    const uvs = part.data.uvs;
    if (!uvs) return null;
    const around: [number, number][] = [];
    for (const du of [-1, 0, 1]) for (const dv of [-1, 0, 1]) around.push([uvs[vertex * 2] + du, uvs[vertex * 2 + 1] + dv]);
    const colour = averageTileColour(part.tile, around, part.wrap);
    return colour && looksLikeSkin(colour, skin) ? colour : null;
  };

  const seams: SeamPoint[][] = parts.map(() => []);
  for (const cell of cells.values()) {
    if (new Set(cell.map((entry) => entry.part)).size < 2) continue;
    const seen = new Map<number, { vertex: number; colour: Rgb }>();
    for (const { part, vertex } of cell) {
      if (seen.has(part)) continue;
      const colour = colourAt(parts[part], vertex);
      if (colour) seen.set(part, { vertex, colour });
    }
    if (seen.size < 2) continue;
    const colours = [...seen.values()].map((entry) => entry.colour);
    if (!colours.every((colour) => sameHue(colour, colours[0]))) continue;
    const common = [0, 1, 2].map((c) => Math.min(...colours.map((colour) => colour[c]))) as Rgb;
    for (const [part, { vertex, colour }] of seen) {
      const pos = parts[part].data.positions;
      seams[part].push({
        at: [pos[vertex * 3], pos[vertex * 3 + 1], pos[vertex * 3 + 2]],
        factor: common.map((value, c) => value / Math.max(colour[c], 1)) as Rgb,
      });
    }
  }

  return parts.map((part, index) => {
    const seam = seams[index];
    if (!seam.length) return null;
    const pos = part.data.positions;
    const factors = new Float32Array(pos.length).fill(1);
    for (let v = 0; v < pos.length / 3; v += 1) {
      let near = Infinity;
      let weight = 0;
      const sum: Rgb = [0, 0, 0];
      for (const { at, factor } of seam) {
        const d2 = (pos[v * 3] - at[0]) ** 2 + (pos[v * 3 + 1] - at[1]) ** 2 + (pos[v * 3 + 2] - at[2]) ** 2;
        if (d2 > FADE * FADE) continue;
        near = Math.min(near, d2);
        const w = 1 / (d2 + 0.00004);
        weight += w;
        for (let c = 0; c < 3; c += 1) sum[c] += factor[c] * w;
      }
      if (!weight) continue;
      const t = Math.sqrt(near) / FADE;
      const strength = 1 - t * t * (3 - 2 * t);
      for (let c = 0; c < 3; c += 1) factors[v * 3 + c] = 1 + (sum[c] / weight - 1) * strength;
    }
    return factors;
  });
}
