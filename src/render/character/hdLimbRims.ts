/**
 * Brings the end of one HD limb part onto the part it meets.
 *
 * Neighbouring parts are cut along the same edges of the Quaternius body, so their rims have the
 * same vertices and coincide when they were made for the same build. Some costume pieces exist in
 * one size only (men's shorts on a woman's legs), and then the rim of the piece stands open around
 * the narrower limb. Here the piece's rim moves onto the neighbour's, vertex for vertex, and the
 * correction fades out along the limb.
 */

export interface RimPart {
  readonly positions: Float32Array;
  readonly indices: ArrayLike<number>;
}

type Point = readonly [number, number, number];

/** Rims closer than this already meet. */
const MEETS = 0.002;
/** Vertices are compared at a tenth of a millimetre: a texture seam splits one into several. */
const WELD = 1e4;

const weldKey = (x: number, y: number, z: number) => `${Math.round(x * WELD)},${Math.round(y * WELD)},${Math.round(z * WELD)}`;
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The longest closed open edge that lies within `reach` of the joint, in order around the limb. */
function rimLoop({ positions: p, indices }: RimPart, joint: Point, reach: number): Point[] {
  const keys = new Map<string, number>();
  const welded = Array.from({ length: p.length / 3 }, (_, i) => {
    const key = weldKey(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
    if (!keys.has(key)) keys.set(key, i);
    return keys.get(key)!;
  });
  // An edge of the surface has a triangle on one side only; it runs in that triangle's direction.
  const edges = new Map<string, readonly [number, number]>();
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [welded[indices[t]], welded[indices[t + 1]], welded[indices[t + 2]]];
    if (a === b || b === c || c === a) continue;
    for (const [from, to] of [[a, b], [b, c], [c, a]] as const) {
      if (!edges.delete(`${to},${from}`)) edges.set(`${from},${to}`, [from, to]);
    }
  }
  const next = new Map<number, number>(edges.values());
  const point = (i: number): Point => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  let best: Point[] = [];
  while (next.size) {
    const loop: Point[] = [];
    let at = next.keys().next().value as number;
    while (next.has(at)) {
      loop.push(point(at));
      const to = next.get(at)!;
      next.delete(at);
      at = to;
    }
    if (loop.length > best.length && loop.every((q) => distance(q, joint) < reach)) best = loop;
  }
  return best;
}

/** `other` in the order and from the starting point that lie closest to `own`, vertex for vertex. */
function aligned(own: readonly Point[], other: readonly Point[]): Point[] {
  const mean = (loop: readonly Point[]) => [0, 1, 2].map((k) => loop.reduce((sum, q) => sum + q[k], 0) / loop.length);
  const [a, b] = [mean(own), mean(other)];
  const n = own.length;
  let best: Point[] = [];
  let least = Infinity;
  for (const loop of [other, [...other].reverse()]) {
    for (let shift = 0; shift < n; shift += 1) {
      let sum = 0;
      for (let i = 0; i < n && sum < least; i += 1) {
        const q = loop[(i + shift) % n];
        for (let k = 0; k < 3; k += 1) sum += (own[i][k] - a[k] - q[k] + b[k]) ** 2;
      }
      if (sum < least) {
        least = sum;
        best = own.map((_, i) => loop[(i + shift) % n]);
      }
    }
  }
  return best;
}

/**
 * `part` with its rim at `joint` moved onto the rim of `neighbour`; the correction is gone `fade`
 * metres away from the rim. Returns the part's own positions when the rims already meet, or are
 * not two sides of the same cut.
 */
export function meetRim(part: RimPart, neighbour: RimPart, joint: Point, reach: number, fade: number): Float32Array {
  const own = rimLoop(part, joint, reach);
  const other = rimLoop(neighbour, joint, reach);
  if (own.length < 3 || own.length !== other.length) return part.positions;
  const by = aligned(own, other).map((goal, i) => goal.map((value, k) => value - own[i][k]));
  if (Math.max(...by.map((d) => Math.hypot(...d))) < MEETS) return part.positions;

  const rim = new Map(own.map((q, i) => [weldKey(...q), by[i]]));
  const out = new Float32Array(part.positions);
  for (let i = 0; i < out.length; i += 3) {
    const here: Point = [out[i], out[i + 1], out[i + 2]];
    const exact = rim.get(weldKey(...here));
    if (exact) {
      exact.forEach((value, k) => { out[i + k] += value; });
      continue;
    }
    const away = own.map((q) => distance(q, here));
    const nearest = Math.min(...away);
    if (nearest >= fade) continue;
    const t = nearest / fade;
    const near = away.map((d) => d ** -3);
    const weight = (1 - t * t * (3 - 2 * t)) / near.reduce((sum, value) => sum + value, 0);
    for (let k = 0; k < 3; k += 1) out[i + k] += weight * near.reduce((sum, value, j) => sum + value * by[j][k], 0);
  }
  return out;
}
