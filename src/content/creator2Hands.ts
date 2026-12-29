/**
 * Procedural 5-finger hand splitter and VPG Rig 2.0 finger skinner for
 * HD Character Creator 2.
 *
 * Every SvR 2008/2009/2010 body mesh arrives with a separate thumb and fused
 * fingers (index + 3-finger mitten on 2009/2010, or 4-finger mitten on 2008),
 * sometimes split across multiple materials/primitives (e.g. Triple H's finger
 * tape or CM Punk's knuckle tattoos).
 *
 * During `assembleRig()`, this pass:
 * 1. Collects ALL hand primitives on each side (`l` / `r`) as one unified hand.
 * 2. Finds each hand's true geometric knuckle plane proximal to the original
 *    index-to-middle V-notch (independent of generic skeleton bone offsets).
 * 3. Clips every hand primitive cleanly at that knuckle plane and seals the
 *    palm cross-section watertight.
 * 4. Builds 4 anatomically proportioned 3-phalanx fingers (index, middle, ring,
 *    pinky) anchored directly to the clipped palm cross-section, routing each
 *    segment to its matching source primitive/material with seamless UV & color
 *    projection.
 * 5. Re-weights the existing thumb across `thumb_01..03` consistently across
 *    all hand primitives and aligns all VPG Rig 2.0 finger bone heads to match.
 */

import { VPG2_INDEX, type Vec3, type Vpg2Primitive } from "./creator2Rig";

type Side = "l" | "r";
type FingerName = "index" | "middle" | "ring" | "pinky";

interface FingerSpec {
  readonly name: FingerName;
  /** Relative center across [zMax -> zMin] (0 = index outer edge, 1 = pinky outer edge). */
  readonly zFrac: number;
  /** Length relative to middle finger length. */
  readonly lenFrac: number;
  /** Lateral half-width (Z radius) relative to total 4-finger span width. */
  readonly widthFrac: number;
  /** Knuckle axial offset along the hand axis (in metres, positive = further from wrist). */
  readonly baseShift: number;
  /** Slight vertical knuckle arch offset (in metres). */
  readonly archY: number;
  /** Slight lateral splay at the fingertip (in metres, +Z toward thumb, -Z toward pinky). */
  readonly splayZ: number;
}

const FINGER_SPECS: readonly FingerSpec[] = [
  { name: "index", zFrac: 0.12, lenFrac: 0.91, widthFrac: 0.12, baseShift: 0.002, archY: 0.0005, splayZ: 0.001 },
  { name: "middle", zFrac: 0.376, lenFrac: 1.0, widthFrac: 0.122, baseShift: 0.004, archY: 0.0015, splayZ: 0.0 },
  { name: "ring", zFrac: 0.634, lenFrac: 0.93, widthFrac: 0.118, baseShift: 0.002, archY: 0.0006, splayZ: -0.001 },
  { name: "pinky", zFrac: 0.892, lenFrac: 0.78, widthFrac: 0.108, baseShift: -0.002, archY: -0.0006, splayZ: -0.002 },
];

interface RingSpec {
  readonly t: number;
  readonly rScale: number;
  readonly seg: 0 | 1 | 2 | 3; // 0 = hand, 1 = _01, 2 = _02, 3 = _03
  readonly nextSeg?: 1 | 2 | 3;
  readonly blend?: number;
}

const FINGER_RINGS: readonly RingSpec[] = [
  { t: -0.14, rScale: 0.92, seg: 0 },
  { t: 0.0, rScale: 1.04, seg: 0, nextSeg: 1, blend: 0.5 },
  { t: 0.21, rScale: 0.96, seg: 1 },
  { t: 0.43, rScale: 0.92, seg: 1, nextSeg: 2, blend: 0.5 },
  { t: 0.59, rScale: 0.86, seg: 2 },
  { t: 0.74, rScale: 0.82, seg: 2, nextSeg: 3, blend: 0.5 },
  { t: 0.87, rScale: 0.75, seg: 3 },
  { t: 0.955, rScale: 0.55, seg: 3 },
];

const RADIAL_SEGMENTS = 8;

interface SourceTri {
  primIdx: number;
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
  nx: number; ny: number; nz: number;
  au: number; av: number;
  bu: number; bv: number;
  cu: number; cv: number;
  ac?: [number, number, number, number];
  bc?: [number, number, number, number];
  cc?: [number, number, number, number];
}

interface VertexDataRow {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  u: number; v: number;
  j0: number; j1: number; j2: number; j3: number;
  w0: number; w1: number; w2: number; w3: number;
  c0: number; c1: number; c2: number; c3: number;
}

interface PrimWork {
  prim: Vpg2Primitive;
  hasColors: boolean;
  origVertCount: number;
  isThumbVert: Uint8Array;
  isFingerVert: Uint8Array;
  rows: VertexDataRow[];
  newIndices: number[];
  cutBoundaryEdges: Array<[number, number]>;
  edgeCache: Map<string, number>;
}

function boneWeight(p: Vpg2Primitive, v: number, boneIdx: number): number {
  let sum = 0;
  for (let c = 0; c < 4; c += 1) {
    if (p.joints[v * 4 + c] === boneIdx) sum += p.weights[v * 4 + c];
  }
  return sum;
}

function readRow(p: Vpg2Primitive, v: number): VertexDataRow {
  return {
    x: p.positions[v * 3],
    y: p.positions[v * 3 + 1],
    z: p.positions[v * 3 + 2],
    nx: p.normals[v * 3],
    ny: p.normals[v * 3 + 1],
    nz: p.normals[v * 3 + 2],
    u: p.uvs[v * 2],
    v: p.uvs[v * 2 + 1],
    j0: p.joints[v * 4],
    j1: p.joints[v * 4 + 1],
    j2: p.joints[v * 4 + 2],
    j3: p.joints[v * 4 + 3],
    w0: p.weights[v * 4],
    w1: p.weights[v * 4 + 1],
    w2: p.weights[v * 4 + 2],
    w3: p.weights[v * 4 + 3],
    c0: p.colors ? p.colors[v * 4] : 1,
    c1: p.colors ? p.colors[v * 4 + 1] : 1,
    c2: p.colors ? p.colors[v * 4 + 2] : 1,
    c3: p.colors ? p.colors[v * 4 + 3] : 1,
  };
}

