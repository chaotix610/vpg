/**
 * VPG Rig 2.0 re-skinner for HD Character Creator 2 (see `docs/animations/VPG-RIG.md`).
 *
 * The SvR 2008 / 2009 / 2010 source models arrive on two different game skeletons.
 * This module converts any combination of body, head, hair, and accessory GLBs onto
 * one canonical VPG Rig 2.0 skeleton in memory (71 bones, or 73 on the female rig)
 * with zero Babylon or DOM dependencies so both the 3D preview, GLB export, and Node
 * unit tests share the exact same result.
 */

import { splitHands } from "./creator2Hands";
import {
  applyBodyMorph,
  applyHeadMorph,
  isBodyMorphActive,
  isHeadMorphActive,
  recomputeMorphedNormals,
  type BodyShapeProfile,
  type Creator2BodyMorph,
  type Creator2HeadMorph,
  type HeadShapeProfile,
} from "./creator2Morph";
import {
  classifyRosterBodyMaterial,
  closeBaldScalp,
  conformClothingToBody,
  conformHairToHead,
  retargetClothingToSkeleton,
  roundBaldCrown,
  weldNeckCollar,
  type ClothingConformInput,
} from "./creator2UnifiedMesh";

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface Vpg2TemplateBone {
  readonly name: string;
  readonly parent: string | null;
  readonly rotation: Quat;
  readonly head: Vec3;
}

export interface GltfBufferView {
  buffer?: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  target?: number;
}

export interface GltfAccessor {
  bufferView: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT4";
  normalized?: boolean;
  sparse?: unknown;
  min?: number[];
  max?: number[];
}

export interface GltfPrimitive {
  attributes: Record<string, number>;
  indices: number;
  material: number;
}

