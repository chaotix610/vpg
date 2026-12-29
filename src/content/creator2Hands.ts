/**
 * Procedural 5-finger hand splitter and VPG Rig 2.0 finger skinner for
 * HD Character Creator 2.
 *
 * Every SvR 2008/2009/2010 body mesh arrives with a separate thumb and a fused
 * 4-finger (or index + 3-finger) mitten skinned only to `middle_01` / `middle_02`.
 * During `assembleRig()`, this pass clips the fused finger block cleanly at the
 * knuckle plane, seals the palm web, builds four anatomically proportioned
 * 3-phalanx fingers (index, middle, ring, pinky) with UVs and vertex colors
 * projected from the original finger surface, re-weights the existing thumb
 * across `thumb_01..03`, and aligns the VPG Rig 2.0 finger bone heads to match.
 */

import { VPG2_INDEX, type Vec3, type Vpg2Primitive } from "./creator2Rig";

type Side = "l" | "r";
type FingerName = "index" | "middle" | "ring" | "pinky";

interface FingerSpec {
  readonly name: FingerName;
  /** Relative position across [zMax -> zMin] (0 = index outer edge, 1 = pinky outer edge). */
  readonly zFrac: number;
  /** Length relative to middle finger length. */
  readonly lenFrac: number;
  /** Lateral half-width (Z radius) relative to total 4-finger span width. */
  readonly widthFrac: number;
  /** Slight knuckle axial recess along the hand axis (in metres, negative = closer to wrist). */
  readonly baseShift: number;
  /** Slight vertical knuckle arch offset (in metres). */
  readonly archY: number;
  /** Slight lateral splay at the fingertip (in metres, +Z toward thumb, -Z toward pinky). */
  readonly splayZ: number;
}

const FINGER_SPECS: readonly FingerSpec[] = [
  { name: "index", zFrac: 0.125, lenFrac: 0.91, widthFrac: 0.118, baseShift: -0.001, archY: 0.0005, splayZ: 0.002 },
  { name: "middle", zFrac: 0.382, lenFrac: 1.0, widthFrac: 0.12, baseShift: 0.0, archY: 0.0018, splayZ: 0.0 },
  { name: "ring", zFrac: 0.638, lenFrac: 0.93, widthFrac: 0.114, baseShift: -0.0015, archY: 0.0008, splayZ: -0.0015 },
  { name: "pinky", zFrac: 0.878, lenFrac: 0.76, widthFrac: 0.1, baseShift: -0.006, archY: -0.001, splayZ: -0.0035 },
];

/** Rings along each generated finger: normalized length `t`, radius scale, and (boneA, boneB, weightA). */
interface RingSpec {
  readonly t: number;
  readonly rScale: number;
  readonly seg: 0 | 1 | 2 | 3; // 0 = hand, 1 = _01, 2 = _02, 3 = _03
  readonly nextSeg?: 1 | 2 | 3;
  readonly blend?: number; // weight of seg (1 - blend goes to nextSeg)
}

const FINGER_RINGS: readonly RingSpec[] = [
  { t: -0.09, rScale: 0.92, seg: 0 },
  { t: 0.0, rScale: 1.02, seg: 0, nextSeg: 1, blend: 0.5 },
  { t: 0.21, rScale: 0.96, seg: 1 },
  { t: 0.43, rScale: 0.93, seg: 1, nextSeg: 2, blend: 0.5 },
  { t: 0.59, rScale: 0.86, seg: 2 },
  { t: 0.74, rScale: 0.83, seg: 2, nextSeg: 3, blend: 0.5 },
  { t: 0.87, rScale: 0.76, seg: 3 },
  { t: 0.955, rScale: 0.56, seg: 3 },
];

const RADIAL_SEGMENTS = 8;