function lerpRow(a: VertexDataRow, b: VertexDataRow, t: number): VertexDataRow {
  const s = 1 - t;
  const nx = a.nx * s + b.nx * t;
  const ny = a.ny * s + b.ny * t;
  const nz = a.nz * s + b.nz * t;
  const nl = Math.hypot(nx, ny, nz) || 1;
  const map = new Map<number, number>();
  const addW = (j: number, w: number) => {
    if (w > 1e-4) map.set(j, (map.get(j) ?? 0) + w);
  };
  addW(a.j0, a.w0 * s); addW(a.j1, a.w1 * s); addW(a.j2, a.w2 * s); addW(a.j3, a.w3 * s);
  addW(b.j0, b.w0 * t); addW(b.j1, b.w1 * t); addW(b.j2, b.w2 * t); addW(b.j3, b.w3 * t);
  const top = [...map].sort((x, y) => y[1] - x[1]).slice(0, 4);
  const wSum = top.reduce((acc, e) => acc + e[1], 0) || 1;
  return {
    x: a.x * s + b.x * t,
    y: a.y * s + b.y * t,
    z: a.z * s + b.z * t,
    nx: nx / nl,
    ny: ny / nl,
    nz: nz / nl,
    u: a.u * s + b.u * t,
    v: a.v * s + b.v * t,
    j0: top[0]?.[0] ?? a.j0,
    j1: top[1]?.[0] ?? 0,
    j2: top[2]?.[0] ?? 0,
    j3: top[3]?.[0] ?? 0,
    w0: (top[0]?.[1] ?? 1) / wSum,
    w1: (top[1]?.[1] ?? 0) / wSum,
    w2: (top[2]?.[1] ?? 0) / wSum,
    w3: (top[3]?.[1] ?? 0) / wSum,
    c0: a.c0 * s + b.c0 * t,
    c1: a.c1 * s + b.c1 * t,
    c2: a.c2 * s + b.c2 * t,
    c3: a.c3 * s + b.c3 * t,
  };
}

function closestPointOnTri(
  px: number, py: number, pz: number,
  t: SourceTri,
): { distSq: number; wa: number; wb: number; wc: number } {
  const abx = t.bx - t.ax, aby = t.by - t.ay, abz = t.bz - t.az;
  const acx = t.cx - t.ax, acy = t.cy - t.ay, acz = t.cz - t.az;
  const apx = px - t.ax, apy = py - t.ay, apz = pz - t.az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let wa: number, wb: number, wc: number;

  if (d1 <= 0 && d2 <= 0) {
    wa = 1; wb = 0; wc = 0;
  } else {
    const bpx = px - t.bx, bpy = py - t.by, bpz = pz - t.bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) {
      wa = 0; wb = 1; wc = 0;
    } else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        wa = 1 - v; wb = v; wc = 0;
      } else {
        const cpx = px - t.cx, cpy = py - t.cy, cpz = pz - t.cz;
        const d5 = abx * cpx + aby * cpy + abz * cpz;
        const d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) {
          wa = 0; wb = 0; wc = 1;
        } else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const w = d2 / (d2 - d6);
            wa = 1 - w; wb = 0; wc = w;
          } else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
              const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
              wa = 0; wb = 1 - w; wc = w;
            } else {
              const denom = 1 / (va + vb + vc);
              wb = vb * denom;
              wc = vc * denom;
              wa = 1 - wb - wc;
            }
          }
        }
      }
    }
  }

  const qx = wa * t.ax + wb * t.bx + wc * t.cx;
  const qy = wa * t.ay + wb * t.by + wc * t.cy;
  const qz = wa * t.az + wb * t.bz + wc * t.cz;
  const dx = px - qx, dy = py - qy, dz = pz - qz;
  return { distSq: dx * dx + dy * dy + dz * dz, wa, wb, wc };
}

function sampleSurface(
  px: number, py: number, pz: number,
  nx: number, ny: number, nz: number,
  tris: readonly SourceTri[],
  hasColors: boolean,
  restrictPrimIdx: number = -1,
): { primIdx: number; u: number; v: number; c0: number; c1: number; c2: number; c3: number } {
  let bestScore = Infinity;
  let bestTri = tris[0];
  let bestWa = 1, bestWb = 0, bestWc = 0;

  for (let i = 0; i < tris.length; i += 1) {
    const t = tris[i];
    if (restrictPrimIdx >= 0 && t.primIdx !== restrictPrimIdx) continue;
    const hit = closestPointOnTri(px, py, pz, t);
    const dot = nx * t.nx + ny * t.ny + nz * t.nz;
    const penalty = dot < -0.15 ? 0.0004 : 0;
    const score = hit.distSq + penalty;
    if (score < bestScore) {
      bestScore = score;
      bestTri = t;
      bestWa = hit.wa;
      bestWb = hit.wb;
      bestWc = hit.wc;
    }
  }

  const u = bestWa * bestTri.au + bestWb * bestTri.bu + bestWc * bestTri.cu;
  const v = bestWa * bestTri.av + bestWb * bestTri.bv + bestWc * bestTri.cv;
  if (hasColors && bestTri.ac && bestTri.bc && bestTri.cc) {
    return {
      primIdx: bestTri.primIdx,
      u,
      v,
      c0: bestWa * bestTri.ac[0] + bestWb * bestTri.bc[0] + bestWc * bestTri.cc[0],
      c1: bestWa * bestTri.ac[1] + bestWb * bestTri.bc[1] + bestWc * bestTri.cc[1],
      c2: bestWa * bestTri.ac[2] + bestWb * bestTri.bc[2] + bestWc * bestTri.cc[2],
      c3: bestWa * bestTri.ac[3] + bestWb * bestTri.bc[3] + bestWc * bestTri.cc[3],
    };
  }
  return { primIdx: bestTri.primIdx, u, v, c0: 1, c1: 1, c2: 1, c3: 1 };
}

/**
 * Find ALL primitives in `bodyPrims` that participate in the hand's finger region on `side`.
 * Multi-material hands (e.g. Triple H's taped fingers or CM Punk's knuckle tattoos) span 2+
 * primitives; processing them together guarantees zero leftover unclipped mittens.
 */
