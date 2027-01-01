/**
 * The 75 pure sliders of HD Character Creator 2's unified base meshes, and the binary
 * vertex-delta basis behind them (`unified/morphs/sliders/*.json` + `.bin`).
 *
 * Every slider runs from -100 to +100 with 0 on the male and the female base. Pure
 * TypeScript: `creator2Unified.ts` adds the result to the meshes and the skeleton.
 */

import { VPG2_INDEX, type Vec3 } from "./creator2Rig";

export const SLIDER_LIMIT = 100;

export const BODY_SLIDER_KEYS = [
  "height",
  "muscleDefinition",
  "neckHeight", "neckWidth", "neckDepth",
  "chestHeight", "chestWidth", "chestDepth",
  "shouldersHeight", "shouldersWidth", "shouldersDepth",
  "abdomenHeight", "abdomenWidth", "abdomenDepth",
  "waistWidth", "waistDepth",
  "armsHeight", "armsWidth", "armsDepth",
  "handsHeight", "handsWidth", "handsDepth",
  "legsHeight", "legsWidth", "legsDepth",
  "feetHeight", "feetWidth", "feetDepth",
] as const;

export const HEAD_SLIDER_KEYS = [
  "headHeight", "headWidth", "headDepth",
  "foreheadSize", "foreheadHeight", "foreheadWidth", "foreheadDepth",
] as const;

export const FACE_SLIDER_KEYS = [
  "faceSize", "faceHeight", "faceWidth", "faceDepth",
  "eyeSize", "eyeHeight", "eyeWidth", "eyeYAxis", "eyeXAxis", "eyeDepth", "eyeAngle",
  "noseSize", "noseHeight", "noseWidth", "noseLength", "nostrilHeight", "nostrilWidth", "noseDepth", "noseAngle",
  "cheeksSize", "cheeksXAxis", "cheeksYAxis", "cheeksDepth",
  "mouthHeight", "mouthThickness", "mouthWidth", "mouthDepth", "mouthUpperLip", "mouthLowerLip", "mouthAngle",
  "jawHeight", "jawWidth", "jawDepth", "jawOutline", "jawUpperLine", "jawThickness",
  "earsSize", "earsAngle1", "earsAngle2", "earsAngle3",
] as const;

export const UNIFIED_SLIDER_KEYS = [...BODY_SLIDER_KEYS, ...HEAD_SLIDER_KEYS, ...FACE_SLIDER_KEYS] as const;

export type UnifiedSliderKey = (typeof UNIFIED_SLIDER_KEYS)[number];
export type UnifiedSliders = Record<UnifiedSliderKey, number>;

const KEYS: ReadonlySet<string> = new Set(UNIFIED_SLIDER_KEYS);
export const isSliderKey = (key: string): key is UnifiedSliderKey => KEYS.has(key);

export function clampSlider(value: unknown): number {
  // `|| 0` also turns -0 into 0, which JSON could not keep.
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(SLIDER_LIMIT, Math.max(-SLIDER_LIMIT, value)) || 0
    : 0;
}

export function defaultSliders(): UnifiedSliders {
  return Object.fromEntries(UNIFIED_SLIDER_KEYS.map((k) => [k, 0])) as UnifiedSliders;
}

/** All 75 keys, clamped; whatever is missing or not a number is 0, and unknown keys are dropped. */
export function normalizeSliders(raw: unknown): UnifiedSliders {
  const from = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(UNIFIED_SLIDER_KEYS.map((k) => [k, clampSlider(from[k])])) as UnifiedSliders;
}

// ---------------------------------------------------------------------------
// Left and right
// ---------------------------------------------------------------------------

/** The length of the legs carries the whole pelvis, so it stays shared. */
export type PairedSliderKey = Extract<UnifiedSliderKey,
  `${"eye" | "cheeks" | "mouth" | "jaw" | "ears" | "shoulders" | "arms" | "hands" | "feet"}${string}`
  | "legsWidth" | "legsDepth">;
export const PAIRED_SLIDER_KEYS = UNIFIED_SLIDER_KEYS.filter(
  (k): k is PairedSliderKey => /^(eye|cheeks|mouth|jaw|ears|shoulders|arms|hands|feet|legsWidth|legsDepth)/.test(k),
);

/**
 * Half of how far the wrestler's left side (x > 0) is ahead of the right one; the slider itself is
 * the middle of the two. Symmetric sliders are left out, so older saves simply have none.
 */
export type SliderAsymmetry = Partial<Record<PairedSliderKey, number>>;