export interface GltfMaterial {
  name?: string;
  alphaMode?: string;
  alphaCutoff?: number;
  doubleSided?: boolean;
  pbrMetallicRoughness?: {
    baseColorFactor?: number[];
    baseColorTexture?: { index: number };
    metallicFactor?: number;
    roughnessFactor?: number;
  };
  extensions?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface GltfDocument {
  nodes: Array<{
    name?: string;
    mesh?: number;
    skin?: number;
    children?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
  }>;
  meshes: Array<{ name?: string; primitives: GltfPrimitive[] }>;
  skins?: Array<{ name?: string; joints: number[]; inverseBindMatrices: number; skeleton?: number }>;
  materials: GltfMaterial[];
  textures?: Array<{ source: number; sampler: number }>;
  images?: Array<{ name?: string; mimeType?: string; bufferView: number }>;
  samplers?: Array<Record<string, unknown>>;
  accessors: GltfAccessor[];
  bufferViews: GltfBufferView[];
  buffers?: Array<{ byteLength: number }>;
}

export interface ParsedGlbChunks {
  j: GltfDocument;
  b: Uint8Array;
}

export interface Vpg2Primitive {
  material: number;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
  joints: Uint8Array;
  weights: Float32Array;
  colors: Float32Array | null;
}

export interface Vpg2ParsedPiece {
  glb: ParsedGlbChunks;
  skinned: boolean;
  joints: Record<string, Vec3>;
  prims: Vpg2Primitive[];
}

export interface Vpg2AssemblePiece {
  role: "body" | "head" | "hair" | "acc" | "clothing";
  src: Vpg2ParsedPiece;
  offset: Vec3;
  /** True when built-in roster 3D hair was stripped (triggers procedural bald scalp closure if open). */
  stripRosterHair?: boolean;
  /** Optional per-primitive solid-fabric triangle masks for alpha-masked 2008 clothing overlays. */
  fabricTriMasks?: Array<Uint8Array | null>;
}

export interface Vpg2Bone {
  name: string;
  parent: number;
  rotation: Quat;
  translation: Vec3;
  world: Quat;
  head: Vec3;
  inverseBind: number[];
}

export interface Vpg2AssembledRig {
  bones: Vpg2Bone[];
  pieces: Vpg2Primitive[][];
  scale: number;
}

export interface Vpg2AssembleOptions {
  height?: number;
  bulk?: number;
  female?: boolean;
  bodyMorph?: Creator2BodyMorph;
  headMorph?: Creator2HeadMorph;
  targetBodyProfile?: BodyShapeProfile | null;
  targetHeadProfile?: HeadShapeProfile | null;
}

const RAW_TEMPLATE: ReadonlyArray<[string, string | null, Quat, Vec3]> = [
  ["root", null, [-0.7071068, 0, 0, 0.7071068], [0, 0, 0]],
  ["ik_hand_root", "root", [0.7071066, 0, 0, 0.7071069], [0, 0, 0]],
  ["ik_hand_gun", "ik_hand_root", [0, 1e-7, 0, 1], [0, 0, 0]],
  ["ik_hand_l", "ik_hand_gun", [0, -1e-7, 0, 1], [0.7935499, 1.4407996, -0.0654005]],
  ["ik_hand_r", "ik_hand_gun", [0, -1e-7, 0, 1], [-0.79355, 1.4407996, -0.0654005]],
  ["pelvis", "root", [0.7904685, 0, 0, 0.6125028], [0, 0.9167, -0.0501]],
  ["spine_01", "pelvis", [-0.0647027, 1e-7, 0, 0.9979046], [0, 1.0505, -0.0156]],
  ["spine_02", "spine_01", [-0.0772798, -1e-7, 0, 0.9970095], [0, 1.1736002, -0.0004]],
  ["spine_03", "spine_02", [-0.0002686, 0, 0, 1], [0, 1.3148004, -0.0049001]],
  ["clavicle_l", "spine_03", [-0.6040207, -0.345103, -0.3567177, 0.6235507], [0.0188, 1.4579007, 0.0713999]],
  ["upperarm_l", "clavicle_l", [0.1802696, 0.6838499, -0.1798365, 0.6837478], [0.1918999, 1.4408007, -0.0654001]],
  ["lowerarm_l", "upperarm_l", [0.0171823, -0.0000203, 6e-7, 0.9998524], [0.4663, 1.4408006, -0.0701001]],
  ["hand_l", "lowerarm_l", [-0.0086197, -4e-7, -2e-7, 0.9999629], [0.7389003, 1.4408004, -0.0654]],
  ["index_01_l", "hand_l", [0, 0.7071095, 0, 0.7071041], [0.8588003, 1.4388007, -0.0345]],
  ["index_02_l", "index_01_l", [0, 0, 0, 1], [0.8995004, 1.4388006, -0.0345]],
  ["index_03_l", "index_02_l", [0, 0, 0, 1], [0.9343004, 1.4388006, -0.0345]],
  ["index_04_leaf_l", "index_03_l", [0, 1, 0, 0.0000035], [0.9644005, 1.4388006, -0.0345]],
  ["middle_01_l", "hand_l", [-0.0167025, 0.7069122, -0.0167026, 0.7069068], [0.8605004, 1.4412009, -0.0602]],
  ["middle_02_l", "middle_01_l", [0, 0, 0.0015136, 0.9999989], [0.9028004, 1.441201, -0.0622]],
  ["middle_03_l", "middle_02_l", [0, 0, -0.0011296, 0.9999993], [0.9367004, 1.4412008, -0.0637]],
  ["middle_04_leaf_l", "middle_03_l", [0, 1, 0, 0.0000035], [0.9711003, 1.4412007, -0.0653]],
  ["pinky_01_l", "hand_l", [-0.0237061, 0.706712, -0.0237062, 0.7067066], [0.8466002, 1.4392009, -0.1062]],
  ["pinky_02_l", "pinky_01_l", [0, 0, -0.0008343, 0.9999996], [0.8868002, 1.439201, -0.1089]],
  ["pinky_03_l", "pinky_02_l", [0, 0, 0.0006097, 0.9999998], [0.9144003, 1.4392011, -0.1108]],
  ["pinky_04_leaf_l", "pinky_03_l", [2e-7, 1, 0, 0.0000037], [0.9425004, 1.4392012, -0.1127]],
  ["ring_01_l", "hand_l", [-0.0125887, 0.7069974, -0.0125888, 0.706992], [0.8580002, 1.4409007, -0.0825]],
  ["ring_02_l", "ring_01_l", [0, 0, 0.0000122, 1], [0.8973003, 1.4409007, -0.0839]],
  ["ring_03_l", "ring_02_l", [0, 0, -0.001067, 0.9999994], [0.9282003, 1.4409011, -0.085]],
  ["ring_04_leaf_l", "ring_03_l", [0, 1, 0, 0.0000037], [0.9600004, 1.4409013, -0.0862001]],
  ["thumb_01_l", "hand_l", [0.2474133, 0.9457945, 0.2034411, 0.053584], [0.7662003, 1.4180009, -0.0318]],
  ["thumb_02_l", "thumb_01_l", [-0.0001357, -0.0000741, 0.0000481, 1], [0.8004004, 1.398801, -0.0141]],
  ["thumb_03_l", "thumb_02_l", [0.000248, 0.0000809, -0.0005359, 0.9999999], [0.8394004, 1.3769011, 0.0061]],
  ["thumb_04_leaf_l", "thumb_03_l", [1e-7, 0.5061781, 0, 0.862429], [0.8719004, 1.3587013, 0.0229]],
  ["clavicle_r", "spine_03", [-0.6040207, 0.3451029, 0.3567176, 0.6235508], [-0.0188, 1.4579007, 0.0713999]],
  ["upperarm_r", "clavicle_r", [0.1802697, -0.68385, 0.1798365, 0.6837476], [-0.1918999, 1.4408006, -0.0654001]],
  ["lowerarm_r", "upperarm_r", [0.0171824, 0.0000205, -4e-7, 0.9998524], [-0.4662999, 1.4408006, -0.0701001]],
  ["hand_r", "lowerarm_r", [-0.0086197, 5e-7, 0, 0.9999629], [-0.7388999, 1.4408005, -0.0653999]],
  ["index_01_r", "hand_r", [0, -0.7071096, 0, 0.7071039], [-0.8587998, 1.4388007, -0.0344999]],
  ["index_02_r", "index_01_r", [0, 0, 0, 1], [-0.8994999, 1.4388008, -0.0344999]],
  ["index_03_r", "index_02_r", [0, 0, 0, 1], [-0.9343, 1.438801, -0.0344999]],
  ["index_04_leaf_r", "index_03_r", [0, -1, 0, 0.0000037], [-0.9644, 1.4388011, -0.0344999]],
  ["middle_01_r", "hand_r", [-0.0167024, -0.7069122, 0.0167025, 0.7069067], [-0.8604999, 1.4412007, -0.0601999]],
  ["middle_02_r", "middle_01_r", [0, 0, -0.0015136, 0.9999989], [-0.9028, 1.441201, -0.0621999]],
  ["middle_03_r", "middle_02_r", [0, 0, 0.0011296, 0.9999993], [-0.9367, 1.4412012, -0.0636999]],
  ["middle_04_leaf_r", "middle_03_r", [1e-7, -1, 0, 0.0000037], [-0.9711001, 1.4412015, -0.0652999]],
  ["pinky_01_r", "hand_r", [-0.023706, -0.7067121, 0.0237061, 0.7067065], [-0.8465998, 1.4392008, -0.1061999]],
  ["pinky_02_r", "pinky_01_r", [0, 0, 0.0008343, 0.9999996], [-0.8867997, 1.439201, -0.1088999]],
  ["pinky_03_r", "pinky_02_r", [0, 0, -0.0006095, 0.9999998], [-0.9143998, 1.4392009, -0.1107999]],
  ["pinky_04_leaf_r", "pinky_03_r", [0, -1, 0, 0.0000037], [-0.9424999, 1.4392011, -0.1126999]],
  ["ring_01_r", "hand_r", [-0.0125887, -0.7069973, 0.0125888, 0.7069921], [-0.8579998, 1.4409004, -0.0824999]],
  ["ring_02_r", "ring_01_r", [0, 0, -0.0000122, 1], [-0.8972999, 1.4409007, -0.0838999]],
  ["ring_03_r", "ring_02_r", [0, 0, 0.0010671, 0.9999994], [-0.9282, 1.4409012, -0.0849999]],
  ["ring_04_leaf_r", "ring_03_r", [0, -1, 0, 0.0000035], [-0.9600001, 1.4409013, -0.0861999]],
  ["thumb_01_r", "hand_r", [0.2474127, -0.9457946, -0.2034414, 0.0535843], [-0.7661999, 1.4180008, -0.0317999]],
  ["thumb_02_r", "thumb_01_r", [-0.0001354, 0.0000741, -0.0000481, 1], [-0.8003998, 1.3988005, -0.0140999]],
  ["thumb_03_r", "thumb_02_r", [0.000248, -0.000081, 0.0005354, 0.9999999], [-0.8393998, 1.3769007, 0.0061001]],
  ["thumb_04_leaf_r", "thumb_03_r", [1e-7, -0.5061779, 0, 0.8624291], [-0.8718999, 1.3587006, 0.0229001]],
  ["neck_01", "spine_03", [0.110986, 0, 0, 0.993822], [0, 1.4876005, -0.0105001]],
  ["Head", "neck_01", [-0.0786743, 0, 0, 0.9969004], [0, 1.5687005, 0.0050998]],
  ["thigh_l", "pelvis", [0.9924845, 0, 0, 0.1223704], [0.089, 0.9321, 0.0014]],
  ["calf_l", "thigh_l", [0.0365859, -0.0001312, -0.0000048, 0.9993305], [0.089, 0.5318001, -0.0014001]],
  ["foot_l", "calf_l", [-0.5290714, -0.0003281, 0.0003435, 0.8485772], [0.089, 0.1037, -0.0358001]],
  ["ball_l", "foot_l", [0.0001371, -0.9643067, 0.2647874, 0.0004995], [0.089, 0.0152, 0.1131999]],
  ["ball_leaf_l", "ball_l", [0, 0, 0, 1], [0.089, 0.0152, 0.1920999]],
  ["thigh_r", "pelvis", [0.9924845, 0, 1e-7, 0.1223704], [-0.089, 0.9321, 0.0014]],
  ["calf_r", "thigh_r", [0.0365859, -0.0001312, -0.0000048, 0.9993305], [-0.089, 0.5318, -0.0014001]],
  ["foot_r", "calf_r", [-0.5290715, -0.0003281, 0.0003435, 0.8485772], [-0.089, 0.1037001, -0.0358001]],
  ["ball_r", "foot_r", [0.0001371, -0.9643067, 0.2647875, 0.0004995], [-0.089, 0.0152001, 0.1131999]],
  ["ball_leaf_r", "ball_r", [0, 0, 0, 1], [-0.089, 0.0152001, 0.1921]],
  ["socket_offhand", "root", [0.7071066, 0, 0, 0.7071069], [0, 0, 0]],
  ["socket_offhand_grip", "socket_offhand", [0, 0, 0, 1], [0.79355, 1.4407996, -0.0654004]],
];

export const VPG2_TEMPLATE: readonly Vpg2TemplateBone[] = RAW_TEMPLATE.map(([name, parent, rotation, head]) => ({
  name,
  parent,
  rotation,
  head,
}));

const T: Record<string, Vec3> = Object.fromEntries(VPG2_TEMPLATE.map((b) => [b.name, b.head]));

const BREASTS = ["breast_l", "breast_r"] as const;
const BREAST_PARENT = "spine_03";
const BREAST_ROTATION: Quat = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
const BREAST_LENGTH = 0.07;

export const VPG2_INDEX: Readonly<Record<string, number>> = Object.fromEntries(
  [...VPG2_TEMPLATE.map((b) => b.name), ...BREASTS].map((name, i) => [name, i]),
);

function both(pre: (side: "l" | "r") => string, o: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    (["l", "r"] as const).flatMap((s) => Object.entries(o).map(([k, v]) => [pre(s) + k, `${v}_${s}`])),
  );
}

