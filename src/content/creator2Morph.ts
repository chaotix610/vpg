/**
 * Real-time morph-based Body Type and Head Shape deformation engine for
 * HD Character Creator 2.
 *
 * Pure TypeScript (zero Babylon or DOM dependencies) so live preview, GLB
 * export, and Node unit tests share identical morphed geometry and normals.
 *
 * - Body morphs deform ANY body mesh (2010 kit + jackets + pants, 2009 kit,
 *   and all 102 roster outfits) smoothly in VPG Rig 2.0 metre space using
 *   continuous bone-anchored fields plus optional cylindrical radial profile
 *   transfer from any roster body GLB.
 * - Head morphs deform ANY head mesh (2010, 2009, or roster) AND conform
 *   attached hair meshes and accessories with the exact same continuous field,
 *   while fading smoothly to zero at the neck collar seam so the head stays
 *   100% welded to the body.
 */

import { VPG2_INDEX, type Vec3, type Vpg2ParsedPiece, type Vpg2Primitive } from "./creator2Rig";

export interface Creator2BodyMorph {
  preset: string;
  /** Optional roster ID whose body silhouette is morphed onto the current body. */
  shapeSrc: string | null;
  /** Blend factor 0..1 when `shapeSrc` is set. */
  shapeAmount: number;
  shoulders: number; // -1 .. +1
  chest: number;     // -1 .. +1
  abdomen: number;   // -1 .. +1
  waist: number;     // -1 .. +1
  hips: number;      // -1 .. +1
  arms: number;      // -1 .. +1
  legs: number;      // -1 .. +1
  neck: number;      // -1 .. +1
  feminine: number;  //  0 ..  1
}

export interface Creator2HeadMorph {
  preset: string;
  /** Optional roster ID whose head silhouette is morphed onto the current head. */
  shapeSrc: string | null;
  /** Blend factor 0..1 when `shapeSrc` is set. */
  shapeAmount: number;
  size: number;      // -1 .. +1
  width: number;     // -1 .. +1
  length: number;    // -1 .. +1
  jaw: number;       // -1 .. +1
  chin: number;      // -1 .. +1
  cheeks: number;    // -1 .. +1
  brow: number;      // -1 .. +1
  nose: number;      // -1 .. +1
  cranium: number;   // -1 .. +1
}

export interface BodyPresetDef {
  readonly id: string;
  readonly label: string;
  readonly values: Omit<Creator2BodyMorph, "preset" | "shapeSrc" | "shapeAmount">;
  /** Recommended base 2010/2009 skin texture size key (`ms`, `mm`, `ml`, `mx`). */
  readonly baseSize?: "ms" | "mm" | "ml" | "mx";
}

export interface HeadPresetDef {
  readonly id: string;
  readonly label: string;
  readonly values: Omit<Creator2HeadMorph, "preset" | "shapeSrc" | "shapeAmount">;
}

export const BODY_PRESETS: readonly BodyPresetDef[] = [
  {
    id: "athletic",
    label: "Athletic",
    baseSize: "mm",
    values: { shoulders: 0, chest: 0, abdomen: 0, waist: 0, hips: 0, arms: 0, legs: 0, neck: 0, feminine: 0 },
  },
  {
    id: "lean",
    label: "Lean",
    baseSize: "ms",
    values: { shoulders: -0.25, chest: -0.28, abdomen: -0.35, waist: -0.32, hips: -0.25, arms: -0.32, legs: -0.28, neck: -0.2, feminine: 0 },
  },
  {
    id: "muscular",
    label: "Muscular",
    baseSize: "ml",
    values: { shoulders: 0.48, chest: 0.45, abdomen: -0.1, waist: -0.1, hips: 0.12, arms: 0.52, legs: 0.38, neck: 0.35, feminine: 0 },
  },
  {
    id: "powerhouse",
    label: "Powerhouse",
    baseSize: "ml",
    values: { shoulders: 0.72, chest: 0.65, abdomen: 0.05, waist: -0.18, hips: 0.18, arms: 0.72, legs: 0.52, neck: 0.55, feminine: 0 },
  },
  {
    id: "brawler",
    label: "Brawler",
    baseSize: "ml",
    values: { shoulders: 0.38, chest: 0.48, abdomen: 0.52, waist: 0.45, hips: 0.35, arms: 0.4, legs: 0.4, neck: 0.5, feminine: 0 },
  },
  {
    id: "heavy",
    label: "Super Heavy",
    baseSize: "mx",
    values: { shoulders: 0.55, chest: 0.72, abdomen: 0.92, waist: 0.82, hips: 0.68, arms: 0.58, legs: 0.62, neck: 0.65, feminine: 0 },
  },
  {
    id: "female_athletic",
    label: "Female Slim",
    baseSize: "ms",
    values: { shoulders: -0.45, chest: 0.12, abdomen: -0.42, waist: -0.52, hips: 0.25, arms: -0.48, legs: -0.12, neck: -0.35, feminine: 0.85 },
  },
  {
    id: "female_curvy",
    label: "Female Curvy",
    baseSize: "ms",
    values: { shoulders: -0.38, chest: 0.38, abdomen: -0.25, waist: -0.56, hips: 0.65, arms: -0.38, legs: 0.2, neck: -0.32, feminine: 1.0 },
  },
];