const PAIRED: ReadonlySet<string> = new Set(PAIRED_SLIDER_KEYS);
export const isPairedSlider = (key: string): key is PairedSliderKey => PAIRED.has(key);

export function normalizeAsymmetry(raw: unknown): SliderAsymmetry {
  const from = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(PAIRED_SLIDER_KEYS.map((k) => [k, clampSlider(from[k])]).filter(([, v]) => v)) as SliderAsymmetry;
}

/** The values a slider has on the wrestler's left and right side. */
export function sliderSides(
  sliders: Readonly<Partial<UnifiedSliders>>,
  asymmetry: Readonly<SliderAsymmetry> | undefined,
  key: UnifiedSliderKey,
): [left: number, right: number] {
  const middle = clampSlider(sliders[key]);
  const half = isPairedSlider(key) ? clampSlider(asymmetry?.[key]) : 0;
  return [clampSlider(middle + half), clampSlider(middle - half)];
}

/** Store the values of both sides, in place. */
export function setSliderSides(
  to: { sliders: UnifiedSliders; asymmetry: SliderAsymmetry },
  key: PairedSliderKey,
  left: number,
  right: number,
): void {
  const [l, r] = [clampSlider(left), clampSlider(right)];
  to.sliders[key] = (l + r) / 2;
  if (l === r) delete to.asymmetry[key];
  else to.asymmetry[key] = (l - r) / 2;
}

/** How much each vertex belongs to the wrestler's left side, 0 to 1. */
export function leftSideWeights(positions: Float32Array, vertexCount: number, halfWidth = 0.015): Float32Array {
  return Float32Array.from({ length: vertexCount }, (_, v) => {
    const t = Math.min(1, Math.max(0, 0.5 + positions[v * 3] / (2 * halfWidth)));
    return t * t * (3 - 2 * t);
  });
}

// ---------------------------------------------------------------------------
// File format
// ---------------------------------------------------------------------------

/** Bone name to its movement in glTF Y-up metres at the end of the slider. */
export interface SliderBoneDeltas {
  [boneName: string]: Vec3;
}

export interface SliderEyeTransform {
  /** Movement of each eye in glTF metres. */
  left: Vec3;
  right: Vec3;
  /** Added to a scale of 1, about the centre of each eye. */
  scale: Vec3;
  /** Tilt about Z in radians for the left eye (x > 0); the right eye takes the opposite. */
  rotZ: number;
  /** Scale and tilt of the right eye where it differs from the left one. */
  rightShape?: { scale: Vec3; rotZ: number };
}

/** What one slider does. A missing -100 side is the +100 side reversed. */
export interface SliderBasisChannel {
  /** Byte offset in the .bin file of `vertexCount * 3` Int16 values. */
  posOffset: number;
  negOffset?: number;
  femalePosOffset?: number;
  femaleNegOffset?: number;
  bonePos?: SliderBoneDeltas;
  boneNeg?: SliderBoneDeltas;
  femaleBonePos?: SliderBoneDeltas;
  femaleBoneNeg?: SliderBoneDeltas;
  /** Movement of the head as a whole. Without it, the mean movement of the neck ring. */
  headShiftPos?: Vec3;
  headShiftNeg?: Vec3;
  eyePos?: SliderEyeTransform;
  eyeNeg?: SliderEyeTransform;
  teethPos?: Vec3;
  teethNeg?: Vec3;
}

export interface UnifiedSliderBasisManifest {
  version: number;
  target: "body" | "head";
  /** Skin vertices of the base mesh. */
  vertexCount: number;
  /** Metres per Int16 unit. */
  scale: number;
  /** Relative to the unified folder. */
  binFile: string;
  sliders: Record<string, SliderBasisChannel>;
}

export interface UnifiedSliderBasis {
  manifest: UnifiedSliderBasisManifest;
  /** The whole .bin file; a channel starts at `offset / 2`. */
  data: Int16Array;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));