function findHandPrimitives(
  bodyPrims: readonly Vpg2Primitive[],
  s: Side,
  N: Record<string, Vec3>,
): Vpg2Primitive[] {
  const side = s === "l" ? 1 : -1;
  const mid1Idx = VPG2_INDEX[`middle_01_${s}`];
  const mid2Idx = VPG2_INDEX[`middle_02_${s}`];
  const handRef = N[`middle_01_${s}`];
  const result: Vpg2Primitive[] = [];

  for (const p of bodyPrims) {
    const verts = p.positions.length / 3;
    let fingerCount = 0;
    let sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < verts; i += 1) {
      if (p.positions[i * 3] * side <= 0.2) continue;
      if (boneWeight(p, i, mid1Idx) + boneWeight(p, i, mid2Idx) > 0.08) {
        fingerCount += 1;
        sx += p.positions[i * 3];
        sy += p.positions[i * 3 + 1];
        sz += p.positions[i * 3 + 2];
      }
    }
    if (fingerCount >= 4) {
      const cx = sx / fingerCount, cy = sy / fingerCount, cz = sz / fingerCount;
      const distToHand = Math.hypot(cx - handRef[0], cy - handRef[1], cz - handRef[2]);
      if (distToHand < 0.25) result.push(p);
    }
  }
  return result;
}

/**
 * Sweep cross-sections along `ax = x * side` over the combined non-thumb hand triangles
 * to locate the exact axial coordinate where the original index finger separates from
 * the 3-finger mitten (creating 2+ disjoint Z intervals). Returns null for fused 4-finger
 * mittens (SvR 2008).
 */
function findSplitPlaneX(
  works: readonly PrimWork[],
  side: 1 | -1,
  minX: number,
  maxX: number,
): number | null {
  const handLen = maxX - minX;
  if (handLen < 0.04) return null;

  // Collect all non-thumb hand triangles on this side
  const tris: Array<[number, number, number, number, number, number]> = []; // x0,z0, x1,z1, x2,z2
  for (const w of works) {
    const ix = w.prim.indices;
    const pos = w.prim.positions;
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t], b = ix[t + 1], c = ix[t + 2];
      const ax = pos[a * 3] * side, bx = pos[b * 3] * side, cx = pos[c * 3] * side;
      if (ax < minX - 0.01 && bx < minX - 0.01 && cx < minX - 0.01) continue;
      if (w.isThumbVert[a] || w.isThumbVert[b] || w.isThumbVert[c]) continue;
      tris.push([ax, pos[a * 3 + 2], bx, pos[b * 3 + 2], cx, pos[c * 3 + 2]]);
    }
  }
  if (!tris.length) return null;

  // Sweep from 35% to 75% of hand length in 1.5% increments
  for (let frac = 0.35; frac <= 0.75; frac += 0.015) {
    const x = minX + handLen * frac;
    const segs: Array<[number, number]> = [];
    for (let i = 0; i < tris.length; i += 1) {
      const [x0, z0, x1, z1, x2, z2] = tris[i];
      const hits: number[] = [];
      const checkEdge = (xa: number, za: number, xb: number, zb: number) => {
        if ((xa <= x && xb >= x) || (xb <= x && xa >= x)) {
          const dx = xb - xa;
          if (Math.abs(dx) > 1e-6) hits.push(za + ((zb - za) * (x - xa)) / dx);
        }
      };
      checkEdge(x0, z0, x1, z1);
      checkEdge(x1, z1, x2, z2);
      checkEdge(x2, z2, x0, z0);
      if (hits.length >= 2) {
        const lo = Math.min(hits[0], hits[1], hits[hits.length - 1]);
        const hi = Math.max(hits[0], hits[1], hits[hits.length - 1]);
        segs.push([lo, hi]);
      }
    }
    if (!segs.length) continue;
    segs.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [[segs[0][0], segs[0][1]]];
    for (let i = 1; i < segs.length; i += 1) {
      const last = merged[merged.length - 1];
      if (segs[i][0] <= last[1] + 0.003) last[1] = Math.max(last[1], segs[i][1]);
      else merged.push([segs[i][0], segs[i][1]]);
    }
    if (merged.length >= 2) return x;
  }
  return null;
}

/**
 * Re-skin existing thumb vertices across ALL hand primitives on `side` using one shared
 * thumb axis & span so multi-material thumbs deform cleanly across `thumb_01..03`.
 */
