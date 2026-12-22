import type { DecodedRgbaPng } from "./characterLook";
import type { PartShade } from "./creatorPartAssets";

interface GlbNode {
  name?: string;
  mesh?: number;
}

interface GlbPrimitive {
  attributes?: { POSITION?: number; TEXCOORD_0?: number };
  indices?: number;
  mode?: number;
}

export function creatorMeshNodes(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 ||
      view.getUint32(8, true) !== bytes.length || view.getUint32(16, true) !== 0x4e4f534a) {
    throw new Error("Choose a GLB 2.0 file.");
  }
  const length = view.getUint32(12, true);
  if (length > bytes.length - 20) throw new Error("The GLB JSON chunk is incomplete.");
  const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length))) as {
    nodes?: GlbNode[];
    meshes?: { name?: string; primitives?: GlbPrimitive[] }[];
    buffers?: { uri?: string }[];
    images?: { uri?: string }[];
  };
  if ([...(gltf.buffers ?? []), ...(gltf.images ?? [])].some((entry) => entry.uri && !entry.uri.startsWith("data:"))) {
    throw new Error("The GLB must contain its own buffers and images.");
  }
  const names = (gltf.nodes ?? []).flatMap((node) => {
    const mesh = node.mesh === undefined ? undefined : gltf.meshes?.[node.mesh];
    const primitive = mesh?.primitives?.[0];
    if (mesh?.primitives?.length !== 1 || primitive?.attributes?.POSITION === undefined ||
        primitive.attributes.TEXCOORD_0 === undefined || primitive.indices === undefined ||
        (primitive.mode !== undefined && primitive.mode !== 4)) return [];
    const name = node.name ?? mesh.name;
    return name ? [name] : [];
  });
  const unique = names.filter((name) => names.indexOf(name) === names.lastIndexOf(name));
  if (!unique.length) throw new Error("Use a uniquely named GLB node with one indexed triangle mesh and UVs.");
  return unique;
}

export function checkCreatorPngHeader(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(12) !== 0x49484452) throw new Error("Choose a PNG image.");
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!width || !height || width > 2048 || height > 2048) throw new Error("PNG dimensions must be 1–2048 pixels.");
}

export function checkPartMask(
  picture: DecodedRgbaPng,
  mask: DecodedRgbaPng,
  palette: Readonly<Record<string, PartShade>>,
): void {
  if (picture.width !== mask.width || picture.height !== mask.height) throw new Error("The texture and mask must have the same dimensions.");
  for (let offset = 0; offset < mask.rgba.length; offset += 4) {
    const index = mask.rgba[offset];
    if (!mask.rgba[offset + 3]) continue;
    if (mask.rgba[offset + 1] !== index || mask.rgba[offset + 2] !== index || mask.rgba[offset + 3] !== 255) {
      throw new Error("Use opaque grayscale indices or fully transparent pixels in the recolour mask.");
    }
    if (index && !Object.hasOwn(palette, index)) throw new Error(`Mask index ${index} has no shade in the palette.`);
  }
}