const NAMES: Record<string, string> = {
  // SvR 2009 and 2010, custom parts and roster
  root: "pelvis",
  kosi: "spine_01",
  mune: "spine_03",
  kubi: "neck_01",
  atama: "Head",
  d_kuchi: "Head",
  mabuta: "Head",
  mayuge: "Head",
  ...both((s) => `${s}_`, {
    sakotsu: "clavicle",
    ninoude: "upperarm",
    hizi: "lowerarm",
    te: "hand",
    yubi00: "thumb_01",
    yubi10: "middle_01",
    momo: "thigh",
    sune: "calf",
    ashi: "foot",
  }),
  // SvR 2008 has a fourth spine bone, which joins the third; its "Root" is the hips
  world_root: "root",
  RootNode: "root",
  Root: "pelvis",
  Spine1: "spine_01",
  Spine2: "spine_02",
  Spine3: "spine_03",
  Spine4: "spine_03",
  Neck: "neck_01",
  Head: "Head",
  Jaw: "Head",
  Brow: "Head",
  ...both((s) => `${s.toUpperCase()}_`, {
    Clavicle: "clavicle",
    UpperArm: "upperarm",
    LowerArm: "lowerarm",
    Wrist: "hand",
    Thumb: "thumb_01",
    Finger1: "middle_01",
    Finger2: "middle_02",
    Thigh: "thigh",
    Lowleg: "calf",
    Ankle: "foot",
  }),
};

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const qmul = ([ax, ay, az, aw]: Quat, [bx, by, bz, bw]: Quat): Quat => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
];
const qinv = ([x, y, z, w]: Quat): Quat => [-x, -y, -z, w];
const qnorm = (q: Quat): Quat => {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
};
const turn = (q: Quat, v: Vec3): Vec3 => {
  const r = qmul(qmul(q, [v[0], v[1], v[2], 0]), qinv(q));
  return [r[0], r[1], r[2]];
};