/** Check a downloaded `*_sliders.json`. Throws with the offending slider and field. */
export function parseSliderManifest(raw: unknown): UnifiedSliderBasisManifest {
  const fail = (what: string): never => {
    throw new Error(`Slider basis: ${what}`);
  };
  if (!isRecord(raw)) return fail("not an object");
  const { target, vertexCount, scale, binFile, sliders } = raw;
  if (target !== "body" && target !== "head") return fail("target is neither body nor head");
  if (!Number.isInteger(vertexCount) || (vertexCount as number) <= 0) return fail("vertexCount is not a positive whole number");
  if (typeof scale !== "number" || !(scale > 0) || !Number.isFinite(scale)) return fail("scale is not a positive number");
  if (typeof binFile !== "string" || !/^[\w-][\w. -]*(\/[\w-][\w. -]*)*$/.test(binFile)) return fail("binFile is not a file path");
  if (!isRecord(sliders)) return fail("sliders are missing");
  for (const [key, ch] of Object.entries(sliders)) {
    if (!isSliderKey(key)) return fail(`${key} is not a slider`);
    if (!isRecord(ch)) return fail(`${key} is not an object`);
    for (const field of ["posOffset", "negOffset", "femalePosOffset", "femaleNegOffset"]) {
      const at = ch[field];
      if (at == null && field !== "posOffset") continue;
      if (!Number.isInteger(at) || (at as number) < 0 || (at as number) % 2) return fail(`${key}.${field} is not an even byte offset`);
    }
    for (const field of ["bonePos", "boneNeg", "femaleBonePos", "femaleBoneNeg"]) {
      const bones = ch[field];
      if (bones == null) continue;
      if (!isRecord(bones)) return fail(`${key}.${field} is not an object`);
      for (const [name, d] of Object.entries(bones)) {
        if (!(name in VPG2_INDEX) || !isVec3(d)) return fail(`${key}.${field} has a bad offset for ${name}`);
      }
    }
    for (const field of ["headShiftPos", "headShiftNeg", "teethPos", "teethNeg"]) {
      if (ch[field] != null && !isVec3(ch[field])) return fail(`${key}.${field} is not a position`);
    }
    for (const field of ["eyePos", "eyeNeg"]) {
      const eye = ch[field];
      if (eye == null) continue;
      if (!isRecord(eye) || !isVec3(eye.left) || !isVec3(eye.right) || !isVec3(eye.scale) || !Number.isFinite(eye.rotZ)) {
        return fail(`${key}.${field} is not an eye transform`);
      }
    }
  }
  return {
    version: Number(raw.version) || 1,
    target,
    vertexCount: vertexCount as number,
    scale,
    binFile,
    sliders: sliders as unknown as Record<string, SliderBasisChannel>,
  };
}

