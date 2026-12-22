/**
 * Closes the waist between a top and trousers.
 *
 * Tops and trousers are separate HD parts that stand off the body by different amounts. Both end
 * at the same level border, so without help the wider one leaves a ledge and the narrower one a
 * dark gap. Here the narrower of the two moves out to the wider one, fading out away from the
 * border. Bare skin never moves: the cloth that meets it closes on it instead.
 *
 * The tail of a shirt or jacket that hangs over the trousers is a piece of its own. Where there is
 * one, the top runs into the tail's upper edge instead, and what is under the tail stays as it is.
 */

export interface WaistPart {
  positions: Float32Array;
  /** Bare or painted-on (the body's own part), not a costume piece. */
  readonly bare: boolean;
}

export interface TailPart {
  positions: Float32Array;
  readonly indices: ArrayLike<number>;
}

/** Directions around the body in which the border's radius is compared. */
const SECTORS = 48;
/** Height over which a correction fades, in metres. */
const FADE = 0.11;
/** Room between a tail and the cloth under it. */
const TAIL_GAP = 0.003;
/** Height above a tail's upper edge over which the top runs into it. */
const TAIL_BLEND = 0.09;
/** Height by which a tail at least covers the top's lower edge. */
const TAIL_OVERLAP = 0.006;
/** A tail's upper edge is no further than this from the waist. */
const TAIL_REACH = 0.05;
/** Points looked at along each edge of a tail, so that none of the sectors it crosses is missed. */
const EDGE_SAMPLES = 6;
/** A vertex this close to the waist's height is on the border. */
const ON_BORDER = 0.0015;

const sectorOf = (x: number, z: number, cz: number) => ((Math.atan2(x, z - cz) / (2 * Math.PI) + 1) % 1) * SECTORS;

/** Largest border radius per sector, gaps filled from the neighbours; null without a border. */
function borderRadius(parts: readonly WaistPart[], waistY: number, cz: number, band = ON_BORDER): Float32Array | null {
  const radius = new Float32Array(SECTORS);
  for (const { positions: p } of parts) {
    for (let i = 0; i < p.length; i += 3) {
      if (Math.abs(p[i + 1] - waistY) > band) continue;
      const k = Math.floor(sectorOf(p[i], p[i + 2], cz)) % SECTORS;
      radius[k] = Math.max(radius[k], Math.hypot(p[i], p[i + 2] - cz));
    }
  }
  const known = [...radius.keys()].filter((k) => radius[k] > 0);
  if (known.length < SECTORS / 4) return null;
  return radius.map((r, k) => {
    if (r > 0) return r;
    const distance = (j: number) => Math.min((j - k + SECTORS) % SECTORS, (k - j + SECTORS) % SECTORS);
    return radius[known.reduce((best, j) => (distance(j) < distance(best) ? j : best))];
  });
}

interface Rim {
  readonly radius: Float32Array;
  readonly y: Float32Array;
  /** 1 where a tail hangs, 0 elsewhere. */
  readonly covered: Float32Array;
}

/** Whether an extra hangs down from the waist; belts, chains and capes do not start there. */
export function hangsFromWaist(positions: Float32Array, waistY: number): boolean {
  let top = -Infinity;
  for (let i = 1; i < positions.length; i += 3) top = Math.max(top, positions[i]);
  return Math.abs(top - waistY) < TAIL_REACH;
}

/** The upper edge of the tails, by sector. */
function tailRim(tails: readonly TailPart[], waistY: number, cz: number): Rim {
  const rim = { radius: new Float32Array(SECTORS), y: new Float32Array(SECTORS).fill(-Infinity), covered: new Float32Array(SECTORS) };
  for (const { positions: p, indices } of tails) {
    for (let t = 0; t < indices.length; t += 1) {
      const a = indices[t] * 3;
      const b = indices[t % 3 === 2 ? t - 2 : t + 1] * 3;
      for (let step = 0; step < EDGE_SAMPLES; step += 1) {
        const [x, y, z] = [0, 1, 2].map((i) => p[a + i] + ((p[b + i] - p[a + i]) * step) / EDGE_SAMPLES);
        if (Math.abs(y - waistY) > TAIL_REACH) continue;
        const k = Math.floor(sectorOf(x, z, cz)) % SECTORS;
        if (y <= rim.y[k]) continue;
        rim.y[k] = y;
        rim.radius[k] = Math.hypot(x, z - cz);
        rim.covered[k] = 1;
      }
    }
  }
  // Beside the last covered sector the edge goes on at the same place, for the blend.
  for (let k = 0; k < SECTORS; k += 1) {
    if (rim.covered[k]) continue;
    const beside = [(k + 1) % SECTORS, (k + SECTORS - 1) % SECTORS].find((j) => rim.covered[j]);
    if (beside === undefined) continue;
    rim.radius[k] = rim.radius[beside];
    rim.y[k] = rim.y[beside];
  }
  return rim;
}