export const HEAD_PRESETS: readonly HeadPresetDef[] = [
  {
    id: "default",
    label: "Balanced",
    values: { size: 0, width: 0, length: 0, jaw: 0, chin: 0, cheeks: 0, brow: 0, nose: 0, cranium: 0 },
  },
  {
    id: "square",
    label: "Square",
    values: { size: 0.04, width: 0.25, length: -0.05, jaw: 0.62, chin: 0.32, cheeks: 0.2, brow: 0.35, nose: 0.1, cranium: 0.1 },
  },
  {
    id: "oval",
    label: "Oval",
    values: { size: -0.04, width: -0.28, length: 0.25, jaw: -0.35, chin: 0.18, cheeks: -0.15, brow: -0.1, nose: 0.05, cranium: 0.15 },
  },
  {
    id: "broad",
    label: "Broad",
    values: { size: 0.12, width: 0.55, length: -0.1, jaw: 0.55, chin: 0.1, cheeks: 0.55, brow: 0.25, nose: 0.2, cranium: 0.2 },
  },
  {
    id: "angular",
    label: "Angular",
    values: { size: 0, width: -0.12, length: 0.12, jaw: -0.45, chin: 0.45, cheeks: 0.48, brow: 0.45, nose: 0.3, cranium: -0.05 },
  },
  {
    id: "soft",
    label: "Soft / Petite",
    values: { size: -0.16, width: -0.22, length: -0.08, jaw: -0.48, chin: -0.22, cheeks: 0.22, brow: -0.32, nose: -0.28, cranium: -0.05 },
  },
  {
    id: "giant",
    label: "Giant",
    values: { size: 0.18, width: 0.35, length: 0.32, jaw: 0.72, chin: 0.58, cheeks: 0.25, brow: 0.68, nose: 0.45, cranium: 0.25 },
  },
  {
    id: "compact",
    label: "Compact",
    values: { size: -0.06, width: 0.32, length: -0.34, jaw: 0.32, chin: -0.28, cheeks: 0.35, brow: 0.05, nose: -0.15, cranium: -0.22 },
  },
];

export function defaultBodyMorph(): Creator2BodyMorph {
  return {
    preset: "athletic",
    shapeSrc: null,
    shapeAmount: 0,
    ...BODY_PRESETS[0].values,
  };
}

export function defaultHeadMorph(): Creator2HeadMorph {
  return {
    preset: "default",
    shapeSrc: null,
    shapeAmount: 0,
    ...HEAD_PRESETS[0].values,
  };
}

export function bodyMorphFromPreset(presetId: string): Creator2BodyMorph {
  const def = BODY_PRESETS.find((p) => p.id === presetId) ?? BODY_PRESETS[0];
  return {
    preset: def.id,
    shapeSrc: null,
    shapeAmount: 0,
    ...def.values,
  };
}

export function headMorphFromPreset(presetId: string): Creator2HeadMorph {
  const def = HEAD_PRESETS.find((p) => p.id === presetId) ?? HEAD_PRESETS[0];
  return {
    preset: def.id,
    shapeSrc: null,
    shapeAmount: 0,
    ...def.values,
  };
}

export function isBodyMorphActive(m: Creator2BodyMorph | undefined): boolean {
  if (!m) return false;
  if (m.shapeSrc && m.shapeAmount > 0.01) return true;
  return (
    Math.abs(m.shoulders) > 0.005 ||
    Math.abs(m.chest) > 0.005 ||
    Math.abs(m.abdomen) > 0.005 ||
    Math.abs(m.waist) > 0.005 ||
    Math.abs(m.hips) > 0.005 ||
    Math.abs(m.arms) > 0.005 ||
    Math.abs(m.legs) > 0.005 ||
    Math.abs(m.neck) > 0.005 ||
    m.feminine > 0.005
  );
}