/** Join a descriptor with its little-endian .bin file, checking that every channel fits in it. */
export function readSliderBasis(manifest: UnifiedSliderBasisManifest, bytes: Uint8Array): UnifiedSliderBasis {
  const need = manifest.vertexCount * 6;
  for (const [key, ch] of Object.entries(manifest.sliders)) {
    for (const at of [ch.posOffset, ch.negOffset, ch.femalePosOffset, ch.femaleNegOffset]) {
      if (at != null && at + need > bytes.byteLength) {
        throw new Error(`Slider basis: ${key} ends at byte ${at + need}, but ${manifest.binFile} has ${bytes.byteLength}`);
      }
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const data = new Int16Array(bytes.byteLength >> 1);
  for (let i = 0; i < data.length; i += 1) data[i] = view.getInt16(i * 2, true);
  return { manifest, data };
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export interface SliderResult {
  /** Skin vertex movement in metres, `vertexCount * 3` long. */
  deltas: Float32Array;
  bones: SliderBoneDeltas;
  /** Movement of the head as a whole; zero without a neck ring. */
  headShift: Vec3;
  eye: SliderEyeTransform;
  teeth: Vec3;
}

/** One side of a slider: which data to use, and whether it has to be reversed. */
interface Side<T> {
  value: T;
  sign: 1 | -1;
}

/** A female channel stands on its own: its missing side is its own reverse, not the male one. */
function pick<T>(up: boolean, female: boolean, pos?: T, neg?: T, femalePos?: T, femaleNeg?: T): Side<T> | null {
  const from = (p?: T, n?: T): Side<T> | null => {
    if (up) return p != null ? { value: p, sign: 1 } : null;
    if (n != null) return { value: n, sign: 1 };
    return p != null ? { value: p, sign: -1 } : null;
  };
  return (female ? from(femalePos, femaleNeg) : null) ?? from(pos, neg);
}

const NECK_JOINTS = ["neck_01", "Head"] as const;
const BREAST_JOINTS = ["breast_l", "breast_r"] as const;

/**
 * Add up all sliders of one basis; null when none of them is moved. `ring` lists one vertex
 * per point of the body's neck ring, which the head and its joints follow where the basis
 * does not place them itself. `asymmetry` needs `leftWeights`, one per skin vertex.
 * Limb joints follow their own side. Teeth and spine follow the mean.
 */
export function evaluateSliders(
  basis: UnifiedSliderBasis,
  sliders: Readonly<Partial<UnifiedSliders>>,
  female: boolean,
  ring: readonly number[] = [],
  asymmetry?: Readonly<SliderAsymmetry>,
  leftWeights?: Float32Array,
): SliderResult | null {
  const { vertexCount, scale } = basis.manifest;
  const n = vertexCount * 3;
  const out: SliderResult = {
    deltas: new Float32Array(n),
    bones: {},
    headShift: [0, 0, 0],
    eye: { left: [0, 0, 0], right: [0, 0, 0], scale: [0, 0, 0], rotZ: 0 },
    teeth: [0, 0, 0],
  };
  const add = (to: Vec3, d: Readonly<Vec3>, k: number) => {
    for (let a = 0; a < 3; a += 1) to[a] += d[a] * k;
  };
  const eyeRight = { scale: [0, 0, 0] as Vec3, rotZ: 0 };
  let active = false;

  /** A slider with another value on each side. */
  const addSides = (ch: SliderBasisChannel, left: number, right: number, weights: Float32Array) => {
    const side = (up: boolean) => pick(up, female, ch.posOffset, ch.negOffset, ch.femalePosOffset, ch.femaleNegOffset)!;
    const [up, down] = [side(true), side(false)];
    const deltaAt = (p: number, dest: Vec3 | Float32Array, offset: number, amount: number) => {
      const v = right + (left - right) * weights[p];
      const shape = v > 0 ? up : down;
      const k = (shape.sign * Math.abs(v) * scale * amount) / SLIDER_LIMIT;
      const at = shape.value / 2 + p * 3;
      for (let a = 0; a < 3; a += 1) dest[offset + a] += basis.data[at + a] * k;
    };
    for (let p = 0; p < vertexCount; p += 1) deltaAt(p, out.deltas, p * 3, 1);
    // The shoulder masks can reach the collar. Transport the head by the
    // actual ring movement, even when one half is stationary.
    const lift: Vec3 = [0, 0, 0];
    for (const p of ring) deltaAt(p, lift, 0, 1 / ring.length);
    add(out.headShift, lift, 1);
    for (const [v, isLeft] of [[left, true], [right, false]] as const) {
      if (!v) continue;
      const t = Math.abs(v) / SLIDER_LIMIT;
      const bones = pick(v > 0, female, ch.bonePos, ch.boneNeg, ch.femaleBonePos, ch.femaleBoneNeg);
      if (bones) {
        for (const [name, d] of Object.entries(bones.value)) {
          if (ring.length && (name === "Head" || name === "neck_01")) continue;
          const onLeft = name.endsWith("_l") || name === "socket_offhand_grip";
          const onRight = name.endsWith("_r");
          if ((onLeft && !isLeft) || (onRight && isLeft)) continue;
          add((out.bones[name] ??= [0, 0, 0]), d, bones.sign * t * (onLeft || onRight ? 1 : .5));
        }
        const breast = isLeft ? "breast_l" : "breast_r";
        if (bones.value.spine_03 && !bones.value[breast]) {
          add((out.bones[breast] ??= [0, 0, 0]), bones.value.spine_03, bones.sign * t);
        }
      }
      const eye = pick(v > 0, false, ch.eyePos, ch.eyeNeg);
      if (eye) {
        const by = eye.sign * t;
        const shape = isLeft ? out.eye : eyeRight;
        add(isLeft ? out.eye.left : out.eye.right, isLeft ? eye.value.left : eye.value.right, by);
        add(shape.scale, eye.value.scale, by);
        shape.rotZ += eye.value.rotZ * by;
      }
      const teeth = pick(v > 0, false, ch.teethPos, ch.teethNeg);
      if (teeth) add(out.teeth, teeth.value, (teeth.sign * t) / 2);
    }
    if (ring.length) for (const name of NECK_JOINTS) add((out.bones[name] ??= [0, 0, 0]), lift, 1);
  };

  for (const [key, ch] of Object.entries(basis.manifest.sliders)) {
    if (leftWeights && isPairedSlider(key) && asymmetry?.[key]) {
      const [left, right] = sliderSides(sliders, asymmetry, key);
      if (left !== right) {
        active = true;
        addSides(ch, left, right, leftWeights);
        continue;
      }
    }
    const v = clampSlider(sliders[key as UnifiedSliderKey]);
    if (!v) continue;
    active = true;
    const up = v > 0;
    const t = Math.abs(v) / SLIDER_LIMIT;

    const shape = pick(up, female, ch.posOffset, ch.negOffset, ch.femalePosOffset, ch.femaleNegOffset)!;
    const at = shape.value / 2;
    const k = shape.sign * t * scale;
    for (let i = 0; i < n; i += 1) out.deltas[i] += basis.data[at + i] * k;

    const ringShift: Vec3 = [0, 0, 0];
    for (const p of ring) for (let a = 0; a < 3; a += 1) ringShift[a] += (basis.data[at + p * 3 + a] * k) / ring.length;
    const shift = pick(up, false, ch.headShiftPos, ch.headShiftNeg);
    const lift: Vec3 = shift ? [0, 0, 0] : ringShift;
    if (shift) add(lift, shift.value, shift.sign * t);
    add(out.headShift, lift, 1);

    const bones = pick(up, female, ch.bonePos, ch.boneNeg, ch.femaleBonePos, ch.femaleBoneNeg);
    const move = (name: string, d: Readonly<Vec3>, by: number) => add((out.bones[name] ??= [0, 0, 0]), d, by);
    for (const [name, d] of Object.entries(bones?.value ?? {})) move(name, d, bones!.sign * t);
    if (ring.length) for (const name of NECK_JOINTS) if (!bones?.value[name]) move(name, lift, 1);
    // The breast joints hang on the upper spine.
    const spine = bones?.value.spine_03;
    if (spine) for (const name of BREAST_JOINTS) if (!bones!.value[name]) move(name, spine, bones!.sign * t);

    const eye = pick(up, false, ch.eyePos, ch.eyeNeg);
    if (eye) {
      const by = eye.sign * t;
      add(out.eye.left, eye.value.left, by);
      add(out.eye.right, eye.value.right, by);
      for (const shape of [out.eye, eyeRight]) {
        add(shape.scale, eye.value.scale, by);
        shape.rotZ += eye.value.rotZ * by;
      }
    }
    const teeth = pick(up, false, ch.teethPos, ch.teethNeg);
    if (teeth) add(out.teeth, teeth.value, teeth.sign * t);
  }
  const same = eyeRight.rotZ === out.eye.rotZ && eyeRight.scale.every((s, a) => s === out.eye.scale[a]);
  if (!same) out.eye.rightShape = eyeRight;
  return active ? out : null;
}

/** Scale, tilt and move both eyes, in place, each about its own centre (left is x > 0). */
export function moveEyes(positions: Float32Array, eye: SliderEyeTransform): void {
  for (const side of [1, -1]) {
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    const mine: number[] = [];
    for (let i = 0; i < positions.length; i += 3) {
      if (side > 0 ? positions[i] <= 0 : positions[i] > 0) continue;
      mine.push(i);
      for (let a = 0; a < 3; a += 1) {
        low[a] = Math.min(low[a], positions[i + a]);
        high[a] = Math.max(high[a], positions[i + a]);
      }
    }
    const centre = low.map((x, a) => (x + high[a]) / 2);
    const shape = side > 0 ? eye : eye.rightShape ?? eye;
    const size = shape.scale.map((s) => Math.max(0.05, 1 + s));
    const move = side > 0 ? eye.left : eye.right;
    const cos = Math.cos(shape.rotZ * side);
    const sin = Math.sin(shape.rotZ * side);
    for (const i of mine) {
      const x = (positions[i] - centre[0]) * size[0];
      const y = (positions[i + 1] - centre[1]) * size[1];
      const z = (positions[i + 2] - centre[2]) * size[2];
      positions[i] = centre[0] + x * cos - y * sin + move[0];
      positions[i + 1] = centre[1] + x * sin + y * cos + move[1];
      positions[i + 2] = centre[2] + z + move[2];
    }
  }
}

/** Movement in metres of one skin vertex when a slider goes from 0 to +100. */
export function sliderPull(basis: UnifiedSliderBasis, key: UnifiedSliderKey, vertex: number, female: boolean): Vec3 {
  const ch = basis.manifest.sliders[key];
  const shape = ch && pick(true, female, ch.posOffset, ch.negOffset, ch.femalePosOffset, ch.femaleNegOffset);
  if (!shape) return [0, 0, 0];
  const at = shape.value / 2 + vertex * 3;
  const k = shape.sign * basis.manifest.scale;
  return [basis.data[at] * k, basis.data[at + 1] * k, basis.data[at + 2] * k];
}
