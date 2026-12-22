import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { Material } from "@babylonjs/core/Materials/material";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Bone } from "@babylonjs/core/Bones/bone";
import { Skeleton } from "@babylonjs/core/Bones/skeleton";
import type { Scene } from "@babylonjs/core/scene";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { GLTFLoaderAnimationStartMode } from "@babylonjs/loaders/glTF/glTFFileLoader.pure";
import "../registerLoaders";

import { creatorAssetUrl, type HdModelIndex } from "@/content/characterCatalog";
import type { CharacterManifest, ComposedTile, CostumeRecipe, WrapMode } from "@/content/characterLook";
import { readGlbMeshes, type GlbMeshData } from "@/content/glbReader";
import {
  DEFAULT_AKI_SOLE_Y,
  DEFAULT_AKI_TOE_Z,
  computeVpgRigLayout,
  transformModularMeshToVpg,
  type VpgRigLayout,
} from "@/content/vpgRig";
import { buildVpgCharacterGlb, type GlbExportPart } from "@/content/vpgGlbExport";
import type { RigTarget } from "@/render/viewer/retarget";
import { CharacterComposer } from "./CharacterComposer";

/**
 * Assembles a modular character directly onto the canonical 71-bone VPG Rig 2.0
 * inside any Babylon.js scene.
 *
 * Hierarchy matches Babylon's glTF loader output for `mannequin-blue.glb` and
 * `aki-man.glb` so VPG's `retarget()` plays any clip from `public/assets/animations/`
 * directly on the assembled character with zero rig conversion overhead:
 *
 *   __root__  (rot = (0, 1, 0, 0), scale = (h, h, -h))
 *   └─ Armature
 *      ├─ <dressed slot meshes, skinned to VPG_Rig_2_0 skeleton>
 *      └─ root -> pelvis / ik_hand_root / socket_offhand -> ... (71 bones)
 *
 * With an HD part index (`options.hd`) the same recipes and composed slot tiles
 * dress the HD parts from `meshes-hd/` instead: smooth Quaternius-based meshes
 * already in the default T-pose and weighted to up to four VPG bones each. The
 * layout then stays the default one; boots that reach below the floor lift the
 * whole character instead of re-laying out the skeleton.
 */

export interface SlotTilePreview {
  slot: number;
  name: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  source: number;
  model: number;
}

export interface CharacterBuildSummary {
  parts: number;
  swaps: string[];
  problems: string[];
  rigChanged: boolean;
}

export interface CharacterFacts {
  meshes: number;
  vertices: number;
  faces: number;
  bones: number;
  deformingBones: number;
}

interface ExportableSlotData {
  name: string;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array | Uint32Array;
  jointsUint8: Uint8Array;
  weights: Float32Array;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  wrapU: WrapMode;
  wrapV: WrapMode;
}

const WRAP_MODE: Record<WrapMode, number> = {
  mirror: Texture.MIRROR_ADDRESSMODE,
  repeat: Texture.WRAP_ADDRESSMODE,
  clamp: Texture.CLAMP_ADDRESSMODE,
};

const CLAY_COLOR = new Color3(0.84, 0.82, 0.8);
const WHITE = new Color3(1, 1, 1);

/** Slots whose HD parts set where the soles are. */
const FOOT_SLOTS = new Set([8, 15]);
const NECK_SLOT = 4;
/** Torso slots whose texels around the neck give the HD neck its colour. */
const NECK_COLOUR_SLOTS = [3, 24];

type ComposedSlotTile = ComposedTile & { rgba: Uint8ClampedArray };

/** A classic (or imported) part and its composed tile, before it is put on the rig. */
interface ClassicPart {
  entry: CostumeRecipe["dressed"][number];
  tile: ComposedSlotTile;
  model: CharacterManifest["models"][string];
  data: VertexData;
}

interface PartGeometry {
  slot: number;
  model: number;
  positions: Float32Array;
  normals: Float32Array;
  /** Normalized [0, 1] tile UVs. */
  uvs: Float32Array;
  indices: Uint16Array | Uint32Array;
  matricesIndices: Float32Array;
  matricesWeights: Float32Array;
  jointsUint8: Uint8Array;
  influencers: number;
}

