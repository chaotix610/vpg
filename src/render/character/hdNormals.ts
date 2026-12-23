/**
 * Shades the HD parts as one surface.
 *
 * Each part's normals come from the file it was fitted in. Parts from different files, and parts
 * the runtime moved to close a waist or a knee, would meet in a visible line. Here every vertex
 * gets the area-weighted normal of all triangles that touch its place, whichever part they belong
 * to. The cuts between parts also leave very thin triangles, across which the shading would jump,
 * so on broad surfaces (`broad`: torso, arms, legs) the normal is averaged over a patch of skin.
 */

export interface ShadedPart {
  readonly positions: Float32Array;
  readonly indices: ArrayLike<number>;
  /** For the whole part, or for each of its vertices. */
  readonly broad: boolean | ArrayLike<number>;
  /** Vertices of a flap that goes on out of sight: it has normals of its own and does not shade the skin it hangs on. */
  readonly hidden?: ArrayLike<number>;
}

interface Place {
  /** Touched by a broad surface: every part that meets there shades it the same way. */
  broad: boolean;
  /** Only on a flap. */
  readonly hidden: boolean;
  readonly at: readonly [number, number, number];
  readonly sum: [number, number, number];
}

/** Vertices this close (metres) are the same point of the body. */
const WELD = 0.0005;
/** Radius of the patch a broad surface's normal is averaged over, in metres. */
const PATCH = 0.016;
/** Skin that faces further away than this (cosine) is another side of the body. */
const SAME_SIDE = 0.4;

const cell = (value: number) => Math.floor(value / PATCH);

export function sharedNormals(parts: readonly ShadedPart[]): Float32Array[] {
  const places = new Map<string, Place>();
  const placesOf = parts.map(({ positions: p, broad, hidden }) =>
    Array.from({ length: p.length / 3 }, (_, v) => {
      const at = [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]] as const;
      const key = at.map((value) => Math.round(value / WELD)).join();
      const wide = typeof broad === "boolean" ? broad : Boolean(broad[v]);
      if (hidden?.[v]) return { broad: false, hidden: true, at, sum: [0, 0, 0] } satisfies Place;
      let place = places.get(key);
      if (!place) places.set(key, (place = { broad: wide, hidden: false, at, sum: [0, 0, 0] }));
      place.broad ||= wide;
      return place;
    }),
  );
  parts.forEach(({ positions: p, indices, hidden }, part) => {
    for (let t = 0; t < indices.length; t += 3) {
      const flap = Boolean(hidden && (hidden[indices[t]] || hidden[indices[t + 1]] || hidden[indices[t + 2]]));
      const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
      const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
      const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      for (let k = 0; k < 3; k += 1) {
        const { sum, hidden: onFlap } = placesOf[part][indices[t + k]];
        if (flap && !onFlap) continue;
        for (let i = 0; i < 3; i += 1) sum[i] += normal[i];
      }
    }
  });

  const cells = new Map<string, Place[]>();
  for (const place of places.values()) {
    const key = place.at.map(cell).join();
    const list = cells.get(key);
    if (list) list.push(place);
    else cells.set(key, [place]);
  }
  const averaged = new Map<Place, readonly [number, number, number]>();
  const average = (place: Place) => {
    let known = averaged.get(place);
    if (known) return known;
    const { at, sum } = place;
    const size = Math.hypot(...sum);
    const total: [number, number, number] = [0, 0, 0];
    const [cx, cy, cz] = at.map(cell);
    for (let x = cx - 1; x <= cx + 1; x += 1) for (let y = cy - 1; y <= cy + 1; y += 1) for (let z = cz - 1; z <= cz + 1; z += 1) {
      for (const near of cells.get(`${x},${y},${z}`) ?? []) {
        const d2 = ((near.at[0] - at[0]) ** 2 + (near.at[1] - at[1]) ** 2 + (near.at[2] - at[2]) ** 2) / (PATCH * PATCH);
        if (d2 >= 1) continue;
        const facing = near.sum[0] * sum[0] + near.sum[1] * sum[1] + near.sum[2] * sum[2];
        if (facing < SAME_SIDE * size * Math.hypot(...near.sum)) continue;
        const weight = (1 - d2) ** 2;
        for (let i = 0; i < 3; i += 1) total[i] += near.sum[i] * weight;
      }
    }
    averaged.set(place, (known = total));
    return known;
  };

  return placesOf.map((own) => {
    const normals = new Float32Array(own.length * 3);
    own.forEach((place, v) => {
      const sum = place.broad ? average(place) : place.sum;
      const length = Math.hypot(...sum);
      // A point with triangles of no size only faces up: shaders cannot take a normal of no length.
      for (let i = 0; i < 3; i += 1) normals[v * 3 + i] = length ? sum[i] / length : i === 1 ? 1 : 0;
    });
    return normals;
  });
}