type TypedArrayCtor = Uint8ArrayConstructor | Uint16ArrayConstructor | Uint32ArrayConstructor | Float32ArrayConstructor;
const TYPES: Record<number, TypedArrayCtor> = {
  5121: Uint8Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
};
const WIDTH: Record<GltfAccessor["type"], number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

export function readGlb(u8: Uint8Array): ParsedGlbChunks {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const l = v.getUint32(12, true);
  return {
    j: JSON.parse(new TextDecoder().decode(u8.subarray(20, 20 + l))) as GltfDocument,
    b: u8.subarray(28 + l, 28 + l + v.getUint32(20 + l, true)),
  };
}

type TypedAccessorArray = Float32Array | Uint8Array | Uint16Array | Uint32Array;

function accessor({ j, b }: ParsedGlbChunks, i: number): TypedAccessorArray {
  const a = j.accessors[i];
  const v = j.bufferViews[a.bufferView];
  const A = TYPES[a.componentType];
  const at = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const n = a.count * WIDTH[a.type];
  if (!A || a.sparse || v.byteStride) throw new Error("Unsupported mesh data");
  const d = new A(b.slice(at, at + n * A.BYTES_PER_ELEMENT).buffer);
  return a.normalized ? Float32Array.from(d, (x) => x / (A === Uint8Array ? 255 : 65535)) : d;
}

/**
 * The game models carry no normals. Average the faces meeting at each point, skipping
 * any that face the other way, so seams and two-sided cloth shade cleanly.
 */
