/**
 * Minimal glTF 2.0 binary (.glb) mesh reader for the HD Character Creator parts.
 *
 * The HD parts (`public/assets/characters/creator/meshes-hd/`, written by
 * scripts/blender/build_hd_creator_parts.py) are skinned meshes on VPG Rig 2.0.
 * Reading their accessors directly keeps the per-vertex joint indices exactly as
 * written (the 71 VPG Rig 2.0 joint indices), with no scene graph, skeleton or
 * coordinate conversion in between, and keeps this module free of Babylon so it
 * can be unit-tested in Node.
 */

export interface GlbMeshData {
  readonly name: string;
  readonly extras: Readonly<Record<string, unknown>>;
  readonly positions: Float32Array;
  readonly normals: Float32Array | null;
  /** TEXCOORD_0 as stored (the creator parts keep original texel units). */
  readonly uvs: Float32Array | null;
  /** JOINTS_0, four per vertex. */
  readonly joints: Uint8Array | null;
  /** WEIGHTS_0, four per vertex, as floats. */
  readonly weights: Float32Array | null;
  readonly indices: Uint16Array | Uint32Array;
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  normalized?: boolean;
}

interface GltfDocument {
  nodes?: { name?: string; mesh?: number; extras?: Record<string, unknown> }[];
  meshes?: { name?: string; primitives: { attributes: Record<string, number>; indices?: number }[] }[];
  accessors?: GltfAccessor[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
}

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

function splitGlb(bytes: Uint8Array): { doc: GltfDocument; bin: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== GLB_MAGIC) throw new Error("not a GLB file");
  const length = Math.min(view.getUint32(8, true), bytes.byteLength);
  let offset = 12;
  let doc: GltfDocument | null = null;
  let bin: Uint8Array = new Uint8Array(0);
  while (offset + 8 <= length) {
    const size = view.getUint32(offset, true);
    const kind = view.getUint32(offset + 4, true);
    const chunk = bytes.subarray(offset + 8, offset + 8 + size);
    if (kind === CHUNK_JSON) doc = JSON.parse(new TextDecoder().decode(chunk)) as GltfDocument;
    else if (kind === CHUNK_BIN) bin = chunk;
    offset += 8 + size;
  }
  if (!doc) throw new Error("GLB has no JSON chunk");
  return { doc, bin };
}

/** Reads one accessor into numbers, de-interleaving and de-normalizing as needed. */
function readAccessor(doc: GltfDocument, bin: Uint8Array, index: number): { values: Float64Array; width: number } {
  const acc = doc.accessors?.[index];
  if (!acc) throw new Error(`accessor ${index} is missing`);
  const width = WIDTH[acc.type];
  const size = BYTES[acc.componentType];
  if (!width || !size) throw new Error(`accessor ${index} has an unsupported type`);
  const values = new Float64Array(acc.count * width);
  if (acc.bufferView === undefined) return { values, width };
  const viewInfo = doc.bufferViews?.[acc.bufferView];
  if (!viewInfo) throw new Error(`buffer view ${acc.bufferView} is missing`);
  const stride = viewInfo.byteStride || size * width;
  const start = (viewInfo.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const max = acc.componentType === 5121 ? 255 : acc.componentType === 5123 ? 65535 : acc.componentType === 5120 ? 127 : 32767;
  for (let i = 0; i < acc.count; i += 1) {
    for (let c = 0; c < width; c += 1) {
      const at = start + i * stride + c * size;
      let v: number;
      switch (acc.componentType) {
        case 5126: v = data.getFloat32(at, true); break;
        case 5125: v = data.getUint32(at, true); break;
        case 5123: v = data.getUint16(at, true); break;
        case 5122: v = data.getInt16(at, true); break;
        case 5121: v = data.getUint8(at); break;
        default: v = data.getInt8(at);
      }
      values[i * width + c] = acc.normalized ? Math.max(v / max, -1) : v;
    }
  }
  return { values, width };
}

/** Every mesh node of a GLB, by node name (first primitive of each mesh). */
export function readGlbMeshes(bytes: Uint8Array): Map<string, GlbMeshData> {
  const { doc, bin } = splitGlb(bytes);
  const out = new Map<string, GlbMeshData>();
  for (const node of doc.nodes ?? []) {
    if (node.mesh === undefined) continue;
    const mesh = doc.meshes?.[node.mesh];
    const prim = mesh?.primitives[0];
    if (!prim || prim.attributes.POSITION === undefined) continue;
    const name = node.name ?? mesh.name ?? `mesh_${node.mesh}`;
    const attr = (key: string) => (prim.attributes[key] === undefined ? null : readAccessor(doc, bin, prim.attributes[key]).values);
    const positions = Float32Array.from(attr("POSITION")!);
    const count = positions.length / 3;
    const normals = attr("NORMAL");
    const uvs = attr("TEXCOORD_0");
    const joints = attr("JOINTS_0");
    const weights = attr("WEIGHTS_0");
    const indexValues = prim.indices === undefined ? Float64Array.from({ length: count }, (_, i) => i) : readAccessor(doc, bin, prim.indices).values;
    out.set(name, {
      name,
      extras: node.extras ?? {},
      positions,
      normals: normals ? Float32Array.from(normals) : null,
      uvs: uvs ? Float32Array.from(uvs) : null,
      joints: joints ? Uint8Array.from(joints) : null,
      weights: weights ? Float32Array.from(weights) : null,
      indices: count > 65535 ? Uint32Array.from(indexValues) : Uint16Array.from(indexValues),
    });
  }
  return out;
}