interface SourceTri {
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
  // Blend bone weights and keep top 4 normalized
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

/** Closest point on triangle ABC to P, returning squared distance and barycentric coords (wa, wb, wc). */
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
): { u: number; v: number; c0: number; c1: number; c2: number; c3: number } {
  let bestScore = Infinity;
  let bestTri = tris[0];
  let bestWa = 1, bestWb = 0, bestWc = 0;

  for (let i = 0; i < tris.length; i += 1) {
    const t = tris[i];
    const hit = closestPointOnTri(px, py, pz, t);
    // Prefer triangles facing a compatible direction (dorsal vs palmar) so we sample
    // palm skin on the underside and back-of-hand / glove texture on the dorsal side.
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
      u,
      v,
      c0: bestWa * bestTri.ac[0] + bestWb * bestTri.bc[0] + bestWc * bestTri.cc[0],
      c1: bestWa * bestTri.ac[1] + bestWb * bestTri.bc[1] + bestWc * bestTri.cc[1],
      c2: bestWa * bestTri.ac[2] + bestWb * bestTri.bc[2] + bestWc * bestTri.cc[2],
      c3: bestWa * bestTri.ac[3] + bestWb * bestTri.bc[3] + bestWc * bestTri.cc[3],
    };
  }
  return { u, v, c0: 1, c1: 1, c2: 1, c3: 1 };
}

