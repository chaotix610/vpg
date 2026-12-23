import { BREAST_BONES } from "@/content/vpgFemaleRig";
import type { GlbMeshData } from "@/content/glbReader";
import { VPG_RIG_TEMPLATE } from "@/content/vpgRigTemplate";

/**
 * The HD creator's additional women's bodies (scripts/blender/build_sculpted_bodies.py).
 *
 * All HD parts a woman wears were made around one body surface. A `BodyShape` knows where every
 * point of that surface lies on another body, and takes everything near it along: skin, tights,
 * boots, skirts and coat tails. Whatever stood off the old skin stands off the new one as far.
 */

/** What `BodyShape.bend()` changes about a part. */
export type BendableMesh = Pick<GlbMeshData, "positions" | "normals" | "joints" | "weights">;

/** Edge of the search grid's cells in metres; the points of the surface are about a centimetre apart. */
const CELL = 0.02;
/** A place is moved by the points within one and a half times the distance of the nearest one, and this much more. */
const BLEND = 0.012;
/** That distance at most goes this far beyond the nearest point, for places far off the skin. */
const WIDEST_BLEND = 0.05;
/**
 * Cloth further off the skin than `CLOSE` hangs more and more freely, and from `LOOSE` on quite: it goes
 * where the body around it goes on the whole (over `HANGING_BLEND` more), not into every hollow.
 */
const [CLOSE, LOOSE, HANGING_BLEND] = [0.015, 0.05, 0.1];
/** A skirt hangs from the hips: from `HIPS` down to `THIGHS` (heights) cloth gets loose this much sooner. */
const [HIPS, THIGHS, SOONER] = [0.98, 0.88, 0.5];
const smoothstep = (low: number, high: number, value: number) => {
  const t = Math.min(Math.max((value - low) / (high - low), 0), 1);
  return t * t * (3 - 2 * t);
};
/** Cloth this close to the skin moves with the breasts; from `FREE` on it hangs from the chest. */
const [HELD, FREE] = [0.03, 0.08];
const FIRST_BREAST_JOINT = VPG_RIG_TEMPLATE.length;

function vertexNormals(positions: Float32Array, indices: ArrayLike<number>): Float32Array {
  const out = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
    const [ux, uy, uz] = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]];
    const [vx, vy, vz] = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const at of [a, b, c]) {
      out[at] += nx;
      out[at + 1] += ny;
      out[at + 2] += nz;
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const length = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1;
    out[i] /= length;
    out[i + 1] /= length;
    out[i + 2] /= length;
  }
  return out;
}

/** The matrix of cofactors of `m`, which turns normals the way `m` turns the surface. Rows first, `at` is where m starts. */
function cofactors(m: ArrayLike<number>, at = 0): number[] {
  const e = (r: number, c: number) => m[at + (r % 3) * 3 + (c % 3)];
  return Array.from({ length: 9 }, (_, i) => {
    const [r, c] = [Math.floor(i / 3), i % 3];
    return e(r + 1, c + 1) * e(r + 2, c + 2) - e(r + 1, c + 2) * e(r + 2, c + 1);
  });
}

/**
 * How the surface turns and stretches around each of its points: the 3 x 3 matrix that best
 * takes the edges there to where they went, and the old normal to the new one.
 */
function stretches(from: Float32Array, to: Float32Array, indices: ArrayLike<number>, before: Float32Array, after: Float32Array): Float32Array {
  const count = from.length / 3;
  const own = new Float64Array(count * 9); // sum of e e^T
  const cross = new Float64Array(count * 9); // sum of f e^T
  const add = (v: number, e: readonly number[], f: readonly number[]) => {
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        own[v * 9 + r * 3 + c] += e[r] * e[c];
        cross[v * 9 + r * 3 + c] += f[r] * e[c];
      }
    }
  };
  for (let t = 0; t < indices.length; t += 3) {
    for (let k = 0; k < 3; k += 1) {
      const [a, b] = [indices[t + k], indices[t + ((k + 1) % 3)]];
      const e = [0, 1, 2].map((i) => from[b * 3 + i] - from[a * 3 + i]);
      const f = [0, 1, 2].map((i) => to[b * 3 + i] - to[a * 3 + i]);
      add(a, e, f);
      add(b, e, f);
    }
  }
  const out = new Float32Array(count * 9);
  for (let v = 0; v < count; v += 1) {
    const at = v * 9;
    const size = own[at] + own[at + 4] + own[at + 8] || 1e-6;
    const n = [0, 1, 2].map((i) => before[v * 3 + i] * Math.sqrt(size));
    add(v, n, [0, 1, 2].map((i) => after[v * 3 + i] * Math.sqrt(size)));
    // A little of "stays as it is" keeps thin slivers from giving wild answers.
    for (let i = 0; i < 9; i += 4) {
      own[at + i] += size * 0.02;
      cross[at + i] += size * 0.02;
    }
    const inverse = cofactors(own, at); // own is symmetric
    const det = own[at] * inverse[0] + own[at + 1] * inverse[1] + own[at + 2] * inverse[2];
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        out[at + r * 3 + c] =
          (cross[at + r * 3] * inverse[c] + cross[at + r * 3 + 1] * inverse[3 + c] + cross[at + r * 3 + 2] * inverse[6 + c]) / det;
      }
    }
  }
  return out;
}

