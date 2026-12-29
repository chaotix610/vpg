/**
 * Code-driven unified vertex & seam solver for HD Character Creator 2.
 *
 * Eliminates modular-mesh holes, collar gaps, scalp openings, and clothing
 * clipping in code so ANY head works on ANY body, ANY hairstyle or bald head
 * works on ANY head, and ANY extracted attire / jacket / pants mesh conforms
 * seamlessly onto ANY morphed body (VPG Rig 2.0).
 */

import { VPG2_INDEX, VPG2_TEMPLATE, type Vec3, type Vpg2Primitive } from "./creator2Rig";

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// 1. Universal Neck Collar Seam Welding (ANY Head <-> ANY Body, 0.0 mm gap!)
// ---------------------------------------------------------------------------

const COLLAR_BINS = 16;

interface CollarRing {
  cx: number;
  cz: number;
  r: Float32Array;
  y: Float32Array;
  minY: number;
  maxY: number;
}

/** Find open boundary edge vertices for a set of primitives. */
function findOpenBoundaryVerts(prims: readonly Vpg2Primitive[]): Array<{ pi: number; vi: number; x: number; y: number; z: number }> {
  const edgeCount = new Map<string, number>();
  const keyOf = (x: number, y: number, z: number) =>
    `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;

  for (const p of prims) {
    const v = p.positions;
    const ix = p.indices;
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const ks = [
        keyOf(v[a], v[a + 1], v[a + 2]),
        keyOf(v[b], v[b + 1], v[b + 2]),
        keyOf(v[c], v[c + 1], v[c + 2]),
      ];
      for (let e = 0; e < 3; e += 1) {
        const u = ks[e], w = ks[(e + 1) % 3];
        if (u === w) continue;
        const ek = u < w ? `${u}|${w}` : `${w}|${u}`;
        edgeCount.set(ek, (edgeCount.get(ek) ?? 0) + 1);
      }
    }
  }

  const openKeys = new Set<string>();
  for (const [ek, count] of edgeCount) {
    if (count === 1) {
      const sep = ek.indexOf("|");
      openKeys.add(ek.slice(0, sep));
      openKeys.add(ek.slice(sep + 1));
    }
  }

  const out: Array<{ pi: number; vi: number; x: number; y: number; z: number }> = [];
  prims.forEach((p, pi) => {
    const v = p.positions;
    for (let vi = 0; vi < v.length / 3; vi += 1) {
      const x = v[vi * 3], y = v[vi * 3 + 1], z = v[vi * 3 + 2];
      if (openKeys.has(keyOf(x, y, z))) out.push({ pi, vi, x, y, z });
    }
  });
  return out;
}

function samplePolarRing(ring: CollarRing, angle: number): { r: number; y: number } {
  const f = ((((angle + Math.PI) / (Math.PI * 2)) % 1) + 1) % 1 * COLLAR_BINS;
  const b0 = Math.floor(f) % COLLAR_BINS;
  const b1 = (b0 + 1) % COLLAR_BINS;
  const t = f - Math.floor(f);
  return {
    r: ring.r[b0] * (1 - t) + ring.r[b1] * t,
    y: ring.y[b0] * (1 - t) + ring.y[b1] * t,
  };
}

function fitBodyCollarRing(bodyPrims: readonly Vpg2Primitive[], neck: Vec3): CollarRing | null {
  const open = findOpenBoundaryVerts(bodyPrims).filter(
    (p) => Math.abs(p.x - neck[0]) < 0.13 && p.y > neck[1] - 0.14 && p.y < neck[1] + 0.08,
  );
  // Fallback: top-most neck-cylinder vertices on body if boundary detection is sparse
  const pts = open.length >= 6
    ? open
    : (() => {
        const fallback: Array<{ x: number; y: number; z: number }> = [];
        for (const p of bodyPrims) {
          const v = p.positions;
          for (let i = 0; i < v.length; i += 3) {
            const x = v[i], y = v[i + 1], z = v[i + 2];
            if (Math.hypot(x - neck[0], z - neck[2]) < 0.11 && y > neck[1] - 0.08 && y < neck[1] + 0.06) {
              fallback.push({ x, y, z });
            }
          }
        }
        return fallback;
      })();

  if (pts.length < 4) return null;

  let cx = 0, cz = 0;
  for (const p of pts) { cx += p.x; cz += p.z; }
  cx /= pts.length;
  cz /= pts.length;

  const rSum = new Float32Array(COLLAR_BINS);
  const yMax = new Float32Array(COLLAR_BINS).fill(-Infinity);
  const cnt = new Float32Array(COLLAR_BINS);

  for (const p of pts) {
    const dx = p.x - cx;
    const dz = p.z - cz;
    const ang = Math.atan2(dz, dx);
    const bin = Math.min(COLLAR_BINS - 1, Math.floor((((ang + Math.PI) / (Math.PI * 2)) % 1 + 1) % 1 * COLLAR_BINS));
    rSum[bin] += Math.hypot(dx, dz);
    if (p.y > yMax[bin]) yMax[bin] = p.y;
    cnt[bin] += 1;
  }

  let avgR = 0, avgY = 0, filled = 0;
  for (let b = 0; b < COLLAR_BINS; b += 1) {
    if (cnt[b] > 0) {
      rSum[b] /= cnt[b];
      avgR += rSum[b];
      avgY += yMax[b];
      filled += 1;
    }
  }
  if (!filled) return null;
  avgR /= filled;
  avgY /= filled;

  // Interpolate any sparse bins cleanly from nearest populated angular neighbors
  const r = new Float32Array(COLLAR_BINS);
  const y = new Float32Array(COLLAR_BINS);
  for (let b = 0; b < COLLAR_BINS; b += 1) {
    if (cnt[b] > 0) {
      r[b] = rSum[b];
      y[b] = yMax[b];
    } else {
      let left = 1;
      while (left < COLLAR_BINS && cnt[(b - left + COLLAR_BINS) % COLLAR_BINS] === 0) left += 1;
      let right = 1;
      while (right < COLLAR_BINS && cnt[(b + right) % COLLAR_BINS] === 0) right += 1;
      const lb = (b - left + COLLAR_BINS) % COLLAR_BINS;
      const rb = (b + right) % COLLAR_BINS;
      const w = left / (left + right);
      r[b] = cnt[lb] > 0 && cnt[rb] > 0 ? rSum[lb] * (1 - w) + rSum[rb] * w : avgR;
      y[b] = cnt[lb] > 0 && cnt[rb] > 0 ? yMax[lb] * (1 - w) + yMax[rb] * w : avgY;
    }
  }

  // Smooth circular 3-tap pass
  const sr = new Float32Array(COLLAR_BINS);
  const sy = new Float32Array(COLLAR_BINS);
  let minY = Infinity, maxY = -Infinity;
  for (let b = 0; b < COLLAR_BINS; b += 1) {
    const bm = (b + COLLAR_BINS - 1) % COLLAR_BINS;
    const bp = (b + 1) % COLLAR_BINS;
    sr[b] = r[bm] * 0.25 + r[b] * 0.5 + r[bp] * 0.25;
    sy[b] = y[bm] * 0.25 + y[b] * 0.5 + y[bp] * 0.25;
    if (sy[b] < minY) minY = sy[b];
    if (sy[b] > maxY) maxY = sy[b];
  }

  return { cx, cz, r: sr, y: sy, minY, maxY };
}

/**
 * Weld ANY head's lower neck collar seamlessly onto ANY body's top neck opening.
 * Eliminates collarbone gaps when mixing heads & bodies across 2008/2009/2010/custom kits.
 */
export function weldNeckCollar(
  bodyPrims: readonly Vpg2Primitive[],
  headPrims: Vpg2Primitive[],
  N: Record<string, Vec3>,
): void {
  const neck = N.neck_01;
  const head = N.Head;
  if (!neck || !head) return;

  const bodyRing = fitBodyCollarRing(bodyPrims, neck);
  if (!bodyRing) return;

  // If the head and body already share a native vertex-for-vertex collar seam (e.g. 10_mm_B + 10_mm_H
  // or a character's own matching head & body), preserve their exact 0.0 mm shared vertices untouched!
  const bodyCollarPts: Vec3[] = [];
  for (const p of bodyPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      if (v[i + 1] > neck[1] - 0.12 && v[i + 1] < neck[1] + 0.08 && Math.hypot(v[i] - neck[0], v[i + 2] - neck[2]) < 0.13) {
        bodyCollarPts.push([v[i], v[i + 1], v[i + 2]]);
      }
    }
  }
  let exactCollarMatches = 0;
  for (const p of headPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      const hx = v[i], hy = v[i + 1], hz = v[i + 2];
      if (hy > neck[1] + 0.05 || Math.hypot(hx - neck[0], hz - neck[2]) > 0.13) continue;
      for (const b of bodyCollarPts) {
        if (Math.hypot(hx - b[0], hy - b[1], hz - b[2]) < 0.0025) {
          exactCollarMatches += 1;
          break;
        }
      }
      if (exactCollarMatches >= 6) return;
    }
  }

  // Measure head's own lower collar profile around the neck cylinder
  let headMinY = Infinity;
  let headCollarCx = 0, headCollarCz = 0, headCollarCnt = 0;
  const headRByBin = new Float32Array(COLLAR_BINS);
  const headCntByBin = new Float32Array(COLLAR_BINS);
  const jawLimitY = Math.min(head[1] - 0.015, neck[1] + 0.055);

  for (const p of headPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      if (y < jawLimitY && Math.hypot(x - neck[0], z - neck[2]) < 0.13) {
        if (y < headMinY) headMinY = y;
        headCollarCx += x;
        headCollarCz += z;
        headCollarCnt += 1;
      }
    }
  }
  if (!headCollarCnt || !Number.isFinite(headMinY)) return;
  headCollarCx /= headCollarCnt;
  headCollarCz /= headCollarCnt;

  const headRimTop = headMinY + 0.032;
  for (const p of headPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      if (y <= headRimTop && Math.hypot(x - headCollarCx, z - headCollarCz) < 0.13) {
        const dx = x - headCollarCx;
        const dz = z - headCollarCz;
        const ang = Math.atan2(dz, dx);
        const bin = Math.min(COLLAR_BINS - 1, Math.floor((((ang + Math.PI) / (Math.PI * 2)) % 1 + 1) % 1 * COLLAR_BINS));
        headRByBin[bin] += Math.hypot(dx, dz);
        headCntByBin[bin] += 1;
      }
    }
  }

  let avgHeadR = 0, headBins = 0;
  for (let b = 0; b < COLLAR_BINS; b += 1) {
    if (headCntByBin[b] > 0) {
      headRByBin[b] /= headCntByBin[b];
      avgHeadR += headRByBin[b];
      headBins += 1;
    }
  }
  avgHeadR = headBins > 0 ? avgHeadR / headBins : 0.062;
  for (let b = 0; b < COLLAR_BINS; b += 1) {
    if (headCntByBin[b] === 0) headRByBin[b] = avgHeadR;
  }

  // Only weld vertices in the neck cylinder below the jaw; blend smoothly from 100% at bottom rim to 0% at jawLimitY
  const blendTop = Math.max(bodyRing.maxY + 0.045, jawLimitY);
  const shiftCx = bodyRing.cx - headCollarCx;
  const shiftCz = bodyRing.cz - headCollarCz;

  for (const p of headPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      if (y >= blendTop) continue;
      const distAxis = Math.hypot(x - headCollarCx, z - headCollarCz);
      if (distAxis > 0.135) continue;

      const ang = Math.atan2(z - headCollarCz, x - headCollarCx);
      const target = samplePolarRing(bodyRing, ang);
      const f = ((((ang + Math.PI) / (Math.PI * 2)) % 1) + 1) % 1 * COLLAR_BINS;
      const b0 = Math.floor(f) % COLLAR_BINS;
      const b1 = (b0 + 1) % COLLAR_BINS;
      const bt = f - Math.floor(f);
      const srcR = Math.max(0.025, headRByBin[b0] * (1 - bt) + headRByBin[b1] * bt);

      // Gentle radial alignment near the bottom rim (no sharp downward yanking that creates side-neck flaps)
      const w = 1 - smoothstep(headMinY + 0.006, blendTop, y);
      if (w <= 1e-4) continue;

      const ratio = clamp((target.r + 0.002) / srcR, 0.78, 1.45);
      const radialScale = 1 + (ratio - 1) * w * 0.75;
      const nx = headCollarCx + shiftCx * w * 0.75 + (x - headCollarCx) * radialScale;
      const nz = headCollarCz + shiftCz * w * 0.75 + (z - headCollarCz) * radialScale;

      v[i] = nx;
      v[i + 2] = nz;
    }
  }

  // Re-measure the head's lower neck ring after gentle alignment and append a watertight 16-segment
  // procedural skin neck-bridge sleeve onto the body's neck primitive so ANY head + ANY body has 0.0 mm gap!
  let bodyNeckIdx = 0;
  let bestNeckHits = -1;
  let neckSkinU = 0.5, neckSkinV = 0.5;
  let bestBodyNeckDist = Infinity;

  bodyPrims.forEach((bp, idx) => {
    const v = bp.positions;
    let hits = 0;
    for (let vi = 0; vi < v.length / 3; vi += 1) {
      const x = v[vi * 3], y = v[vi * 3 + 1], z = v[vi * 3 + 2];
      const dAxis = Math.hypot(x - bodyRing.cx, z - bodyRing.cz);
      if (dAxis < 0.12 && y > bodyRing.minY - 0.05 && y < bodyRing.maxY + 0.04) {
        hits += 1;
        const dFront = Math.hypot(x - bodyRing.cx, y - (bodyRing.minY - 0.01), z - (bodyRing.cz + 0.065));
        if (dFront < bestBodyNeckDist) {
          bestBodyNeckDist = dFront;
          neckSkinU = bp.uvs[vi * 2];
          neckSkinV = bp.uvs[vi * 2 + 1];
        }
      }
    }
    if (hits > bestNeckHits) {
      bestNeckHits = hits;
      bodyNeckIdx = idx;
    }
  });

  const host = bodyPrims[bodyNeckIdx];
  if (!host) return;

  // Measure target top ring tucked cleanly inside the head's lower neck/jaw core
  const topR = new Float32Array(COLLAR_BINS);
  const topY = new Float32Array(COLLAR_BINS);
  const topCnt = new Float32Array(COLLAR_BINS);
  let headMinY2 = Infinity;
  for (const p of headPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      const y = v[i + 1];
      if (y < head[1] - 0.005 && Math.hypot(v[i] - bodyRing.cx, v[i + 2] - bodyRing.cz) < 0.13) {
        if (y < headMinY2) headMinY2 = y;
      }
    }
  }
  const headCapBand = (Number.isFinite(headMinY2) ? headMinY2 : neck[1]) + 0.036;
  for (const p of headPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      if (y <= headCapBand && Math.hypot(x - bodyRing.cx, z - bodyRing.cz) < 0.13) {
        const dx = x - bodyRing.cx, dz = z - bodyRing.cz;
        const ang = Math.atan2(dz, dx);
        const bin = Math.min(COLLAR_BINS - 1, Math.floor((((ang + Math.PI) / (Math.PI * 2)) % 1 + 1) % 1 * COLLAR_BINS));
        topR[bin] += Math.hypot(dx, dz);
        topY[bin] += y;
        topCnt[bin] += 1;
      }
    }
  }
  let avgTopR = 0, avgTopY = 0, topFilled = 0;
  for (let b = 0; b < COLLAR_BINS; b += 1) {
    if (topCnt[b] > 0) {
      topR[b] /= topCnt[b];
      topY[b] /= topCnt[b];
      avgTopR += topR[b];
      avgTopY += topY[b];
      topFilled += 1;
    }
  }
  avgTopR = topFilled > 0 ? avgTopR / topFilled : 0.056;
  avgTopY = topFilled > 0 ? avgTopY / topFilled : neck[1] + 0.025;
  for (let b = 0; b < COLLAR_BINS; b += 1) {
    if (topCnt[b] === 0) {
      topR[b] = avgTopR;
      topY[b] = avgTopY;
    }
  }

  // Build 3-ring smooth tubular collar bridge: bottom tucked inside body collar -> mid neck -> top tucked inside head
  const RINGS = 3;
  const baseV = host.positions.length / 3;
  const addVerts = RINGS * (COLLAR_BINS + 1);
  const addTris = (RINGS - 1) * COLLAR_BINS * 2;

  const nextPos = new Float32Array((baseV + addVerts) * 3);
  nextPos.set(host.positions);
  const nextNorm = new Float32Array((baseV + addVerts) * 3);
  nextNorm.set(host.normals);
  const nextUv = new Float32Array((baseV + addVerts) * 2);
  nextUv.set(host.uvs);
  const nextJoints = new Uint8Array((baseV + addVerts) * 4);
  nextJoints.set(host.joints);
  const nextWeights = new Float32Array((baseV + addVerts) * 4);
  nextWeights.set(host.weights);

  for (let ringIdx = 0; ringIdx < RINGS; ringIdx += 1) {
    const t = ringIdx / (RINGS - 1);
    for (let b = 0; b <= COLLAR_BINS; b += 1) {
      const bin = b % COLLAR_BINS;
      const ang = (bin / COLLAR_BINS) * Math.PI * 2 - Math.PI;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      // Bottom ring tucked 16 mm inside body collar, top ring tucked 18 mm inside head jaw/nape
      const rBot = Math.max(0.036, bodyRing.r[bin] - 0.002);
      const yBot = bodyRing.y[bin] - 0.016;
      const rTop = clamp(topR[bin] - 0.004, 0.034, bodyRing.r[bin] + 0.004);
      const yTop = Math.max(yBot + 0.035, Math.min(head[1] + 0.012, topY[bin] + 0.018));
      const r = rBot * (1 - t) + rTop * t;
      const y = yBot * (1 - t) + yTop * t;
      const vi = baseV + ringIdx * (COLLAR_BINS + 1) + b;
      nextPos[vi * 3] = bodyRing.cx + ca * r;
      nextPos[vi * 3 + 1] = y;
      nextPos[vi * 3 + 2] = bodyRing.cz + sa * r;
      nextNorm[vi * 3] = ca;
      nextNorm[vi * 3 + 1] = 0;
      nextNorm[vi * 3 + 2] = sa;
      nextUv[vi * 2] = neckSkinU;
      nextUv[vi * 2 + 1] = neckSkinV;
      // Smooth spine_03 -> neck_01 -> Head skin weights so the neck bends naturally during idle
      if (ringIdx === 0) {
        nextJoints[vi * 4] = VPG2_INDEX.spine_03;
        nextJoints[vi * 4 + 1] = VPG2_INDEX.neck_01;
        nextWeights[vi * 4] = 0.65;
        nextWeights[vi * 4 + 1] = 0.35;
      } else if (ringIdx === 1) {
        nextJoints[vi * 4] = VPG2_INDEX.neck_01;
        nextJoints[vi * 4 + 1] = VPG2_INDEX.Head;
        nextWeights[vi * 4] = 0.7;
        nextWeights[vi * 4 + 1] = 0.3;
      } else {
        nextJoints[vi * 4] = VPG2_INDEX.Head;
        nextJoints[vi * 4 + 1] = VPG2_INDEX.neck_01;
        nextWeights[vi * 4] = 0.8;
        nextWeights[vi * 4 + 1] = 0.2;
      }
    }
  }

  const nextIdx = new Uint16Array(host.indices.length + addTris * 3);
  nextIdx.set(host.indices);
  let iPtr = host.indices.length;
  for (let ringIdx = 0; ringIdx < RINGS - 1; ringIdx += 1) {
    for (let b = 0; b < COLLAR_BINS; b += 1) {
      const a = baseV + ringIdx * (COLLAR_BINS + 1) + b;
      const d = a + 1;
      const c = a + (COLLAR_BINS + 1);
      const e = c + 1;
      // Outward-facing winding
      nextIdx[iPtr++] = a; nextIdx[iPtr++] = c; nextIdx[iPtr++] = d;
      nextIdx[iPtr++] = d; nextIdx[iPtr++] = c; nextIdx[iPtr++] = e;
    }
  }

  let nextColors: Float32Array | null = null;
  if (host.colors) {
    const stride = Math.round(host.colors.length / baseV) || 4;
    nextColors = new Float32Array((baseV + addVerts) * stride);
    nextColors.set(host.colors);
    for (let i = baseV * stride; i < nextColors.length; i += 1) nextColors[i] = 1;
  }

  (bodyPrims as Vpg2Primitive[])[bodyNeckIdx] = {
    ...host,
    positions: nextPos,
    normals: nextNorm,
    uvs: nextUv,
    joints: nextJoints,
    weights: nextWeights,
    indices: nextIdx,
    colors: nextColors,
  };
}

// ---------------------------------------------------------------------------
// 2. Code-Generated Watertight Bald Scalp Dome (Closes any open skull hole!)
// ---------------------------------------------------------------------------

/**
 * Ensure any hair-stripped head mesh (e.g. Eve, Kelly Kelly, Undertaker, Triple H)
 * has a 100% solid, round, watertight bald cranium so EVERY character can be bald
 * or wear ANY hairstyle with zero missing back-of-head or crown holes.
 */
export function closeBaldScalp(
  headPrims: Vpg2Primitive[],
  N: Record<string, Vec3>,
): void {
  const head = N.Head;
  const neck = N.neck_01;
  if (!head || !neck || !headPrims.length) return;

  // Choose the largest primitive (main face/skin primitive) to host the smooth cranium dome
  let faceIdx = 0;
  let maxVerts = 0;
  headPrims.forEach((p, idx) => {
    const nv = p.positions.length / 3;
    if (nv > maxVerts) {
      maxVerts = nv;
      faceIdx = idx;
    }
  });

  // Measure the existing face/head bounds & sample a clean forehead skin UV
  let minX = Infinity, maxX = -Infinity;
  let maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let skinU = 0.5, skinV = 0.25, bestForeheadDist = Infinity;

  const host = headPrims[faceIdx];
  for (const p of headPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      if (y < neck[1] + 0.03) continue;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(maxY)) return;

  // Check if the head already has a full closed cranium (both deep back skull AND no upper open boundary)
  const openUpper = findOpenBoundaryVerts(headPrims).filter(
    (p) => p.y > head[1] + 0.045 && Math.hypot(p.x - head[0], p.z - head[2]) < 0.145,
  );
  const hasBackSkull = minZ < head[2] - 0.085;
  if (hasBackSkull && openUpper.length < 6) return;

  // Sample a clean mid-tone skin UV from the dead-center upper forehead (above brow bridge —
  // guaranteed clear of eyes, eyeliner, eyebrows, lips, and facial hair on every SvR head!)
  const cx = (minX + maxX) * 0.5;
  const rx = clamp((maxX - minX) * 0.485, 0.064, 0.092);
  const hv = host.positions;
  for (let vi = 0; vi < hv.length / 3; vi += 1) {
    const x = hv[vi * 3], y = hv[vi * 3 + 1], z = hv[vi * 3 + 2];
    const d = Math.hypot((x - cx) * 2.2, y - (head[1] + 0.072), z - maxZ);
    if (d < bestForeheadDist) {
      bestForeheadDist = d;
      skinU = host.uvs[vi * 2];
      skinV = host.uvs[vi * 2 + 1];
    }
  }

  // Build a smooth watertight ellipsoid cranium dome whose top crown is FLUSH with `crownTop`
  // (never ballooning above the forehead!) and whose base wraps neatly down to the nape of the neck.
  const crownTop = clamp(Math.max(maxY + 0.002, head[1] + 0.118), head[1] + 0.112, head[1] + 0.148);
  const skullBottom = Math.min(head[1] - 0.015, neck[1] + 0.035);
  const cy = (crownTop + skullBottom) * 0.5;
  const ry = Math.max(0.058, (crownTop - skullBottom) * 0.5);
  const rz = clamp(rx * 1.08, 0.070, 0.102);
  // Seat front of ellipsoid just behind the brow/forehead surface so it blends cleanly without poking through the face
  const cz = Math.min(head[2] - 0.012, maxZ - rz - 0.014);

  const LON = 16;
  const LAT = 10;
  const baseV = host.positions.length / 3;
  const addVerts = (LAT + 1) * (LON + 1);
  const addTris = LAT * LON * 2;

  const nextPos = new Float32Array((baseV + addVerts) * 3);
  nextPos.set(host.positions);
  const nextNorm = new Float32Array((baseV + addVerts) * 3);
  nextNorm.set(host.normals);
  const nextUv = new Float32Array((baseV + addVerts) * 2);
  nextUv.set(host.uvs);
  const nextJoints = new Uint8Array((baseV + addVerts) * 4);
  nextJoints.set(host.joints);
  const nextWeights = new Float32Array((baseV + addVerts) * 4);
  nextWeights.set(host.weights);

  for (let lat = 0; lat <= LAT; lat += 1) {
    // 0 = top crown apex (+Y), PI * 0.84 = wraps neatly down to the nape/base of skull
    const theta = (lat / LAT) * Math.PI * 0.84;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let lon = 0; lon <= LON; lon += 1) {
      const phi = (lon / LON) * Math.PI * 2;
      const nx = sinT * Math.cos(phi);
      const ny = cosT;
      const nz = sinT * Math.sin(phi);
      // Taper slightly inward on the anterior face side (+Z) below the brow so the dome stays inside the face mask
      const frontTaper = nz > 0.15 && ny < 0.35 ? 1 - smoothstep(0.15, 0.8, nz) * (1 - smoothstep(-0.2, 0.35, ny)) * 0.16 : 1;
      const vi = baseV + lat * (LON + 1) + lon;
      nextPos[vi * 3] = cx + nx * rx * frontTaper;
      nextPos[vi * 3 + 1] = cy + ny * ry;
      nextPos[vi * 3 + 2] = cz + nz * rz * frontTaper;
      const nl = Math.hypot(nx / rx, ny / ry, nz / rz) || 1;
      nextNorm[vi * 3] = (nx / rx) / nl;
      nextNorm[vi * 3 + 1] = (ny / ry) / nl;
      nextNorm[vi * 3 + 2] = (nz / rz) / nl;
      nextUv[vi * 2] = skinU;
      nextUv[vi * 2 + 1] = skinV;
      nextJoints[vi * 4] = VPG2_INDEX.Head;
      nextWeights[vi * 4] = 1;
    }
  }

  const nextIdx = new Uint16Array(host.indices.length + addTris * 3);
  nextIdx.set(host.indices);
  let ptr = host.indices.length;
  for (let lat = 0; lat < LAT; lat += 1) {
    for (let lon = 0; lon < LON; lon += 1) {
      const a = baseV + lat * (LON + 1) + lon;
      const b = a + 1;
      const c = a + (LON + 1);
      const d = c + 1;
      // Outward-facing winding
      nextIdx[ptr++] = a; nextIdx[ptr++] = b; nextIdx[ptr++] = c;
      nextIdx[ptr++] = b; nextIdx[ptr++] = d; nextIdx[ptr++] = c;
    }
  }

  let nextColors: Float32Array | null = null;
  if (host.colors) {
    const stride = Math.round(host.colors.length / baseV) || 4;
    nextColors = new Float32Array((baseV + addVerts) * stride);
    nextColors.set(host.colors);
    for (let i = baseV * stride; i < nextColors.length; i += 1) nextColors[i] = 1;
  }

  headPrims[faceIdx] = {
    ...host,
    positions: nextPos,
    normals: nextNorm,
    uvs: nextUv,
    joints: nextJoints,
    weights: nextWeights,
    indices: nextIdx,
    colors: nextColors,
  };
}

/**
 * Gently round the upper cranium apex of the universal bald head (`10_mm_H`) so its
 * low-poly crown pole vertex never reads as a pointy cone peak when viewed bald.
 */
export function roundBaldCrown(headPrims: Vpg2Primitive[], N: Record<string, Vec3>): void {
  const head = N.Head;
  if (!head || !headPrims.length) return;
  // Measure forehead/temple radius to derive a natural spherical cranium ceiling
  let maxAbsX = 0;
  for (const p of headPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      if (v[i + 1] > head[1] && v[i + 1] < head[1] + 0.12) {
        const ax = Math.abs(v[i] - head[0]);
        if (ax > maxAbsX && ax < 0.14) maxAbsX = ax;
      }
    }
  }
  const rx = clamp(maxAbsX || 0.088, 0.072, 0.105);
  const ry = rx * 1.12;
  const rz = rx * 1.16;
  const cy = head[1] + 0.042;
  const cz = head[2] - 0.008;

  for (const p of headPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      // Only gently round vertices high on the crown dome (above forehead/brow)
      if (y <= head[1] + 0.115) continue;
      const dx = x - head[0];
      const dy = y - cy;
      const dz = z - cz;
      const ellip = Math.hypot(dx / rx, dy / ry, dz / rz);
      if (ellip > 1.02) {
        const w = smoothstep(head[1] + 0.115, head[1] + 0.155, y);
        const pull = 1 + (1.02 / ellip - 1) * w;
        v[i] = head[0] + dx * pull;
        v[i + 1] = cy + dy * pull;
        v[i + 2] = cz + dz * pull;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Code-Conformed Hairstyles (Fits ANY Hair onto ANY Head cleanly!)
// ---------------------------------------------------------------------------

/**
 * Conform any hairstyle primitives onto the target head's actual cranium ellipsoid
 * so hair sits snugly on any head shape without clipping into the skull.
 */
export function conformHairToHead(
  hairPrims: Vpg2Primitive[],
  headPrims: readonly Vpg2Primitive[],
  N: Record<string, Vec3>,
): void {
  const head = N.Head;
  if (!head || !hairPrims.length || !headPrims.length) return;

  // Measure target head cranium center & max radius above brow
  let hMinX = Infinity, hMaxX = -Infinity;
  let hMinY = Infinity, hMaxY = -Infinity;
  let hMinZ = Infinity, hMaxZ = -Infinity;
  for (const p of headPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      if (y < head[1] - 0.01) continue;
      if (x < hMinX) hMinX = x; if (x > hMaxX) hMaxX = x;
      if (y < hMinY) hMinY = y; if (y > hMaxY) hMaxY = y;
      if (z < hMinZ) hMinZ = z; if (z > hMaxZ) hMaxZ = z;
    }
  }
  if (!Number.isFinite(hMaxY)) return;

  const hCx = (hMinX + hMaxX) * 0.5;
  const hCy = head[1] + (hMaxY - head[1]) * 0.48;
  const hCz = (hMinZ + hMaxZ) * 0.5 - 0.008;
  const hRx = Math.max(0.065, (hMaxX - hMinX) * 0.5);
  const hRy = Math.max(0.075, (hMaxY - head[1]) * 0.54);
  const hRz = Math.max(0.075, (hMaxZ - hMinZ) * 0.5);

  // Push any hair vertex that penetrates inside the target skull ellipsoid outward to skull + 5% clearance
  for (const p of hairPrims) {
    const v = p.positions;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      if (y < head[1] - 0.02) continue; // hanging long strands below chin/neck
      const dx = x - hCx;
      const dy = y - hCy;
      const dz = z - hCz;
      const ellip = Math.hypot(dx / hRx, dy / hRy, dz / hRz);
      if (ellip > 0.15 && ellip < 1.055) {
        const push = 1.06 / ellip;
        v[i] = hCx + dx * push;
        v[i + 1] = hCy + dy * push;
        v[i + 2] = hCz + dz * push;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Clothing-Only Roster Classifier + Skin-Chroma Alpha Masking
// ---------------------------------------------------------------------------

export type RosterBodyPartClass = "clothing" | "skin" | "masked-clothing";

/**
 * Classify a roster body material so duplicate/alternate roster attires NEVER
 * bring along another character's skin mesh or skin textures!
 *
 * - `"clothing"`: pure clothing/gear primitive (pants, jeans, trunks, shirt,
 *   jacket, singlet, boots, knee/elbow pads, wristbands, gloves, belt).
 * - `"masked-clothing"`: region-merged 2008 `*_MT` or generic `Material*`
 *   primitive that contains fabric plus bare skin — keep ONLY non-skin fabric
 *   pixels by chroma-masking skin pixels to alpha = 0!
 * - `"skin"`: bare skin, tattoos, hair, head/neck — ALWAYS excluded from
 *   extracted attire overlays!
 */
export function classifyRosterBodyMaterial(matName: string | undefined): RosterBodyPartClass {
  const name = matName ?? "";

  // Explicit pure clothing / gear materials across SvR 2008/2009/2010
  if (
    /pant|jean|zubon|tight|short|skirt|suso|panl|shirt|jaket|jacket|tanktop|uwagi|inner|s_arm|s_back|s_front|collar|tie\d*$|neckless|acce|belt|boot|shoe|shose|kutu|knee|hiza|hiji|elbow|wlbow|elb\d*$|epd|pad|wrist|^wl$|teku|tape|bandage|band\d*$|glove|g_yubi|supporter|top\d*$/i.test(
      name,
    )
  ) {
    return "clothing";
  }

  // SvR 2008 region-merged body clothing materials (`Torso_MT`, `Legs_MT`, `Feet_MT`, `Skirt_MT`)
  // Note: `Arms_MT` holds bare arms + arm tattoos, so exclude it to avoid floating arm-tattoo scraps!
  if (/^(torso|legs?|feet|base_legs|base_feet|skirt)_mt$/i.test(name)) {
    return "masked-clothing";
  }

  // Explicit skin / head / hair / tattoo materials — NEVER extract as clothing!
  if (
    /hair|head|face|neck|arm|body|hand|leg|momo|sune|shin|calf|foot|feet|chest|koshi|yubi|finger|tatto|tatoo|skin|tats_mt|hands?_mt|head_mt/i.test(
      name,
    )
  ) {
    return "skin";
  }

  // Generic `Material*` on SvR 2009/2010 (may be clothing or skin -> alpha-mask skin pixels!)
  if (/^Material/i.test(name)) {
    return "masked-clothing";
  }

  return "skin";
}

/**
 * Chroma-mask bare skin pixels to alpha = 0 on region-merged clothing textures
 * (e.g., SvR 2008 `Torso_MT` / `Legs_MT` / `Arms_MT` / generic `Material*`)
 * so ONLY the wrestler's clothing/attire fabric (singlet, trunks, jorts, tights,
 * boots, wristbands, knee/elbow pads) remains — ZERO duplicate skin textures!
 *
 * Returns `{ data, coverage }` where `coverage` is the fraction of non-transparent
 * fabric pixels remaining (so all-skin primitives with `< 4%` fabric are dropped).
 */
export function maskSkinPixelsToAlpha(
  src: Uint8ClampedArray,
): { data: Uint8ClampedArray; coverage: number } {
  const out = new Uint8ClampedArray(src);
  const total = src.length / 4;
  let kept = 0;

  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (a < 20) {
      out[i + 3] = 0;
      continue;
    }
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const M = Math.max(r, g, b);
    const m = Math.min(r, g, b);
    const D = M - m;
    const v = M / 255;
    const s = M > 0 ? D / M : 0;
    const h = D > 0
      ? (M === r ? ((g - b) / D + 6) % 6 : M === g ? (b - r) / D + 2 : (r - g) / D + 4) / 6
      : 0;

    // Detect human skin across all SvR light/tan/brown skin tones:
    // Warm red-orange-tan hue (H in [0..0.115] or [0.95..1.0]), moderate saturation, r > g > b,
    // excluding very dark black clothing (v < 0.20) and vivid bright red/orange clothing (s > 0.68).
    const warmHue = h <= 0.115 || h >= 0.955;
    const isSkinTone =
      warmHue &&
      r > g + 6 &&
      g > b - 4 &&
      r > b + 14 &&
      s >= 0.16 &&
      s <= 0.66 &&
      v >= 0.22 &&
      v <= 0.96;

    if (isSkinTone) {
      out[i + 3] = 0;
    } else {
      kept += 1;
    }
  }

  return { data: out, coverage: total > 0 ? kept / total : 0 };
}

// ---------------------------------------------------------------------------
// 5. Code-Conformed Clothing Overlays (ANY Clothing <-> ANY Body!)
// ---------------------------------------------------------------------------

// Lazily populated on first use to avoid circular ESM init order with creator2Rig.ts
let _boneCache: {
  leftLimb: Set<number>;
  rightLimb: Set<number>;
  handBones: Set<number>;
  namesByIdx: string[];
} | null = null;

function getBoneCache() {
  if (_boneCache) return _boneCache;
  _boneCache = {
    leftLimb: new Set<number>([
      VPG2_INDEX.thigh_l,
      VPG2_INDEX.calf_l,
      VPG2_INDEX.foot_l,
      VPG2_INDEX.ball_l,
      VPG2_INDEX.ball_leaf_l,
      VPG2_INDEX.upperarm_l,
      VPG2_INDEX.lowerarm_l,
      VPG2_INDEX.hand_l,
    ]),
    rightLimb: new Set<number>([
      VPG2_INDEX.thigh_r,
      VPG2_INDEX.calf_r,
      VPG2_INDEX.foot_r,
      VPG2_INDEX.ball_r,
      VPG2_INDEX.ball_leaf_r,
      VPG2_INDEX.upperarm_r,
      VPG2_INDEX.lowerarm_r,
      VPG2_INDEX.hand_r,
    ]),
    handBones: new Set<number>([
      VPG2_INDEX.hand_l,
      VPG2_INDEX.hand_r,
      VPG2_INDEX.index_01_l, VPG2_INDEX.index_02_l, VPG2_INDEX.index_03_l, VPG2_INDEX.index_04_leaf_l,
      VPG2_INDEX.middle_01_l, VPG2_INDEX.middle_02_l, VPG2_INDEX.middle_03_l, VPG2_INDEX.middle_04_leaf_l,
      VPG2_INDEX.ring_01_l, VPG2_INDEX.ring_02_l, VPG2_INDEX.ring_03_l, VPG2_INDEX.ring_04_leaf_l,
      VPG2_INDEX.pinky_01_l, VPG2_INDEX.pinky_02_l, VPG2_INDEX.pinky_03_l, VPG2_INDEX.pinky_04_leaf_l,
      VPG2_INDEX.thumb_01_l, VPG2_INDEX.thumb_02_l, VPG2_INDEX.thumb_03_l, VPG2_INDEX.thumb_04_leaf_l,
      VPG2_INDEX.index_01_r, VPG2_INDEX.index_02_r, VPG2_INDEX.index_03_r, VPG2_INDEX.index_04_leaf_r,
      VPG2_INDEX.middle_01_r, VPG2_INDEX.middle_02_r, VPG2_INDEX.middle_03_r, VPG2_INDEX.middle_04_leaf_r,
      VPG2_INDEX.ring_01_r, VPG2_INDEX.ring_02_r, VPG2_INDEX.ring_03_r, VPG2_INDEX.ring_04_leaf_r,
      VPG2_INDEX.pinky_01_r, VPG2_INDEX.pinky_02_r, VPG2_INDEX.pinky_03_r, VPG2_INDEX.pinky_04_leaf_r,
      VPG2_INDEX.thumb_01_r, VPG2_INDEX.thumb_02_r, VPG2_INDEX.thumb_03_r, VPG2_INDEX.thumb_04_leaf_r,
    ]),
    namesByIdx: VPG2_TEMPLATE.map((b) => b.name),
  };
  return _boneCache;
}

const LIMB_SEGMENTS: Readonly<Record<string, string>> = {
  thigh_l: "calf_l",
  calf_l: "foot_l",
  thigh_r: "calf_r",
  calf_r: "foot_r",
  upperarm_l: "lowerarm_l",
  lowerarm_l: "hand_l",
  upperarm_r: "lowerarm_r",
  lowerarm_r: "hand_r",
};

function vertexLimbSide(joints: Uint8Array, weights: Float32Array, vi: number): -1 | 0 | 1 {
  const { leftLimb, rightLimb } = getBoneCache();
  let lW = 0;
  let rW = 0;
  for (let c = 0; c < 4; c += 1) {
    const w = weights[vi * 4 + c];
    if (w <= 0.001) continue;
    const j = joints[vi * 4 + c];
    if (leftLimb.has(j)) lW += w;
    else if (rightLimb.has(j)) rW += w;
  }
  if (lW > 0.25 && lW > rW) return 1;
  if (rW > 0.25 && rW > lW) return -1;
  return 0;
}

/**
 * Retarget clothing vertices from their source skeleton (`srcJoints`) onto the active
 * target body's skeleton (`N`) so legs, feet, boots, knees, arms, and shoulders land
 * 1:1 on top of the active body before fine surface clearance runs!
 */
export function retargetClothingToSkeleton(
  clothingPrims: Vpg2Primitive[],
  srcJoints: Record<string, Vec3> | null,
  N: Record<string, Vec3>,
): void {
  if (!srcJoints || !clothingPrims.length) return;
  const { namesByIdx } = getBoneCache();

  for (const prim of clothingPrims) {
    const v = prim.positions;
    const nv = v.length / 3;
    for (let i = 0; i < nv; i += 1) {
      const px = v[i * 3];
      const py = v[i * 3 + 1];
      const pz = v[i * 3 + 2];

      let ox = 0, oy = 0, oz = 0, wSum = 0;
      for (let c = 0; c < 4; c += 1) {
        const w = prim.weights[i * 4 + c];
        if (w <= 1e-4) continue;
        const jIdx = prim.joints[i * 4 + c];
        const bName = namesByIdx[jIdx];
        if (!bName) continue;
        const sc = srcJoints[bName];
        const tg = N[bName];
        if (!sc || !tg) continue;

        const childName = LIMB_SEGMENTS[bName];
        const scChild = childName ? srcJoints[childName] : undefined;
        const tgChild = childName ? N[childName] : undefined;

        if (scChild && tgChild) {
          // Interpolate offset smoothly along the limb bone segment (parent -> child)
          const sx = scChild[0] - sc[0], sy = scChild[1] - sc[1], sz = scChild[2] - sc[2];
          const len2 = sx * sx + sy * sy + sz * sz;
          const t = len2 > 1e-5
            ? clamp(((px - sc[0]) * sx + (py - sc[1]) * sy + (pz - sc[2]) * sz) / len2, 0, 1)
            : 0;
          const scAtX = sc[0] + sx * t, scAtY = sc[1] + sy * t, scAtZ = sc[2] + sz * t;
          const tgAtX = tg[0] + (tgChild[0] - tg[0]) * t;
          const tgAtY = tg[1] + (tgChild[1] - tg[1]) * t;
          const tgAtZ = tg[2] + (tgChild[2] - tg[2]) * t;
          ox += (tgAtX - scAtX) * w;
          oy += (tgAtY - scAtY) * w;
          oz += (tgAtZ - scAtZ) * w;
        } else {
          ox += (tg[0] - sc[0]) * w;
          oy += (tg[1] - sc[1]) * w;
          oz += (tg[2] - sc[2]) * w;
        }
        wSum += w;
      }

      if (wSum > 0.01) {
        v[i * 3] = px + ox / wSum;
        v[i * 3 + 1] = py + oy / wSum;
        v[i * 3 + 2] = pz + oz / wSum;
      }
    }
  }
}

interface ClosestTriResult {
  qx: number;
  qy: number;
  qz: number;
  u: number;
  v: number;
  w: number;
  d2: number;
}

/** Exact closest point + barycentric weights `(u, v, w)` on triangle `(a, b, c)` to point `p`. */
function closestPointOnTriangle(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): ClosestTriResult {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    return { qx: ax, qy: ay, qz: az, u: 1, v: 0, w: 0, d2: apx * apx + apy * apy + apz * apz };
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    return { qx: bx, qy: by, qz: bz, u: 0, v: 1, w: 0, d2: bpx * bpx + bpy * bpy + bpz * bpz };
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const qx = ax + abx * v, qy = ay + aby * v, qz = az + abz * v;
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return { qx, qy, qz, u: 1 - v, v, w: 0, d2: dx * dx + dy * dy + dz * dz };
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    return { qx: cx, qy: cy, qz: cz, u: 0, v: 0, w: 1, d2: cpx * cpx + cpy * cpy + cpz * cpz };
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const qx = ax + acx * w, qy = ay + acy * w, qz = az + acz * w;
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return { qx, qy, qz, u: 1 - w, v: 0, w, d2: dx * dx + dy * dy + dz * dz };
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const qx = bx + (cx - bx) * w, qy = by + (cy - by) * w, qz = bz + (cz - bz) * w;
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return { qx, qy, qz, u: 0, v: 1 - w, w, d2: dx * dx + dy * dy + dz * dz };
  }

  const denom = 1 / (va + vb + vc || 1e-12);
  const v = vb * denom;
  const w = vc * denom;
  const u = 1 - v - w;
  const qx = ax + abx * v + acx * w;
  const qy = ay + aby * v + acy * w;
  const qz = az + abz * v + acz * w;
  const dx = px - qx, dy = py - qy, dz = pz - qz;
  return { qx, qy, qz, u, v, w, d2: dx * dx + dy * dy + dz * dz };
}

export interface ClothingConformInput {
  prim: Vpg2Primitive;
  /** True for pure opaque clothing (pants/tights/boots/trunks/jacket/pads); false for alpha-masked skin+cloth. */
  opaque: boolean;
  /**
   * Optional per-triangle mask (1 = solid fabric triangle, 0 = transparent skin-masked triangle)
   * computed from chroma-masked 2008 clothing textures so interior bare-body triangles behind
   * opaque fabric (singlet, tights, boots) are culled while bare shoulders/chest stay untouched!
   */
  opaqueTriMask?: Uint8Array | null;
}

/**
 * Given a chroma-masked RGBA texture (`maskSkinPixelsToAlpha`) and a clothing primitive's UVs,
 * classify each triangle as solid fabric (`1`) vs transparent bare skin (`0`) by sampling the
 * 3 vertices, edge midpoints, and centroid. Only triangles where >= 75% of samples are opaque
 * fabric (`alpha > 128`) are marked `1` so hem/collar transitions never get over-culled.
 */
export function computeFabricTriangleMask(
  prim: Pick<Vpg2Primitive, "uvs" | "indices">,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): Uint8Array {
  const numTris = prim.indices.length / 3;
  const mask = new Uint8Array(numTris);
  if (!w || !h || rgba.length < w * h * 4) return mask;

  const sampleOpaque = (u: number, v: number): number => {
    const wu = ((u % 1) + 1) % 1;
    const wv = ((v % 1) + 1) % 1;
    const px = Math.min(w - 1, Math.max(0, Math.floor(wu * w)));
    const py = Math.min(h - 1, Math.max(0, Math.floor(wv * h)));
    return rgba[(py * w + px) * 4 + 3] > 128 ? 1 : 0;
  };

  const uvs = prim.uvs;
  const ix = prim.indices;
  for (let t = 0; t < numTris; t += 1) {
    const ia = ix[t * 3], ib = ix[t * 3 + 1], ic = ix[t * 3 + 2];
    const ua = uvs[ia * 2], va = uvs[ia * 2 + 1];
    const ub = uvs[ib * 2], vb = uvs[ib * 2 + 1];
    const uc = uvs[ic * 2], vc = uvs[ic * 2 + 1];
    const hits =
      sampleOpaque(ua, va) +
      sampleOpaque(ub, vb) +
      sampleOpaque(uc, vc) +
      sampleOpaque((ua + ub) * 0.5, (va + vb) * 0.5) +
      sampleOpaque((ub + uc) * 0.5, (vb + vc) * 0.5) +
      sampleOpaque((uc + ua) * 0.5, (vc + va) * 0.5) +
      sampleOpaque((ua + ub + uc) / 3, (va + vb + vc) / 3);
    if (hits >= 5) mask[t] = 1;
  }
  return mask;
}

/**
 * Conform any standalone clothing overlay mesh (2010/2009 Jacket Mesh, Pants Mesh,
 * or extracted Roster Attire) directly onto the active morphed body surface using:
 * 1. Exact point-to-body-triangle outward-normal surface clearance (zero low-poly poke-through!)
 * 2. Limb-side-locked VPG Rig 2.0 bone-weight transfer (100% animation lockstep, zero cross-knee stretches!)
 * 3. Gentle inward tuck of bare-body vertices covered by pure opaque clothing (zero thigh/boot poke-through!)
 */
export function conformClothingToBody(
  clothingInputs: readonly (Vpg2Primitive | ClothingConformInput)[],
  bodyPrims: Vpg2Primitive[],
  N: Record<string, Vec3>,
  clearance = 0.015,
): void {
  if (!clothingInputs.length || !bodyPrims.length) return;

  const items: ClothingConformInput[] = clothingInputs.map((c) =>
    "prim" in c ? c : { prim: c, opaque: true },
  );

  // Build flat body triangle table with per-triangle AABBs & limb sides
  interface BodyTri {
    pi: number;
    ia: number;
    ib: number;
    ic: number;
    ax: number; ay: number; az: number;
    bx: number; by: number; bz: number;
    cx: number; cy: number; cz: number;
    minX: number; maxX: number;
    minY: number; maxY: number;
    minZ: number; maxZ: number;
    side: -1 | 0 | 1;
  }

  const bodyTris: BodyTri[] = [];
  bodyPrims.forEach((bp, pi) => {
    const v = bp.positions;
    const ix = bp.indices;
    for (let t = 0; t < ix.length; t += 3) {
      const ia = ix[t], ib = ix[t + 1], ic = ix[t + 2];
      const ax = v[ia * 3], ay = v[ia * 3 + 1], az = v[ia * 3 + 2];
      const bx = v[ib * 3], by = v[ib * 3 + 1], bz = v[ib * 3 + 2];
      const cx = v[ic * 3], cy = v[ic * 3 + 1], cz = v[ic * 3 + 2];
      const sa = vertexLimbSide(bp.joints, bp.weights, ia);
      const sb = vertexLimbSide(bp.joints, bp.weights, ib);
      const sc = vertexLimbSide(bp.joints, bp.weights, ic);
      const sSum = sa + sb + sc;
      const side: -1 | 0 | 1 = sSum > 0 ? 1 : sSum < 0 ? -1 : 0;
      bodyTris.push({
        pi, ia, ib, ic,
        ax, ay, az, bx, by, bz, cx, cy, cz,
        minX: Math.min(ax, bx, cx), maxX: Math.max(ax, bx, cx),
        minY: Math.min(ay, by, cy), maxY: Math.max(ay, by, cy),
        minZ: Math.min(az, bz, cz), maxZ: Math.max(az, bz, cz),
        side,
      });
    }
  });
  if (!bodyTris.length) return;

  const hipY = ((N.thigh_l?.[1] ?? 0.93) + (N.thigh_r?.[1] ?? 0.93)) * 0.5;
  const MAX_SEARCH = 0.095;

  // Pass 1: Push every clothing vertex strictly outside the active body's triangulated surface
  // AND transfer exact limb-side-safe VPG Rig 2.0 bone weights from the closest body vertex!
  for (const { prim } of items) {
    const v = prim.positions;
    const nv = v.length / 3;
    for (let i = 0; i < nv; i += 1) {
      let x = v[i * 3];
      let y = v[i * 3 + 1];
      let z = v[i * 3 + 2];

      // Determine limb side from original bone weights BEFORE weight transfer (prevents cross-leg snapping!)
      let side = vertexLimbSide(prim.joints, prim.weights, i);
      if (side === 0 && y < hipY - 0.04) {
        side = x >= 0 ? 1 : -1;
      }

      let bestTri: BodyTri | null = null;
      let bestRes: ClosestTriResult | null = null;
      let bestD2 = MAX_SEARCH * MAX_SEARCH;
      let bestD = MAX_SEARCH;

      for (let ti = 0; ti < bodyTris.length; ti += 1) {
        const tri = bodyTris[ti];
        if (side !== 0 && tri.side !== 0 && side !== tri.side) continue;
        // Fast AABB rejection
        if (x < tri.minX - bestD || x > tri.maxX + bestD) continue;
        if (y < tri.minY - bestD || y > tri.maxY + bestD) continue;
        if (z < tri.minZ - bestD || z > tri.maxZ + bestD) continue;

        const res = closestPointOnTriangle(
          x, y, z,
          tri.ax, tri.ay, tri.az,
          tri.bx, tri.by, tri.bz,
          tri.cx, tri.cy, tri.cz,
        );
        if (res.d2 < bestD2) {
          bestD2 = res.d2;
          bestD = Math.sqrt(bestD2);
          bestTri = tri;
          bestRes = res;
        }
      }

      if (bestTri && bestRes) {
        const bp = bodyPrims[bestTri.pi];
        const bn = bp.normals;
        // Smooth barycentric outward body normal at the closest surface point
        let nx =
          bn[bestTri.ia * 3] * bestRes.u +
          bn[bestTri.ib * 3] * bestRes.v +
          bn[bestTri.ic * 3] * bestRes.w;
        let ny =
          bn[bestTri.ia * 3 + 1] * bestRes.u +
          bn[bestTri.ib * 3 + 1] * bestRes.v +
          bn[bestTri.ic * 3 + 1] * bestRes.w;
        let nz =
          bn[bestTri.ia * 3 + 2] * bestRes.u +
          bn[bestTri.ib * 3 + 2] * bestRes.v +
          bn[bestTri.ic * 3 + 2] * bestRes.w;
        const nl = Math.hypot(nx, ny, nz);
        if (nl > 0.15) {
          nx /= nl; ny /= nl; nz /= nl;
          const signed = (x - bestRes.qx) * nx + (y - bestRes.qy) * ny + (z - bestRes.qz) * nz;
          if (signed < clearance) {
            const push = clearance - signed;
            x += nx * push;
            y += ny * push;
            z += nz * push;
          }
        }

        // Transfer exact VPG Rig 2.0 bone weights from the dominant closest body vertex
        const domV =
          bestRes.u >= bestRes.v && bestRes.u >= bestRes.w
            ? bestTri.ia
            : bestRes.v >= bestRes.w
              ? bestTri.ib
              : bestTri.ic;
        prim.joints[i * 4] = bp.joints[domV * 4];
        prim.joints[i * 4 + 1] = bp.joints[domV * 4 + 1];
        prim.joints[i * 4 + 2] = bp.joints[domV * 4 + 2];
        prim.joints[i * 4 + 3] = bp.joints[domV * 4 + 3];
        prim.weights[i * 4] = bp.weights[domV * 4];
        prim.weights[i * 4 + 1] = bp.weights[domV * 4 + 1];
        prim.weights[i * 4 + 2] = bp.weights[domV * 4 + 2];
        prim.weights[i * 4 + 3] = bp.weights[domV * 4 + 3];
      }

      v[i * 3] = x;
      v[i * 3 + 1] = y;
      v[i * 3 + 2] = z;
    }
  }

  // Pass 2: Cull interior bare-body triangles fully covered by solid clothing fabric AND tuck
  // boundary/hem covered vertices inward so low-poly body facets NEVER poke through tights,
  // singlets, pants, jackets, or boots — while keeping every hem/neckline 100% watertight!
  interface OpaqueClothTri {
    ax: number; ay: number; az: number;
    bx: number; by: number; bz: number;
    cx: number; cy: number; cz: number;
    minX: number; maxX: number;
    minY: number; maxY: number;
    minZ: number; maxZ: number;
    side: -1 | 0 | 1;
  }

  const opaqueTris: OpaqueClothTri[] = [];
  for (const { prim, opaque, opaqueTriMask } of items) {
    if (!opaque && !opaqueTriMask) continue;
    const v = prim.positions;
    const ix = prim.indices;
    const numTris = ix.length / 3;
    for (let t = 0; t < numTris; t += 1) {
      if (!opaque && opaqueTriMask && !opaqueTriMask[t]) continue;
      const ia = ix[t * 3], ib = ix[t * 3 + 1], ic = ix[t * 3 + 2];
      const ax = v[ia * 3], ay = v[ia * 3 + 1], az = v[ia * 3 + 2];
      const bx = v[ib * 3], by = v[ib * 3 + 1], bz = v[ib * 3 + 2];
      const cx = v[ic * 3], cy = v[ic * 3 + 1], cz = v[ic * 3 + 2];
      const sa = vertexLimbSide(prim.joints, prim.weights, ia);
      const sb = vertexLimbSide(prim.joints, prim.weights, ib);
      const sc = vertexLimbSide(prim.joints, prim.weights, ic);
      const sSum = sa + sb + sc;
      opaqueTris.push({
        ax, ay, az, bx, by, bz, cx, cy, cz,
        minX: Math.min(ax, bx, cx), maxX: Math.max(ax, bx, cx),
        minY: Math.min(ay, by, cy), maxY: Math.max(ay, by, cy),
        minZ: Math.min(az, bz, cz), maxZ: Math.max(az, bz, cz),
        side: sSum > 0 ? 1 : sSum < 0 ? -1 : 0,
      });
    }
  }

  const neckY = N.neck_01?.[1] ?? 1.48;
  const footY = Math.max(N.foot_l?.[1] ?? 0.10, N.foot_r?.[1] ?? 0.10);
  const TUCK_RANGE = 0.044;
  const TUCK_DEPTH = 0.016;

  // Detect whether clothing includes footwear (any solid clothing vertex reaching into the foot zone,
  // including 2008 `Feet_MT` boots as well as 2009/2010 `Boot` meshes)
  let hasFootwear = false;
  for (const { prim } of items) {
    const v = prim.positions;
    for (let i = 1; i < v.length; i += 3) {
      if (v[i] < footY * 0.72) {
        hasFootwear = true;
        break;
      }
    }
    if (hasFootwear) break;
  }

  if (!opaqueTris.length && !hasFootwear) return;

  const { handBones } = getBoneCache();
  for (let pi = 0; pi < bodyPrims.length; pi += 1) {
    const bp = bodyPrims[pi];
    const v = bp.positions;
    const n = bp.normals;
    const nv = v.length / 3;
    const coveredVert = new Uint8Array(nv);

    for (let i = 0; i < nv; i += 1) {
      // Never tuck or cull hands/fingers or upper neck collar
      if (handBones.has(bp.joints[i * 4]) && bp.weights[i * 4] > 0.35) continue;
      let x = v[i * 3], y = v[i * 3 + 1], z = v[i * 3 + 2];
      if (y > neckY - 0.05) continue;

      // When footwear is worn, shrink the bare foot hull neatly inside the boot/shoe so toes NEVER poke out!
      if (hasFootwear && y < footY + 0.035) {
        const fAnchor = x >= 0 ? N.foot_l : N.foot_r;
        if (fAnchor) {
          const fw = 1 - smoothstep(footY - 0.01, footY + 0.035, y);
          const cx = fAnchor[0];
          const cy = fAnchor[1] * 0.45;
          const cz = fAnchor[2] + 0.02;
          x = cx + (x - cx) * (1 - 0.24 * fw);
          y = cy + (y - cy) * (1 - 0.16 * fw);
          z = cz + (z - cz) * (1 - 0.28 * fw);
          v[i * 3] = x;
          v[i * 3 + 1] = y;
          v[i * 3 + 2] = z;
        }
      }

      if (!opaqueTris.length) continue;

      const nx = n[i * 3], ny = n[i * 3 + 1], nz = n[i * 3 + 2];
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 0.2) continue;
      const ux = nx / nl, uy = ny / nl, uz = nz / nl;

      const side = vertexLimbSide(bp.joints, bp.weights, i);
      let covered = false;
      for (let ti = 0; ti < opaqueTris.length; ti += 1) {
        const tri = opaqueTris[ti];
        if (side !== 0 && tri.side !== 0 && side !== tri.side) continue;
        if (x < tri.minX - TUCK_RANGE || x > tri.maxX + TUCK_RANGE) continue;
        if (y < tri.minY - TUCK_RANGE || y > tri.maxY + TUCK_RANGE) continue;
        if (z < tri.minZ - TUCK_RANGE || z > tri.maxZ + TUCK_RANGE) continue;
        const res = closestPointOnTriangle(
          x, y, z,
          tri.ax, tri.ay, tri.az,
          tri.bx, tri.by, tri.bz,
          tri.cx, tri.cy, tri.cz,
        );
        if (res.d2 < TUCK_RANGE * TUCK_RANGE) {
          // Verify the solid clothing triangle sits outside/over this body vertex along its outward normal
          const outward = (res.qx - x) * ux + (res.qy - y) * uy + (res.qz - z) * uz;
          if (outward > -0.016) {
            covered = true;
            break;
          }
        }
      }

      if (covered) {
        coveredVert[i] = 1;
        v[i * 3] = x - ux * TUCK_DEPTH;
        v[i * 3 + 1] = y - uy * TUCK_DEPTH;
        v[i * 3 + 2] = z - uz * TUCK_DEPTH;
      }
    }

    // Cull bare-body triangles whose ALL 3 vertices are covered by solid clothing fabric
    // (keeps every hem/collar boundary triangle intact so no holes ever appear at clothing edges!)
    if (opaqueTris.length) {
      const oldIdx = bp.indices;
      const kept: number[] = [];
      let culled = 0;
      for (let t = 0; t < oldIdx.length; t += 3) {
        const a = oldIdx[t], b = oldIdx[t + 1], c = oldIdx[t + 2];
        if (coveredVert[a] && coveredVert[b] && coveredVert[c]) {
          culled += 1;
        } else {
          kept.push(a, b, c);
        }
      }
      if (culled > 0 && kept.length > 0) {
        bodyPrims[pi] = { ...bp, indices: Uint16Array.from(kept) };
      }
    }
  }
}