export function isHeadMorphActive(m: Creator2HeadMorph | undefined): boolean {
  if (!m) return false;
  if (m.shapeSrc && m.shapeAmount > 0.01) return true;
  return (
    Math.abs(m.size) > 0.005 ||
    Math.abs(m.width) > 0.005 ||
    Math.abs(m.length) > 0.005 ||
    Math.abs(m.jaw) > 0.005 ||
    Math.abs(m.chin) > 0.005 ||
    Math.abs(m.cheeks) > 0.005 ||
    Math.abs(m.brow) > 0.005 ||
    Math.abs(m.nose) > 0.005 ||
    Math.abs(m.cranium) > 0.005
  );
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / ((edge1 - edge0) || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

function gauss(x: number, center: number, sigma: number): number {
  const d = (x - center) / (sigma || 1e-6);
  return Math.exp(-0.5 * d * d);
}

// ---------------------------------------------------------------------------
// Cylindrical radial profile extraction for Roster Body Shape & Head Shape morphs
// ---------------------------------------------------------------------------

const TORSO_SLICES = 14;
const ANGLE_BINS = 8;

export interface BodyShapeProfile {
  /** Radial profile around the torso centerline: [TORSO_SLICES][ANGLE_BINS] average radius (metres). */
  torsoR: Float32Array;
  /** Torso vertical bounds in normalized height [hipY .. shoulderY]. */
  hipY: number;
  shoulderY: number;
  /** Mean arm thickness (upperarm, lowerarm) and leg thickness (thigh, calf) in metres. */
  upperArmR: number;
  lowerArmR: number;
  thighR: number;
  calfR: number;
  /** Shoulder span half-width (clavicle/upperarm X). */
  shoulderX: number;
}

export interface HeadShapeProfile {
  /** Spherical radial profile around head center: [8 lat bands][12 lon bins] radius (metres). */
  radii: Float32Array;
  /** Head center relative to neck_01. */
  centerOffset: Vec3;
  meanR: number;
}

const HEAD_LAT = 8;
const HEAD_LON = 12;

function smoothTorsoGrid(torsoR: Float32Array): void {
  // 1-pass circular 3-tap angular smoothing + vertical 3-tap smoothing so baggy clothing
  // and roster silhouettes transfer cleanly without angular ridges.
  const tmp = new Float32Array(torsoR.length);
  for (let s = 0; s < TORSO_SLICES; s += 1) {
    for (let b = 0; b < ANGLE_BINS; b += 1) {
      const bm = (b + ANGLE_BINS - 1) % ANGLE_BINS;
      const bp = (b + 1) % ANGLE_BINS;
      tmp[s * ANGLE_BINS + b] =
        torsoR[s * ANGLE_BINS + bm] * 0.25 +
        torsoR[s * ANGLE_BINS + b] * 0.5 +
        torsoR[s * ANGLE_BINS + bp] * 0.25;
    }
  }
  for (let s = 0; s < TORSO_SLICES; s += 1) {
    const sm = Math.max(0, s - 1);
    const sp = Math.min(TORSO_SLICES - 1, s + 1);
    for (let b = 0; b < ANGLE_BINS; b += 1) {
      torsoR[s * ANGLE_BINS + b] =
        tmp[sm * ANGLE_BINS + b] * 0.25 +
        tmp[s * ANGLE_BINS + b] * 0.5 +
        tmp[sp * ANGLE_BINS + b] * 0.25;
    }
  }
}

/**
 * Extract a smooth cylindrical torso + limb radius profile from any parsed body piece
 * (transformed into VPG Rig 2.0 metre space).
 */
export function extractBodyProfile(body: Vpg2ParsedPiece): BodyShapeProfile {
  const B = body.joints;
  let floor = Infinity;
  for (const p of body.prims) {
    for (let i = 1; i < p.positions.length; i += 3) {
      if (p.positions[i] < floor) floor = p.positions[i];
    }
  }
  const thighL = B.thigh_l ?? [1, 9.7, 0];
  const thighR = B.thigh_r ?? [-1, 9.7, 0];
  const hip: Vec3 = [(thighL[0] + thighR[0]) * 0.5, (thighL[1] + thighR[1]) * 0.5, (thighL[2] + thighR[2]) * 0.5];
  const scale = 0.9321 / Math.max(0.1, hip[1] - floor);
  const toM = (x: number, y: number, z: number): Vec3 => [
    (x - hip[0]) * scale,
    (y - floor) * scale,
    (z - hip[2]) * scale + 0.0014,
  ];

  const shL = B.upperarm_l ? toM(B.upperarm_l[0], B.upperarm_l[1], B.upperarm_l[2]) : [0.19, 1.44, -0.065];
  const shR = B.upperarm_r ? toM(B.upperarm_r[0], B.upperarm_r[1], B.upperarm_r[2]) : [-0.19, 1.44, -0.065];
  const elL = B.lowerarm_l ? toM(B.lowerarm_l[0], B.lowerarm_l[1], B.lowerarm_l[2]) : [0.46, 1.44, -0.07];
  const wrL = B.hand_l ? toM(B.hand_l[0], B.hand_l[1], B.hand_l[2]) : [0.74, 1.44, -0.065];
  const knL = B.calf_l ? toM(B.calf_l[0], B.calf_l[1], B.calf_l[2]) : [0.09, 0.53, 0];
  const anL = B.foot_l ? toM(B.foot_l[0], B.foot_l[1], B.foot_l[2]) : [0.09, 0.10, -0.03];
  const hipM = toM(hip[0], hip[1], hip[2]);
  const hipY = hipM[1] - 0.12;
  const shoulderY = (shL[1] + shR[1]) * 0.5 + 0.08;
  const torsoZ = (hipM[2] + (shL[2] + shR[2]) * 0.5) * 0.5;
  const torsoSpan = Math.max(0.2, shoulderY - hipY);

  const torsoMax = new Float32Array(TORSO_SLICES * ANGLE_BINS);
  const torsoSum = new Float32Array(TORSO_SLICES * ANGLE_BINS);
  const torsoCnt = new Float32Array(TORSO_SLICES * ANGLE_BINS);

  let uArmSum = 0, uArmCnt = 0;
  let lArmSum = 0, lArmCnt = 0;
  let thighSum = 0, thighCnt = 0;
  let calfSum = 0, calfCnt = 0;

  const pelvisIdx = VPG2_INDEX.pelvis;
  const s1Idx = VPG2_INDEX.spine_01;
  const s2Idx = VPG2_INDEX.spine_02;
  const s3Idx = VPG2_INDEX.spine_03;
  const uaL = VPG2_INDEX.upperarm_l, uaR = VPG2_INDEX.upperarm_r;
  const laL = VPG2_INDEX.lowerarm_l, laR = VPG2_INDEX.lowerarm_r;
  const thL = VPG2_INDEX.thigh_l, thR = VPG2_INDEX.thigh_r;
  const cfL = VPG2_INDEX.calf_l, cfR = VPG2_INDEX.calf_r;

  for (const p of body.prims) {
    const nv = p.positions.length / 3;
    for (let i = 0; i < nv; i += 1) {
      const [x, y, z] = toM(p.positions[i * 3], p.positions[i * 3 + 1], p.positions[i * 3 + 2]);
      const dom = p.joints[i * 4];
      if (dom === pelvisIdx || dom === s1Idx || dom === s2Idx || dom === s3Idx) {
        const ty = (y - hipY) / torsoSpan;
        if (ty >= 0 && ty <= 1) {
          const sl = Math.min(TORSO_SLICES - 1, Math.floor(ty * TORSO_SLICES));
          const dz = z - torsoZ;
          const ang = Math.atan2(dz, x); // -pi..pi
          const bin = Math.min(ANGLE_BINS - 1, Math.floor(((ang + Math.PI) / (Math.PI * 2)) * ANGLE_BINS));
          const r = Math.hypot(x, dz);
          const idx = sl * ANGLE_BINS + bin;
          if (r > torsoMax[idx]) torsoMax[idx] = r;
          torsoSum[idx] += r;
          torsoCnt[idx] += 1;
        }
      } else if (dom === uaL || dom === uaR) {
        const ax = Math.abs(x);
        if (ax > Math.abs(shL[0]) + 0.03 && ax < Math.abs(elL[0]) - 0.02) {
          uArmSum += Math.hypot(y - shL[1], z - shL[2]);
          uArmCnt += 1;
        }
      } else if (dom === laL || dom === laR) {
        const ax = Math.abs(x);
        if (ax > Math.abs(elL[0]) + 0.02 && ax < Math.abs(wrL[0]) - 0.03) {
          lArmSum += Math.hypot(y - elL[1], z - elL[2]);
          lArmCnt += 1;
        }
      } else if (dom === thL || dom === thR) {
        if (y > knL[1] + 0.04 && y < hipM[1] - 0.05) {
          const cx = x >= 0 ? knL[0] : -knL[0];
          thighSum += Math.hypot(x - cx, z - knL[2]);
          thighCnt += 1;
        }
      } else if (dom === cfL || dom === cfR) {
        if (y > anL[1] + 0.05 && y < knL[1] - 0.04) {
          const cx = x >= 0 ? knL[0] : -knL[0];
          calfSum += Math.hypot(x - cx, z - knL[2]);
          calfCnt += 1;
        }
      }
    }
  }

  // Blend mean & max for smooth outer silhouette (immune to inner collar/groin folds)
  const torsoR = new Float32Array(TORSO_SLICES * ANGLE_BINS);
  for (let i = 0; i < torsoR.length; i += 1) {
    torsoR[i] = torsoCnt[i] > 0 ? (torsoSum[i] / torsoCnt[i]) * 0.45 + torsoMax[i] * 0.55 : 0;
  }
  // Fill empty bins from angular neighbors, then vertical neighbors
  for (let s = 0; s < TORSO_SLICES; s += 1) {
    let rowSum = 0, rowCnt = 0;
    for (let b = 0; b < ANGLE_BINS; b += 1) {
      const v = torsoR[s * ANGLE_BINS + b];
      if (v > 0.03) { rowSum += v; rowCnt += 1; }
    }
    const rowAvg = rowCnt > 0 ? rowSum / rowCnt : 0.14;
    for (let b = 0; b < ANGLE_BINS; b += 1) {
      if (torsoR[s * ANGLE_BINS + b] <= 0.03) torsoR[s * ANGLE_BINS + b] = rowAvg;
    }
  }
  smoothTorsoGrid(torsoR);

  return {
    torsoR,
    hipY,
    shoulderY,
    upperArmR: uArmCnt > 4 ? uArmSum / uArmCnt : 0.058,
    lowerArmR: lArmCnt > 4 ? lArmSum / lArmCnt : 0.044,
    thighR: thighCnt > 4 ? thighSum / thighCnt : 0.095,
    calfR: calfCnt > 4 ? calfSum / calfCnt : 0.062,
    shoulderX: (Math.abs(shL[0]) + Math.abs(shR[0])) * 0.5,
  };
}

/** Extract a spherical radial profile around the head center from any head piece. */
export function extractHeadProfileFromPrims(
  prims: readonly Vpg2Primitive[],
  headPos: Vec3,
  neckPos: Vec3,
): HeadShapeProfile {
  const center: Vec3 = [headPos[0], headPos[1] + 0.045, headPos[2] + 0.01];
  const sums = new Float32Array(HEAD_LAT * HEAD_LON);
  const maxs = new Float32Array(HEAD_LAT * HEAD_LON);
  const cnts = new Float32Array(HEAD_LAT * HEAD_LON);
  let totalR = 0, totalC = 0;

  for (const p of prims) {
    const nv = p.positions.length / 3;
    for (let i = 0; i < nv; i += 1) {
      const x = p.positions[i * 3] - center[0];
      const y = p.positions[i * 3 + 1] - center[1];
      const z = p.positions[i * 3 + 2] - center[2];
      if (p.positions[i * 3 + 1] < neckPos[1] + 0.01) continue;
      const r = Math.hypot(x, y, z);
      if (r < 0.03 || r > 0.22) continue;
      const lat = Math.acos(clamp(y / r, -1, 1)) / Math.PI; // 0 (top) .. 1 (bottom)
      const lon = (Math.atan2(x, z) + Math.PI) / (Math.PI * 2); // 0..1
      const li = Math.min(HEAD_LAT - 1, Math.floor(lat * HEAD_LAT));
      const lo = Math.min(HEAD_LON - 1, Math.floor(lon * HEAD_LON));
      const idx = li * HEAD_LON + lo;
      sums[idx] += r;
      if (r > maxs[idx]) maxs[idx] = r;
      cnts[idx] += 1;
      totalR += r;
      totalC += 1;
    }
  }

  const meanR = totalC > 0 ? totalR / totalC : 0.105;
  const radii = new Float32Array(HEAD_LAT * HEAD_LON);
  for (let i = 0; i < radii.length; i += 1) {
    radii[i] = cnts[i] > 0 ? (sums[i] / cnts[i]) * 0.65 + maxs[i] * 0.35 : meanR;
  }
  return {
    radii,
    centerOffset: [center[0] - neckPos[0], center[1] - neckPos[1], center[2] - neckPos[2]],
    meanR,
  };
}

function sampleTorsoR(profile: BodyShapeProfile, ty: number, angle: number): number {
  const sf = clamp(ty, 0, 0.999) * (TORSO_SLICES - 1);
  const s0 = Math.floor(sf);
  const s1 = Math.min(TORSO_SLICES - 1, s0 + 1);
  const st = sf - s0;

  const bf = (((angle + Math.PI) / (Math.PI * 2)) % 1 + 1) % 1 * ANGLE_BINS;
  const b0 = Math.floor(bf) % ANGLE_BINS;
  const b1 = (b0 + 1) % ANGLE_BINS;
  const bt = bf - Math.floor(bf);

  const v00 = profile.torsoR[s0 * ANGLE_BINS + b0];
  const v01 = profile.torsoR[s0 * ANGLE_BINS + b1];
  const v10 = profile.torsoR[s1 * ANGLE_BINS + b0];
  const v11 = profile.torsoR[s1 * ANGLE_BINS + b1];
  return (v00 * (1 - bt) + v01 * bt) * (1 - st) + (v10 * (1 - bt) + v11 * bt) * st;
}

function sampleHeadR(profile: HeadShapeProfile, lat: number, lon: number): number {
  const lf = clamp(lat, 0, 0.999) * (HEAD_LAT - 1);
  const l0 = Math.floor(lf);
  const l1 = Math.min(HEAD_LAT - 1, l0 + 1);
  const lt = lf - l0;

  const bf = ((lon % 1) + 1) % 1 * HEAD_LON;
  const b0 = Math.floor(bf) % HEAD_LON;
  const b1 = (b0 + 1) % HEAD_LON;
  const bt = bf - Math.floor(bf);

  const v00 = profile.radii[l0 * HEAD_LON + b0];
  const v01 = profile.radii[l0 * HEAD_LON + b1];
  const v10 = profile.radii[l1 * HEAD_LON + b0];
  const v11 = profile.radii[l1 * HEAD_LON + b1];
  return (v00 * (1 - bt) + v01 * bt) * (1 - lt) + (v10 * (1 - bt) + v11 * bt) * lt;
}

/** Extract a BodyShapeProfile directly from already-placed metre-space body primitives. */
function extractPlacedBodyProfile(prims: readonly Vpg2Primitive[], N: Record<string, Vec3>): BodyShapeProfile {
  const shL = N.upperarm_l, shR = N.upperarm_r;
  const elL = N.lowerarm_l, wrL = N.hand_l;
  const knL = N.calf_l, anL = N.foot_l;
  const hipM: Vec3 = [(N.thigh_l[0] + N.thigh_r[0]) * 0.5, (N.thigh_l[1] + N.thigh_r[1]) * 0.5, (N.thigh_l[2] + N.thigh_r[2]) * 0.5];
  const hipY = hipM[1] - 0.12;
  const shoulderY = (shL[1] + shR[1]) * 0.5 + 0.08;
  const torsoZ = (hipM[2] + (shL[2] + shR[2]) * 0.5) * 0.5;
  const torsoSpan = Math.max(0.2, shoulderY - hipY);

  const torsoMax = new Float32Array(TORSO_SLICES * ANGLE_BINS);
  const torsoSum = new Float32Array(TORSO_SLICES * ANGLE_BINS);
  const torsoCnt = new Float32Array(TORSO_SLICES * ANGLE_BINS);
  let uArmSum = 0, uArmCnt = 0;
  let lArmSum = 0, lArmCnt = 0;
  let thighSum = 0, thighCnt = 0;
  let calfSum = 0, calfCnt = 0;

  const pelvisIdx = VPG2_INDEX.pelvis, s1Idx = VPG2_INDEX.spine_01, s2Idx = VPG2_INDEX.spine_02, s3Idx = VPG2_INDEX.spine_03;
  const uaL = VPG2_INDEX.upperarm_l, uaR = VPG2_INDEX.upperarm_r;
  const laL = VPG2_INDEX.lowerarm_l, laR = VPG2_INDEX.lowerarm_r;
  const thL = VPG2_INDEX.thigh_l, thR = VPG2_INDEX.thigh_r;
  const cfL = VPG2_INDEX.calf_l, cfR = VPG2_INDEX.calf_r;

  for (const p of prims) {
    const nv = p.positions.length / 3;
    for (let i = 0; i < nv; i += 1) {
      const x = p.positions[i * 3], y = p.positions[i * 3 + 1], z = p.positions[i * 3 + 2];
      const dom = p.joints[i * 4];
      if (dom === pelvisIdx || dom === s1Idx || dom === s2Idx || dom === s3Idx) {
        const ty = (y - hipY) / torsoSpan;
        if (ty >= 0 && ty <= 1) {
          const sl = Math.min(TORSO_SLICES - 1, Math.floor(ty * TORSO_SLICES));
          const dz = z - torsoZ;
          const ang = Math.atan2(dz, x);
          const bin = Math.min(ANGLE_BINS - 1, Math.floor(((ang + Math.PI) / (Math.PI * 2)) * ANGLE_BINS));
          const r = Math.hypot(x, dz);
          const idx = sl * ANGLE_BINS + bin;
          if (r > torsoMax[idx]) torsoMax[idx] = r;
          torsoSum[idx] += r;
          torsoCnt[idx] += 1;
        }
      } else if (dom === uaL || dom === uaR) {
        const ax = Math.abs(x);
        if (ax > Math.abs(shL[0]) + 0.03 && ax < Math.abs(elL[0]) - 0.02) {
          uArmSum += Math.hypot(y - shL[1], z - shL[2]);
          uArmCnt += 1;
        }
      } else if (dom === laL || dom === laR) {
        const ax = Math.abs(x);
        if (ax > Math.abs(elL[0]) + 0.02 && ax < Math.abs(wrL[0]) - 0.03) {
          lArmSum += Math.hypot(y - elL[1], z - elL[2]);
          lArmCnt += 1;
        }
      } else if (dom === thL || dom === thR) {
        if (y > knL[1] + 0.04 && y < hipM[1] - 0.05) {
          const cx = x >= 0 ? knL[0] : -knL[0];
          thighSum += Math.hypot(x - cx, z - knL[2]);
          thighCnt += 1;
        }
      } else if (dom === cfL || dom === cfR) {
        if (y > anL[1] + 0.05 && y < knL[1] - 0.04) {
          const cx = x >= 0 ? knL[0] : -knL[0];
          calfSum += Math.hypot(x - cx, z - knL[2]);
          calfCnt += 1;
        }
      }
    }
  }

  const torsoR = new Float32Array(TORSO_SLICES * ANGLE_BINS);
  for (let i = 0; i < torsoR.length; i += 1) {
    torsoR[i] = torsoCnt[i] > 0 ? (torsoSum[i] / torsoCnt[i]) * 0.45 + torsoMax[i] * 0.55 : 0;
  }
  for (let s = 0; s < TORSO_SLICES; s += 1) {
    let rowSum = 0, rowCnt = 0;
    for (let b = 0; b < ANGLE_BINS; b += 1) {
      const v = torsoR[s * ANGLE_BINS + b];
      if (v > 0.03) { rowSum += v; rowCnt += 1; }
    }
    const rowAvg = rowCnt > 0 ? rowSum / rowCnt : 0.14;
    for (let b = 0; b < ANGLE_BINS; b += 1) {
      if (torsoR[s * ANGLE_BINS + b] <= 0.03) torsoR[s * ANGLE_BINS + b] = rowAvg;
    }
  }
  smoothTorsoGrid(torsoR);

  return {
    torsoR,
    hipY,
    shoulderY,
    upperArmR: uArmCnt > 4 ? uArmSum / uArmCnt : 0.058,
    lowerArmR: lArmCnt > 4 ? lArmSum / lArmCnt : 0.044,
    thighR: thighCnt > 4 ? thighSum / thighCnt : 0.095,
    calfR: calfCnt > 4 ? calfSum / calfCnt : 0.062,
    shoulderX: (Math.abs(shL[0]) + Math.abs(shR[0])) * 0.5,
  };
}

// ---------------------------------------------------------------------------
// Apply Body Morph (parametric sliders + optional roster body shape target)
// ---------------------------------------------------------------------------

export function applyBodyMorph(
  bodyPrims: Vpg2Primitive[],
  N: Record<string, Vec3>,
  morph: Creator2BodyMorph,
  targetProfile: BodyShapeProfile | null = null,
  headPrims: Vpg2Primitive[] = [],
): void {
  if (!isBodyMorphActive(morph)) return;

  const shL = N.upperarm_l, shR = N.upperarm_r;
  const elL = N.lowerarm_l, elR = N.lowerarm_r;
  const wrL = N.hand_l, wrR = N.hand_r;
  const thL = N.thigh_l, thR = N.thigh_r;
  const knL = N.calf_l, knR = N.calf_r;
  const anL = N.foot_l, anR = N.foot_r;
  const neck = N.neck_01;
  const s1 = N.spine_01, s2 = N.spine_02, s3 = N.spine_03;

  const hipY = (thL[1] + thR[1]) * 0.5;
  const shoulderY = (shL[1] + shR[1]) * 0.5;
  const waistY = s1[1] - 0.02;
  const chestY = (s2[1] + s3[1]) * 0.5;
  const bustY = s2[1] + (s3[1] - s2[1]) * 0.42;
  const torsoZ = (s1[2] + s3[2]) * 0.5;
  const collarY = neck[1];

  const srcProfile = targetProfile && morph.shapeAmount > 0.01 ? extractPlacedBodyProfile(bodyPrims, N) : null;
  const blend = targetProfile ? clamp(morph.shapeAmount, 0, 1) : 0;

  // Limb radial multipliers from roster target profile
  const targetUaScale = srcProfile && targetProfile ? clamp(targetProfile.upperArmR / Math.max(0.02, srcProfile.upperArmR), 0.72, 1.42) : 1;
  const targetLaScale = srcProfile && targetProfile ? clamp(targetProfile.lowerArmR / Math.max(0.02, srcProfile.lowerArmR), 0.72, 1.42) : 1;
  const targetThScale = srcProfile && targetProfile ? clamp(targetProfile.thighR / Math.max(0.03, srcProfile.thighR), 0.72, 1.42) : 1;
  const targetCfScale = srcProfile && targetProfile ? clamp(targetProfile.calfR / Math.max(0.025, srcProfile.calfR), 0.72, 1.42) : 1;
  const targetShDeltaX = srcProfile && targetProfile ? clamp(targetProfile.shoulderX - srcProfile.shoulderX, -0.05, 0.055) * blend : 0;

  // Total shoulder shift in X (shifts arms cleanly outward/inward with shoulders)
  const shoulderShiftX = (morph.shoulders * 0.032 - morph.feminine * 0.018) + targetShDeltaX;

  const torsoSpan = Math.max(0.2, shoulderY + 0.08 - (hipY - 0.12));

  // Shared torso+neck evaluator so both bodyPrims and the lower neck collar of headPrims
  // move by the EXACT same vector at every shared seam vertex (0.0 mm collar gap!).
  const evalTorsoNeck = (x0: number, y0: number, z0: number, inArm: number): Vec3 => {
    let x = x0;
    let y = y0;
    let z = z0;
    const absX = Math.abs(x0);

    const inTorso = (1 - inArm) * smoothstep(hipY - 0.18, hipY - 0.04, y0) * (1 - smoothstep(collarY - 0.01, collarY + 0.04, y0));
    const inNeck = (1 - inArm) * gauss(y0, collarY - 0.015, 0.055) * (1 - smoothstep(0.08, 0.13, absX)) *
      (1 - smoothstep(collarY + 0.02, collarY + 0.068, y0));

    if (inTorso > 0.001) {
      const dz = z - torsoZ;
      const frontMask = smoothstep(-0.02, 0.06, dz);
      const backMask = smoothstep(0.02, -0.06, dz);

      const wShoulder = gauss(y0, shoulderY - 0.02, 0.105);
      const wChest = gauss(y0, chestY, 0.115);
      const wAb = gauss(y0, waistY + 0.04, 0.125);
      const wWaist = gauss(y0, waistY, 0.095);
      const wHips = gauss(y0, hipY - 0.035, 0.115);

      let scaleX = 1
        + morph.shoulders * 0.22 * wShoulder
        + morph.chest * 0.16 * wChest
        + morph.waist * 0.22 * wWaist
        + morph.abdomen * 0.14 * wAb
        + morph.hips * 0.24 * wHips
        + morph.feminine * (-0.16 * wShoulder - 0.10 * wChest - 0.19 * wWaist + 0.17 * wHips);

      let scaleZ = 1
        + morph.chest * 0.22 * wChest * (0.45 + 0.55 * frontMask)
        + morph.abdomen * 0.34 * wAb * (0.25 + 0.75 * frontMask)
        + morph.waist * 0.18 * wWaist
        + morph.hips * 0.22 * wHips * (0.4 + 0.6 * backMask)
        + morph.feminine * (-0.14 * wWaist - 0.10 * wShoulder + 0.16 * wHips * (0.35 + 0.65 * backMask));

      if (srcProfile && targetProfile && blend > 0.01) {
        const ty = (y0 - (hipY - 0.12)) / torsoSpan;
        if (ty >= 0 && ty <= 1) {
          const ang = Math.atan2(dz, x0);
          const rSrc = Math.max(0.03, sampleTorsoR(srcProfile, ty, ang));
          const rDst = Math.max(0.03, sampleTorsoR(targetProfile, ty, ang));
          const ratio = clamp(rDst / rSrc, 0.72, 1.38);
          const factor = 1 + (ratio - 1) * blend;
          scaleX *= factor;
          scaleZ *= factor;
        }
      }

      const fx = 1 + (scaleX - 1) * inTorso;
      const fz = 1 + (scaleZ - 1) * inTorso;
      x *= fx;
      z = torsoZ + dz * fz;

      if (morph.feminine > 0.01 && frontMask > 0.01) {
        const bx = (absX - 0.088) / 0.056;
        const by = (y0 - bustY) / 0.056;
        const mound = Math.exp(-0.5 * (bx * bx + by * by));
        const lift = (0.044 + morph.chest * 0.018) * morph.feminine * mound * frontMask * inTorso;
        z += lift;
        y -= lift * 0.16;
      }
    }

    if (inNeck > 0.001) {
      const dz = z - neck[2];
      const neckScale = 1 + (morph.neck * 0.28 - morph.feminine * 0.16) * inNeck;
      x *= neckScale;
      z = neck[2] + dz * neckScale;
    }

    return [x, y, z];
  };

  for (const prim of bodyPrims) {
    const nv = prim.positions.length / 3;
    for (let i = 0; i < nv; i += 1) {
      const x0 = prim.positions[i * 3];
      const y0 = prim.positions[i * 3 + 1];
      const z0 = prim.positions[i * 3 + 2];

      const absX = Math.abs(x0);
      const signX = x0 >= 0 ? 1 : -1;
      const shRef = signX > 0 ? shL : shR;
      const elRef = signX > 0 ? elL : elR;
      const wrRef = signX > 0 ? wrL : wrR;
      const thRef = signX > 0 ? thL : thR;
      const knRef = signX > 0 ? knL : knR;
      const anRef = signX > 0 ? anL : anR;

      const inArm = smoothstep(Math.abs(shRef[0]) - 0.025, Math.abs(shRef[0]) + 0.045, absX) *
        smoothstep(shoulderY - 0.18, shoulderY - 0.08, y0);
      const handFade = 1 - smoothstep(Math.abs(wrRef[0]) - 0.04, Math.abs(wrRef[0]) + 0.01, absX);
      const inUpperArm = inArm * (1 - smoothstep(Math.abs(elRef[0]) - 0.05, Math.abs(elRef[0]) + 0.05, absX));
      const inLowerArm = inArm * smoothstep(Math.abs(elRef[0]) - 0.05, Math.abs(elRef[0]) + 0.05, absX) * handFade;
      const inTorso = (1 - inArm) * smoothstep(hipY - 0.18, hipY - 0.04, y0) * (1 - smoothstep(collarY - 0.01, collarY + 0.04, y0));
      const inLeg = (1 - inTorso) * (1 - smoothstep(hipY - 0.02, hipY + 0.06, y0)) *
        smoothstep(anRef[1] + 0.01, anRef[1] + 0.07, y0);
      const inThigh = inLeg * smoothstep(knRef[1] - 0.06, knRef[1] + 0.08, y0);
      const inCalf = inLeg * (1 - smoothstep(knRef[1] - 0.06, knRef[1] + 0.08, y0));

      // --- 1 & 2. Torso & Neck Morph ---
      let [x, y, z] = evalTorsoNeck(x0, y0, z0, inArm);

      // --- 3. Arm Morph + Shoulder X Shift ---
      if (inArm > 0.001) {
        x += signX * shoulderShiftX * inArm;

        const armCenterY = shRef[1] + (wrRef[1] - shRef[1]) * clamp((absX - Math.abs(shRef[0])) / Math.max(0.1, Math.abs(wrRef[0]) - Math.abs(shRef[0])), 0, 1);
        const armCenterZ = shRef[2] + (wrRef[2] - shRef[2]) * clamp((absX - Math.abs(shRef[0])) / Math.max(0.1, Math.abs(wrRef[0]) - Math.abs(shRef[0])), 0, 1);

        let armScale = 1
          + morph.arms * (0.34 * inUpperArm + 0.24 * inLowerArm)
          + morph.shoulders * 0.16 * inUpperArm * (1 - smoothstep(Math.abs(shRef[0]), Math.abs(elRef[0]), absX))
          - morph.feminine * (0.20 * inUpperArm + 0.16 * inLowerArm);

        if (blend > 0.01) {
          armScale *= 1 + ((targetUaScale - 1) * inUpperArm + (targetLaScale - 1) * inLowerArm) * blend;
        }

        y = armCenterY + (y - armCenterY) * armScale;
        z = armCenterZ + (z - armCenterZ) * armScale;
      }

      // --- 4. Leg Morph ---
      if (inLeg > 0.001) {
        const tLeg = clamp((hipY - y) / Math.max(0.1, hipY - anRef[1]), 0, 1);
        const legCx = thRef[0] + (anRef[0] - thRef[0]) * tLeg;
        const legCz = thRef[2] + (anRef[2] - thRef[2]) * tLeg;

        let legScale = 1
          + morph.legs * (0.28 * inThigh + 0.24 * inCalf)
          + morph.hips * 0.12 * inThigh * (1 - tLeg)
          + morph.feminine * (0.04 * inThigh * (1 - tLeg) - 0.12 * inCalf);

        if (blend > 0.01) {
          legScale *= 1 + ((targetThScale - 1) * inThigh + (targetCfScale - 1) * inCalf) * blend;
        }

        x = legCx + (x - legCx) * legScale;
        z = legCz + (z - legCz) * legScale;
      }

      prim.positions[i * 3] = x;
      prim.positions[i * 3 + 1] = y;
      prim.positions[i * 3 + 2] = z;
    }
  }

  // Follow the exact same torso+neck displacement along the head's lower neck collar
  // (100% locked at y <= collarY + 0.02, fading smoothly to 0 by collarY + 0.068)
  // so the neck-to-body collar seam NEVER opens under any body morph!
  for (const prim of headPrims) {
    const nv = prim.positions.length / 3;
    for (let i = 0; i < nv; i += 1) {
      const x0 = prim.positions[i * 3];
      const y0 = prim.positions[i * 3 + 1];
      const z0 = prim.positions[i * 3 + 2];
      const follow = 1 - smoothstep(collarY + 0.02, collarY + 0.068, y0);
      if (follow <= 1e-4) continue;
      const [tx, ty, tz] = evalTorsoNeck(x0, y0, z0, 0);
      prim.positions[i * 3] = x0 + (tx - x0) * follow;
      prim.positions[i * 3 + 1] = y0 + (ty - y0) * follow;
      prim.positions[i * 3 + 2] = z0 + (tz - z0) * follow;
    }
  }

  // Keep arm & hand VPG Rig 2.0 bones shifted in lockstep with shoulderShiftX so elbows/wrists/fingers
  // stay centered inside the morphed arms!
  if (Math.abs(shoulderShiftX) > 1e-4) {
    for (const s of ["l", "r"] as const) {
      const sign = s === "l" ? 1 : -1;
      for (const name of [
        "upperarm", "lowerarm", "hand", "ik_hand",
        "index_01", "index_02", "index_03", "index_04_leaf",
        "middle_01", "middle_02", "middle_03", "middle_04_leaf",
        "ring_01", "ring_02", "ring_03", "ring_04_leaf",
        "pinky_01", "pinky_02", "pinky_03", "pinky_04_leaf",
        "thumb_01", "thumb_02", "thumb_03", "thumb_04_leaf",
      ]) {
        const key = `${name}_${s}`;
        if (N[key]) N[key] = [N[key][0] + sign * shoulderShiftX, N[key][1], N[key][2]];
      }
    }
    if (N.socket_offhand_grip) {
      N.socket_offhand_grip = [N.socket_offhand_grip[0] + shoulderShiftX, N.socket_offhand_grip[1], N.socket_offhand_grip[2]];
    }
  }
}

// ---------------------------------------------------------------------------
// Apply Head Shape Morph (deforms head + attached hair + attached accessories!)
// ---------------------------------------------------------------------------

export function applyHeadMorph(
  headAndAttachedPrims: Vpg2Primitive[],
  headOnlyPrims: readonly Vpg2Primitive[],
  N: Record<string, Vec3>,
  morph: Creator2HeadMorph,
  targetProfile: HeadShapeProfile | null = null,
): void {
  if (!isHeadMorphActive(morph)) return;

  const head = N.Head;
  const neck = N.neck_01;
  const center: Vec3 = [head[0], head[1] + 0.045, head[2] + 0.01];

  const srcProfile = targetProfile && morph.shapeAmount > 0.01
    ? extractHeadProfileFromPrims(headOnlyPrims, head, neck)
    : null;
  const blend = targetProfile ? clamp(morph.shapeAmount, 0, 1) : 0;

  for (const prim of headAndAttachedPrims) {
    const nv = prim.positions.length / 3;
    for (let i = 0; i < nv; i += 1) {
      const ox = prim.positions[i * 3];
      const oy = prim.positions[i * 3 + 1];
      const oz = prim.positions[i * 3 + 2];

      // Smoothly weld to zero at the neck collar seam so the head NEVER separates from the body!
      const weld = smoothstep(neck[1] + 0.02, neck[1] + 0.068, oy);
      if (weld <= 1e-4) continue;

      let dx = ox - center[0];
      let dy = oy - center[1];
      let dz = oz - center[2];

      // 1. Optional roster head-shape spherical transfer
      if (srcProfile && targetProfile && blend > 0.01) {
        const r = Math.hypot(dx, dy, dz);
        if (r > 0.025) {
          const lat = Math.acos(clamp(dy / r, -1, 1)) / Math.PI;
          const lon = (Math.atan2(dx, dz) + Math.PI) / (Math.PI * 2);
          const rSrc = Math.max(0.03, sampleHeadR(srcProfile, lat, lon));
          const rDst = Math.max(0.03, sampleHeadR(targetProfile, lat, lon));
          const ratio = clamp(rDst / rSrc, 0.72, 1.38);
          const f = 1 + (ratio - 1) * blend;
          dx *= f;
          dy *= f;
          dz *= f;
        }
      }

      // 2. Global head size, width, length
      const gScale = 1 + morph.size * 0.16;
      dx *= gScale * (1 + morph.width * 0.18);
      dy *= gScale * (1 + morph.length * 0.18);
      dz *= gScale * (1 + morph.size * 0.04);

      // 3. Regional facial morphs
      const front = smoothstep(-0.01, 0.055, dz);
      // Jaw width (lower third of face)
      const wJaw = gauss(dy, -0.048, 0.038);
      dx *= 1 + morph.jaw * 0.24 * wJaw;

      // Chin depth & drop (lower front center)
      const wChin = gauss(dy, -0.075, 0.028) * gauss(dx, 0, 0.042) * front;
      dz += morph.chin * 0.022 * wChin;
      dy -= morph.chin * 0.014 * wChin;

      // Cheekbones (mid-face lateral + anterior)
      const wCheeks = gauss(dy, -0.012, 0.03) * smoothstep(0.02, 0.065, Math.abs(dx)) * smoothstep(-0.02, 0.04, dz);
      dx *= 1 + morph.cheeks * 0.22 * wCheeks;
      dz += morph.cheeks * 0.014 * wCheeks;

      // Brow ridge & forehead
      const wBrow = gauss(dy, 0.032, 0.028) * front;
      dz += morph.brow * 0.02 * wBrow;

      // Nose size & projection
      const wNose = gauss(dy, -0.008, 0.022) * gauss(dx, 0, 0.02) * smoothstep(0.045, 0.095, dz);
      dz += morph.nose * 0.022 * wNose;
      dx *= 1 + morph.nose * 0.16 * wNose;

      // Cranium height & fullness
      const wCranium = smoothstep(0.02, 0.095, dy);
      dy += morph.cranium * 0.028 * wCranium;
      dx *= 1 + morph.cranium * 0.08 * wCranium;
      dz *= 1 + morph.cranium * 0.08 * wCranium;

      // Blend with collar weld mask
      prim.positions[i * 3] = ox + (center[0] + dx - ox) * weld;
      prim.positions[i * 3 + 1] = oy + (center[1] + dy - oy) * weld;
      prim.positions[i * 3 + 2] = oz + (center[2] + dz - oz) * weld;
    }
  }
}

/**
 * Recompute smooth vertex normals on morphed primitives (preserving seam & double-sided
 * cloth separation just like `addNormals` in `creator2Rig.ts`).
 */
export function recomputeMorphedNormals(prims: readonly Vpg2Primitive[]): void {
  const at = new Map<string, Vec3[]>();
  const key = (v: Float32Array, i: number) =>
    `${Math.round(v[i] * 500)},${Math.round(v[i + 1] * 500)},${Math.round(v[i + 2] * 500)}`;
  const owns: Float32Array[] = [];

  for (const { positions: v, indices: ix } of prims) {
    const own = new Float32Array(v.length);
    owns.push(own);
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
      const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
      const n: Vec3 = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
      for (const i of [a, b, c]) {
        own[i] += n[0]; own[i + 1] += n[1]; own[i + 2] += n[2];
        const k = key(v, i);
        let bucket = at.get(k);
        if (!bucket) { bucket = []; at.set(k, bucket); }
        bucket.push(n);
      }
    }
  }

  prims.forEach((p, idx) => {
    const v = p.positions;
    const own = owns[idx];
    const out = p.normals;
    for (let i = 0; i < v.length; i += 3) {
      const ox = own[i], oy = own[i + 1], oz = own[i + 2];
      let x = 0, y = 0, z = 0;
      for (const n of at.get(key(v, i)) ?? []) {
        if (ox * n[0] + oy * n[1] + oz * n[2] >= 0) {
          x += n[0]; y += n[1]; z += n[2];
        }
      }
      const l = Math.hypot(x, y, z);
      out[i] = l ? x / l : 0;
      out[i + 1] = l ? y / l : 1;
      out[i + 2] = l ? z / l : 0;
    }
  });
}
