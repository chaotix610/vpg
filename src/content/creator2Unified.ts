/**
 * Unified Base Mesh engine for HD Character Creator 2.
 *
 * One body, one bald head and any number of standalone garments are assembled on VPG
 * Rig 2.0 by adding stored vertex deltas (`base + delta * amount`). Garments follow the
 * skin they lie on, so no body triangle is ever removed.
 *
 * Pure TypeScript (no Babylon, no DOM): preview, GLB export and Node tests share it.
 *
 * Vertex order. Every index and delta in the unified assets counts glTF vertices exactly
 * as stored in the GLB: the skin primitive(s) first, then the remaining primitives (eyes,
 * teeth) in file order. A head morph may cover the skin only; eyes and teeth then follow it.
 */

import {
  applyBodyMorph,
  applyHeadMorph,
  isBodyMorphActive,
  isHeadMorphActive,
  type Creator2BodyMorph,
  type Creator2HeadMorph,
} from "./creator2Morph";
import {
  BREAST_LENGTH,
  VPG2_INDEX,
  VPG2_TEMPLATE,
  breastBones,
  buildSkeleton,
  readAccessor,
  readGlb,
  setWeights,
  skinBreasts,
  type Vec3,
  type Vpg2AssembledRig,
  type Vpg2ParsedPiece,
  type Vpg2Primitive,
} from "./creator2Rig";

// ---------------------------------------------------------------------------
// Asset contract
// ---------------------------------------------------------------------------

export interface UnifiedMorphEntry {
  id: string;
  label: string;
  file: string;
  female?: boolean;
}

export interface UnifiedFileEntry {
  id: string;
  label: string;
  file: string;
}

export interface UnifiedHairEntry extends UnifiedFileEntry {
  category?: string;
}

export interface UnifiedTattooEntry extends UnifiedFileEntry {
  region: string;
}

export interface UnifiedClothingLayerEntry extends UnifiedFileEntry {
  category: string;
  dyeable?: boolean;
}

export interface UnifiedClothingMeshEntry extends UnifiedClothingLayerEntry {
  target: "body" | "head";
}

export interface UnifiedManifest {
  version: number;
  baseBody: string;
  baseHead: string;
  textures: {
    bodySkin: string;
    headSkin: string;
    bodySkinFemale?: string;
    headSkinFemale?: string;
    eyes: string;
    teeth: string;
  };
  neckCollar: { bodyVertexIndices: number[]; headVertexIndices: number[] };
  femaleRig: { breast_l: Vec3; breast_r: Vec3 };
  bodyMorphs: UnifiedMorphEntry[];
  headMorphs: UnifiedMorphEntry[];
  hairMeshes: UnifiedHairEntry[];
  clothingLayers: UnifiedClothingLayerEntry[];
  clothingMeshes: UnifiedClothingMeshEntry[];
  faces: UnifiedFileEntry[];
  facialHair: UnifiedFileEntry[];
  hairlines: UnifiedFileEntry[];
  tattoos: UnifiedTattooEntry[];
}

export interface UnifiedMorphDelta {
  id: string;
  target: "body" | "head";
  vertexCount: number;
  female?: boolean;
  /** [dx0, dy0, dz0, ...] in glTF metres, `vertexCount * 3` long. */
  deltas: ArrayLike<number>;
  boneHeadDeltas?: Record<string, Vec3>;
  breastHeads?: { breast_l: Vec3; breast_r: Vec3 };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));

/** A path inside the unified folder: relative, with no way out of it. */
function isAssetPath(v: unknown): v is string {
  return typeof v === "string" && /^[\w-][\w. -]*(\/[\w-][\w. -]*)*$/.test(v);
}

/** Check a downloaded manifest. Throws with the offending field; missing lists count as empty. */
export function parseUnifiedManifest(raw: unknown): UnifiedManifest {
  const fail = (what: string): never => {
    throw new Error(`Unified manifest: ${what}`);
  };
  if (!isRecord(raw)) return fail("not an object");
  const path = (v: unknown, what: string): string => (isAssetPath(v) ? v : fail(`${what} is not a file path`));
  const vec = (v: unknown, what: string): Vec3 => (isVec3(v) ? v : fail(`${what} is not a position`));
  const indices = (v: unknown, what: string): number[] =>
    Array.isArray(v) && v.length && v.every((n) => Number.isInteger(n) && n >= 0) ? v : fail(`${what} has no vertex indices`);
  const list = <T extends UnifiedFileEntry>(key: string, needs: string[] = []): T[] => {
    const entries = raw[key] ?? [];
    if (!Array.isArray(entries)) return fail(`${key} is not a list`);
    const seen = new Set<string>();
    for (const e of entries) {
      if (!isRecord(e) || typeof e.id !== "string" || !e.id) return fail(`${key} has an entry without an id`);
      if (seen.has(e.id)) return fail(`${key} lists ${e.id} twice`);
      seen.add(e.id);
      path(e.file, `${key}.${e.id}.file`);
      for (const n of ["label", ...needs]) if (typeof e[n] !== "string" || !e[n]) return fail(`${key}.${e.id} has no ${n}`);
      if (needs.includes("target") && e.target !== "body" && e.target !== "head") return fail(`${key}.${e.id} has an unknown target`);
    }
    return entries as T[];
  };
  const tex = isRecord(raw.textures) ? raw.textures : fail("textures are missing");
  const collar = isRecord(raw.neckCollar) ? raw.neckCollar : fail("neckCollar is missing");
  const female = isRecord(raw.femaleRig) ? raw.femaleRig : fail("femaleRig is missing");
  return {
    version: Number(raw.version) || 1,
    baseBody: path(raw.baseBody, "baseBody"),
    baseHead: path(raw.baseHead, "baseHead"),
    textures: {
      bodySkin: path(tex.bodySkin, "textures.bodySkin"),
      headSkin: path(tex.headSkin, "textures.headSkin"),
      ...(tex.bodySkinFemale != null ? { bodySkinFemale: path(tex.bodySkinFemale, "textures.bodySkinFemale") } : {}),
      ...(tex.headSkinFemale != null ? { headSkinFemale: path(tex.headSkinFemale, "textures.headSkinFemale") } : {}),
      eyes: path(tex.eyes, "textures.eyes"),
      teeth: path(tex.teeth, "textures.teeth"),
    },
    neckCollar: {
      bodyVertexIndices: indices(collar.bodyVertexIndices, "neckCollar.bodyVertexIndices"),
      headVertexIndices: indices(collar.headVertexIndices, "neckCollar.headVertexIndices"),
    },
    femaleRig: {
      breast_l: vec(female.breast_l, "femaleRig.breast_l"),
      breast_r: vec(female.breast_r, "femaleRig.breast_r"),
    },
    bodyMorphs: list("bodyMorphs"),
    headMorphs: list("headMorphs"),
    hairMeshes: list("hairMeshes"),
    clothingLayers: list("clothingLayers", ["category"]),
    clothingMeshes: list("clothingMeshes", ["category", "target"]),
    faces: list("faces"),
    facialHair: list("facialHair"),
    hairlines: list("hairlines"),
    tattoos: list("tattoos", ["region"]),
  };
}