function reskinThumbUnified(
  works: readonly PrimWork[],
  s: Side,
  N: Record<string, Vec3>,
): void {
  const side = s === "l" ? 1 : -1;
  const thumb1Idx = VPG2_INDEX[`thumb_01_${s}`];
  const thumb2Idx = VPG2_INDEX[`thumb_02_${s}`];
  const thumb3Idx = VPG2_INDEX[`thumb_03_${s}`];
  const handIdx = VPG2_INDEX[`hand_${s}`];

  const base = N[`thumb_01_${s}`];
  const origTip = N[`thumb_04_leaf_${s}`];
  const dirX = origTip[0] - base[0];
  const dirY = origTip[1] - base[1];
  const dirZ = origTip[2] - base[2];
  const dirLen = Math.hypot(dirX, dirY, dirZ) || 0.08;
  const ux = dirX / dirLen, uy = dirY / dirLen, uz = dirZ / dirLen;

  const refs: Array<{ w: PrimWork; idx: number }> = [];
  let minProj = Infinity;
  let maxProj = -Infinity;
  let tipX = origTip[0], tipY = origTip[1], tipZ = origTip[2];

  for (const w of works) {
    for (let i = 0; i < w.rows.length; i += 1) {
      const r = w.rows[i];
      if (r.x * side <= 0.2) continue;
      let tw = 0;
      if (r.j0 === thumb1Idx) tw += r.w0;
      if (r.j1 === thumb1Idx) tw += r.w1;
      if (r.j2 === thumb1Idx) tw += r.w2;
      if (r.j3 === thumb1Idx) tw += r.w3;
      if (tw > 0.1) {
        refs.push({ w, idx: i });
        const proj = (r.x - base[0]) * ux + (r.y - base[1]) * uy + (r.z - base[2]) * uz;
        if (proj < minProj) minProj = proj;
        if (proj > maxProj) {
          maxProj = proj;
          tipX = r.x; tipY = r.y; tipZ = r.z;
        }
      }
    }
  }

  if (refs.length < 4 || maxProj <= minProj + 0.008) return;

  const spanX = tipX - base[0];
  const spanY = tipY - base[1];
  const spanZ = tipZ - base[2];
  const spanLen = Math.hypot(spanX, spanY, spanZ) || dirLen;
  const ax = spanX / spanLen, ay = spanY / spanLen, az = spanZ / spanLen;

  N[`thumb_02_${s}`] = [base[0] + spanX * 0.36, base[1] + spanY * 0.36, base[2] + spanZ * 0.36];
  N[`thumb_03_${s}`] = [base[0] + spanX * 0.68, base[1] + spanY * 0.68, base[2] + spanZ * 0.68];
  N[`thumb_04_leaf_${s}`] = [tipX, tipY, tipZ];

  let pMin = Infinity, pMax = -Infinity;
  const projs = refs.map(({ w, idx }) => {
    const r = w.rows[idx];
    const p = (r.x - base[0]) * ax + (r.y - base[1]) * ay + (r.z - base[2]) * az;
    if (p < pMin) pMin = p;
    if (p > pMax) pMax = p;
    return p;
  });
  const pSpan = Math.max(0.01, pMax - pMin);

  for (let k = 0; k < refs.length; k += 1) {
    const r = refs[k].w.rows[refs[k].idx];
    const t = Math.max(0, Math.min(1, (projs[k] - pMin) / pSpan));
    let hw = 0;
    if (r.j0 === handIdx) hw += r.w0;
    if (r.j1 === handIdx) hw += r.w1;
    if (r.j2 === handIdx) hw += r.w2;
    if (r.j3 === handIdx) hw += r.w3;
    const rem = 1 - hw;

    let bA = thumb1Idx, bB = thumb2Idx, wA = 1, wB = 0;
    if (t < 0.25) {
      bA = thumb1Idx; wA = 1; wB = 0;
    } else if (t < 0.48) {
      const f = (t - 0.25) / 0.23;
      bA = thumb1Idx; bB = thumb2Idx; wA = 1 - f; wB = f;
    } else if (t < 0.60) {
      bA = thumb2Idx; wA = 1; wB = 0;
    } else if (t < 0.80) {
      const f = (t - 0.60) / 0.20;
      bA = thumb2Idx; bB = thumb3Idx; wA = 1 - f; wB = f;
    } else {
      bA = thumb3Idx; wA = 1; wB = 0;
    }

    const pairs: Array<[number, number]> = [];
    if (hw > 1e-3) pairs.push([handIdx, hw]);
    if (rem * wA > 1e-3) pairs.push([bA, rem * wA]);
    if (rem * wB > 1e-3) pairs.push([bB, rem * wB]);
    pairs.sort((a, b) => b[1] - a[1]);
    const sum = pairs.reduce((acc, e) => acc + e[1], 0) || 1;
    r.j0 = pairs[0]?.[0] ?? thumb1Idx; r.w0 = (pairs[0]?.[1] ?? 1) / sum;
    r.j1 = pairs[1]?.[0] ?? 0;         r.w1 = (pairs[1]?.[1] ?? 0) / sum;
    r.j2 = pairs[2]?.[0] ?? 0;         r.w2 = (pairs[2]?.[1] ?? 0) / sum;
    r.j3 = 0;                          r.w3 = 0;
  }
}

function compactAndWrite(w: PrimWork): void {
  const used = new Int32Array(w.rows.length).fill(-1);
  let nextCompact = 0;
  for (let i = 0; i < w.newIndices.length; i += 1) {
    const v = w.newIndices[i];
    if (used[v] === -1) used[v] = nextCompact++;
  }

  const positions = new Float32Array(nextCompact * 3);
  const normals = new Float32Array(nextCompact * 3);
  const uvs = new Float32Array(nextCompact * 2);
  const joints = new Uint8Array(nextCompact * 4);
  const weights = new Float32Array(nextCompact * 4);
  const colors = w.hasColors ? new Float32Array(nextCompact * 4) : null;

  for (let oldIdx = 0; oldIdx < w.rows.length; oldIdx += 1) {
    const ni = used[oldIdx];
    if (ni === -1) continue;
    const r = w.rows[oldIdx];
    positions[ni * 3] = r.x;
    positions[ni * 3 + 1] = r.y;
    positions[ni * 3 + 2] = r.z;
    normals[ni * 3] = r.nx;
    normals[ni * 3 + 1] = r.ny;
    normals[ni * 3 + 2] = r.nz;
    uvs[ni * 2] = r.u;
    uvs[ni * 2 + 1] = r.v;
    joints[ni * 4] = r.j0;
    joints[ni * 4 + 1] = r.j1;
    joints[ni * 4 + 2] = r.j2;
    joints[ni * 4 + 3] = r.j3;
    weights[ni * 4] = r.w0;
    weights[ni * 4 + 1] = r.w1;
    weights[ni * 4 + 2] = r.w2;
    weights[ni * 4 + 3] = r.w3;
    if (colors) {
      colors[ni * 4] = r.c0;
      colors[ni * 4 + 1] = r.c1;
      colors[ni * 4 + 2] = r.c2;
      colors[ni * 4 + 3] = r.c3;
    }
  }

  const indices = new Uint16Array(w.newIndices.length);
  for (let i = 0; i < w.newIndices.length; i += 1) {
    indices[i] = used[w.newIndices[i]];
  }

  w.prim.positions = positions;
  w.prim.normals = normals;
  w.prim.uvs = uvs;
  w.prim.joints = joints;
  w.prim.weights = weights;
  w.prim.colors = colors;
  w.prim.indices = indices;
}

/**
 * Split one side (`"l"` or `"r"`) across ALL hand primitives jointly into 5 individual,
 * cleanly attached, VPG Rig 2.0 skinned fingers.
 */
