import { VPG2_TEMPLATE, type Vec3 } from "@/content/creator2Rig";
import {
  UNIFIED_SLIDER_KEYS,
  type SliderBasisChannel,
  type UnifiedManifest,
  type UnifiedSliderBasisManifest,
  type UnifiedSliderKey,
} from "@/content/creator2Unified";

export interface FixturePrim {
  /** Node, mesh and material name. */
  name: string;
  positions: number[];
  indices: number[];
  uvs?: number[];
  /** Bone name per vertex; leave out for an unskinned mesh. */
  bones?: string[];
  translation?: Vec3;
}

const BREASTS = [
  ["breast_l", [0.08, 1.25, 0.03]],
  ["breast_r", [-0.08, 1.25, 0.03]],
] as const;

/** Write a small GLB the way Blender does: one mesh node per part, all on one VPG Rig 2.0 skin. */
export function writeGlb(prims: FixturePrim[], { breasts = false } = {}): Uint8Array {
  const heads: Array<readonly [string, readonly number[]]> = VPG2_TEMPLATE.map((b) => [b.name, b.head] as const);
  if (breasts) heads.push(...BREASTS);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  const add = (d: Float32Array | Uint16Array | Uint8Array, type: string, width: number) => {
    const bytes = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
    padded.set(bytes);
    bufferViews.push({ buffer: 0, byteOffset: size, byteLength: bytes.length });
    chunks.push(padded);
    size += padded.length;
    const componentType = d instanceof Float32Array ? 5126 : d instanceof Uint16Array ? 5123 : 5121;
    accessors.push({ bufferView: bufferViews.length - 1, componentType, count: d.length / width, type });
    return accessors.length - 1;
  };
  const skinned = prims.some((p) => p.bones);
  const nodes: object[] = skinned ? heads.map(([name]) => ({ name })) : [];
  const meshes: object[] = [];
  for (const p of prims) {
    const nv = p.positions.length / 3;
    const attributes: Record<string, number> = {
      POSITION: add(Float32Array.from(p.positions), "VEC3", 3),
      TEXCOORD_0: add(Float32Array.from(p.uvs ?? new Array(nv * 2).fill(0)), "VEC2", 2),
    };
    if (p.bones) {
      const at = p.bones.map((name) => heads.findIndex(([n]) => n === name));
      attributes.JOINTS_0 = add(Uint8Array.from(at.flatMap((b) => [b, 0, 0, 0])), "VEC4", 4);
      attributes.WEIGHTS_0 = add(Float32Array.from(at.flatMap(() => [1, 0, 0, 0])), "VEC4", 4);
    }
    meshes.push({
      name: p.name,
      primitives: [{ attributes, indices: add(Uint16Array.from(p.indices), "SCALAR", 1), material: meshes.length }],
    });
    nodes.push({
      name: p.name,
      mesh: meshes.length - 1,
      ...(p.bones ? { skin: 0 } : {}),
      ...(p.translation ? { translation: p.translation } : {}),
    });
  }
  const skins = skinned
    ? [{
        joints: heads.map((_, i) => i),
        inverseBindMatrices: add(
          Float32Array.from(heads.flatMap(([, [x, y, z]]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1])),
          "MAT4",
          16,
        ),
      }]
    : [];
  const json = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: "2.0" },
      nodes,
      meshes,
      skins,
      materials: prims.map((p) => ({ name: p.name })),
      accessors,
      bufferViews,
      buffers: [{ byteLength: size }],
    }),
  );
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const out = new Uint8Array(28 + jsonLength + size).fill(32);
  const v = new DataView(out.buffer);
  [0x46546c67, 2, out.length, jsonLength, 0x4e4f534a].forEach((x, i) => v.setUint32(i * 4, x, true));
  out.set(json, 20);
  v.setUint32(20 + jsonLength, size, true);
  v.setUint32(24 + jsonLength, 0x004e4942, true);
  let at = 28 + jsonLength;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

interface Tube {
  positions: number[];
  indices: number[];
  /** Vertices of the first and last ring. */
  first: number[];
  last: number[];
}

