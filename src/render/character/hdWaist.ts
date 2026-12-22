/**
 * Closes the waist between a top and trousers.
 *
 * Tops and trousers are separate HD parts that stand off the body by different amounts. Both end
 * at the same level border, so without help the wider one leaves a ledge and the narrower one a
 * dark gap. Here the narrower of the two moves out to the wider one, fading out away from the
 * border. Bare skin never moves: the cloth that meets it closes on it instead.
 */

export interface WaistPart {
  positions: Float32Array;
  /** Bare or painted-on (the body's own part), not a costume piece. */
  readonly bare: boolean;
}

/** Directions around the body in which the border's radius is compared. */
const SECTORS = 48;
/** Height over which a correction fades, in metres. */
const FADE = 0.11;
/** Room between the waist and what is worn over it. */
const WORN_GAP = 0.022;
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

/** `worn` are belts, sashes and shirt tails: they move out of the way of the cloth under them. */
export function closeWaist(
  tops: readonly WaistPart[],
  bottoms: readonly WaistPart[],
  worn: readonly WaistPart[],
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

  const move = (parts: readonly WaistPart[], own: Float32Array) => {
    for (const part of parts) {
      const p = (part.positions = new Float32Array(part.positions));
      for (let i = 0; i < p.length; i += 3) {
        const t = Math.abs(p[i + 1] - waistY) / FADE;
        if (t >= 1) continue;
        const at = sectorOf(p[i], p[i + 2], cz) - 0.5;
        const k = Math.floor(at);
        const f = at - k;
        const [a, b] = [(k + SECTORS) % SECTORS, (k + 1 + SECTORS) % SECTORS];
        const by = (goal[a] - own[a]) * (1 - f) + (goal[b] - own[b]) * f;
        const r = Math.hypot(p[i], p[i + 2] - cz);
        if (r < 1e-6) continue;
        const scale = 1 + (by * (1 - t * t * (3 - 2 * t))) / r;
        p[i] *= scale;
        p[i + 2] = cz + (p[i + 2] - cz) * scale;
      }
    }
  };
  if (!bareTop) move(tops, top);
  if (!bareBottom) move(bottoms, bottom);
  const outer = borderRadius(worn, waistY, cz, 0.02);
  if (!outer) return;
  const cleared = outer.map((r, k) => Math.min(r - WORN_GAP, goal[k]));
  move(worn, cleared);
}
