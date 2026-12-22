import type { MeshView } from "@/render/character/VpgCharacterRig";

/** The ways the character preview can draw the mesh, in on-screen order. */
export const MESH_VIEWS: readonly { id: MeshView; label: string; title: string }[] = [
  { id: "texture", label: "TEXTURE", title: "Show the textured mesh" },
  { id: "clay", label: "CLAY", title: "Show the shape in plain clay, without textures" },
  { id: "wireframe", label: "WIREFRAME", title: "Show the edges of the mesh's triangles" },
];