/** An open tube around the Y axis. `seam` repeats the first column, as a UV seam does. */
export function tube(rings: Array<[y: number, radius: number]>, sides: number, { seam = false, turn = 0 } = {}): Tube {
  const columns = sides + Number(seam);
  const positions = rings.flatMap(([y, r]) =>
    Array.from({ length: columns }, (_, c) => {
      const a = (((c + turn) % sides) / sides) * Math.PI * 2;
      return [Math.sin(a) * r, y, Math.cos(a) * r];
    }).flat(),
  );
  const indices: number[] = [];
  for (let k = 0; k + 1 < rings.length; k += 1) {
    for (let c = 0; c < sides; c += 1) {
      const a = k * columns + c;
      const b = k * columns + ((c + 1) % columns);
      indices.push(a, b, a + columns, b, b + columns, a + columns);
    }
  }
  const ring = (k: number) => Array.from({ length: columns }, (_, c) => k * columns + c);
  return { positions, indices, first: ring(0), last: ring(rings.length - 1) };
}

/** A stick-figure stand-in for the unified base meshes: a trunk with a neck, and a head with eyes and teeth. */
export function unifiedFixture() {
  const trunk = tube([[0, 0.12], [0.5, 0.14], [0.95, 0.16], [1.15, 0.13], [1.3, 0.17], [1.42, 0.1], [1.5, 0.06]], 16, { seam: true });
  const boneAt = (y: number) => (y > 1.45 ? "neck_01" : y > 1.2 ? "spine_03" : y > 0.9 ? "pelvis" : "calf_l");
  // The head's ring starts at another column and has no UV seam, so its vertex order differs.
  const skull = tube([[1.5, 0.06], [1.56, 0.07], [1.62, 0.09], [1.7, 0.1], [1.78, 0.03]], 16, { turn: 5 });
  const quad = (y: number, z: number) => [-0.03, y, z, 0.03, y, z, 0.03, y + 0.01, z, -0.03, y + 0.01, z];
  const ys = (p: number[]) => p.filter((_, i) => i % 3 === 1);
  const body = writeGlb([
    { name: "UnifiedBody", positions: trunk.positions, indices: trunk.indices, bones: ys(trunk.positions).map(boneAt) },
  ]);
  const face = (name: string, y: number): FixturePrim => ({
    name,
    positions: quad(y, 0.09),
    indices: [0, 1, 2, 0, 2, 3],
    bones: new Array(4).fill("Head"),
  });
  const head = writeGlb([
    face("UnifiedEyes", 1.68),
    {
      name: "UnifiedHead",
      positions: skull.positions,
      indices: skull.indices,
      bones: ys(skull.positions).map((y) => (y < 1.55 ? "neck_01" : "Head")),
    },
    face("UnifiedTeeth", 1.62),
  ]);
  const manifest: UnifiedManifest = {
    version: 1,
    baseBody: "base_body.glb",
    baseHead: "base_head.glb",
    textures: {
      bodySkin: "textures/base_body_skin.png",
      headSkin: "textures/base_head_skin.png",
      eyes: "textures/base_eyes.png",
      teeth: "textures/base_teeth.png",
    },
    neckCollar: { bodyVertexIndices: trunk.last, headVertexIndices: skull.first },
    femaleRig: { breast_l: [0.08, 1.25, 0.03], breast_r: [-0.08, 1.25, 0.03] },
    bodyMorphs: [
      { id: "female", label: "Female", file: "morphs/body/female.json", female: true },
      { id: "2010_Taker", label: "Undertaker", file: "morphs/body/2010_Taker.json" },
      { id: "2010_Eve", label: "Eve", file: "morphs/body/2010_Eve.json", female: true },
    ],
    headMorphs: [{ id: "2010_Taker", label: "Undertaker", file: "morphs/head/2010_Taker.json" }],
    hairMeshes: [{ id: "sample_short_hair", label: "Short Hair", file: "hair/sample_short_hair.glb" }],
    clothingLayers: [
      { id: "gloves_a", label: "Gloves", category: "gloves", file: "clothing/gloves_a.png", dyeable: true },
      { id: "singlet_a", label: "Singlet", category: "ring_attire", file: "clothing/singlet_a.png", dyeable: true },
    ],
    clothingMeshes: [{ id: "cargo", label: "Cargo Pants", category: "ring_attire", file: "clothing/cargo.glb", target: "body" }],
    faces: [{ id: "2010_Taker", label: "Undertaker", file: "faces/2010_Taker.png" }],
    facialHair: [{ id: "goatee", label: "Goatee", file: "facial_hair/goatee.png" }],
    hairlines: [{ id: "buzz", label: "Buzz Cut", file: "hairlines/buzz.png" }],
    tattoos: [{ id: "sleeve", label: "Sleeve", region: "arm", file: "tattoos/sleeve.png" }],
  };
  return { body, head, manifest };
}