/** Pick the single primitive in `bodyPrims` that owns the hand mesh on `side`. */
function findHandPrimitive(bodyPrims: readonly Vpg2Primitive[], s: Side): Vpg2Primitive | null {
  const side = s === "l" ? 1 : -1;
  const handIdx = VPG2_INDEX[`hand_${s}`];
  const mid1Idx = VPG2_INDEX[`middle_01_${s}`];
  const mid2Idx = VPG2_INDEX[`middle_02_${s}`];

  let best: Vpg2Primitive | null = null;
  let bestScore = 0;

  for (const p of bodyPrims) {
    const verts = p.positions.length / 3;
    let handCount = 0;
    let fingerCount = 0;
    for (let i = 0; i < verts; i += 1) {
      if (p.positions[i * 3] * side <= 0.2) continue;
      if (boneWeight(p, i, handIdx) > 0.15) handCount += 1;
      if (boneWeight(p, i, mid1Idx) + boneWeight(p, i, mid2Idx) > 0.15) fingerCount += 1;
    }
    if (handCount >= 8 && fingerCount >= 8) {
      const score = fingerCount * 2 + handCount;
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
  }
  return best;
}

/**
 * Re-skin existing thumb vertices on `side` across `thumb_01`, `thumb_02`, `thumb_03`,
 * and align `thumb_02`, `thumb_03`, `thumb_04_leaf` bones along the actual thumb geometry.
 */
function reskinThumb(
  rows: VertexDataRow[],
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

  const thumbIndices: number[] = [];
  let minProj = Infinity;
  let maxProj = -Infinity;
  let tipX = origTip[0], tipY = origTip[1], tipZ = origTip[2];

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (r.x * side <= 0.2) continue;
    let tw = 0;
    if (r.j0 === thumb1Idx) tw += r.w0;
    if (r.j1 === thumb1Idx) tw += r.w1;
    if (r.j2 === thumb1Idx) tw += r.w2;
    if (r.j3 === thumb1Idx) tw += r.w3;
    if (tw > 0.1) {
      thumbIndices.push(i);
      const proj = (r.x - base[0]) * ux + (r.y - base[1]) * uy + (r.z - base[2]) * uz;
      if (proj < minProj) minProj = proj;
      if (proj > maxProj) {
        maxProj = proj;
        tipX = r.x; tipY = r.y; tipZ = r.z;
      }
    }
  }

  if (thumbIndices.length < 4 || maxProj <= minProj + 0.008) return;

  // Align thumb_02, thumb_03, thumb_04_leaf smoothly from thumb_01 to measured tip
  const spanX = tipX - base[0];
  const spanY = tipY - base[1];
  const spanZ = tipZ - base[2];
  const spanLen = Math.hypot(spanX, spanY, spanZ) || dirLen;
  const ax = spanX / spanLen, ay = spanY / spanLen, az = spanZ / spanLen;

  N[`thumb_02_${s}`] = [base[0] + spanX * 0.36, base[1] + spanY * 0.36, base[2] + spanZ * 0.36];
  N[`thumb_03_${s}`] = [base[0] + spanX * 0.68, base[1] + spanY * 0.68, base[2] + spanZ * 0.68];
  N[`thumb_04_leaf_${s}`] = [tipX, tipY, tipZ];

  // Measure normalized projection bounds along the actual thumb axis so proximal thumb vertices
  // always retain thumb_01 influence even on meshes whose source thumb starts distally.
  let pMin = Infinity, pMax = -Infinity;
  const projs = thumbIndices.map((i) => {
    const r = rows[i];
    const p = (r.x - base[0]) * ax + (r.y - base[1]) * ay + (r.z - base[2]) * az;
    if (p < pMin) pMin = p;
    if (p > pMax) pMax = p;
    return p;
  });
  const pSpan = Math.max(0.01, pMax - pMin);

  for (let idx = 0; idx < thumbIndices.length; idx += 1) {
    const i = thumbIndices[idx];
    const r = rows[i];
    const t = Math.max(0, Math.min(1, (projs[idx] - pMin) / pSpan));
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

/**
 * Split one side (`"l"` or `"r"`) of `prim` into 5 individual fingers (keeping the
 * existing thumb + palm intact and replacing the fused 4-finger region past the knuckle
 * plane with 4 sculpted, smoothly skinned 3-phalanx fingers).
 */
function splitHandSide(
  prim: Vpg2Primitive,
  s: Side,
  N: Record<string, Vec3>,
): void {
  const side = s === "l" ? 1 : -1;
  const handIdx = VPG2_INDEX[`hand_${s}`];
  const thumb1Idx = VPG2_INDEX[`thumb_01_${s}`];
  const mid1Idx = VPG2_INDEX[`middle_01_${s}`];
  const mid2Idx = VPG2_INDEX[`middle_02_${s}`];

  const cutX = N[`middle_01_${s}`][0] * side;
  const wristX = N[`hand_${s}`][0] * side;
  if (cutX - wristX < 0.03) return;

  const origVertCount = prim.positions.length / 3;
  const hasColors = prim.colors !== null;

  const isThumbVert = new Uint8Array(origVertCount);
  const isFingerVert = new Uint8Array(origVertCount);
  for (let i = 0; i < origVertCount; i += 1) {
    if (prim.positions[i * 3] * side <= 0.2) continue;
    if (boneWeight(prim, i, thumb1Idx) > 0.08) isThumbVert[i] = 1;
    if (boneWeight(prim, i, mid1Idx) + boneWeight(prim, i, mid2Idx) > 0.08) isFingerVert[i] = 1;
  }

  // First pass: find the 4-finger extent (tipX, zMin, zMax, knuckle/tip Y ranges)
  let tipX = cutX;
  for (let i = 0; i < origVertCount; i += 1) {
    const ax = prim.positions[i * 3] * side;
    if (ax > cutX && !isThumbVert[i] && isFingerVert[i]) {
      if (ax > tipX) tipX = ax;
    }
  }
  // Fallback if all distal verts were hand-weighted (none happens, but guard anyway)
  if (tipX - cutX < 0.025) {
    for (let i = 0; i < origVertCount; i += 1) {
      const ax = prim.positions[i * 3] * side;
      if (ax > cutX && !isThumbVert[i]) {
        if (ax > tipX) tipX = ax;
      }
    }
  }
  const rawFingerLen = tipX - cutX;
  if (rawFingerLen < 0.025) return;

  // Measure the 4-finger lateral span [zMin..zMax] and vertical thickness [yMin..yMax]
  // from non-thumb vertices cleanly distal to the thumb web (ax > cutX + 0.25 * rawFingerLen)
  const measureMinX = cutX + rawFingerLen * 0.25;
  let zMin = Infinity, zMax = -Infinity;
  let yMin = Infinity, yMax = -Infinity;
  let knYMin = Infinity, knYMax = -Infinity;
  let tipYSum = 0, tipYCount = 0;

  for (let i = 0; i < origVertCount; i += 1) {
    if (isThumbVert[i]) continue;
    const ax = prim.positions[i * 3] * side;
    if (ax < measureMinX) continue;
    const y = prim.positions[i * 3 + 1];
    const z = prim.positions[i * 3 + 2];
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
    if (y < yMin) yMin = y;
    if (y > yMax) yMax = y;
    if (ax < cutX + rawFingerLen * 0.65) {
      if (y < knYMin) knYMin = y;
      if (y > knYMax) knYMax = y;
    }
    if (ax > cutX + rawFingerLen * 0.70) {
      tipYSum += y;
      tipYCount += 1;
    }
  }

  if (!Number.isFinite(zMin) || zMax - zMin < 0.02) return;

  const handWidth = zMax - zMin;
  const zSpanMax = zMax;
  const baseY = Number.isFinite(knYMin) ? (knYMin + knYMax) * 0.5 : (yMin + yMax) * 0.5;
  const tipY = tipYCount > 0 ? tipYSum / tipYCount : baseY;
  const halfThick = Math.max(0.006, Math.min(0.015, ((Number.isFinite(knYMin) ? knYMax - knYMin : yMax - yMin) * 0.5)));
  const middleLen = Math.max(handWidth * 0.88, Math.min(handWidth * 1.28, rawFingerLen));

  // Build mutable vertex & triangle buffers starting from original vertices
  const rows: VertexDataRow[] = [];
  for (let i = 0; i < origVertCount; i += 1) rows.push(readRow(prim, i));

  const newIndices: number[] = [];
  const sourceFingerTris: SourceTri[] = [];
  const cutBoundaryEdges: Array<[number, number]> = [];

  const pushTri = (a: number, b: number, c: number) => {
    newIndices.push(a, b, c);
  };

  // Clip plane test: a triangle belongs to this side's 4-finger cut if it lies on `side`,
  // does NOT touch the thumb, and is within the 4-finger Z envelope (or distal to cutX).
  const thumbZoneZ = zSpanMax + Math.max(0.014, handWidth * 0.18);

  const edgeCache = new Map<string, number>();
  const getCutVert = (iIn: number, iOut: number): number => {
    const k = iIn < iOut ? `${iIn}_${iOut}` : `${iOut}_${iIn}`;
    const existing = edgeCache.get(k);
    if (existing !== undefined) return existing;
    const axIn = rows[iIn].x * side;
    const axOut = rows[iOut].x * side;
    const t = Math.max(0, Math.min(1, (cutX - axIn) / ((axOut - axIn) || 1e-6)));
    const row = lerpRow(rows[iIn], rows[iOut], t);
    row.x = cutX * side;
    // Pin knuckle-cut rim vertices to the hand bone so the sealed knuckle web moves solidly with the palm
    row.j0 = handIdx; row.w0 = 1;
    row.j1 = 0; row.w1 = 0;
    row.j2 = 0; row.w2 = 0;
    row.j3 = 0; row.w3 = 0;
    const idx = rows.length;
    rows.push(row);
    edgeCache.set(k, idx);
    return idx;
  };

  const recordSourceTri = (ia: number, ib: number, ic: number) => {
    const a = rows[ia], b = rows[ib], c = rows[ic];
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    sourceFingerTris.push({
      ax: a.x, ay: a.y, az: a.z,
      bx: b.x, by: b.y, bz: b.z,
      cx: c.x, cy: c.y, cz: c.z,
      nx: nx / nl, ny: ny / nl, nz: nz / nl,
      au: a.u, av: a.v,
      bu: b.u, bv: b.v,
      cu: c.u, cv: c.v,
      ...(hasColors
        ? {
            ac: [a.c0, a.c1, a.c2, a.c3] as [number, number, number, number],
            bc: [b.c0, b.c1, b.c2, b.c3] as [number, number, number, number],
            cc: [c.c0, c.c1, c.c2, c.c3] as [number, number, number, number],
          }
        : {}),
    });
  };

  for (let t = 0; t < prim.indices.length; t += 3) {
    const ia = prim.indices[t];
    const ib = prim.indices[t + 1];
    const ic = prim.indices[t + 2];
    const a = rows[ia], b = rows[ib], c = rows[ic];

    // Other side of the body? Keep untouched.
    if (a.x * side <= 0.2 && b.x * side <= 0.2 && c.x * side <= 0.2) {
      pushTri(ia, ib, ic);
      continue;
    }

    // Thumb triangle? Keep untouched.
    const touchesThumb = (isThumbVert[ia] || isThumbVert[ib] || isThumbVert[ic]) &&
      !(isFingerVert[ia] || isFingerVert[ib] || isFingerVert[ic]);
    const inThumbZ = (a.z + b.z + c.z) / 3 > thumbZoneZ && Math.max(a.x * side, b.x * side, c.x * side) < cutX + 0.025;
    if (touchesThumb || inThumbZ) {
      pushTri(ia, ib, ic);
      continue;
    }

    const da = a.x * side - cutX;
    const db = b.x * side - cutX;
    const dc = c.x * side - cutX;

    if (da <= 1e-5 && db <= 1e-5 && dc <= 1e-5) {
      // Strictly on the palm/wrist side of the knuckle plane
      pushTri(ia, ib, ic);
      continue;
    }

    // Triangle lies partially or fully in the distal 4-finger region — save for UV/color sampling
    recordSourceTri(ia, ib, ic);

    if (da >= -1e-5 && db >= -1e-5 && dc >= -1e-5) {
      // Fully distal to knuckle plane: discard old fused finger triangle
      continue;
    }

    // Straddling triangle: clip cleanly at ax = cutX
    const verts = [
      { idx: ia, d: da },
      { idx: ib, d: db },
      { idx: ic, d: dc },
    ];
    const inside = verts.filter((v) => v.d <= 0);
    const outside = verts.filter((v) => v.d > 0);

    if (inside.length === 1 && outside.length === 2) {
      // Preserve original cyclic winding order
      const i0 = verts.findIndex((v) => v.d <= 0);
      const v0 = verts[i0].idx;
      const v1 = verts[(i0 + 1) % 3].idx;
      const v2 = verts[(i0 + 2) % 3].idx;
      const c1 = getCutVert(v0, v1);
      const c2 = getCutVert(v0, v2);
      pushTri(v0, c1, c2);
      cutBoundaryEdges.push([c1, c2]);
    } else if (inside.length === 2 && outside.length === 1) {
      const iOut = verts.findIndex((v) => v.d > 0);
      const vOut = verts[iOut].idx;
      const v1 = verts[(iOut + 1) % 3].idx;
      const v2 = verts[(iOut + 2) % 3].idx;
      const c1 = getCutVert(v1, vOut);
      const c2 = getCutVert(v2, vOut);
      pushTri(v1, v2, c2);
      pushTri(v1, c2, c1);
      cutBoundaryEdges.push([c2, c1]);
    }
  }

  if (!sourceFingerTris.length) return;

  // Seal the palm knuckle cut plane so there are never open holes between the fingers
  if (cutBoundaryEdges.length >= 3) {
    let cx = 0, cy = 0, cz = 0;
    const uniqueCut = new Set<number>();
    for (const [e0, e1] of cutBoundaryEdges) {
      uniqueCut.add(e0);
      uniqueCut.add(e1);
    }
    for (const idx of uniqueCut) {
      cx += rows[idx].x;
      cy += rows[idx].y;
      cz += rows[idx].z;
    }
    cx /= uniqueCut.size;
    cy /= uniqueCut.size;
    cz /= uniqueCut.size;

    const capSample = sampleSurface(cx, cy, cz, side, 0, 0, sourceFingerTris, hasColors);
    const centerIdx = rows.length;
    rows.push({
      x: cutX * side,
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

    for (const [e0, e1] of cutBoundaryEdges) {
      const p0 = rows[e0], p1 = rows[e1], pc = rows[centerIdx];
      const uy = p0.y - pc.y, uz = p0.z - pc.z;
      const vy = p1.y - pc.y, vz = p1.z - pc.z;
      const crossX = uy * vz - uz * vy;
      if (crossX * side >= 0) pushTri(centerIdx, e0, e1);
      else pushTri(centerIdx, e1, e0);
    }
  }

  // Generate 4 sculpted 3-phalanx fingers (Index, Middle, Ring, Pinky) and align VPG2 bones
  for (const spec of FINGER_SPECS) {
    const f1Idx = VPG2_INDEX[`${spec.name}_01_${s}`];
    const f2Idx = VPG2_INDEX[`${spec.name}_02_${s}`];
    const f3Idx = VPG2_INDEX[`${spec.name}_03_${s}`];
    const segBone = [handIdx, f1Idx, f2Idx, f3Idx] as const;

    const zBase = zSpanMax - spec.zFrac * handWidth;
    const zTip = zBase + spec.splayZ;
    const yBase = baseY + spec.archY;
    const yTip = tipY + spec.archY * 0.5;
    const xBase = cutX + spec.baseShift;
    const len = middleLen * spec.lenFrac;

    const rzBase = Math.max(0.0055, handWidth * spec.widthFrac);
    const ryBase = Math.max(0.005, Math.min(rzBase * 0.92, halfThick * 0.9));

    // Align the 4 VPG Rig 2.0 bones for this finger to the exact finger centerline
    const atT = (t: number): Vec3 => [
      (xBase + len * t) * side,
      yBase + (yTip - yBase) * Math.max(0, t),
      zBase + (zTip - zBase) * Math.max(0, t),
    ];
    N[`${spec.name}_01_${s}`] = atT(0.0);
    N[`${spec.name}_02_${s}`] = atT(0.43);
    N[`${spec.name}_03_${s}`] = atT(0.74);
    N[`${spec.name}_04_leaf_${s}`] = atT(1.0);

    const ringStartIndices: number[] = [];

    for (let rIdx = 0; rIdx < FINGER_RINGS.length; rIdx += 1) {
      const ring = FINGER_RINGS[rIdx];
      const [cx, cy, cz] = atT(ring.t);
      const rz = rzBase * ring.rScale;
      const ry = ryBase * ring.rScale;
      // Tilt normals gently forward near the fingertip dome
      const tipTilt = ring.t > 0.85 ? (ring.t - 0.85) / 0.15 * 0.65 : 0;

      const j0 = segBone[ring.seg];
      const j1 = ring.nextSeg != null ? segBone[ring.nextSeg] : 0;
      const w0 = ring.blend ?? 1;
      const w1 = ring.nextSeg != null ? 1 - w0 : 0;

      ringStartIndices.push(rows.length);

      for (let k = 0; k < RADIAL_SEGMENTS; k += 1) {
        const theta = (k / RADIAL_SEGMENTS) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        // Slight squircle flattening on palmar/dorsal faces for natural finger cross-section
        const px = cx;
        const py = cy + ry * sinT;
        const pz = cz + rz * cosT;

        const rnx = side * tipTilt;
        const rny = sinT / ry;
        const rnz = cosT / rz;
        const rnl = Math.hypot(rnx, rny, rnz) || 1;
        const nx = rnx / rnl;
        const ny = rny / rnl;
        const nz = rnz / rnl;

        const sample = sampleSurface(px, py, pz, nx, ny, nz, sourceFingerTris, hasColors);
        rows.push({
          x: px, y: py, z: pz,
          nx, ny, nz,
          u: sample.u, v: sample.v,
          j0, j1, j2: 0, j3: 0,
          w0, w1, w2: 0, w3: 0,
          c0: sample.c0, c1: sample.c1, c2: sample.c2, c3: sample.c3,
        });
      }
    }

    // Fingertip dome apex vertex
    const [tipXPos, tipYPos, tipZPos] = atT(1.0);
    const tipSample = sampleSurface(tipXPos, tipYPos, tipZPos, side, 0, 0, sourceFingerTris, hasColors);
    const tipIdx = rows.length;
    rows.push({
      x: tipXPos, y: tipYPos, z: tipZPos,
      nx: side, ny: 0, nz: 0,
      u: tipSample.u, v: tipSample.v,
      j0: f3Idx, j1: 0, j2: 0, j3: 0,
      w0: 1, w1: 0, w2: 0, w3: 0,
      c0: tipSample.c0, c1: tipSample.c1, c2: tipSample.c2, c3: tipSample.c3,
    });

    // Connect rings into outward-facing quads
    for (let rIdx = 0; rIdx < FINGER_RINGS.length - 1; rIdx += 1) {
      const r0 = ringStartIndices[rIdx];
      const r1 = ringStartIndices[rIdx + 1];
      for (let k = 0; k < RADIAL_SEGMENTS; k += 1) {
        const kn = (k + 1) % RADIAL_SEGMENTS;
        const a = r0 + k;
        const b = r0 + kn;
        const c = r1 + kn;
        const d = r1 + k;
        if (side > 0) {
          pushTri(a, d, c);
          pushTri(a, c, b);
        } else {
          pushTri(a, b, c);
          pushTri(a, c, d);
        }
      }
    }

    // Connect last ring to fingertip apex
    const lastRing = ringStartIndices[FINGER_RINGS.length - 1];
    for (let k = 0; k < RADIAL_SEGMENTS; k += 1) {
      const kn = (k + 1) % RADIAL_SEGMENTS;
      if (side > 0) pushTri(lastRing + k, tipIdx, lastRing + kn);
      else pushTri(lastRing + k, lastRing + kn, tipIdx);
    }
  }

  // Upgrade thumb skinning across thumb_01 / thumb_02 / thumb_03
  reskinThumb(rows, s, N);

  // Compact out any unreferenced vertices from the discarded old mitten
  const used = new Int32Array(rows.length).fill(-1);
  let nextCompact = 0;
  for (let i = 0; i < newIndices.length; i += 1) {
    const v = newIndices[i];
    if (used[v] === -1) used[v] = nextCompact++;
  }

  const positions = new Float32Array(nextCompact * 3);
  const normals = new Float32Array(nextCompact * 3);
  const uvs = new Float32Array(nextCompact * 2);
  const joints = new Uint8Array(nextCompact * 4);
  const weights = new Float32Array(nextCompact * 4);
  const colors = hasColors ? new Float32Array(nextCompact * 4) : null;

  for (let oldIdx = 0; oldIdx < rows.length; oldIdx += 1) {
    const ni = used[oldIdx];
    if (ni === -1) continue;
    const r = rows[oldIdx];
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

  const indices = new Uint16Array(newIndices.length);
  for (let i = 0; i < newIndices.length; i += 1) {
    indices[i] = used[newIndices[i]];
  }

  prim.positions = positions;
  prim.normals = normals;
  prim.uvs = uvs;
  prim.joints = joints;
  prim.weights = weights;
  prim.colors = colors;
  prim.indices = indices;
}

/**
 * Split both hands of `bodyPrims` into five individual, VPG Rig 2.0 skinned fingers.
 */
export function splitHands(bodyPrims: Vpg2Primitive[], N: Record<string, Vec3>): void {
  for (const s of ["l", "r"] as const) {
    const handPrim = findHandPrimitive(bodyPrims, s);
    if (handPrim) splitHandSide(handPrim, s, N);
  }
}
