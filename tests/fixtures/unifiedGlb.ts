import { VPG2_TEMPLATE, type Vec3 } from "@/content/creator2Rig";
import type { UnifiedManifest } from "@/content/creator2Unified";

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