const fade = (t: number) => (t <= 0 ? 1 : t >= 1 ? 0 : 1 - t * t * (3 - 2 * t));

/** Of the `extras`, only those that hang from the waist take part. */
export function closeWaist(
  tops: readonly WaistPart[],
  bottoms: readonly WaistPart[],
  extras: readonly TailPart[],
  waistY: number,
): void {
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const { positions: p } of [...tops, ...bottoms]) {
    for (let i = 0; i < p.length; i += 3) {
      if (Math.abs(p[i + 1] - waistY) > ON_BORDER) continue;
      zMin = Math.min(zMin, p[i + 2]);
      zMax = Math.max(zMax, p[i + 2]);
    }
  }
  if (zMin > zMax) return;
  const cz = (zMin + zMax) / 2;
  const top = borderRadius(tops, waistY, cz);
  const bottom = borderRadius(bottoms, waistY, cz);
  if (!top || !bottom) return;
  const bareTop = tops.every((part) => part.bare);
  const bareBottom = bottoms.every((part) => part.bare);
  const goal = top.map((r, k) => (bareTop ? r : bareBottom ? bottom[k] : Math.max(r, bottom[k])));
  const tails = extras.filter((part) => hangsFromWaist(part.positions, waistY));
  const rim = tailRim(tails, waistY, cz);

  /** Moves every point by `by(at, y, radius)` away from the body's axis; `at` reads a sector table. */
  const move = (
    parts: readonly { positions: Float32Array }[],
    by: (at: (table: Float32Array) => number, y: number, radius: number) => number,
    up: (at: (table: Float32Array) => number, y: number) => number = () => 0,
  ) => {
    for (const part of parts) {
      const p = (part.positions = new Float32Array(part.positions));
      for (let i = 0; i < p.length; i += 3) {
        if (Math.abs(p[i + 1] - waistY) >= TAIL_REACH + TAIL_BLEND) continue;
        const r = Math.hypot(p[i], p[i + 2] - cz);
        if (r < 1e-6) continue;
        const sector = sectorOf(p[i], p[i + 2], cz) - 0.5;
        const k = Math.floor(sector);
        const f = sector - k;
        const [a, b] = [(k + SECTORS) % SECTORS, (k + 1 + SECTORS) % SECTORS];
        const at = (table: Float32Array) => table[a] * (1 - f) + table[b] * f;
        const scale = 1 + by(at, p[i + 1], r) / r;
        p[i + 1] += up(at, p[i + 1]);
        p[i] *= scale;
        p[i + 2] = cz + (p[i + 2] - cz) * scale;
      }
    }
  };
  const closing = (own: Float32Array) => {
    const step = goal.map((r, k) => r - own[k]);
    return (at: (table: Float32Array) => number, y: number) => at(step) * fade(Math.abs(y - waistY) / FADE);
  };

  // A tail that would sink into the trousers moves out, and one that starts too low moves up.
  if (tails.length) {
    const out = rim.radius.map((r, k) => (r > 0 ? Math.max(0, bottom[k] + TAIL_GAP - r) : 0));
    const rise = rim.y.map((y, k) => (rim.radius[k] > 0 ? Math.max(0, waistY + TAIL_OVERLAP - y) : 0));
    const edge = rim.y.map((y, k) => (rim.radius[k] > 0 ? y : waistY));
    move(
      tails,
      (at, y) => at(out) * fade((at(edge) - y) / FADE),
      (at, y) => at(rise) * fade((at(edge) - y) / FADE),
    );
    rim.radius.forEach((_, k) => {
      rim.radius[k] += out[k];
      rim.y[k] += rise[k];
    });
  }
  const closeTop = closing(top);
  const closeBottom = closing(bottom);
  if (!bareTop) {
    move(tops, (at, y, r) => {
      const covered = at(rim.covered);
      const own = covered < 1 ? closeTop(at, y) * (1 - covered) : 0;
      return covered > 0 ? own + covered * (at(rim.radius) - TAIL_GAP - r) * fade((y - at(rim.y)) / TAIL_BLEND) : own;
    });
  }
  if (!bareBottom) move(bottoms, (at, y) => closeBottom(at, y) * (1 - at(rim.covered)));
}