function addNormals(prims: Vpg2Primitive[]): void {
  const at = new Map<string, Vec3[]>();
  const key = (v: Float32Array, i: number) => `${Math.round(v[i] * 500)},${Math.round(v[i + 1] * 500)},${Math.round(v[i + 2] * 500)}`;
  const owns: Float32Array[] = [];
  for (const { positions: v, indices: ix } of prims) {
    const own = new Float32Array(v.length);
    owns.push(own);
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3;
      const b = ix[t + 1] * 3;
      const c = ix[t + 2] * 3;
      const ux = v[b] - v[a];
      const uy = v[b + 1] - v[a + 1];
      const uz = v[b + 2] - v[a + 2];
      const wx = v[c] - v[a];
      const wy = v[c + 1] - v[a + 1];
      const wz = v[c + 2] - v[a + 2];
      const n: Vec3 = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
      for (const i of [a, b, c]) {
        if (own[i] * n[0] + own[i + 1] * n[1] + own[i + 2] * n[2] >= 0) {
          own[i] += n[0];
          own[i + 1] += n[1];
          own[i + 2] += n[2];
        }
        const q = key(v, i);
        const list = at.get(q);
        if (list) list.push(n);
        else at.set(q, [n]);
      }
    }
  }
  prims.forEach((p, m) => {
    const own = owns[m];
    const out = (p.normals = new Float32Array(own.length));
    for (let i = 0; i < own.length; i += 3) {
      let x = 0;
      let y = 0;
      let z = 0;
      for (const n of at.get(key(p.positions, i)) ?? []) {
        if (n[0] * own[i] + n[1] * own[i + 1] + n[2] * own[i + 2] > 0) {
          x += n[0];
          y += n[1];
          z += n[2];
        }
      }
      const l = Math.hypot(x, y, z);
      out.set(l ? [x / l, y / l, z / l] : [0, 1, 0], i);
    }
  });
}

function setWeights(p: Vpg2Primitive, i: number, map: Map<number, number>): void {
  const top = [...map]
    .filter((e) => e[1] > 1e-4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4);
  const sum = top.reduce((s, e) => s + e[1], 0) || 1;
  for (let c = 0; c < 4; c += 1) {
    p.joints[i * 4 + c] = top[c]?.[0] ?? 0;
    p.weights[i * 4 + c] = (top[c]?.[1] ?? 0) / sum;
  }
}

export function parsePieceGlb(u8: Uint8Array): Vpg2ParsedPiece {
  const glb = readGlb(u8);
  const { j } = glb;
  const node = j.nodes.find((n) => n.mesh != null);
  if (!node || node.mesh == null) throw new Error("GLB has no mesh node");
  const skin = node.skin != null ? j.skins?.[node.skin] : undefined;
  const joints: Record<string, Vec3> = {};
  const lookup: number[] = [];

  if (skin) {
    const all = skin.joints.map((idx) => j.nodes[idx].name ?? "");
    const inv = accessor(glb, skin.inverseBindMatrices) as Float32Array;
    all.forEach((name, i) => {
      const to = NAMES[name];
      if (!to) throw new Error(`No VPG bone for "${name}"`);
      lookup.push(VPG2_INDEX[to]);
      const m = inv.subarray(i * 16, i * 16 + 16);
      const at: Vec3 = [
        -(m[0] * m[12] + m[1] * m[13] + m[2] * m[14]),
        -(m[4] * m[12] + m[5] * m[13] + m[6] * m[14]),
        -(m[8] * m[12] + m[9] * m[13] + m[10] * m[14]),
      ];
      joints[to] ??= at;
    });
  }

  const prims: Vpg2Primitive[] = j.meshes[node.mesh].primitives.map(({ attributes: A, indices, material }) => {
    const ix = accessor(glb, indices);
    const ixArr = Array.from({ length: ix.length }, (_, k) => ix[k]);
    const used = [...new Set(ixArr)].sort((a, b) => a - b);
    const to = new Map(used.map((v, i) => [v, i]));
    const pick = (k: string, w: number) => {
      const d = accessor(glb, A[k]);
      const o = new Float32Array(used.length * w);
      used.forEach((v, i) => {
        for (let c = 0; c < w; c += 1) o[i * w + c] = d[v * w + c];
      });
      return o;
    };
    const p: Vpg2Primitive = {
      material,
      positions: pick("POSITION", 3),
      normals: new Float32Array(used.length * 3),
      uvs: pick("TEXCOORD_0", 2),
      indices: Uint16Array.from(ixArr, (v) => to.get(v)!),
      joints: new Uint8Array(used.length * 4),
      weights: new Float32Array(used.length * 4),
      colors: null,
    };
    if (A.COLOR_0 != null) {
      const w = WIDTH[j.accessors[A.COLOR_0].type];
      const c = pick("COLOR_0", w);
      p.colors = new Float32Array(used.length * 4).map((_, i) => (i % 4 < w ? c[(i >> 2) * w + (i % 4)] : 1));
    }
    const J = skin ? pick("JOINTS_0", 4) : null;
    const W = skin ? pick("WEIGHTS_0", 4) : null;
    for (let i = 0; i < used.length; i += 1) {
      const w = new Map<number, number>();
      if (skin && J && W) {
        for (let c = i * 4; c < i * 4 + 4; c += 1) {
          if (W[c] > 0) {
            const b = lookup[J[c]];
            w.set(b, (w.get(b) ?? 0) + W[c]);
          }
        }
      }
      setWeights(p, i, w.size ? w : new Map([[VPG2_INDEX.Head, 1]]));
    }
    return p;
  });

  addNormals(prims);
  return { glb, skinned: Boolean(skin), joints, prims };
}