export class BodyShape {
  private readonly from: Float32Array;
  private readonly to: Float32Array;
  private readonly stretch: Float32Array;
  /** Weight of the left and the right breast bone at every point. */
  private readonly breasts: Float32Array;
  private readonly low: readonly number[];
  private readonly size: readonly number[];
  /** Points sorted by grid cell, and where each cell starts. */
  private readonly sorted: Uint32Array;
  private readonly starts: Uint32Array;

  /** `from` and `to` are the same surface on the HD women's body and on the other one. */
  constructor(from: Pick<GlbMeshData, "positions" | "indices">, to: Pick<GlbMeshData, "positions" | "joints" | "weights">) {
    if (from.positions.length !== to.positions.length) throw new Error("a body's two surfaces do not have the same points");
    this.from = from.positions;
    this.to = to.positions;
    const count = this.from.length / 3;
    this.stretch = stretches(
      this.from, this.to, from.indices,
      vertexNormals(this.from, from.indices), vertexNormals(this.to, from.indices),
    );
    this.breasts = new Float32Array(count * 2);
    for (let i = 0; i < count * 4; i += 1) {
      const side = (to.joints?.[i] ?? 0) - FIRST_BREAST_JOINT;
      if (side >= 0 && side < BREAST_BONES.length) this.breasts[(i >> 2) * 2 + side] += to.weights![i];
    }

    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    this.from.forEach((value, i) => {
      low[i % 3] = Math.min(low[i % 3], value);
      high[i % 3] = Math.max(high[i % 3], value);
    });
    this.low = low;
    this.size = low.map((value, k) => Math.floor((high[k] - value) / CELL) + 1);
    const cells = Uint32Array.from({ length: count }, (_, v) => {
      const [x, y, z] = [0, 1, 2].map((k) => Math.floor((this.from[v * 3 + k] - low[k]) / CELL));
      return (x * this.size[1] + y) * this.size[2] + z;
    });
    this.starts = new Uint32Array(this.size[0] * this.size[1] * this.size[2] + 1);
    for (const cell of cells) this.starts[cell + 1] += 1;
    for (let i = 1; i < this.starts.length; i += 1) this.starts[i] += this.starts[i - 1];
    const next = this.starts.slice();
    this.sorted = new Uint32Array(count);
    cells.forEach((cell, v) => {
      this.sorted[next[cell]] = v;
      next[cell] += 1;
    });
  }

  /** Collects the points within `reach` of a place in `found`, with their squared distances in `squares`. */
  private near(x: number, y: number, z: number, reach: number, found: number[], squares: number[]): void {
    found.length = 0;
    squares.length = 0;
    const { low, size, from, sorted, starts } = this;
    const first = (value: number, k: number) => Math.max(Math.floor((value - reach - low[k]) / CELL), 0);
    const last = (value: number, k: number) => Math.min(Math.floor((value + reach - low[k]) / CELL), size[k] - 1);
    const [z0, z1] = [first(z, 2), last(z, 2)];
    if (z0 > z1) return;
    for (let cx = first(x, 0), endX = last(x, 0); cx <= endX; cx += 1) {
      for (let cy = first(y, 1), endY = last(y, 1); cy <= endY; cy += 1) {
        const row = (cx * size[1] + cy) * size[2];
        for (let i = starts[row + z0], end = starts[row + z1 + 1]; i < end; i += 1) {
          const v = sorted[i];
          const square = (from[v * 3] - x) ** 2 + (from[v * 3 + 1] - y) ** 2 + (from[v * 3 + 2] - z) ** 2;
          if (square > reach * reach) continue;
          found.push(v);
          squares.push(square);
        }
      }
    }
  }