function splitHandSideUnified(
  handPrims: Vpg2Primitive[],
  s: Side,
  N: Record<string, Vec3>,
): void {
  const side = s === "l" ? 1 : -1;
  const handIdx = VPG2_INDEX[`hand_${s}`];
  const thumb1Idx = VPG2_INDEX[`thumb_01_${s}`];
  const mid1Idx = VPG2_INDEX[`middle_01_${s}`];
  const mid2Idx = VPG2_INDEX[`middle_02_${s}`];

  const works: PrimWork[] = handPrims.map((prim) => {
    const origVertCount = prim.positions.length / 3;
    const isThumbVert = new Uint8Array(origVertCount);
    const isFingerVert = new Uint8Array(origVertCount);
    const rows: VertexDataRow[] = [];
    for (let i = 0; i < origVertCount; i += 1) {
      rows.push(readRow(prim, i));
      if (prim.positions[i * 3] * side <= 0.2) continue;
      if (boneWeight(prim, i, thumb1Idx) > 0.08) isThumbVert[i] = 1;
      if (boneWeight(prim, i, mid1Idx) + boneWeight(prim, i, mid2Idx) > 0.08) isFingerVert[i] = 1;
    }
    return {
      prim,
      hasColors: prim.colors !== null,
      origVertCount,
      isThumbVert,
      isFingerVert,
      rows,
      newIndices: [],
      cutBoundaryEdges: [],
      edgeCache: new Map<string, number>(),
    };
  });

  // Measure combined hand axial bounds [handMinX .. tipX] across all hand primitives
  const boneWristX = N[`hand_${s}`][0] * side;
  const boneMidX = N[`middle_01_${s}`][0] * side;
  let handMinX = Infinity;
  let tipX = -Infinity;
  let fingerMinX = Infinity;

  for (const w of works) {
    for (let i = 0; i < w.origVertCount; i += 1) {
      const ax = w.rows[i].x * side;
      if (ax <= 0.2) continue;
      if (w.isThumbVert[i]) continue;
      const hw = boneWeight(w.prim, i, handIdx);
      if (hw > 0.08 || w.isFingerVert[i]) {
        if (ax < handMinX) handMinX = ax;
      }
      if (w.isFingerVert[i]) {
        if (ax > tipX) tipX = ax;
        if (ax < fingerMinX) fingerMinX = ax;
      }
    }
  }

  if (!Number.isFinite(tipX) || !Number.isFinite(handMinX)) return;
  // Guard handMinX against wristbands extending far up the forearm
  const wristRefX = Math.max(handMinX, Math.min(boneWristX, tipX - 0.16));
  const estHandLen = tipX - wristRefX;
  if (estHandLen < 0.08) return;

  // Measure the distal 4-finger lateral span [fingZMin .. fingZMax] and tip Y from the distal 35%
  const distalProbeX = tipX - Math.min(0.065, estHandLen * 0.35);
  let fingZMin = Infinity, fingZMax = -Infinity;
  let tipYSum = 0, tipYCount = 0;
  let distalYMin = Infinity, distalYMax = -Infinity;

  for (const w of works) {
    for (let i = 0; i < w.origVertCount; i += 1) {
      if (w.isThumbVert[i]) continue;
      const ax = w.rows[i].x * side;
      if (ax < distalProbeX) continue;
      const y = w.rows[i].y;
      const z = w.rows[i].z;
      if (z < fingZMin) fingZMin = z;
      if (z > fingZMax) fingZMax = z;
      if (y < distalYMin) distalYMin = y;
      if (y > distalYMax) distalYMax = y;
      if (ax > tipX - estHandLen * 0.18) {
        tipYSum += y;
        tipYCount += 1;
      }
    }
  }

  if (!Number.isFinite(fingZMin) || fingZMax - fingZMin < 0.025) return;
  const distalWidth = fingZMax - fingZMin;

  // Locate the exact geometric palm-to-finger split plane `splitX` (where index separates from mitten)
  const splitX = findSplitPlaneX(works, side, wristRefX, tipX);

  // Place cutX cleanly proximal to the index-to-middle V-notch so every hand slices across
  // ONE continuous solid palm loop (never through the open V-notch or half-way down the fingers).
  const targetFingerLen = Math.max(0.078, Math.min(0.115, distalWidth * 1.03));
  let cutX: number;
  if (splitX !== null) {
    // Stay ~10mm proximal to the V-notch; also clamp finger length within sane anatomical bounds
    const fromSplit = splitX - 0.01;
    const minCut = tipX - Math.max(targetFingerLen * 1.18, distalWidth * 1.2);
    const maxCut = tipX - Math.max(0.072, distalWidth * 0.88);
    cutX = Math.max(minCut, Math.min(maxCut, fromSplit));
  } else {
    // Fused 4-finger mitten (SvR 2008): place knuckle plane cleanly using anatomical proportion
    const fallback = tipX - targetFingerLen;
    cutX = Math.min(fallback, Math.max(wristRefX + estHandLen * 0.44, boneMidX));
  }

  const rawFingerLen = tipX - cutX;
  if (rawFingerLen < 0.04) return;

  const sourceFingerTris: SourceTri[] = [];
  const thumbZoneZ = fingZMax + Math.max(0.015, distalWidth * 0.2);

  const getCutVert = (w: PrimWork, iIn: number, iOut: number): number => {
    const k = iIn < iOut ? `${iIn}_${iOut}` : `${iOut}_${iIn}`;
    const existing = w.edgeCache.get(k);
    if (existing !== undefined) return existing;
    const axIn = w.rows[iIn].x * side;
    const axOut = w.rows[iOut].x * side;
    const t = Math.max(0, Math.min(1, (cutX - axIn) / ((axOut - axIn) || 1e-6)));
    const row = lerpRow(w.rows[iIn], w.rows[iOut], t);
    row.x = cutX * side;
    // Seal knuckle rim cleanly onto `hand` so the palm web moves solidly with the palm
    row.j0 = handIdx; row.w0 = 1;
    row.j1 = 0; row.w1 = 0;
    row.j2 = 0; row.w2 = 0;
    row.j3 = 0; row.w3 = 0;
    const idx = w.rows.length;
    w.rows.push(row);
    w.edgeCache.set(k, idx);
    return idx;
  };

  // Clip EVERY hand primitive on this side at `cutX` and collect all distal finger source triangles
  for (let pIdx = 0; pIdx < works.length; pIdx += 1) {
    const w = works[pIdx];
    const ix = w.prim.indices;

    const recordSourceTri = (ia: number, ib: number, ic: number) => {
      const a = w.rows[ia], b = w.rows[ib], c = w.rows[ic];
      const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
      const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      sourceFingerTris.push({
        primIdx: pIdx,
        ax: a.x, ay: a.y, az: a.z,
        bx: b.x, by: b.y, bz: b.z,
        cx: c.x, cy: c.y, cz: c.z,
        nx: nx / nl, ny: ny / nl, nz: nz / nl,
        au: a.u, av: a.v,
        bu: b.u, bv: b.v,
        cu: c.u, cv: c.v,
        ...(w.hasColors
          ? {
              ac: [a.c0, a.c1, a.c2, a.c3] as [number, number, number, number],
              bc: [b.c0, b.c1, b.c2, b.c3] as [number, number, number, number],
              cc: [c.c0, c.c1, c.c2, c.c3] as [number, number, number, number],
            }
          : {}),
      });
    };

    for (let t = 0; t < ix.length; t += 3) {
      const ia = ix[t], ib = ix[t + 1], ic = ix[t + 2];
      const a = w.rows[ia], b = w.rows[ib], c = w.rows[ic];

      if (a.x * side <= 0.2 && b.x * side <= 0.2 && c.x * side <= 0.2) {
        w.newIndices.push(ia, ib, ic);
        continue;
      }

      const touchesThumb =
        (w.isThumbVert[ia] || w.isThumbVert[ib] || w.isThumbVert[ic]) &&
        !(w.isFingerVert[ia] || w.isFingerVert[ib] || w.isFingerVert[ic]);
      const inThumbZ =
        (a.z + b.z + c.z) / 3 > thumbZoneZ &&
        Math.max(a.x * side, b.x * side, c.x * side) < cutX + 0.025;
      if (touchesThumb || inThumbZ) {
        w.newIndices.push(ia, ib, ic);
        continue;
      }

      const da = a.x * side - cutX;
      const db = b.x * side - cutX;
      const dc = c.x * side - cutX;

      if (da <= 1e-5 && db <= 1e-5 && dc <= 1e-5) {
        w.newIndices.push(ia, ib, ic);
        continue;
      }

      recordSourceTri(ia, ib, ic);

      if (da >= -1e-5 && db >= -1e-5 && dc >= -1e-5) {
        continue;
      }

      const verts = [
        { idx: ia, d: da },
        { idx: ib, d: db },
        { idx: ic, d: dc },
      ];
      const inside = verts.filter((v) => v.d <= 0);
      const outside = verts.filter((v) => v.d > 0);

      if (inside.length === 1 && outside.length === 2) {
        const i0 = verts.findIndex((v) => v.d <= 0);
        const v0 = verts[i0].idx;
        const v1 = verts[(i0 + 1) % 3].idx;
        const v2 = verts[(i0 + 2) % 3].idx;
        const c1 = getCutVert(w, v0, v1);
        const c2 = getCutVert(w, v0, v2);
        w.newIndices.push(v0, c1, c2);
        w.cutBoundaryEdges.push([c1, c2]);
      } else if (inside.length === 2 && outside.length === 1) {
        const iOut = verts.findIndex((v) => v.d > 0);
        const vOut = verts[iOut].idx;
        const v1 = verts[(iOut + 1) % 3].idx;
        const v2 = verts[(iOut + 2) % 3].idx;
        const c1 = getCutVert(w, v1, vOut);
        const c2 = getCutVert(w, v2, vOut);
        w.newIndices.push(v1, v2, c2, v1, c2, c1);
        w.cutBoundaryEdges.push([c2, c1]);
      }
    }
  }

  if (!sourceFingerTris.length) return;

  // Transfer any residual middle_01/middle_02 blend weight on KEPT palm vertices
  // onto `hand` so the palm stays solid when the middle finger curls.
  for (const w of works) {
    for (let i = 0; i < w.origVertCount; i += 1) {
      const r = w.rows[i];
      if (r.x * side <= 0.2 || w.isThumbVert[i]) continue;
      if (r.x * side > cutX + 1e-4) continue;
      const pairs: Array<[number, number]> = [
        [r.j0, r.w0],
        [r.j1, r.w1],
        [r.j2, r.w2],
        [r.j3, r.w3],
      ];
      let moved = false;
      const merged = new Map<number, number>();
      for (const [j, wt] of pairs) {
        if (wt <= 1e-4) continue;
        const target = j === mid1Idx || j === mid2Idx ? handIdx : j;
        if (target !== j) moved = true;
        merged.set(target, (merged.get(target) ?? 0) + wt);
      }
      if (!moved) continue;
      const top = [...merged].sort((a, b) => b[1] - a[1]).slice(0, 4);
      const sum = top.reduce((acc, e) => acc + e[1], 0) || 1;
      r.j0 = top[0]?.[0] ?? handIdx; r.w0 = (top[0]?.[1] ?? 1) / sum;
      r.j1 = top[1]?.[0] ?? 0;       r.w1 = (top[1]?.[1] ?? 0) / sum;
      r.j2 = top[2]?.[0] ?? 0;       r.w2 = (top[2]?.[1] ?? 0) / sum;
      r.j3 = top[3]?.[0] ?? 0;       r.w3 = (top[3]?.[1] ?? 0) / sum;
    }
  }

  // Measure the ACTUAL clipped palm cross-section at `ax = cutX` across all primitives
  const cutPts: Array<{ y: number; z: number }> = [];
  for (const w of works) {
    const seen = new Set<number>();
    for (const [e0, e1] of w.cutBoundaryEdges) {
      if (!seen.has(e0)) { seen.add(e0); cutPts.push({ y: w.rows[e0].y, z: w.rows[e0].z }); }
      if (!seen.has(e1)) { seen.add(e1); cutPts.push({ y: w.rows[e1].y, z: w.rows[e1].z }); }
    }
  }

  // Anchor the 4-finger lateral span [zSpanMin .. zSpanMax] directly to the ACTUAL clipped
  // palm knuckle width so the pinky sits 100% flush with the outer ulnar edge of the palm
  // (never leaving a bare palm ledge when the original mitten tapered inward at the fingertips).
  let palmZMin = Infinity, palmZMax = -Infinity;
  let palmYMin = Infinity, palmYMax = -Infinity;
  for (const pt of cutPts) {
    if (pt.z < palmZMin) palmZMin = pt.z;
    if (pt.z > palmZMax) palmZMax = pt.z;
    if (pt.y < palmYMin) palmYMin = pt.y;
    if (pt.y > palmYMax) palmYMax = pt.y;
  }

  const zSpanMin = Number.isFinite(palmZMin) ? palmZMin : fingZMin;
  // On the index (+Z) side, cap by fingZMax + tiny tolerance so thumb-web flare never pulls index into thumb
  const zSpanMax = Number.isFinite(palmZMax)
    ? Math.min(palmZMax, fingZMax + Math.max(0.006, distalWidth * 0.06))
    : fingZMax;
  const handWidth = Math.max(0.035, zSpanMax - zSpanMin);
  const zMid = (zSpanMin + zSpanMax) * 0.5;

  // Gently curve the clipped palm rim along a natural knuckle arch (highest at middle,
  // receding ~3mm at the outer pinky & index corners) so the palm flows organically into
  // all four fingers without sharp square corners.
  const archOffsetAtZ = (z: number): number => {
    const u = Math.min(1, Math.abs(z - zMid) / (handWidth * 0.5 + 1e-6));
    return (0.0025 - 0.0055 * u * u);
  };
  for (const w of works) {
    const seen = new Set<number>();
    for (const [e0, e1] of w.cutBoundaryEdges) {
      for (const idx of [e0, e1]) {
        if (seen.has(idx)) continue;
        seen.add(idx);
        w.rows[idx].x = (cutX + archOffsetAtZ(w.rows[idx].z)) * side;
      }
    }
  }

  // Seal each closed palm primitive's knuckle cut plane (skip flat dorsal decal strips
  // such as CM Punk's `finger_02` that have almost no vertical thickness).
  for (let pIdx = 0; pIdx < works.length; pIdx += 1) {
    const w = works[pIdx];
    if (w.cutBoundaryEdges.length < 4) continue;
    const uniqueCut = new Set<number>();
    for (const [e0, e1] of w.cutBoundaryEdges) {
      uniqueCut.add(e0);
      uniqueCut.add(e1);
    }
    let cy = 0, cz = 0;
    let loY = Infinity, hiY = -Infinity;
    for (const idx of uniqueCut) {
      const y = w.rows[idx].y;
      cy += y;
      cz += w.rows[idx].z;
      if (y < loY) loY = y;
      if (y > hiY) hiY = y;
    }
    if (hiY - loY < 0.008) continue;
    cy /= uniqueCut.size;
    cz /= uniqueCut.size;

    const capSample = sampleSurface(cutX * side, cy, cz, side, 0, 0, sourceFingerTris, w.hasColors, pIdx);
    const centerIdx = w.rows.length;
    w.rows.push({
      x: (cutX + archOffsetAtZ(cz)) * side,
      y: cy,
      z: cz,
      nx: side,
      ny: 0,
      nz: 0,
      u: capSample.u,
      v: capSample.v,
      j0: handIdx, j1: 0, j2: 0, j3: 0,
      w0: 1, w1: 0, w2: 0, w3: 0,
      c0: capSample.c0, c1: capSample.c1, c2: capSample.c2, c3: capSample.c3,
    });

    for (const [e0, e1] of w.cutBoundaryEdges) {
      const p0 = w.rows[e0], p1 = w.rows[e1], pc = w.rows[centerIdx];
      const uy = p0.y - pc.y, uz = p0.z - pc.z;
      const vy = p1.y - pc.y, vz = p1.z - pc.z;
      const crossX = uy * vz - uz * vy;
      if (crossX * side >= 0) w.newIndices.push(centerIdx, e0, e1);
      else w.newIndices.push(centerIdx, e1, e0);
    }
  }

  const globalPalmY = Number.isFinite(palmYMin) ? (palmYMin + palmYMax) * 0.5 : (distalYMin + distalYMax) * 0.5;
  const globalHalfThick = Math.max(
    0.006,
    Math.min(0.016, Number.isFinite(palmYMin) ? (palmYMax - palmYMin) * 0.5 : (distalYMax - distalYMin) * 0.5),
  );
  const tipY = tipYCount > 0 ? tipYSum / tipYCount : globalPalmY;
  const middleLen = Math.max(handWidth * 0.85, Math.min(handWidth * 1.18, rawFingerLen));

  // Local palm cross-section vertical center & half-thickness near a given Z
  const localPalmY = (zTarget: number): { yMid: number; halfH: number } => {
    const tol = handWidth * 0.24;
    let lo = Infinity, hi = -Infinity;
    for (const pt of cutPts) {
      if (Math.abs(pt.z - zTarget) <= tol) {
        if (pt.y < lo) lo = pt.y;
        if (pt.y > hi) hi = pt.y;
      }
    }
    if (!Number.isFinite(lo) || hi - lo < 0.004) {
      return { yMid: globalPalmY, halfH: globalHalfThick };
    }
    return { yMid: (lo + hi) * 0.5, halfH: Math.max(0.006, Math.min(0.016, (hi - lo) * 0.5)) };
  };

  // Pick which source primitive owns a finger quad given its centroid & outward surface normal
  // (keeps dorsal knuckle tattoos on top while palm skin stays on the underside, and routes
  // full 3D taped fingers cleanly into their taped material).
  const ownerPrimAt = (px: number, py: number, pz: number, nx: number, ny: number, nz: number): number => {
    if (works.length === 1) return 0;
    const hit = sampleSurface(px, py, pz, nx, ny, nz, sourceFingerTris, false, -1);
    return hit.primIdx;
  };

  // Generate the 4 sculpted 3-phalanx fingers (Index, Middle, Ring, Pinky)
  for (const spec of FINGER_SPECS) {
    const f1Idx = VPG2_INDEX[`${spec.name}_01_${s}`];
    const f2Idx = VPG2_INDEX[`${spec.name}_02_${s}`];
    const f3Idx = VPG2_INDEX[`${spec.name}_03_${s}`];
    const segBone = [handIdx, f1Idx, f2Idx, f3Idx] as const;

    const zBase = zSpanMax - spec.zFrac * handWidth;
    const zTip = zBase + spec.splayZ;
    const local = localPalmY(zBase);
    const yBase = local.yMid + spec.archY;
    const yTip = (tipY * 0.6 + local.yMid * 0.4) + spec.archY * 0.5;
    const xBase = cutX + spec.baseShift;
    const len = middleLen * spec.lenFrac;

    const rzBase = Math.max(0.0055, handWidth * spec.widthFrac);
    const ryBase = Math.max(0.0052, Math.min(rzBase * 0.96, local.halfH * 0.94));

    const atT = (t: number): Vec3 => [
      (xBase + len * t) * side,
      yBase + (yTip - yBase) * Math.max(0, t),
      zBase + (zTip - zBase) * Math.max(0, t),
    ];

    N[`${spec.name}_01_${s}`] = atT(0.0);
    N[`${spec.name}_02_${s}`] = atT(0.43);
    N[`${spec.name}_03_${s}`] = atT(0.74);
    N[`${spec.name}_04_leaf_${s}`] = atT(1.0);

    // Precompute ring geometry (positions, normals, bone weights) once
    interface RingVert {
      px: number; py: number; pz: number;
      nx: number; ny: number; nz: number;
      j0: number; j1: number; w0: number; w1: number;
    }
    const rings: RingVert[][] = [];
    for (let rIdx = 0; rIdx < FINGER_RINGS.length; rIdx += 1) {
      const ring = FINGER_RINGS[rIdx];
      const [cx, cy, cz] = atT(ring.t);
      const rz = rzBase * ring.rScale;
      const ry = ryBase * ring.rScale;
      const tipTilt = ring.t > 0.85 ? ((ring.t - 0.85) / 0.15) * 0.65 : 0;

      const j0 = segBone[ring.seg];
      const j1 = ring.nextSeg != null ? segBone[ring.nextSeg] : 0;
      const w0 = ring.blend ?? 1;
      const w1 = ring.nextSeg != null ? 1 - w0 : 0;

      const ringVerts: RingVert[] = [];
      for (let k = 0; k < RADIAL_SEGMENTS; k += 1) {
        const theta = (k / RADIAL_SEGMENTS) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const px = cx;
        const py = cy + ry * sinT;
        const pz = cz + rz * cosT;

        const rnx = side * tipTilt;
        const rny = sinT / ry;
        const rnz = cosT / rz;
        const rnl = Math.hypot(rnx, rny, rnz) || 1;
        ringVerts.push({
          px, py, pz,
          nx: rnx / rnl, ny: rny / rnl, nz: rnz / rnl,
          j0, j1, w0, w1,
        });
      }
      rings.push(ringVerts);
    }

    const [tipXPos, tipYPos, tipZPos] = atT(1.0);

    // Cache emitted ring start indices per (primIdx, rIdx) so adjacent quads sharing a primitive share vertices
    const ringVertIndex = new Map<string, number>();
    const ensureRingInPrim = (pIdx: number, rIdx: number): number => {
      const key = `${pIdx}_${rIdx}`;
      const existing = ringVertIndex.get(key);
      if (existing !== undefined) return existing;
      const w = works[pIdx];
      const start = w.rows.length;
      for (const rv of rings[rIdx]) {
        const sample = sampleSurface(rv.px, rv.py, rv.pz, rv.nx, rv.ny, rv.nz, sourceFingerTris, w.hasColors, pIdx);
        w.rows.push({
          x: rv.px, y: rv.py, z: rv.pz,
          nx: rv.nx, ny: rv.ny, nz: rv.nz,
          u: sample.u, v: sample.v,
          j0: rv.j0, j1: rv.j1, j2: 0, j3: 0,
          w0: rv.w0, w1: rv.w1, w2: 0, w3: 0,
          c0: sample.c0, c1: sample.c1, c2: sample.c2, c3: sample.c3,
        });
      }
      ringVertIndex.set(key, start);
      return start;
    };

    for (let rIdx = 0; rIdx < FINGER_RINGS.length - 1; rIdx += 1) {
      for (let k = 0; k < RADIAL_SEGMENTS; k += 1) {
        const kn = (k + 1) % RADIAL_SEGMENTS;
        const va = rings[rIdx][k], vb = rings[rIdx][kn], vc = rings[rIdx + 1][kn], vd = rings[rIdx + 1][k];
        const qx = (va.px + vb.px + vc.px + vd.px) * 0.25;
        const qy = (va.py + vb.py + vc.py + vd.py) * 0.25;
        const qz = (va.pz + vb.pz + vc.pz + vd.pz) * 0.25;
        const qnx = (va.nx + vb.nx + vc.nx + vd.nx) * 0.25;
        const qny = (va.ny + vb.ny + vc.ny + vd.ny) * 0.25;
        const qnz = (va.nz + vb.nz + vc.nz + vd.nz) * 0.25;
        const pIdx = ownerPrimAt(qx, qy, qz, qnx, qny, qnz);
        const w = works[pIdx];
        const r0 = ensureRingInPrim(pIdx, rIdx);
        const r1 = ensureRingInPrim(pIdx, rIdx + 1);
        const a = r0 + k;
        const b = r0 + kn;
        const c = r1 + kn;
        const d = r1 + k;
        if (side > 0) w.newIndices.push(a, d, c, a, c, b);
        else w.newIndices.push(a, b, c, a, c, d);
      }
    }

    // Fingertip dome cap in `tipPrim`
    const tipPrim = ownerPrimAt(tipXPos, tipYPos, tipZPos, side, 0, 0);
    const wTip = works[tipPrim];
    const lastRing = ensureRingInPrim(tipPrim, FINGER_RINGS.length - 1);
    const tipSample = sampleSurface(tipXPos, tipYPos, tipZPos, side, 0, 0, sourceFingerTris, wTip.hasColors, tipPrim);
    const tipIdx = wTip.rows.length;
    wTip.rows.push({
      x: tipXPos, y: tipYPos, z: tipZPos,
      nx: side, ny: 0, nz: 0,
      u: tipSample.u, v: tipSample.v,
      j0: f3Idx, j1: 0, j2: 0, j3: 0,
      w0: 1, w1: 0, w2: 0, w3: 0,
      c0: tipSample.c0, c1: tipSample.c1, c2: tipSample.c2, c3: tipSample.c3,
    });
    for (let k = 0; k < RADIAL_SEGMENTS; k += 1) {
      const kn = (k + 1) % RADIAL_SEGMENTS;
      if (side > 0) wTip.newIndices.push(lastRing + k, tipIdx, lastRing + kn);
      else wTip.newIndices.push(lastRing + k, lastRing + kn, tipIdx);
    }
  }

  // Upgrade thumb skinning across all hand primitives consistently
  reskinThumbUnified(works, s, N);

  // Compact and write back all modified hand primitives
  for (const w of works) compactAndWrite(w);
}

/**
 * Split both hands of `bodyPrims` into five individual, VPG Rig 2.0 skinned fingers.
 */
export function splitHands(bodyPrims: Vpg2Primitive[], N: Record<string, Vec3>): void {
  for (const s of ["l", "r"] as const) {
    const handPrims = findHandPrimitives(bodyPrims, s, N);
    if (handPrims.length) splitHandSideUnified(handPrims, s, N);
  }
}