const wrapCoordinate = (value: number, size: number, mode: WrapMode): number => {
  const i = Math.floor(value);
  if (mode === "clamp") return Math.min(Math.max(i, 0), size - 1);
  const period = mode === "mirror" ? size * 2 : size;
  let k = ((i % period) + period) % period;
  if (k >= size) k = period - 1 - k;
  return k;
};

/** Averages a composed tile at texel-unit UVs, following the picture's wrap modes. */
export function averageTileColour(
  tile: Pick<ComposedTile, "width" | "height" | "pixelWidth" | "pixelHeight"> & { rgba: Uint8ClampedArray },
  texelUvs: readonly (readonly [number, number])[],
  wrap: readonly [WrapMode, WrapMode],
): [number, number, number] | null {
  const pw = tile.pixelWidth ?? tile.width;
  const ph = tile.pixelHeight ?? tile.height;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (const [u, v] of texelUvs) {
    const x = wrapCoordinate(((u + 2 * tile.width) / tile.width) * pw, pw, wrap[0]);
    const y = wrapCoordinate(((v + 2 * tile.height) / tile.height) * ph, ph, wrap[1]);
    const at = (y * pw + x) * 4;
    if (tile.rgba[at + 3] < 128) continue;
    r += tile.rgba[at];
    g += tile.rgba[at + 1];
    b += tile.rgba[at + 2];
    n += 1;
  }
  return n ? [r / n, g / n, b / n] : null;
}