type Field = (x: number, y: number, z: number) => Vec3;

export interface FixtureSlider extends Omit<SliderBasisChannel, "posOffset" | "negOffset" | "femalePosOffset" | "femaleNegOffset"> {
  pos: Field;
  neg?: Field;
  femalePos?: Field;
  femaleNeg?: Field;
}

/** Write a slider descriptor and its .bin file as the Blender export does, from displacement fields. */
export function writeSliderBasis(
  target: "body" | "head",
  positions: ArrayLike<number>,
  sliders: Partial<Record<UnifiedSliderKey, FixtureSlider>>,
  scale = target === "body" ? 0.00005 : 0.00001,
): { json: UnifiedSliderBasisManifest; bin: Uint8Array } {
  const values: number[] = [];
  const add = (field: Field): number => {
    const at = values.length * 2;
    for (let i = 0; i < positions.length; i += 3) {
      values.push(...field(positions[i], positions[i + 1], positions[i + 2]).map((d) => Math.round(d / scale)));
    }
    return at;
  };
  const channels: Record<string, SliderBasisChannel> = {};
  for (const [key, { pos, neg, femalePos, femaleNeg, ...rest }] of Object.entries(sliders)) {
    channels[key] = {
      posOffset: add(pos),
      ...(neg ? { negOffset: add(neg) } : {}),
      ...(femalePos ? { femalePosOffset: add(femalePos) } : {}),
      ...(femaleNeg ? { femaleNegOffset: add(femaleNeg) } : {}),
      ...rest,
    };
  }
  const bin = new Uint8Array(values.length * 2);
  const view = new DataView(bin.buffer);
  values.forEach((v, i) => {
    if (Math.abs(v) > 32767) throw new Error(`${v} does not fit an Int16; use a larger scale`);
    view.setInt16(i * 2, v, true);
  });
  const json = {
    version: 1,
    target,
    vertexCount: positions.length / 3,
    scale,
    binFile: `morphs/sliders/${target}_sliders.bin`,
    sliders: channels,
  };
  return { json, bin };
}

const lift = (from: number, to: number, by: number) => (y: number) => by * Math.min(1, Math.max(0, (y - from) / (to - from)));

/** Plausible sliders for a body about 1.5 m to the neck; also fits the shipped base mesh. */
export function bodySliderFixture(positions: ArrayLike<number>, collarY = 1.5) {
  const grow = (from: number, by: number): FixtureSlider => {
    const up = lift(0, from, by);
    return {
      pos: (_x, y) => [0, up(y), 0],
      bonePos: Object.fromEntries(
        VPG2_TEMPLATE.filter((b) => b.head[1] > 0.01).map((b) => [b.name, [0, up(b.head[1]), 0] as Vec3]),
      ),
    };
  };
  const neck = lift(collarY - 0.1, collarY, 1);
  const chest = (y: number) => Math.max(0, 1 - Math.abs(y - 1.3) / 0.15);
  return writeSliderBasis("body", positions, {
    height: { ...grow(collarY, 0.22), neg: (_x, y) => [0, -0.35 * (y / collarY), 0] },
    // Lengthens downwards, so the feet leave the floor until they are put back on it
    legsHeight: { pos: (_x, y) => [0, y < 0.9 ? -0.12 * (1 - y / 0.9) : 0, 0] },
    feetHeight: { pos: (_x, y) => [0, y < 0.1 ? -0.02 : 0, 0] },
    abdomenHeight: grow(1.1, 0.06),
    neckHeight: { pos: (_x, y) => [0, 0.04 * neck(y), 0] },
    neckWidth: { pos: (x, y) => [x * 0.35 * neck(y), 0, 0] },
    neckDepth: { pos: (_x, y, z) => [0, 0, z * 0.35 * neck(y) + 0.01 * neck(y)] },
    waistWidth: { pos: (x, y) => [x * Math.max(0, 1 - Math.abs(y - 1) / 0.3) * 0.4, 0, 0] },
    chestDepth: {
      pos: (_x, y) => [0, 0, 0.03 * chest(y)],
      femalePos: (_x, y) => [0, 0, 0.06 * chest(y)],
      femaleBonePos: { breast_l: [0, 0, 0.05], breast_r: [0, 0, 0.05] },
    },
  });
}