export function parseUnifiedMorph(raw: unknown): UnifiedMorphDelta {
  if (!isRecord(raw)) throw new Error("Unified morph is not an object");
  const id = String(raw.id ?? "?");
  const { deltas, vertexCount } = raw;
  if (raw.target !== "body" && raw.target !== "head") throw new Error(`Unified morph ${id} has no target`);
  if (!Array.isArray(deltas) || deltas.length !== Number(vertexCount) * 3 || !deltas.every((n) => Number.isFinite(n))) {
    throw new Error(`Unified morph ${id} needs ${Number(vertexCount) * 3} finite delta values`);
  }
  const bones = isRecord(raw.boneHeadDeltas) ? raw.boneHeadDeltas : {};
  for (const [name, v] of Object.entries(bones)) {
    if (!(name in VPG2_INDEX) || !isVec3(v)) throw new Error(`Unified morph ${id} has a bad bone offset for ${name}`);
  }
  const breasts = raw.breastHeads;
  if (breasts != null && !(isRecord(breasts) && isVec3(breasts.breast_l) && isVec3(breasts.breast_r))) {
    throw new Error(`Unified morph ${id} has bad breast joints`);
  }
  return {
    id,
    target: raw.target,
    vertexCount: Number(vertexCount),
    female: raw.female === true,
    deltas: Float32Array.from(deltas),
    boneHeadDeltas: bones as Record<string, Vec3>,
    breastHeads: (breasts ?? undefined) as UnifiedMorphDelta["breastHeads"],
  };
}

// ---------------------------------------------------------------------------
// Wrestler state
// ---------------------------------------------------------------------------

export type UnifiedSex = "male" | "female";

export interface UnifiedPick {
  id: string;
  color: string | null;
}

/** `hair` value for a painted hairline or buzz cut worn without a 3D hair mesh. */
export const PAINTED_HAIR = "__painted__";

export interface Creator2UnifiedState {
  sex: UnifiedSex;
  /** Wrestler build and head shape; null keeps the base mesh. */
  bodyMorph: string | null;
  bodyAmount: number;
  headMorph: string | null;
  headAmount: number;
  /** "" is bald, `PAINTED_HAIR` shows only the hairline, anything else is a hair mesh id. */
  hair: string;
  hairline: string;
  /** "" is the base head skin. */
  face: string;
  facialHair: string;
  tattoos: string[];
  layers: UnifiedPick[];
  meshes: UnifiedPick[];
}

export function newUnifiedState(sex: UnifiedSex = "male"): Creator2UnifiedState {
  return {
    sex,
    bodyMorph: null,
    bodyAmount: 1,
    headMorph: null,
    headAmount: 1,
    hair: "",
    hairline: "",
    face: "",
    facialHair: "",
    tattoos: [],
    layers: [],
    meshes: [],
  };
}

const HEX = /^#[0-9a-f]{6}$/i;

/** Clean up a saved or imported unified block; null when the wrestler is not a unified one. */
export function normalizeUnifiedState(raw: unknown): Creator2UnifiedState | null {
  if (!isRecord(raw)) return null;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const amount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);
  const picks = (v: unknown): UnifiedPick[] =>
    (Array.isArray(v) ? v : [])
      .filter((p) => isRecord(p) && typeof p.id === "string" && p.id)
      .map((p) => ({ id: p.id, color: HEX.test(text(p.color)) ? p.color : null }));
  return {
    sex: raw.sex === "female" ? "female" : "male",
    bodyMorph: text(raw.bodyMorph) || null,
    bodyAmount: amount(raw.bodyAmount),
    headMorph: text(raw.headMorph) || null,
    headAmount: amount(raw.headAmount),
    hair: text(raw.hair),
    hairline: text(raw.hairline),
    face: text(raw.face),
    facialHair: text(raw.facialHair),
    tattoos: (Array.isArray(raw.tattoos) ? raw.tattoos : []).filter((t): t is string => typeof t === "string" && t !== ""),
    layers: picks(raw.layers),
    meshes: picks(raw.meshes),
  };
}

export interface UnifiedMorphPick {
  entry: UnifiedMorphEntry;
  amount: number;
}

/**
 * Morphs to stack for one part. A wrestler's morph is measured from the base mesh, so it
 * replaces the female base in the same proportion as it is blended in.
 */