function placeBones(P: Record<string, Vec3>, toe: { l: number; r: number }): Record<string, Vec3> {
  const N: Record<string, Vec3> = {};
  for (const n of ["root", "ik_hand_root", "ik_hand_gun", "socket_offhand", "pelvis"]) {
    N[n] = [...T[n]] as Vec3;
  }
  for (const n of ["spine_01", "spine_03", "neck_01", "Head"]) {
    N[n] = P[n];
  }
  N.spine_02 =
    P.spine_02 ??
    add(N.spine_01, mul(sub(N.spine_03, N.spine_01), (T.spine_02[1] - T.spine_01[1]) / (T.spine_03[1] - T.spine_01[1])));

  for (const s of ["l", "r"] as const) {
    const b = (n: string) => `${n}_${s}`;
    const side = s === "l" ? 1 : -1;
    for (const n of ["upperarm", "lowerarm", "hand", "middle_01", "thumb_01", "thigh", "calf", "foot"]) {
      N[b(n)] = P[b(n)];
    }
    const c = P[b("clavicle")];
    N[b("clavicle")] = [side * Math.max(Math.abs(c[0]), T.clavicle_l[0]), c[1], c[2]];
    const size = dist(N[b("middle_01")], N[b("hand")]) / dist(T[b("middle_01")], T[b("hand")]);
    const from = (n: string, base: string) => {
      N[b(n)] = add(N[b(base)], mul(sub(T[b(n)], T[b(base)]), size));
    };
    for (const f of ["index", "ring", "pinky"]) from(`${f}_01`, "middle_01");
    for (const f of ["index", "middle", "ring", "pinky", "thumb"]) {
      ["_01", "_02", "_03", "_04_leaf"].reduce((up, k) => {
        if (P[b(f + k)]) N[b(f + k)] = P[b(f + k)];
        else from(f + k, f + up);
        return k;
      });
    }
    from("ik_hand", "hand");
    if (s === "l") N.socket_offhand_grip = add(N.hand_l, mul(sub(T.socket_offhand_grip, T.hand_l), size));
    const foot = N[b("foot")];
    const tf = T[b("foot")];
    const tb = T[b("ball")];
    const tl = T[b("ball_leaf")];
    const long = (toe[s] - foot[2]) / (tl[2] - tf[2]);
    N[b("ball")] = P[b("ball")] ?? [foot[0], (foot[1] * tb[1]) / tf[1], foot[2] + (tb[2] - tf[2]) * long];
    N[b("ball_leaf")] = [N[b("ball")][0], N[b("ball")][1], toe[s]];
  }
  return N;
}

interface ExtraBoneSpec {
  name: string;
  parent: string;
  world: Quat;
  head: Vec3;
}

function buildSkeleton(N: Record<string, Vec3>, extra: ExtraBoneSpec[]): Vpg2Bone[] {
  const bones: Vpg2Bone[] = [];
  const by: Record<string, Vpg2Bone> = {};
  const list: Array<Vpg2TemplateBone | ExtraBoneSpec> = [...VPG2_TEMPLATE, ...extra];
  for (const t of list) {
    const up = t.parent ? by[t.parent] : undefined;
    const isExtra = "world" in t;
    const rotation = isExtra ? qmul(qinv(up!.world), t.world) : qnorm(t.rotation);
    const world = up ? qmul(up.world, rotation) : rotation;
    const head = isExtra ? t.head : N[t.name];
    const translation = up ? turn(qinv(up.world), sub(head, up.head)) : head;
    const x = turn(world, [1, 0, 0]);
    const y = turn(world, [0, 1, 0]);
    const z = turn(world, [0, 0, 1]);
    const dot = (a: Vec3) => -(a[0] * head[0] + a[1] * head[1] + a[2] * head[2]);
    const bone: Vpg2Bone = {
      name: t.name,
      parent: up ? bones.indexOf(up) : -1,
      rotation,
      translation,
      world,
      head,
      inverseBind: [
        x[0], y[0], z[0], 0,
        x[1], y[1], z[1], 0,
        x[2], y[2], z[2], 0,
        dot(x), dot(y), dot(z), 1,
      ],
    };
    by[t.name] = bone;
    bones.push(bone);
  }
  return bones;
}