  /** Where the parts of a dressed wrestler go on this body, with the breast bones' share of their weights. */
  bend<T extends BendableMesh>(data: T): T {
    const { from, to, stretch, breasts } = this;
    const count = data.positions.length / 3;
    const positions = new Float32Array(data.positions.length);
    const normals = data.normals && new Float32Array(data.normals);
    const joints = data.joints && new Uint8Array(data.joints);
    const weights = data.weights && new Float32Array(data.weights);
    const found: number[] = [];
    const squares: number[] = [];
    const matrix = new Float64Array(9);
    for (let v = 0; v < count; v += 1) {
      const at = v * 3;
      const [x, y, z] = [data.positions[at], data.positions[at + 1], data.positions[at + 2]];
      let reach = CELL;
      for (this.near(x, y, z, reach, found, squares); !found.length; this.near(x, y, z, reach, found, squares)) reach *= 2;
      const closest = Math.sqrt(Math.min(...squares));
      const sooner = 1 - SOONER * (1 - smoothstep(THIGHS, HIPS, y));
      const hangs = smoothstep(CLOSE * sooner, LOOSE * sooner, closest);
      reach = closest + Math.min(closest * 0.5 + BLEND, WIDEST_BLEND) + hangs * HANGING_BLEND;
      this.near(x, y, z, reach, found, squares);

      matrix.fill(0);
      let [total, px, py, pz, left, right] = [0, 0, 0, 0, 0, 0];
      for (let i = 0; i < found.length; i += 1) {
        const p = found[i];
        const distance = Math.sqrt(squares[i]);
        // Falls to nothing at the end of the reach, and grows without limit at the point itself.
        const w = ((reach - distance) / (reach * Math.max(distance, 1e-7))) ** 2;
        const away = [x - from[p * 3], y - from[p * 3 + 1], z - from[p * 3 + 2]];
        const [dx, dy, dz] = away.map((d) => d * (1 - hangs));
        const m = p * 9;
        px += w * (to[p * 3] + away[0] * hangs + stretch[m] * dx + stretch[m + 1] * dy + stretch[m + 2] * dz);
        py += w * (to[p * 3 + 1] + away[1] * hangs + stretch[m + 3] * dx + stretch[m + 4] * dy + stretch[m + 5] * dz);
        pz += w * (to[p * 3 + 2] + away[2] * hangs + stretch[m + 6] * dx + stretch[m + 7] * dy + stretch[m + 8] * dz);
        for (let k = 0; k < 9; k += 1) matrix[k] += w * stretch[m + k];
        left += w * breasts[p * 2];
        right += w * breasts[p * 2 + 1];
        total += w;
      }
      positions[at] = px / total;
      positions[at + 1] = py / total;
      positions[at + 2] = pz / total;
      if (normals) {
        const turn = cofactors(matrix);
        const [nx, ny, nz] = [normals[at], normals[at + 1], normals[at + 2]];
        const n = [0, 3, 6].map((r) => turn[r] * nx + turn[r + 1] * ny + turn[r + 2] * nz);
        const length = Math.hypot(...n) || 1;
        for (let k = 0; k < 3; k += 1) normals[at + k] = n[k] / length;
      }
      if (joints && weights && left + right > 0) {
        const held = Math.min(Math.max((FREE - closest) / (FREE - HELD), 0), 1) / total;
        share(joints, weights, v * 4, [left * held, right * held]);
      }
    }
    return { ...data, positions, normals, joints, weights };
  }
}

/** Gives the breast bones their share of a vertex's weights. It keeps its four strongest joints. */
function share(joints: Uint8Array, weights: Float32Array, at: number, breasts: readonly number[]): void {
  const rest = 1 - breasts[0] - breasts[1];
  const all = [0, 1, 2, 3].map((k) => [joints[at + k], weights[at + k] * rest]);
  breasts.forEach((weight, side) => all.push([FIRST_BREAST_JOINT + side, weight]));
  const strongest = all.filter(([, weight]) => weight > 1e-3).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const total = strongest.reduce((sum, [, weight]) => sum + weight, 0);
  for (let k = 0; k < 4; k += 1) {
    joints[at + k] = strongest[k]?.[0] ?? 0;
    weights[at + k] = (strongest[k]?.[1] ?? 0) / total;
  }
}