export function planUnifiedMorphs(
  state: Creator2UnifiedState,
  manifest: Pick<UnifiedManifest, "bodyMorphs" | "headMorphs">,
  target: "body" | "head",
): UnifiedMorphPick[] {
  const list = target === "body" ? manifest.bodyMorphs : manifest.headMorphs;
  const id = target === "body" ? state.bodyMorph : state.headMorph;
  const picked = id ? list.find((m) => m.id === id) : undefined;
  const amount = picked ? (target === "body" ? state.bodyAmount : state.headAmount) : 0;
  const out: UnifiedMorphPick[] = [];
  if (state.sex === "female") {
    const base = femaleBaseMorph(manifest, target);
    if (base && base !== picked && amount < 1) out.push({ entry: base, amount: 1 - amount });
    else if (base && base === picked) return [{ entry: base, amount: 1 }];
  }
  if (picked && amount > 0) out.push({ entry: picked, amount });
  return out;
}

/** The morph that turns the base mesh into the female base; heads may not have one. */
export function femaleBaseMorph(
  manifest: Pick<UnifiedManifest, "bodyMorphs" | "headMorphs">,
  target: "body" | "head",
): UnifiedMorphEntry | undefined {
  const list = target === "body" ? manifest.bodyMorphs : manifest.headMorphs;
  return list.find((m) => /female/i.test(m.id)) ?? (target === "body" ? list.find((m) => m.female) : undefined);
}

export interface UnifiedQuery {
  sex: UnifiedSex;
  hair?: string;
  hairline?: string;
  face?: string;
  facialHair?: string;
  bodyMorph?: string;
  headMorph?: string;
  tattoos: string[];
  clothing: string[];
  view?: string;
  cam?: "body" | "face";
  skin?: string;
  eyes?: string;
  hairColor?: string;
}

/** Read `?unified=female&hair=…&view=clay&cam=face&skin=86502f` for previews and Playwright. */
export function parseUnifiedQuery(search: string): UnifiedQuery | null {
  const q = new URLSearchParams(search);
  const sex = q.get("unified");
  if (sex !== "male" && sex !== "female") return null;
  const text = (k: string) => q.get(k) || undefined;
  const colour = (k: string) => {
    const v = `#${(q.get(k) ?? "").replace(/^#/, "")}`;
    return HEX.test(v) ? v.toLowerCase() : undefined;
  };
  const many = (k: string) => (q.get(k) ?? "").split(",").filter(Boolean);
  const cam = q.get("cam");
  return {
    sex,
    hair: text("hair"),
    hairline: text("hairline"),
    face: text("face"),
    facialHair: text("facialHair"),
    bodyMorph: text("bodyMorph"),
    headMorph: text("headMorph"),
    tattoos: many("tattoos"),
    clothing: many("clothing"),
    view: text("view"),
    cam: cam === "face" || cam === "body" ? cam : undefined,
    skin: colour("skin"),
    eyes: colour("eyes"),
    hairColor: colour("hairColor"),
  };
}

// ---------------------------------------------------------------------------
// GLB reading (vertex order and count are kept, unlike `parsePieceGlb`)
// ---------------------------------------------------------------------------

export type UnifiedSurface = "skin" | "eyes" | "teeth" | "part";

export interface UnifiedPrimitive extends Vpg2Primitive {
  surface: UnifiedSurface;
  /** The file has no weights for it. */
  unskinned: boolean;
}

export interface UnifiedParsedPiece extends Vpg2ParsedPiece {
  prims: UnifiedPrimitive[];
}

type Mat4 = number[];
const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      for (let k = 0; k < 4; k += 1) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    }
  }
  return o;
}