function addBreasts(prims: Vpg2Primitive[], N: Record<string, Vec3>, tall: number): ExtraBoneSpec[] {
  const k = tall / 1.75;
  const best: Partial<Record<1 | -1, Vec3>> = {};
  const each = (f: (x: number, y: number, z: number, p: Vpg2Primitive, i: number) => void) => {
    for (const p of prims) {
      for (let i = 0; i < p.positions.length; i += 3) {
        f(p.positions[i], p.positions[i + 1], p.positions[i + 2], p, i / 3);
      }
    }
  };
  each((x, y, z) => {
    const s: 1 | -1 = x > 0 ? 1 : -1;
    const a = (x * s) / k;
    if (a > 0.03 && a < 0.15 && y > N.spine_02[1] && y < N.clavicle_l[1] && !(best[s] && best[s]![2] >= z)) {
      best[s] = [x, y, z];
    }
  });
  const leftTip = best[1];
  const rightTip = best[-1];
  if (!leftTip || !rightTip) throw new Error("No chest found for the female rig");
  const tip: Vec3 = [
    (leftTip[0] - rightTip[0]) / 2,
    (leftTip[1] + rightTip[1]) / 2,
    (leftTip[2] + rightTip[2]) / 2,
  ];
  const follow = (x: number, y: number, z: number) => {
    const dx = (x - tip[0]) / k;
    const dy = (y - tip[1]) / k;
    const dz = (z - tip[2]) / k;
    const t = Math.min(1, Math.max(0, (1 - Math.hypot(dx / 0.085, dy / (dy > 0 ? 0.15 : 0.085), dz / 0.11)) / 0.7));
    return t * t * (3 - 2 * t);
  };
  each((x, y, z, p, i) => {
    const pull = [follow(x, y, z), follow(-x, y, z)].map((w) => (w > 0.004 ? w : 0));
    const sum = pull[0] + pull[1];
    if (!sum) return;
    const share = Math.min(1, sum);
    const w = new Map<number, number>();
    for (let c = i * 4; c < i * 4 + 4; c += 1) {
      if (p.weights[c]) w.set(p.joints[c], p.weights[c] * (1 - share));
    }
    pull.forEach((v, s) => w.set(VPG2_INDEX[BREASTS[s]], (v / sum) * share));
    setWeights(p, i, w);
  });
  return BREASTS.map((name, s) => ({
    name,
    parent: BREAST_PARENT,
    world: BREAST_ROTATION,
    head: [s ? -tip[0] : tip[0], tip[1], tip[2] - BREAST_LENGTH] as Vec3,
  }));
}

const HIP = 9.6875;
export const VPG2_METRES = T.thigh_l[1] / HIP;