export function headSliderFixture(positions: ArrayLike<number>) {
  const still: Field = () => [0, 0, 0];
  const eye = (over: Partial<NonNullable<SliderBasisChannel["eyePos"]>>) => ({
    left: [0, 0, 0] as Vec3,
    right: [0, 0, 0] as Vec3,
    scale: [0, 0, 0] as Vec3,
    rotZ: 0,
    ...over,
  });
  return writeSliderBasis("head", positions, {
    headHeight: { pos: (_x, y) => [0, lift(1.6, 1.75, 0.03)(y), 0] },
    eyeSize: { pos: still, eyePos: eye({ scale: [0.4, 0.4, 0.4] }), eyeNeg: eye({ scale: [-0.3, -0.3, -0.3] }) },
    eyeXAxis: { pos: still, eyePos: eye({ left: [0.01, 0, 0], right: [-0.01, 0, 0] }) },
    eyeYAxis: { pos: still, eyePos: eye({ left: [0, 0.01, 0], right: [0, 0.01, 0] }) },
    eyeAngle: { pos: still, eyePos: eye({ rotZ: 0.2 }) },
    mouthHeight: { pos: still, teethPos: [0, 0.008, 0] },
    jawHeight: { pos: still, teethPos: [0, 0.004, 0], teethNeg: [0, -0.012, 0] },
  });
}

/** One entry in each Phase 1.5 list, on top of `unifiedFixture().manifest`. */
export function expandedManifest(manifest: UnifiedManifest): UnifiedManifest {
  const entry = (id: string, file: string) => ({ id, label: id, file });
  return {
    ...manifest,
    textures: {
      ...manifest.textures,
      bodySkinFemale: "textures/female.png",
      bodySkinSoft: "textures/soft.png",
      bodySkinRipped: "textures/ripped.png",
      bodySkinFemaleSoft: "textures/female_soft.png",
      bodySkinFemaleRipped: "textures/female_ripped.png",
      lipMask: "textures/lip_mask.png",
    },
    sliders: { body: "morphs/sliders/body_sliders.json", head: "morphs/sliders/head_sliders.json" },
    clothingLayers: [
      ...manifest.clothingLayers,
      { ...entry("trunks_black_classic", "clothing/trunks.png"), category: "ring_attire" },
      { ...entry("female_base_attire", "clothing/two_piece.png"), category: "ring_attire" },
      { ...entry("robe_paint", "clothing/robe.png"), category: "entrance_attire" },
    ],
    eyeTypes: [entry("cat", "eyes/cat.png")],
    eyelashes: [entry("long", "lashes/long.png")],
    eyebrows: [entry("brows_natural", "brows/natural.png")],
    makeup: [{ ...entry("smoky", "makeup/smoky.png"), dyeable: false }],
    facepaint: [{ ...entry("warrior", "facepaint/warrior.png"), dyeable: true }],
    frontHairMeshes: [entry("bangs", "hair/bangs.glb")],
    entranceProps: [{ ...entry("belt", "props/belt.glb"), bone: "pelvis", offset: [0, 0.1, 0], rotation: [0, 0, 0], scale: 1 }],
    rosterPresets: [entry("jeff", "roster_presets/jeff.json")],
  };
}

export const allSliders = (value: number): Record<UnifiedSliderKey, number> =>
  Object.fromEntries(UNIFIED_SLIDER_KEYS.map((k) => [k, value])) as Record<UnifiedSliderKey, number>;