function localMatrix(n: { matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }): Mat4 {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

const transform = (m: Mat4, x: number, y: number, z: number, w: 0 | 1): Vec3 => [
  m[0] * x + m[4] * y + m[8] * z + m[12] * w,
  m[1] * x + m[5] * y + m[9] * z + m[13] * w,
  m[2] * x + m[6] * y + m[10] * z + m[14] * w,
];

/** Where a joint sits in mesh space: the point its inverse bind matrix sends to the origin. */
function jointHead(m: ArrayLike<number>): Vec3 {
  const at = (axis: number): number => {
    const o = axis * 4;
    const len = m[o] ** 2 + m[o + 1] ** 2 + m[o + 2] ** 2 || 1;
    return -(m[o] * m[12] + m[o + 1] * m[13] + m[o + 2] * m[14]) / len;
  };
  return [at(0), at(1), at(2)];
}

export function parseUnifiedGlb(u8: Uint8Array, kind: "base" | "part" = "base"): UnifiedParsedPiece {
  const glb = readGlb(u8);
  const { j } = glb;
  const parents = new Map<number, number>();
  j.nodes.forEach((n, i) => n.children?.forEach((c) => parents.set(c, i)));
  const world = (i: number): Mat4 => {
    const up = parents.get(i);
    return multiply(up == null ? IDENTITY : world(up), localMatrix(j.nodes[i]));
  };

  const joints: Record<string, Vec3> = {};
  const prims: UnifiedPrimitive[] = [];
  let skinned = false;

  j.nodes.forEach((node, nodeIndex) => {
    if (node.mesh == null) return;
    const mesh = j.meshes[node.mesh];
    const skin = node.skin != null ? j.skins?.[node.skin] : undefined;
    const lookup: number[] = [];
    if (skin) {
      const inverse = readAccessor(glb, skin.inverseBindMatrices);
      skin.joints.forEach((joint, i) => {
        const name = j.nodes[joint].name ?? "";
        const bone = VPG2_INDEX[name];
        if (bone == null) throw new Error(`"${name}" is not a VPG Rig 2.0 bone`);
        lookup.push(bone);
        joints[name] ??= jointHead(inverse.subarray(i * 16, i * 16 + 16));
      });
    }
    // glTF ignores the node transform of a skinned mesh.
    const place = skin ? IDENTITY : world(nodeIndex);

    for (const { attributes: A, indices, material } of mesh.primitives) {
      const at = readAccessor(glb, A.POSITION);
      const nv = at.length / 3;
      const names = `${node.name ?? ""} ${mesh.name ?? ""} ${j.materials?.[material]?.name ?? ""}`;
      const surface: UnifiedSurface =
        kind === "part" ? "part" : /eyes|eyeball/i.test(names) ? "eyes" : /teeth|tooth/i.test(names) ? "teeth" : "skin";
      const positions = new Float32Array(nv * 3);
      const normals = new Float32Array(nv * 3);
      const n = A.NORMAL != null ? readAccessor(glb, A.NORMAL) : null;
      for (let i = 0; i < at.length; i += 3) {
        positions.set(transform(place, at[i], at[i + 1], at[i + 2], 1), i);
        if (n) {
          const [x, y, z] = transform(place, n[i], n[i + 1], n[i + 2], 0);
          const l = Math.hypot(x, y, z) || 1;
          normals.set([x / l, y / l, z / l], i);
        }
      }
      const ix =
        indices != null ? Uint16Array.from(readAccessor(glb, indices)) : Uint16Array.from({ length: nv }, (_, i) => i);
      if (nv > 65535) throw new Error(`${mesh.name ?? "Mesh"} has more than 65535 vertices`);
      const prim: UnifiedPrimitive = {
        material: material ?? -1,
        positions,
        normals: n ? normals : recomputeUnifiedNormals(positions, ix),
        uvs: A.TEXCOORD_0 != null ? Float32Array.from(readAccessor(glb, A.TEXCOORD_0)) : new Float32Array(nv * 2),
        indices: ix,
        joints: new Uint8Array(nv * 4),
        weights: new Float32Array(nv * 4),
        colors: null,
        surface,
        unskinned: !(skin && A.JOINTS_0 != null && A.WEIGHTS_0 != null),
      };
      if (A.COLOR_0 != null) {
        const c = readAccessor(glb, A.COLOR_0);
        const width = c.length / nv;
        prim.colors = Float32Array.from({ length: nv * 4 }, (_, i) => (i % 4 < width ? c[(i >> 2) * width + (i % 4)] : 1));
      }
      if (prim.unskinned) {
        for (let v = 0; v < nv; v += 1) setWeights(prim, v, new Map([[VPG2_INDEX.Head, 1]]));
      } else {
        skinned = true;
        const J = readAccessor(glb, A.JOINTS_0);
        const W = readAccessor(glb, A.WEIGHTS_0);
        for (let v = 0; v < nv; v += 1) {
          const w = new Map<number, number>();
          for (let c = v * 4; c < v * 4 + 4; c += 1) {
            if (W[c] > 0) w.set(lookup[J[c]], (w.get(lookup[J[c]]) ?? 0) + W[c]);
          }
          if (!w.size) throw new Error(`${mesh.name ?? "Mesh"} vertex ${v} has no weights`);
          setWeights(prim, v, w);
        }
      }
      prims.push(prim);
    }
  });
  if (!prims.length) throw new Error("GLB has no mesh");
  // Stable sort: skin first, everything else in file order.
  prims.sort((a, b) => Number(a.surface !== "skin") - Number(b.surface !== "skin"));
  return { glb, skinned, joints, prims };
}

// ---------------------------------------------------------------------------
// Vertex maths
// ---------------------------------------------------------------------------

/** `base + delta * amount`. Pass the previous result as `basePositions` (and `out`) to stack morphs. */
export function applyVertexDeltaMorph(
  basePositions: Float32Array,
  deltas: ArrayLike<number>,
  amount: number,
  out: Float32Array = new Float32Array(basePositions.length),
): Float32Array {
  if (deltas.length !== basePositions.length || out.length !== basePositions.length) {
    throw new Error(`Morph covers ${deltas.length / 3} vertices, the mesh has ${basePositions.length / 3}`);
  }
  for (let i = 0; i < basePositions.length; i += 1) out[i] = basePositions[i] + deltas[i] * amount;
  return out;
}

/**
 * Smooth area-weighted normals. Vertices split by a UV seam share a normal; faces that
 * point the other way (two-sided cloth, closed lips) are kept apart.
 */
export function recomputeUnifiedNormals(positions: Float32Array, indices: Uint16Array | Uint32Array): Float32Array {
  const own = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const wx = positions[c] - positions[a];
    const wy = positions[c + 1] - positions[a + 1];
    const wz = positions[c + 2] - positions[a + 2];
    const n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
    for (const i of [a, b, c]) for (let k = 0; k < 3; k += 1) own[i + k] += n[k];
  }
  const groups = groupByPosition(positions);
  const out = new Float32Array(positions.length);
  for (const group of groups) {
    for (const v of group) {
      let x = 0;
      let y = 0;
      let z = 0;
      for (const u of group) {
        const dot = own[u * 3] * own[v * 3] + own[u * 3 + 1] * own[v * 3 + 1] + own[u * 3 + 2] * own[v * 3 + 2];
        if (dot < 0) continue;
        x += own[u * 3];
        y += own[u * 3 + 1];
        z += own[u * 3 + 2];
      }
      const l = Math.hypot(x, y, z);
      out.set(l ? [x / l, y / l, z / l] : [0, 1, 0], v * 3);
    }
  }
  return out;
}

function groupByPosition(p: Float32Array, among?: readonly number[]): number[][] {
  const by = new Map<string, number[]>();
  const add = (v: number) => {
    const key = `${Math.round(p[v * 3] * 1e5)},${Math.round(p[v * 3 + 1] * 1e5)},${Math.round(p[v * 3 + 2] * 1e5)}`;
    const list = by.get(key);
    if (list) list.push(v);
    else by.set(key, [v]);
  };
  if (among) among.forEach(add);
  else for (let v = 0; v < p.length / 3; v += 1) add(v);
  return [...by.values()];
}

const distance = (a: Float32Array, i: number, b: Float32Array, k: number): number =>
  Math.hypot(a[i * 3] - b[k * 3], a[i * 3 + 1] - b[k * 3 + 1], a[i * 3 + 2] - b[k * 3 + 2]);