async function rgbaToPngBytes(rgba: Uint8ClampedArray, width: number, height: number): Promise<Uint8Array> {
  const pixels = new Uint8ClampedArray(rgba.byteLength);
  pixels.set(rgba);
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not create 2D context for GLB texture encoding.");
    ctx.putImageData(new ImageData(pixels, width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return new Uint8Array(await blob.arrayBuffer());
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not create 2D context for GLB texture encoding.");
  ctx.putImageData(new ImageData(pixels, width, height), 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png"),
  );
  return new Uint8Array(await blob.arrayBuffer());
}

type TilePart = {
  data: Pick<GlbMeshData, "positions" | "uvs">;
  tile: Pick<ComposedTile, "width" | "height" | "pixelWidth" | "pixelHeight"> & { rgba: Uint8ClampedArray };
};

/**
 * The classic neck is a hidden card drawn in one pale colour for every skin. The HD neck is in
 * plain view, so it is tinted to the colour of the torso texels where the torso meets it: the
 * factor that turns the neck tile's colour into that colour (null when they share no edge).
 */
export function hdNeckTint(
  neck: TilePart,
  torso: readonly (TilePart & { wrap: readonly [WrapMode, WrapMode] })[],
): [number, number, number] | null {
  const key = (pos: Float32Array, i: number) => `${pos[i * 3]},${pos[i * 3 + 1]},${pos[i * 3 + 2]}`;
  const onNeck = new Set<string>();
  for (let i = 0; i < neck.data.positions.length / 3; i += 1) onNeck.add(key(neck.data.positions, i));
  const sum = [0, 0, 0];
  let n = 0;
  for (const part of torso) {
    if (!part.data.uvs) continue;
    const uvs: [number, number][] = [];
    for (let i = 0; i < part.data.positions.length / 3; i += 1) {
      if (onNeck.has(key(part.data.positions, i))) uvs.push([part.data.uvs[i * 2], part.data.uvs[i * 2 + 1]]);
    }
    const colour = averageTileColour(part.tile, uvs, part.wrap);
    if (!colour) continue;
    for (let c = 0; c < 3; c += 1) sum[c] += colour[c] * uvs.length;
    n += uvs.length;
  }
  const pw = neck.tile.pixelWidth ?? neck.tile.width;
  const ph = neck.tile.pixelHeight ?? neck.tile.height;
  const base = averageTileColour(
    neck.tile,
    [[neck.tile.width / 2 - 2 * neck.tile.width, neck.tile.height / 2 - 2 * neck.tile.height]],
    ["clamp", "clamp"],
  );
  if (!n || !base || !pw || !ph) return null;
  return [0, 1, 2].map((c) => Math.min(sum[c] / n / Math.max(base[c], 1), 1.5)) as [number, number, number];
}

/** Converts part UVs in original texel units to normalized tile UVs. */
function texelToTileUvs(texelUvs: ArrayLike<number>, tile: Pick<ComposedTile, "width" | "height">): Float32Array {
  const uvs = new Float32Array(texelUvs.length);
  for (let at = 0; at < texelUvs.length; at += 2) {
    uvs[at] = (texelUvs[at] + 2 * tile.width) / tile.width;
    uvs[at + 1] = (texelUvs[at + 1] + 2 * tile.height) / tile.height;
  }
  return uvs;
}

export class VpgCharacterRig implements RigTarget {
  readonly rootNode: TransformNode;
  readonly armature: TransformNode;
  readonly skeleton: Skeleton;
  readonly nodes = new Map<string, TransformNode>();
  readonly rest = new Map<string, Vector3>();

  private readonly composer: CharacterComposer;
  private readonly geometryCache = new Map<string, Promise<Map<string, VertexData>>>();
  private readonly boneNodes = new Map<string, TransformNode>();
  private readonly babylonBones: Bone[] = [];
  private readonly seamsByBone: Record<number, readonly [number, number] | undefined> = {};

  private readonly hd: HdModelIndex | null;
  private readonly hdGeometryCache = new Map<string, Promise<Map<string, GlbMeshData>>>();
  /** Metres the HD character is raised so the lowest sole touches the floor. */
  private groundLift = 0;
  private rigLayout: VpgRigLayout;
  private parts: { mesh: Mesh; material: StandardMaterial; texture: RawTexture }[] = [];
  private tiles: SlotTilePreview[] = [];
  private exportParts: ExportableSlotData[] = [];
  private heightScale = 1;
  private visible = true;
  private textured = true;
  private buildTicket = 0;
  private shadows: ShadowGenerator | null;

  constructor(
    private readonly scene: Scene,
    private readonly manifest: CharacterManifest,
    options: { composer?: CharacterComposer; shadows?: ShadowGenerator | null; hd?: HdModelIndex | null } = {},
  ) {
    this.composer = options.composer ?? new CharacterComposer(manifest);
    this.shadows = options.shadows ?? null;
    this.hd = options.hd ?? null;

    for (const [key, pair] of Object.entries(manifest.skeleton.seams ?? {})) {
      this.seamsByBone[Number(key)] = pair;
    }

    // Match Babylon glTF loader's handedness root node so VPG animations apply verbatim.
    this.rootNode = new TransformNode("__root__", scene);
    if (!scene.useRightHandedSystem) {
      this.rootNode.rotationQuaternion = new Quaternion(0, 1, 0, 0);
      this.rootNode.scaling.set(1, 1, -1);
    } else {
      this.rootNode.rotationQuaternion = Quaternion.Identity();
      this.rootNode.scaling.set(1, 1, 1);
    }

    this.armature = new TransformNode("Armature", scene);
    this.armature.parent = this.rootNode;
    this.armature.rotationQuaternion = Quaternion.Identity();

    this.rigLayout = computeVpgRigLayout(
      manifest.skeleton.bones,
      manifest.skeleton.boneOrder,
      { soleY: DEFAULT_AKI_SOLE_Y, toeZL: DEFAULT_AKI_TOE_Z, toeZR: DEFAULT_AKI_TOE_Z, headCenterAki: manifest.skeleton.headCenter },
    );

    this.skeleton = new Skeleton("VPG_Rig_2_0", "VPG_Rig_2_0", scene);
    this.buildVpgSkeletonNodes();
  }

  private buildVpgSkeletonNodes(): void {
    this.nodes.set("__root__", this.rootNode);
    this.nodes.set("Armature", this.armature);
    this.rest.set("__root__", this.rootNode.position.clone());
    this.rest.set("Armature", this.armature.position.clone());

    const boneByName = new Map<string, Bone>();
    for (const boneSpec of this.rigLayout.bones) {
      const node = new TransformNode(boneSpec.name, this.scene);
      const parentNode = boneSpec.parent ? this.boneNodes.get(boneSpec.parent)! : this.armature;
      node.parent = parentNode;
      node.position.set(boneSpec.localTranslation[0], boneSpec.localTranslation[1], boneSpec.localTranslation[2]);
      node.rotationQuaternion = new Quaternion(
        boneSpec.localRotation[0],
        boneSpec.localRotation[1],
        boneSpec.localRotation[2],
        boneSpec.localRotation[3],
      );
      node.scaling.set(1, 1, 1);

      this.boneNodes.set(boneSpec.name, node);
      this.nodes.set(boneSpec.name, node);
      this.rest.set(boneSpec.name, node.position.clone());

      const parentBone = boneSpec.parent ? boneByName.get(boneSpec.parent) ?? null : null;
      const localMat = Matrix.Compose(
        Vector3.One(),
        node.rotationQuaternion.clone(),
        node.position.clone(),
      );
      const babylonBone = new Bone(
        boneSpec.name,
        this.skeleton,
        parentBone,
        localMat,
        null,
        null,
        boneSpec.jointIndex,
      );
      babylonBone.linkTransformNode(node);
      boneByName.set(boneSpec.name, babylonBone);
      this.babylonBones.push(babylonBone);
    }
    this.syncBindMatrices();
  }

  private syncBindMatrices(): void {
    // Update each bone's rest/base matrix and absolute inverse bind matrix from rigLayout.
    for (const boneSpec of this.rigLayout.bones) {
      const bone = this.babylonBones[boneSpec.jointIndex];
      const localMat = Matrix.Compose(
        Vector3.One(),
        new Quaternion(
          boneSpec.localRotation[0],
          boneSpec.localRotation[1],
          boneSpec.localRotation[2],
          boneSpec.localRotation[3],
        ),
        new Vector3(boneSpec.localTranslation[0], boneSpec.localTranslation[1], boneSpec.localTranslation[2]),
      );
      bone.updateMatrix(localMat, false, false);
      bone._updateAbsoluteBindMatrices(undefined, false);
    }
  }

  private applyRigLayout(next: VpgRigLayout): void {
    this.rigLayout = next;
    for (const boneSpec of next.bones) {
      const node = this.boneNodes.get(boneSpec.name);
      if (!node) continue;
      node.position.set(boneSpec.localTranslation[0], boneSpec.localTranslation[1], boneSpec.localTranslation[2]);
      node.rotationQuaternion = new Quaternion(
        boneSpec.localRotation[0],
        boneSpec.localRotation[1],
        boneSpec.localRotation[2],
        boneSpec.localRotation[3],
      );
      node.scaling.set(1, 1, 1);
      this.rest.set(boneSpec.name, node.position.clone());
    }
    this.syncBindMatrices();
  }

  get layout(): VpgRigLayout {
    return this.rigLayout;
  }

  get heightScaleValue(): number {
    return this.heightScale;
  }

  /** True when this rig dresses the HD parts. */
  get isHd(): boolean {
    return this.hd !== null;
  }

  get composedTiles(): readonly SlotTilePreview[] {
    return this.tiles;
  }

  getBoneNode(name: string): TransformNode | undefined {
    return this.boneNodes.get(name);
  }

  /** Restores all 71 VPG Rig 2.0 bones to their exact T-pose rest transform. */
  resetToRestPose(): void {
    for (const boneSpec of this.rigLayout.bones) {
      const node = this.boneNodes.get(boneSpec.name);
      if (!node) continue;
      node.position.set(boneSpec.localTranslation[0], boneSpec.localTranslation[1], boneSpec.localTranslation[2]);
      if (!node.rotationQuaternion) node.rotationQuaternion = new Quaternion();
      node.rotationQuaternion.set(
        boneSpec.localRotation[0],
        boneSpec.localRotation[1],
        boneSpec.localRotation[2],
        boneSpec.localRotation[3],
      );
      node.scaling.set(1, 1, 1);
    }
  }

  /** Uniformly scales the character height while keeping soles planted at y = 0. */
  setHeightScale(scale: number): void {
    this.heightScale = Math.min(1.25, Math.max(0.82, scale));
    if (!this.scene.useRightHandedSystem) {
      this.rootNode.scaling.set(this.heightScale, this.heightScale, -this.heightScale);
    } else {
      this.rootNode.scaling.set(this.heightScale, this.heightScale, this.heightScale);
    }
    this.rootNode.position.y = this.groundLift * this.heightScale;
  }

  setAppearance(options: { visible?: boolean; textured?: boolean }): void {
    if (options.visible !== undefined) this.visible = options.visible;
    if (options.textured !== undefined) this.textured = options.textured;
    for (const part of this.parts) {
      part.mesh.isVisible = this.visible;
      part.material.diffuseTexture = this.textured ? part.texture : null;
      part.material.diffuseColor = this.textured ? WHITE : CLAY_COLOR;
    }
  }

  private loadPartGeometry(src: string): Promise<Map<string, VertexData>> {
    let pending = this.geometryCache.get(src);
    if (!pending) {
      pending = (async () => {
        const url = creatorAssetUrl(src);
        const container = await LoadAssetContainerAsync(url, this.scene, {
          pluginExtension: ".glb",
          pluginOptions: { gltf: { animationStartMode: GLTFLoaderAnimationStartMode.NONE } },
        });
        const map = new Map<string, VertexData>();
        for (const mesh of container.meshes) {
          if (!mesh.getTotalVertices()) continue;
          map.set(mesh.name, VertexData.ExtractFromMesh(mesh as Mesh, true, true));
        }
        container.dispose();
        return map;
      })().catch((err) => {
        this.geometryCache.delete(src);
        throw err;
      });
      if (!src.startsWith("blob:")) this.geometryCache.set(src, pending);
    }
    return pending;
  }

  private loadHdGeometry(src: string): Promise<Map<string, GlbMeshData>> {
    let pending = this.hdGeometryCache.get(src);
    if (!pending) {
      pending = (async () => {
        const response = await fetch(creatorAssetUrl(src));
        if (!response.ok) throw new Error(`${src} could not be loaded (${response.status})`);
        return readGlbMeshes(new Uint8Array(await response.arrayBuffer()));
      })().catch((err) => {
        this.hdGeometryCache.delete(src);
        throw err;
      });
      this.hdGeometryCache.set(src, pending);
    }
    return pending;
  }

  /**
   * Rebuilds all modular meshes and slot textures for `recipe`, skinned to the
   * 71-bone VPG Rig 2.0 skeleton.
   */
  async build(recipe: CostumeRecipe): Promise<CharacterBuildSummary | null> {
    if (this.hd) return this.buildHd(recipe, this.hd);
    const ticket = (this.buildTicket += 1);
    const m = this.manifest;
    const { tiles, problems } = await this.composer.compose(recipe.plan);

    const loadedParts: ClassicPart[] = [];
    await Promise.all(
      recipe.dressed.map(async (entry) => {
        const part = await this.loadClassicPart(entry, tiles[entry.slot], problems);
        if (part) loadedParts.push(part);
      }),
    );
    const prop = await this.loadPropPart(recipe, problems);
    if (prop) loadedParts.push(prop);

    if (ticket !== this.buildTicket) return null;

    // Sort deterministically by slot index
    loadedParts.sort((a, b) => a.entry.slot - b.entry.slot);

    // Measure actual sole Y and toe Z from loaded feet (handles standard boots -88 and heels/platforms -92)
    let soleY = Infinity;
    let toeZL = -Infinity;
    let toeZR = -Infinity;
    for (const { entry, data } of loadedParts) {
      const pos = data.positions;
      if (!pos) continue;
      if (entry.slot === 8 || entry.slot === 15) {
        // left_foot (8) / right_foot (15)
        for (let i = 0; i < pos.length; i += 3) {
          const y = pos[i + 1];
          const z = pos[i + 2];
          if (y < soleY) soleY = y;
          if (entry.slot === 8 && z > toeZL) toeZL = z;
          if (entry.slot === 15 && z > toeZR) toeZR = z;
        }
      }
    }
    if (!Number.isFinite(soleY)) soleY = DEFAULT_AKI_SOLE_Y;
    if (!Number.isFinite(toeZL)) toeZL = DEFAULT_AKI_TOE_Z;
    if (!Number.isFinite(toeZR)) toeZR = DEFAULT_AKI_TOE_Z;

    const rigChanged = Math.abs(soleY - this.rigLayout.soleY) > 1e-3;
    if (rigChanged) {
      const nextLayout = computeVpgRigLayout(m.skeleton.bones, m.skeleton.boneOrder, {
        soleY,
        toeZL,
        toeZR,
        headCenterAki: m.skeleton.headCenter,
      });
      this.applyRigLayout(nextLayout);
    }

    this.disposeParts();
    this.tiles = [];
    this.exportParts = [];

    for (const part of loadedParts) this.addPart(this.classicPartGeometry(part), part.tile);

    return {
      parts: this.parts.length,
      swaps: recipe.swaps.map((s) => s.swap),
      problems: [...new Set(problems)],
      rigChanged,
    };
  }

  /** Loads the classic (or imported) mesh of one dressed slot. */
  private async loadClassicPart(
    entry: CostumeRecipe["dressed"][number],
    tile: ComposedSlotTile | undefined,
    problems: string[],
  ): Promise<ClassicPart | null> {
    if (!tile) return null;
    const model = this.manifest.models[String(entry.model)];
    if (!model) {
      problems.push(`model ${entry.model} is not in the manifest`);
      return null;
    }
    const mesh = entry.mesh ?? model;
    try {
      const data = (await this.loadPartGeometry(mesh.src)).get(mesh.node);
      if (data?.positions && data.uvs && data.indices) return { entry, tile, model, data };
      problems.push(`${mesh.src} has no textured mesh node ${mesh.node}`);
    } catch (err) {
      problems.push(`${mesh.src}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return null;
  }

  /** Loads the held prop, rigid on the right hand, as an extra slot after the creator's slots. */
  private async loadPropPart(recipe: CostumeRecipe, problems: string[]): Promise<ClassicPart | null> {
    if (!recipe.prop) return null;
    const m = this.manifest;
    const { mesh, texture } = recipe.prop;
    try {
      const [nodes, tile] = await Promise.all([this.loadPartGeometry(mesh.src), this.composer.propTile(texture)]);
      const data = nodes.get(mesh.node);
      const bone = m.slots.bones[17];
      if (data?.positions && data.uvs && data.indices && bone != null) {
        return {
          entry: { slot: m.slots.count, bone, model: 0, pixels: 0, palette: 0 },
          tile,
          model: { ...mesh, vertices: 0, faces: 0, influence: 0 },
          data,
        };
      }
      problems.push(`${mesh.src} has no textured mesh node ${mesh.node}`);
    } catch (error) {
      problems.push(`${mesh.src}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return null;
  }

  /** Puts a classic part into the T-pose of the current layout, rigidly skinned to its bones. */
  private classicPartGeometry({ entry, tile, model, data }: ClassicPart): PartGeometry {
    const m = this.manifest;
    const positions = data.positions!;
    const texelUvs = data.uvs!;
    const count = Math.floor(positions.length / 3);
    const skinned = transformModularMeshToVpg({
      positions,
      normals: data.normals ?? [],
      partBone: entry.bone,
      influence: model.influence,
      seams: this.seamsByBone,
      rig: this.rigLayout,
    });
    // UVs are stored in logical N64 texels in the modular GLBs; convert to normalized [0, 1] tile
    // UVs. Imported meshes and held props already carry normalized UVs.
    const normalized = entry.mesh?.normalizedUvs || entry.slot === m.slots.count;
    const uvs = normalized ? Float32Array.from(texelUvs) : texelToTileUvs(texelUvs, tile);
    const indices =
      data.indices instanceof Uint16Array || data.indices instanceof Uint32Array
        ? data.indices
        : count > 65535
          ? Uint32Array.from(data.indices!)
          : Uint16Array.from(data.indices!);
    return {
      slot: entry.slot,
      model: entry.model,
      positions: skinned.positions,
      normals: skinned.normals,
      uvs,
      indices,
      matricesIndices: skinned.matricesIndices,
      matricesWeights: skinned.matricesWeights,
      jointsUint8: skinned.jointsUint8,
      influencers: 1,
    };
  }

  /**
   * Creates one dressed slot mesh with its composed tile texture and keeps its export data.
   * `tint` multiplies the tile's colours (in the pixels, so bright lights cannot wash it out).
   */
  private addPart(part: PartGeometry, tile: ComposedSlotTile, tint: readonly [number, number, number] | null = null): void {
    const m = this.manifest;
    const name = part.slot === m.slots.count ? "held_prop" : m.slots.names[part.slot] ?? `slot_${part.slot}`;
    const vertexData = new VertexData();
    vertexData.positions = part.positions;
    vertexData.normals = part.normals;
    vertexData.uvs = part.uvs;
    vertexData.indices = part.indices;
    vertexData.matricesIndices = part.matricesIndices;
    vertexData.matricesWeights = part.matricesWeights;

    const mesh = new Mesh(`vpg_${name}`, this.scene);
    vertexData.applyToMesh(mesh, false);
    mesh.skeleton = this.skeleton;
    mesh.numBoneInfluencers = part.influencers;
    mesh.parent = this.armature;
    mesh.isPickable = false;
    mesh.isVisible = this.visible;

    const picture = m.pictures[String(tile.source)];
    const wrapU: WrapMode = picture?.wrap?.[0] ?? "repeat";
    const wrapV: WrapMode = picture?.wrap?.[1] ?? "repeat";
    const pixelWidth = tile.pixelWidth ?? tile.width;
    const pixelHeight = tile.pixelHeight ?? tile.height;

    let rgba = tile.rgba;
    if (tint) {
      rgba = new Uint8ClampedArray(tile.rgba);
      for (let at = 0; at < rgba.length; at += 4) {
        rgba[at] *= tint[0];
        rgba[at + 1] *= tint[1];
        rgba[at + 2] *= tint[2];
      }
    }
    const rgbaCopy = new Uint8Array(rgba.byteLength);
    rgbaCopy.set(rgba);
    const texture = RawTexture.CreateRGBATexture(
      rgbaCopy,
      pixelWidth,
      pixelHeight,
      this.scene,
      false,
      false,
      Texture.BILINEAR_SAMPLINGMODE,
    );
    texture.wrapU = WRAP_MODE[wrapU];
    texture.wrapV = WRAP_MODE[wrapV];
    texture.hasAlpha = true;

    const material = new StandardMaterial(`vpg_${name}_mat`, this.scene);
    material.diffuseTexture = this.textured ? texture : null;
    material.diffuseColor = this.textured ? WHITE : CLAY_COLOR;
    material.backFaceCulling = false;
    material.transparencyMode = Material.MATERIAL_ALPHATEST;
    material.alphaCutOff = 0.5;
    material.specularColor = new Color3(0.08, 0.08, 0.08);
    material.specularPower = 24;
    material.ambientColor = new Color3(0.45, 0.45, 0.48);
    mesh.material = material;

    if (this.shadows) this.shadows.addShadowCaster(mesh, false);

    this.parts.push({ mesh, material, texture });
    this.tiles.push({
      slot: part.slot,
      name,
      width: pixelWidth,
      height: pixelHeight,
      rgba,
      source: tile.source,
      model: part.model,
    });
    this.exportParts.push({
      name,
      positions: part.positions,
      normals: part.normals,
      uvs: part.uvs,
      indices: part.indices,
      jointsUint8: part.jointsUint8,
      weights: part.matricesWeights,
      width: pixelWidth,
      height: pixelHeight,
      rgba,
      wrapU,
      wrapV,
    });
  }

  /** The HD path of build(): HD parts, already T-posed and skinned, dressed with the same tiles. */
  private async buildHd(recipe: CostumeRecipe, hd: HdModelIndex): Promise<CharacterBuildSummary | null> {
    const ticket = (this.buildTicket += 1);
    const m = this.manifest;
    const { tiles, problems } = await this.composer.compose(recipe.plan);

    const loadedParts: { entry: CostumeRecipe["dressed"][number]; tile: ComposedSlotTile; data: GlbMeshData }[] = [];
    // Imported meshes and the held prop have no HD version: they keep their own geometry.
    const ownGeometry: ClassicPart[] = [];
    await Promise.all(
      recipe.dressed.map(async (entry) => {
        const tile = tiles[entry.slot];
        if (!tile) return;
        if (entry.mesh) {
          const part = await this.loadClassicPart(entry, tile, problems);
          if (part) ownGeometry.push(part);
          return;
        }
        const part = hd.models[String(entry.model)];
        if (!part) {
          problems.push(`model ${entry.model} has no HD part`);
          return;
        }
        try {
          const data = (await this.loadHdGeometry(part.src)).get(part.node);
          if (!data?.uvs || !data.joints || !data.weights) problems.push(`${part.src} has no skinned node ${part.node}`);
          else loadedParts.push({ entry, tile, data });
        } catch (err) {
          problems.push(`${part.src}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }),
    );
    const prop = await this.loadPropPart(recipe, problems);
    if (prop) ownGeometry.push(prop);

    if (ticket !== this.buildTicket) return null;

    const neck = loadedParts.find((p) => p.entry.slot === NECK_SLOT);
    const neckRgb = neck
      ? hdNeckTint(
          neck,
          loadedParts
            .filter((p) => NECK_COLOUR_SLOTS.includes(p.entry.slot))
            .map((p) => ({ ...p, wrap: m.pictures[String(p.tile.source)]?.wrap ?? ["repeat", "repeat"] })),
        )
      : null;

    const built: { geometry: PartGeometry; tile: ComposedSlotTile; tint: [number, number, number] | null }[] = [];
    for (const { entry, tile, data } of loadedParts) {
      const count = data.positions.length / 3;
      const joints = data.joints!;
      const matricesIndices = new Float32Array(count * 4);
      for (let i = 0; i < matricesIndices.length; i += 1) matricesIndices[i] = joints[i];
      built.push({
        geometry: {
          slot: entry.slot,
          model: entry.model,
          positions: data.positions,
          normals: data.normals ?? new Float32Array(count * 3),
          uvs: texelToTileUvs(data.uvs!, tile),
          indices: data.indices,
          matricesIndices,
          matricesWeights: data.weights!,
          jointsUint8: joints,
          influencers: 4,
        },
        tile,
        tint: entry.slot === NECK_SLOT ? neckRgb : null,
      });
    }
    for (const part of ownGeometry) built.push({ geometry: this.classicPartGeometry(part), tile: part.tile, tint: null });
    built.sort((a, b) => a.geometry.slot - b.geometry.slot);

    // Heeled boots reach below the floor of the default layout: lift the character instead.
    let lowest = Infinity;
    for (const { geometry } of built) {
      if (!FOOT_SLOTS.has(geometry.slot)) continue;
      for (let i = 1; i < geometry.positions.length; i += 3) lowest = Math.min(lowest, geometry.positions[i]);
    }
    const lift = Number.isFinite(lowest) && lowest < 0 ? -lowest : 0;
    const rigChanged = Math.abs(lift - this.groundLift) > 1e-4;
    this.groundLift = lift;
    this.rootNode.position.y = lift * this.heightScale;

    this.disposeParts();
    this.tiles = [];
    this.exportParts = [];
    for (const { geometry, tile, tint } of built) this.addPart(geometry, tile, tint);

    return {
      parts: this.parts.length,
      swaps: recipe.swaps.map((s) => s.swap),
      problems: [...new Set(problems)],
      rigChanged,
    };
  }

  facts(): CharacterFacts {
    let vertices = 0;
    let faces = 0;
    for (const part of this.parts) {
      vertices += part.mesh.getTotalVertices();
      faces += Math.round(part.mesh.getTotalIndices() / 3);
    }
    return {
      meshes: this.parts.length,
      vertices,
      faces,
      bones: this.rigLayout.bones.length,
      deformingBones: 52,
    };
  }

  /** Exports the assembled modular character as a standalone VPG Rig 2.0 `.glb` binary. */
  async exportGlb(name: string): Promise<Uint8Array> {
    const glbParts: GlbExportPart[] = await Promise.all(
      this.exportParts.map(async (part) => ({
        name: part.name,
        positions: part.positions,
        normals: part.normals,
        uvs: part.uvs,
        indices: part.indices,
        jointsUint8: part.jointsUint8,
        weights: part.weights,
        pngBytes: await rgbaToPngBytes(part.rgba, part.width, part.height),
        wrapU: part.wrapU,
        wrapV: part.wrapV,
      })),
    );
    return buildVpgCharacterGlb(this.rigLayout, glbParts, {
      name,
      heightScale: this.heightScale,
      lift: this.groundLift,
    });
  }

  private disposeParts(): void {
    for (const part of this.parts) {
      if (this.shadows) this.shadows.removeShadowCaster(part.mesh, false);
      part.mesh.dispose();
      part.material.dispose();
      part.texture.dispose();
    }
    this.parts = [];
  }

  dispose(): void {
    this.buildTicket += 1;
    this.disposeParts();
    this.skeleton.dispose();
    for (const node of this.boneNodes.values()) node.dispose();
    this.boneNodes.clear();
    this.nodes.clear();
    this.rest.clear();
    this.armature.dispose();
    this.rootNode.dispose();
    this.geometryCache.clear();
    this.hdGeometryCache.clear();
  }
}