export function assembleRig(
  pieces: readonly Vpg2AssemblePiece[],
  {
    height = 1,
    bulk = 1,
    female = false,
    bodyMorph,
    headMorph,
    targetBodyProfile = null,
    targetHeadProfile = null,
  }: Vpg2AssembleOptions = {},
): Vpg2AssembledRig {
  const body = pieces[0];
  const head = pieces.find((p) => p.role === "head");
  if (!body || !head) throw new Error("assembleRig requires both body and head pieces");

  const B = body.src.joints;
  let floor = Infinity;
  for (const p of body.src.prims) {
    for (let i = 1; i < p.positions.length; i += 3) floor = Math.min(floor, p.positions[i]);
  }
  const hip = mul(add(B.thigh_l, B.thigh_r), 0.5);
  const tall = T.thigh_l[1] / (hip[1] - floor);
  const wide = (tall * bulk) / height;
  const place = (v: Vec3): Vec3 => [
    (v[0] - hip[0]) * wide,
    (v[1] - floor) * tall,
    (v[2] - hip[2]) * wide + T.thigh_l[2],
  ];

  const P: Record<string, Vec3> = {};
  for (const [n, v] of Object.entries(B)) P[n] = place(v);
  P.Head = place(add(head.src.joints.Head, head.offset));
  P.neck_01 ??= place(add(head.src.joints.neck_01, head.offset));

  const clothingSrcJoints = new Map<number, Record<string, Vec3>>();
  const out: Vpg2Primitive[][] = pieces.map(({ role, src, offset: o }, pieceIdx) => {
    // For standalone clothing overlays extracted from another body (e.g. 2008/2009 attire),
    // normalize using that source body's own hip & floor AND capture its normalized source skeleton
    // so bone-local retargeting aligns legs/feet/boots/arms 1:1 with the active target body!
    let piecePlace = place;
    if (role === "clothing" && src.joints.thigh_l && src.joints.thigh_r) {
      let cFloor = Infinity;
      for (const pr of src.prims) {
        for (let i = 1; i < pr.positions.length; i += 3) {
          if (pr.positions[i] < cFloor) cFloor = pr.positions[i];
        }
      }
      // If extracted attire has no boots/feet (e.g. only trunks/belt), fall back to the active body floor
      const cHip = mul(add(src.joints.thigh_l, src.joints.thigh_r), 0.5);
      const useOwnFloor = Number.isFinite(cFloor) && cFloor < 3.0;
      const effFloor = useOwnFloor ? cFloor : floor;
      const cTall = T.thigh_l[1] / Math.max(0.5, cHip[1] - effFloor);
      const cWide = (cTall * bulk) / height;
      piecePlace = (v: Vec3): Vec3 => [
        (v[0] - cHip[0]) * cWide,
        (v[1] - effFloor) * cTall,
        (v[2] - cHip[2]) * cWide + T.thigh_l[2],
      ];
      const normJoints: Record<string, Vec3> = {};
      for (const [jn, jv] of Object.entries(src.joints)) {
        normJoints[jn] = piecePlace(jv);
      }
      clothingSrcJoints.set(pieceIdx, normJoints);
    }
    return src.prims.map((p) => {
      const v = p.positions;
      const n = p.normals;
      const positions = new Float32Array(v.length);
      const normals = new Float32Array(v.length);
      for (let i = 0; i < v.length; i += 3) {
        positions.set(piecePlace([v[i] + o[0], v[i + 1] + o[1], v[i + 2] + o[2]]), i);
        const x = n[i] / wide;
        const y = n[i + 1] / tall;
        const z = n[i + 2] / wide;
        const l = Math.hypot(x, y, z) || 1;
        normals[i] = x / l;
        normals[i + 1] = y / l;
        normals[i + 2] = z / l;
      }
      return {
        ...p,
        positions,
        normals,
        joints: p.joints.slice(),
        weights: p.weights.slice(),
      };
    });
  });

  const toe = { l: -Infinity, r: -Infinity };
  for (const p of out[0]) {
    for (let i = 0; i < p.joints.length; i += 1) {
      for (const s of ["l", "r"] as const) {
        if (p.weights[i] > 0.3 && (p.joints[i] === VPG2_INDEX[`foot_${s}`] || p.joints[i] === VPG2_INDEX[`ball_${s}`])) {
          toe[s] = Math.max(toe[s], p.positions[(i >> 2) * 3 + 2]);
        }
      }
    }
  }
  const headIdx = pieces.indexOf(head);
  const N = placeBones(P, toe);

  // 1. Collect standalone clothing overlays (`attireOnly`, `jacketOnly`, `pantsOnly`) AND retarget
  //    each clothing piece from its source skeleton onto the active target body's skeleton `N` BEFORE morphing!
  const clothingPrims: Vpg2Primitive[] = [];
  const clothingInputs: ClothingConformInput[] = [];
  for (let i = 0; i < pieces.length; i += 1) {
    if (pieces[i].role === "clothing") {
      const srcJ = clothingSrcJoints.get(i) ?? null;
      if (srcJ) retargetClothingToSkeleton(out[i], srcJ, N);
      const mats = pieces[i].src.glb.j.materials;
      const masks = pieces[i].fabricTriMasks;
      out[i].forEach((prim, primIdx) => {
        clothingPrims.push(prim);
        const matName = mats[prim.material]?.name ?? "";
        const isKitCloth = /^[jp]:/i.test(matName);
        const opaque = isKitCloth || classifyRosterBodyMaterial(matName) === "clothing";
        clothingInputs.push({ prim, opaque, opaqueTriMask: masks?.[primIdx] ?? null });
      });
    }
  }

  // 2. Apply morph-based Body Type deformation BEFORE splitting hands so fingers remain crisp
  // Pass `out[headIdx]` so the lower neck collar of the head stays 100% welded to the body,
  // and also morph clothing overlays in lockstep with the body!
  if (bodyMorph && isBodyMorphActive(bodyMorph)) {
    const bodyAndClothing = clothingPrims.length ? [...out[0], ...clothingPrims] : out[0];
    applyBodyMorph(bodyAndClothing, N, bodyMorph, targetBodyProfile, out[headIdx]);
    recomputeMorphedNormals(out[0]);
    recomputeMorphedNormals(out[headIdx]);
  }

  // 3. Close any open skull crown hole in code when a roster head is bald or swaps hair
  if (head.stripRosterHair) {
    closeBaldScalp(out[headIdx], N);
  }

  // 4. Apply morph-based Head Shape deformation to the head AND all attached hair/accessories
  if (headMorph && isHeadMorphActive(headMorph)) {
    const headAndAttached: Vpg2Primitive[] = [];
    for (let i = 0; i < pieces.length; i += 1) {
      if (pieces[i].role === "head" || pieces[i].role === "hair" || pieces[i].role === "acc") {
        for (const prim of out[i]) headAndAttached.push(prim);
      }
    }
    applyHeadMorph(headAndAttached, out[headIdx], N, headMorph, targetHeadProfile);
    recomputeMorphedNormals(headAndAttached);
  }

  // 5. Universal code-driven neck collar seam welding + smooth spherical crown rounding
  weldNeckCollar(out[0], out[headIdx], N);
  roundBaldCrown(out[headIdx], N);
  recomputeMorphedNormals(out[headIdx]);

  // 6. Conform separate hairstyles cleanly onto the active head cranium (zero skull poke-through!)
  const hairPrims: Vpg2Primitive[] = [];
  for (let i = 0; i < pieces.length; i += 1) {
    if (pieces[i].role === "hair") {
      for (const prim of out[i]) hairPrims.push(prim);
    }
  }
  if (hairPrims.length) {
    conformHairToHead(hairPrims, out[headIdx], N);
  }

  // 7. Conform standalone clothing overlays (extracted roster attires, jacket/pants meshes) onto the active body!
  if (clothingInputs.length) {
    conformClothingToBody(clothingInputs, out[0], N, 0.020);
    recomputeMorphedNormals(clothingPrims);
    recomputeMorphedNormals(out[0]);
  }

  splitHands(out[0], N);

  let top = 0;
  for (const p of out[headIdx]) {
    for (let i = 1; i < p.positions.length; i += 3) top = Math.max(top, p.positions[i]);
  }
  const extra = female ? addBreasts(out[0], N, top) : [];
  return {
    bones: buildSkeleton(N, extra),
    pieces: out,
    scale: (height * hip[1]) / HIP,
  };
}