function nearestOf(p: Float32Array, v: number, q: Float32Array, among: readonly number[]): number {
  let best = among[0];
  let far = Infinity;
  for (const u of among) {
    const d = distance(p, v, q, u);
    if (d < far) {
      far = d;
      best = u;
    }
  }
  return best;
}

/** Vertices of the body and the head that are one point of the neck ring. */
export interface CollarPoint {
  body: number[];
  head: number[];
}

/** Match both rings by position, since UV seams can split them into different vertex counts. */
export function pairNeckCollar(
  bodyPositions: Float32Array,
  bodyCollarIndices: readonly number[],
  headPositions: Float32Array,
  headCollarIndices: readonly number[],
): CollarPoint[] {
  const points = groupByPosition(bodyPositions, bodyCollarIndices).map((body): CollarPoint => ({ body, head: [] }));
  const of = new Map(points.flatMap((p) => p.body.map((v) => [v, p] as const)));
  for (const h of headCollarIndices) of.get(nearestOf(headPositions, h, bodyPositions, bodyCollarIndices))!.head.push(h);
  return points;
}

/**
 * Give both sides of the neck seam one shared normal, in place. Without `pairs` the two
 * index lists are matched entry by entry.
 */
export function weldSharedCollarNormals(
  bodyNormals: Float32Array,
  bodyCollarIndices: readonly number[],
  headNormals: Float32Array,
  headCollarIndices: readonly number[],
  pairs?: readonly CollarPoint[],
): void {
  if (!pairs && bodyCollarIndices.length !== headCollarIndices.length) {
    throw new Error("Neck rings of different lengths need explicit pairs");
  }
  const points = pairs ?? bodyCollarIndices.map((b, i) => ({ body: [b], head: [headCollarIndices[i]] }));
  for (const { body, head } of points) {
    if (!head.length) continue;
    const sum = [0, 0, 0];
    // Average each side first, so a UV-split vertex does not count twice.
    for (const [normals, list] of [[bodyNormals, body], [headNormals, head]] as const) {
      for (const v of list) for (let k = 0; k < 3; k += 1) sum[k] += normals[v * 3 + k] / list.length;
    }
    const l = Math.hypot(sum[0], sum[1], sum[2]);
    if (!l) continue;
    const n = sum.map((x) => x / l);
    for (const v of body) bodyNormals.set(n, v * 3);
    for (const v of head) headNormals.set(n, v * 3);
  }
}

/** Largest distance (metres) from any neck ring vertex to the other part's ring. */
export function computeNeckCollarMaxGap(
  bodyPositions: Float32Array,
  bodyCollarIndices: readonly number[],
  headPositions: Float32Array,
  headCollarIndices: readonly number[],
): number {
  if (!bodyCollarIndices.length || !headCollarIndices.length) return Infinity;
  let gap = 0;
  for (const h of headCollarIndices) {
    gap = Math.max(gap, distance(headPositions, h, bodyPositions, nearestOf(headPositions, h, bodyPositions, bodyCollarIndices)));
  }
  for (const b of bodyCollarIndices) {
    gap = Math.max(gap, distance(bodyPositions, b, headPositions, nearestOf(bodyPositions, b, headPositions, headCollarIndices)));
  }
  return gap;
}

export interface SurfaceBinding {
  neighbours: number;
  /** `neighbours` base vertices per garment vertex, with weights that add up to 1. */
  indices: Uint32Array;
  weights: Float32Array;
}

/** Tie every garment vertex to the skin vertices closest to it on the undeformed base mesh. */
export function bindMeshToSurface(
  garmentPositions: Float32Array,
  basePositions: Float32Array,
  kNearest = 4,
): SurfaceBinding {
  const nb = basePositions.length / 3;
  const ng = garmentPositions.length / 3;
  if (!nb) throw new Error("Cannot bind a garment to an empty mesh");
  const k = Math.max(1, Math.min(Math.floor(kNearest), nb));
  const indices = new Uint32Array(ng * k);
  const weights = new Float32Array(ng * k);
  const near = new Float64Array(k);
  const who = new Uint32Array(k);
  for (let g = 0; g < ng; g += 1) {
    near.fill(Infinity);
    const x = garmentPositions[g * 3];
    const y = garmentPositions[g * 3 + 1];
    const z = garmentPositions[g * 3 + 2];
    for (let b = 0; b < nb; b += 1) {
      const d =
        (basePositions[b * 3] - x) ** 2 + (basePositions[b * 3 + 1] - y) ** 2 + (basePositions[b * 3 + 2] - z) ** 2;
      if (d >= near[k - 1]) continue;
      let at = k - 1;
      while (at > 0 && near[at - 1] > d) {
        near[at] = near[at - 1];
        who[at] = who[at - 1];
        at -= 1;
      }
      near[at] = d;
      who[at] = b;
    }
    let sum = 0;
    for (let c = 0; c < k; c += 1) sum += 1 / (near[c] + 1e-10);
    for (let c = 0; c < k; c += 1) {
      indices[g * k + c] = who[c];
      weights[g * k + c] = 1 / (near[c] + 1e-10) / sum;
    }
  }
  return { neighbours: k, indices, weights };
}

/** Move a bound garment by what its skin moved (`baseDeltaPositions` = deformed - base). */
export function deformBoundMesh(
  garmentBasePositions: Float32Array,
  binding: SurfaceBinding,
  baseDeltaPositions: ArrayLike<number>,
): Float32Array {
  const out = new Float32Array(garmentBasePositions);
  const { neighbours: k, indices, weights } = binding;
  for (let g = 0; g < out.length / 3; g += 1) {
    for (let c = g * k; c < g * k + k; c += 1) {
      const b = indices[c] * 3;
      for (let a = 0; a < 3; a += 1) out[g * 3 + a] += baseDeltaPositions[b + a] * weights[c];
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

export interface UnifiedAppliedMorph {
  delta: UnifiedMorphDelta;
  amount: number;
}

export interface UnifiedAttachment {
  src: UnifiedParsedPiece;
  target: "body" | "head";
}

export interface UnifiedAssembleInput {
  manifest: Pick<UnifiedManifest, "neckCollar" | "femaleRig">;
  body: UnifiedParsedPiece;
  head: UnifiedParsedPiece;
  attachments?: readonly UnifiedAttachment[];
  bodyMorphs?: readonly UnifiedAppliedMorph[];
  headMorphs?: readonly UnifiedAppliedMorph[];
  /** Optional fine-tuning sliders, applied on top of the morphs. */
  bodySliders?: Creator2BodyMorph;
  headSliders?: Creator2HeadMorph;
  height?: number;
  bulk?: number;
}

/** `pieces` are the body, the head, then the attachments in the order given. */
export interface UnifiedAssembledRig extends Vpg2AssembledRig {
  female: boolean;
  /** Neck seam gap in metres, in the files and after all morphs. */
  baseCollarGap: number;
  collarGap: number;
}

interface FlatPiece {
  positions: Float32Array;
  skinCount: number;
}

const flats = new WeakMap<UnifiedParsedPiece, FlatPiece>();
const bindings = new WeakMap<Float32Array, { base: Float32Array; binding: SurfaceBinding }>();
const restNormals = new WeakMap<Float32Array, Float32Array>();

function flatten(piece: UnifiedParsedPiece): FlatPiece {
  let flat = flats.get(piece);
  if (!flat) {
    const positions = new Float32Array(piece.prims.reduce((n, p) => n + p.positions.length, 0));
    let at = 0;
    let skinCount = 0;
    for (const p of piece.prims) {
      positions.set(p.positions, at);
      at += p.positions.length;
      if (p.surface === "skin") skinCount += p.positions.length / 3;
    }
    flat = { positions, skinCount };
    flats.set(piece, flat);
  }
  return flat;
}

function bindingFor(garment: Float32Array, base: Float32Array, k?: number): SurfaceBinding {
  const cached = bindings.get(garment);
  if (cached && cached.base === base) return cached.binding;
  const binding = bindMeshToSurface(garment, base, k);
  bindings.set(garment, { base, binding });
  return binding;
}

/** Turn the authored normals by as much as the surface turned, so hard edges survive a morph. */
function followNormals(rest: UnifiedPrimitive, positions: Float32Array): Float32Array {
  let before = restNormals.get(rest.positions);
  if (!before) {
    before = recomputeUnifiedNormals(rest.positions, rest.indices);
    restNormals.set(rest.positions, before);
  }
  const after = recomputeUnifiedNormals(positions, rest.indices);
  const out = new Float32Array(after.length);
  for (let i = 0; i < out.length; i += 3) {
    const x = rest.normals[i] + after[i] - before[i];
    const y = rest.normals[i + 1] + after[i + 1] - before[i + 1];
    const z = rest.normals[i + 2] + after[i + 2] - before[i + 2];
    const l = Math.hypot(x, y, z);
    out.set(l > 0.05 ? [x / l, y / l, z / l] : after.subarray(i, i + 3), i);
  }
  return out;
}

/** Copies of the primitives whose positions are windows into one flat array. */
function windows(piece: UnifiedParsedPiece, flat: Float32Array): UnifiedPrimitive[] {
  let at = 0;
  return piece.prims.map((p) => {
    const positions = flat.subarray(at, at + p.positions.length);
    at += p.positions.length;
    return { ...p, positions, joints: p.joints.slice(), weights: p.weights.slice() };
  });
}

function morphPiece(piece: UnifiedParsedPiece, morphs: readonly UnifiedAppliedMorph[]): Float32Array {
  const base = flatten(piece);
  const out = base.positions.slice();
  const count = out.length / 3;
  for (const { delta, amount } of morphs) {
    if (delta.vertexCount === count) {
      applyVertexDeltaMorph(out, delta.deltas, amount, out);
    } else if (delta.vertexCount === base.skinCount) {
      const skin = out.subarray(0, base.skinCount * 3);
      applyVertexDeltaMorph(skin, delta.deltas, amount, skin);
      const baseSkin = skinOf(piece);
      const moved = Float32Array.from({ length: baseSkin.length }, (_, i) => delta.deltas[i] * amount);
      let at = 0;
      for (const p of piece.prims) {
        if (p.surface !== "skin") {
          const still = out.slice(at, at + p.positions.length);
          out.set(deformBoundMesh(still, bindingFor(p.positions, baseSkin, 12), moved), at);
        }
        at += p.positions.length;
      }
    } else {
      throw new Error(
        `Morph ${delta.id} has ${delta.vertexCount} vertices; the ${delta.target} has ${count} (${base.skinCount} skin)`,
      );
    }
  }
  return out;
}

const skins = new WeakMap<UnifiedParsedPiece, Float32Array>();
/** The undeformed skin alone. The same array every time, so bindings to it can be cached. */
function skinOf(piece: UnifiedParsedPiece): Float32Array {
  let skin = skins.get(piece);
  if (!skin) {
    const flat = flatten(piece);
    skin = flat.positions.subarray(0, flat.skinCount * 3);
    skins.set(piece, skin);
  }
  return skin;
}

const minus = (a: Float32Array, b: Float32Array): Float32Array => a.map((x, i) => x - b[i]);

/** How far up the neck (metres) the head adapts to a collar that changed shape. */
const COLLAR_FADE = 0.07;

/**
 * Set the head on the morphed body. A head morph may be authored in place on its own body
 * (its ring then already moved with it) or with the ring locked; either way only the
 * difference between the two rings is carried over. The head moves by the average of that,
 * and the lower neck takes up the rest. Ring vertices end exactly where the body's do, so a
 * closed seam stays closed. Returns the average difference and the average body movement.
 */
function carryHead(
  head: Float32Array,
  headBase: Float32Array,
  bodyDelta: Float32Array,
  collar: readonly CollarPoint[],
): { lift: Vec3; ring: Vec3 } {
  const points = collar.filter((p) => p.head.length);
  const mean: Vec3 = [0, 0, 0];
  const bodyMean: Vec3 = [0, 0, 0];
  const missing = ({ body: [b], head: [h] }: CollarPoint, k: number) =>
    bodyDelta[b * 3 + k] - (head[h * 3 + k] - headBase[h * 3 + k]);
  for (const p of points) {
    for (let k = 0; k < 3; k += 1) {
      mean[k] += missing(p, k) / points.length;
      bodyMean[k] += bodyDelta[p.body[0] * 3 + k] / points.length;
    }
  }
  const ring = Float32Array.from(points.flatMap(({ head: [h] }) => [...headBase.subarray(h * 3, h * 3 + 3)]));
  const rest = Float32Array.from(points.flatMap((p) => [0, 1, 2].map((k) => missing(p, k) - mean[k])));
  const uneven = rest.some((x) => Math.abs(x) > 1e-7);
  let low = Infinity;
  let high = -Infinity;
  for (let i = 1; i < ring.length; i += 3) {
    low = Math.min(low, ring[i]);
    high = Math.max(high, ring[i]);
  }
  for (let v = 0; v < head.length / 3; v += 1) {
    for (let k = 0; k < 3; k += 1) head[v * 3 + k] += mean[k];
    const y = headBase[v * 3 + 1];
    if (!uneven || y > high + COLLAR_FADE) continue;
    const t = Math.min(1, Math.max(0, (y - low) / (high + COLLAR_FADE - low)));
    const fade = 1 - t * t * (3 - 2 * t);
    const near = bindMeshToSurface(headBase.subarray(v * 3, v * 3 + 3), ring, 3);
    head.set(deformBoundMesh(head.subarray(v * 3, v * 3 + 3), near, rest.map((x) => x * fade)), v * 3);
  }
  for (const { body, head: list } of points) {
    for (const h of list) for (let k = 0; k < 3; k += 1) head[h * 3 + k] = headBase[h * 3 + k] + bodyDelta[body[0] * 3 + k];
  }
  return { lift: mean, ring: bodyMean };
}

function moveBreastWeights(p: Vpg2Primitive): void {
  for (let v = 0; v < p.weights.length / 4; v += 1) {
    const w = new Map<number, number>();
    let found = false;
    for (let c = v * 4; c < v * 4 + 4; c += 1) {
      if (!p.weights[c]) continue;
      const breast = p.joints[c] >= VPG2_TEMPLATE.length;
      found ||= breast;
      const bone = breast ? VPG2_INDEX.spine_03 : p.joints[c];
      w.set(bone, (w.get(bone) ?? 0) + p.weights[c]);
    }
    if (found) setWeights(p, v, w);
  }
}

const hasBreastWeights = (p: Vpg2Primitive): boolean =>
  p.joints.some((bone, c) => bone >= VPG2_TEMPLATE.length && p.weights[c] > 0);

/** Weights for a garment that came without any, taken from the skin it lies on. */
function borrowWeights(p: Vpg2Primitive, binding: SurfaceBinding, skin: readonly Vpg2Primitive[]): void {
  const at = (v: number): [Vpg2Primitive, number] => {
    for (const s of skin) {
      if (v < s.positions.length / 3) return [s, v];
      v -= s.positions.length / 3;
    }
    throw new Error("Garment is bound to a missing vertex");
  };
  const k = binding.neighbours;
  for (let g = 0; g < p.positions.length / 3; g += 1) {
    const w = new Map<number, number>();
    for (let c = g * k; c < g * k + k; c += 1) {
      const [s, v] = at(binding.indices[c]);
      for (let i = v * 4; i < v * 4 + 4; i += 1) {
        if (s.weights[i]) w.set(s.joints[i], (w.get(s.joints[i]) ?? 0) + s.weights[i] * binding.weights[c]);
      }
    }
    setWeights(p, g, w);
  }
}

/** Whether the morphs add up to a female body, which needs the 73-bone rig. */
export function isFemaleBuild(morphs: readonly UnifiedAppliedMorph[]): boolean {
  return morphs.reduce((sum, m) => sum + (m.delta.female ? m.amount : 0), 0) >= 0.5;
}

export function assembleUnifiedRig(input: UnifiedAssembleInput): UnifiedAssembledRig {
  const { manifest, body, head, attachments = [], bodyMorphs = [], headMorphs = [], height = 1, bulk = 1 } = input;
  if (!body.skinned) throw new Error("The unified base body has no VPG Rig 2.0 skin");
  const bodyBase = flatten(body).positions;
  const headBase = flatten(head).positions;
  const { bodyVertexIndices, headVertexIndices } = manifest.neckCollar;
  const outside = (list: readonly number[], count: number) => list.some((v) => v >= count);
  if (outside(bodyVertexIndices, bodyBase.length / 3) || outside(headVertexIndices, headBase.length / 3)) {
    throw new Error("Unified manifest: neckCollar names vertices the meshes do not have");
  }
  const collar = pairNeckCollar(bodyBase, bodyVertexIndices, headBase, headVertexIndices);
  const female = isFemaleBuild(bodyMorphs);

  // Joints, moved by the morphs
  const N: Record<string, Vec3> = {};
  for (const b of VPG2_TEMPLATE) N[b.name] = [...(body.joints[b.name] ?? head.joints[b.name] ?? b.head)] as Vec3;
  const plus = (a: Vec3, d: Readonly<Vec3>, k = 1): Vec3 => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
  /** Total offset the morphs give a joint, or null when none of them names it. */
  const offset = (morphs: readonly UnifiedAppliedMorph[], name: string): Vec3 | null =>
    morphs.reduce<Vec3 | null>((sum, { delta, amount }) => {
      const d = delta.boneHeadDeltas?.[name];
      return d ? plus(sum ?? [0, 0, 0], d, amount) : sum;
    }, null);
  const baseHeadJoint = N.Head;
  const baseNeckJoint = N.neck_01;

  // Head shape first, in the base pose: its sliders are placed relative to the base neck
  const headFlat = morphPiece(head, headMorphs);
  const headPrims = windows(head, headFlat);
  if (input.headSliders && isHeadMorphActive(input.headSliders)) {
    applyHeadMorph(headPrims, headPrims, N, { ...input.headSliders, shapeSrc: null, shapeAmount: 0 });
  }

  // Body
  for (const name of Object.keys(N)) N[name] = plus(N[name], offset(bodyMorphs, name) ?? [0, 0, 0]);
  const bodyFlat = morphPiece(body, bodyMorphs);
  const bodyPrims = windows(body, bodyFlat);
  if (input.bodySliders) {
    // The female build is a morph here, never the slider.
    const sliders = { ...input.bodySliders, shapeSrc: null, shapeAmount: 0, feminine: 0 };
    if (isBodyMorphActive(sliders)) applyBodyMorph(bodyPrims, N, sliders);
  }
  const bodyDelta = minus(bodyFlat, bodyBase);
  const { lift, ring } = carryHead(headFlat, headBase, bodyDelta, collar);
  // Both files may name these two joints, for the same movement: the skull follows the head
  // morph first, the neck the body morph.
  const headOwn = (name: string): Vec3 | null => {
    const d = offset(headMorphs, name);
    return d && plus(d, lift);
  };
  N.Head = plus(baseHeadJoint, headOwn("Head") ?? offset(bodyMorphs, "Head") ?? ring);
  N.neck_01 = plus(baseNeckJoint, offset(bodyMorphs, "neck_01") ?? headOwn("neck_01") ?? ring);

  // Garments follow the skin
  const bodySkin = skinOf(body);
  const headSkin = skinOf(head);
  const headDelta = minus(headFlat, headBase);
  const moved = (delta: Float32Array) => delta.some((x) => x !== 0);
  const extras = attachments.map(({ src, target }) => {
    const base = target === "body" ? bodySkin : headSkin;
    const delta = target === "body" ? bodyDelta : headDelta;
    return src.prims.map((p): UnifiedPrimitive => {
      const still = !moved(delta);
      const borrow = p.unskinned && target === "body";
      const binding = still && !borrow ? null : bindingFor(p.positions, base);
      const out = {
        ...p,
        positions: still ? p.positions.slice() : deformBoundMesh(p.positions, binding!, delta),
        joints: p.joints.slice(),
        weights: p.weights.slice(),
      };
      if (borrow) borrowWeights(out, binding!, bodyPrims.filter((s) => s.surface === "skin"));
      return out;
    });
  });

  // Normals
  const bodyNormals = new Float32Array(bodyFlat.length);
  const headNormals = new Float32Array(headFlat.length);
  const shade = (piece: UnifiedParsedPiece, prims: UnifiedPrimitive[], into: Float32Array) => {
    let at = 0;
    prims.forEach((p, i) => {
      into.set(followNormals(piece.prims[i], p.positions), at);
      p.normals = into.subarray(at, at + p.positions.length);
      at += p.positions.length;
    });
  };
  shade(body, bodyPrims, bodyNormals);
  shade(head, headPrims, headNormals);
  weldSharedCollarNormals(bodyNormals, bodyVertexIndices, headNormals, headVertexIndices, collar);
  extras.forEach((prims, a) => {
    prims.forEach((p, i) => {
      p.normals = followNormals(attachments[a].src.prims[i], p.positions);
    });
  });

  // Female rig
  const pieces = [bodyPrims, headPrims, ...extras];
  let bones: ReturnType<typeof breastBones> = [];
  if (female) {
    const lead = bodyMorphs.reduce<UnifiedAppliedMorph | null>(
      (best, m) => (m.delta.female && m.delta.breastHeads && m.amount > (best?.amount ?? 0) ? m : best),
      null,
    );
    const at = lead?.delta.breastHeads ?? manifest.femaleRig;
    bones = breastBones([...at.breast_l], [...at.breast_r]);
    let top = 0;
    for (let i = 1; i < headFlat.length; i += 3) top = Math.max(top, headFlat[i]);
    const chest = pieces
      .filter((_, i) => i === 0 || (i > 1 && attachments[i - 2].target === "body"))
      .flat()
      .filter((p) => !hasBreastWeights(p));
    skinBreasts(chest, [at.breast_l[0], at.breast_l[1], at.breast_l[2] + BREAST_LENGTH], top);
  } else {
    pieces.flat().forEach(moveBreastWeights);
  }

  // WIDTH slider: `scale` below covers all three axes, so only the difference goes here
  const wide = bulk / height;
  if (wide !== 1) {
    for (const p of pieces.flat()) {
      for (let i = 0; i < p.positions.length; i += 3) {
        p.positions[i] *= wide;
        p.positions[i + 2] *= wide;
        const y = p.normals[i + 1] * wide;
        const l = Math.hypot(p.normals[i], y, p.normals[i + 2]) || 1;
        p.normals.set([p.normals[i] / l, y / l, p.normals[i + 2] / l], i);
      }
    }
    for (const at of [...Object.values(N), ...bones.map((b) => b.head)]) {
      at[0] *= wide;
      at[2] *= wide;
    }
  }

  return {
    bones: buildSkeleton(N, bones),
    pieces,
    scale: height,
    female,
    baseCollarGap: computeNeckCollarMaxGap(bodyBase, bodyVertexIndices, headBase, headVertexIndices),
    collarGap: computeNeckCollarMaxGap(bodyFlat, bodyVertexIndices, headFlat, headVertexIndices),
  };
}
