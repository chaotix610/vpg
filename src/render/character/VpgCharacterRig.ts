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

import { creatorAssetUrl, type HdModelIndex, type SculptedHeadIndex } from "@/content/characterCatalog";
import type { CharacterManifest, ComposedTile, CostumeRecipe, HdLook, WrapMode } from "@/content/characterLook";
import { readGlbMeshes, type GlbMeshData } from "@/content/glbReader";
import {
  DEFAULT_AKI_SOLE_Y,
  DEFAULT_AKI_TOE_Z,
  computeVpgRigLayout,
  isVpgHelperBone,
  transformModularMeshToVpg,
  withBoneHeads,
  type VpgRigLayout,
} from "@/content/vpgRig";
import { BREAST_BONES } from "@/content/vpgFemaleRig";
import { buildVpgCharacterGlb, type GlbExportPart } from "@/content/vpgGlbExport";
import type { RigTarget } from "@/render/viewer/retarget";
import { CharacterComposer } from "./CharacterComposer";
import { BodyShape } from "./hdSculptedBody";
import { bareTriangles, collarSkin, headgearPicture, hexRgb, neckVertices, paintHead, tuckedUnder, type HeadPaint } from "./hdSculptedHead";
import { skinSeamFactors } from "./hdSkinSeams";
import { flapVertices, paintThroat, skinColour } from "./hdThroat";
import { sharedNormals } from "./hdNormals";
import { closeWaist, hangsFromWaist } from "./hdWaist";
import { meetRim } from "./hdLimbRims";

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
 * already in the T-pose and weighted to up to four VPG bones each. The bones are
 * then at the HD body's own joints and stay there; boots that reach below the
 * floor lift and shrink the whole character instead of re-laying out the skeleton. Only the
 * additional women's bodies (`hdSculptedBody.ts`) have joints of their own, on the female rig.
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
  colours?: Float32Array | null;
  indices: Uint16Array | Uint32Array;
  jointsUint8: Uint8Array;
  weights: Float32Array;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  wrapU: WrapMode;
  wrapV: WrapMode;
  blend: boolean;
}

const WRAP_MODE: Record<WrapMode, number> = {
  mirror: Texture.MIRROR_ADDRESSMODE,
  repeat: Texture.WRAP_ADDRESSMODE,
  clamp: Texture.CLAMP_ADDRESSMODE,
};

/** Dark enough that the stage's lights, over twice full brightness together, still shade the shape. */
const CLAY_COLOR = new Color3(0.42, 0.37, 0.33);
const WIRE_COLOR = new Color3(0.72, 0.92, 1);
const BLACK = new Color3(0, 0, 0);
const WHITE = new Color3(1, 1, 1);

/** How the character's mesh is drawn: dressed, as plain shaded shape, or as triangle edges. */
export type MeshView = "texture" | "clay" | "wireframe";

/** Slots whose HD parts set where the soles are. */
const FOOT_SLOTS = new Set([8, 15]);
const NECK_SLOT = 4;
const HEAD_SLOT = 5;
const FACE_SLOT = 20;
const HAT_SLOT = 21;
/** What a sculpted head replaces. */
const HEAD_SLOTS = new Set([NECK_SLOT, HEAD_SLOT, FACE_SLOT]);
/** Upper leg, lower leg and the bone of the knee between them. */
const KNEES = [[7, 6, "calf_l"], [14, 13, "calf_r"]] as const;
const KNEE_REACH = 0.13;
const KNEE_FADE = 0.2;
/** Slots around the throat (chest, upper back, head and face) that lend it their skin colour. */
const THROAT_NEIGHBOURS = new Set([3, 24, 5, 20]);
/** Hands, fingers, feet, head and face: small shapes whose shading must stay crisp. */
const FINELY_MODELLED = new Set([5, 8, 9, 10, 15, 17, 18, 20]);
/** Slots that meet at the waist: abdomen front and back, pelvis halves. */
const ABDOMEN_SLOTS = new Set([2, 23]);
const PELVIS_SLOTS = new Set([1, 22]);
const EXTRA_SLOTS = new Set([25, 26, 27]);
/** Lower leg slot -> the foot slot below it. */
const FOOT_OF_LEG: Readonly<Record<number, number>> = { 6: 8, 13: 15 };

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
  /** Set for pieces that are no creator slot of their own. */
  name?: string;
  /** Hair and eyelashes: edges fade out, and pictures are large enough to need smaller copies from afar. */
  soft?: "hair" | "details";
  /** A few pictures on a larger, otherwise see-through mesh: only makes sense with its texture. */
  cutOut?: boolean;
  model: number;
  positions: Float32Array;
  normals: Float32Array;
  /** Normalized [0, 1] tile UVs. */
  uvs: Float32Array;
  /** RGB factors on the tile's colours, one per vertex. */
  colours?: Float32Array | null;
  indices: Uint16Array | Uint32Array;
  matricesIndices: Float32Array;
  matricesWeights: Float32Array;
  jointsUint8: Uint8Array;
  influencers: number;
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

/** Converts part UVs in original texel units to normalized tile UVs. */
/** Several meshes as one. */
function joined(parts: readonly Pick<PartGeometry, "positions" | "indices">[]): { positions: Float32Array; indices: Uint32Array } {
  const positions = new Float32Array(parts.reduce((sum, part) => sum + part.positions.length, 0));
  const indices: number[] = [];
  let at = 0;
  for (const part of parts) {
    positions.set(part.positions, at * 3);
    for (const index of part.indices) indices.push(index + at);
    at += part.positions.length / 3;
  }
  return { positions, indices: Uint32Array.from(indices) };
}

function texelToTileUvs(texelUvs: ArrayLike<number>, tile: Pick<ComposedTile, "width" | "height">): Float32Array {
  const uvs = new Float32Array(texelUvs.length);
  for (let at = 0; at < texelUvs.length; at += 2) {
    uvs[at] = (texelUvs[at] + 2 * tile.width) / tile.width;
    uvs[at + 1] = (texelUvs[at + 1] + 2 * tile.height) / tile.height;
  }
  return uvs;
}

/**
 * Size of an HD character whose heels reach `lift` below the floor. As in the original, the hips
 * stay at their height and the body shrinks to the longer leg: nobody is taller for wearing heels.
 */
export function heelScale(hipY: number, lift: number): number {
  return hipY / (hipY + lift);
}

/** Cloth further from the middle of the ankle than this (metres) hangs over the boot: no part of it is widened. */
const [IN_SHAFT, OVER_SHAFT] = [0.075, 0.1];

/** A lower leg widened above the ankle into a boot shaft that meets the boot's collar. */
export function bootedLeg(positions: Float32Array, shaft: HdModelIndex["rig"]["bootShaft"]): Float32Array {
  const out = new Float32Array(positions);
  const [centreX, centreZ] = shaft.centre;
  for (let i = 0; i < out.length; i += 3) {
    const t = Math.min(Math.max((out[i + 1] - shaft.from) / (shaft.to - shaft.from), 0), 1);
    const x = out[i] < 0 ? -centreX : centreX;
    const over = Math.min(Math.max((Math.hypot(out[i] - x, out[i + 2] - centreZ) - IN_SHAFT) / (OVER_SHAFT - IN_SHAFT), 0), 1);
    const grow = (shaft.scale - 1) * (1 - t * t * (3 - 2 * t)) * (1 - over);
    out[i] += (out[i] - x) * grow;
    out[i + 2] += (out[i + 2] - centreZ) * grow;
  }
  return out;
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
  private heelScale = 1;
  private rigLayout: VpgRigLayout;
  /** The layout classic parts are converted with; the same as rigLayout outside HD. */
  private classicLayout: VpgRigLayout;
  /** The layouts of the HD body (under "") and of the additional women's bodies. */
  private readonly hdLayouts = new Map<string, VpgRigLayout>();
  private readonly bodyShapes = new Map<string, Promise<BodyShape>>();
  private parts: { mesh: Mesh; material: StandardMaterial; texture: RawTexture; cutOut: boolean }[] = [];
  private tiles: SlotTilePreview[] = [];
  private exportParts: ExportableSlotData[] = [];
  private heightScale = 1;
  private visible = true;
  private meshView: MeshView = "texture";
  private unlit = false;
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

    this.classicLayout = computeVpgRigLayout(
      manifest.skeleton.bones,
      manifest.skeleton.boneOrder,
      { soleY: DEFAULT_AKI_SOLE_Y, toeZL: DEFAULT_AKI_TOE_Z, toeZR: DEFAULT_AKI_TOE_Z, headCenterAki: manifest.skeleton.headCenter },
    );
    this.rigLayout = this.hd ? this.hdLayout(undefined, this.hd) : this.classicLayout;

    this.skeleton = new Skeleton("VPG_Rig_2_0", "VPG_Rig_2_0", scene);
    const women = Object.keys(this.hd?.bodies?.bodies ?? {});
    // With additional women's bodies the skeleton always has the breast bones; nothing hangs on them otherwise.
    this.buildVpgSkeletonNodes(women.length ? this.hdLayout(women[0], this.hd!) : this.rigLayout);
    this.placeSkeleton(this.rigLayout);
  }

  private bodySpec(body: string, hd: HdModelIndex) {
    return hd.bodies?.bodies[body] ?? hd.bodies?.variants?.[body];
  }

  private variantForPack(pack: number, hd: HdModelIndex): string | undefined {
    const variants = hd.bodies?.variants;
    if (!variants) return undefined;
    for (const [key, spec] of Object.entries(variants)) {
      if (spec.packs.includes(pack)) return key;
    }
    return undefined;
  }

  /** Where the bones are on the HD body, or on a sculpted/variant body. */
  private hdLayout(body: string | undefined, hd: HdModelIndex): VpgRigLayout {
    const known = this.hdLayouts.get(body ?? "");
    if (known) return known;
    const spec = body ? this.bodySpec(body, hd) : undefined;
    const layout = withBoneHeads(this.classicLayout, spec ? spec.heads : hd.rig.heads);
    this.hdLayouts.set(body ?? "", layout);
    return layout;
  }

  private bodyShape(body: string, hd: HdModelIndex): Promise<BodyShape> {
    let pending = this.bodyShapes.get(body);
    if (!pending) {
      const spec = this.bodySpec(body, hd);
      if (!spec) return Promise.reject(new Error(`there is no sculpted body ${body}`));
      pending = this.loadHdGeometry(spec.src).then((nodes) => new BodyShape(nodes.get("from")!, nodes.get("to")!));
      this.bodyShapes.set(body, pending);
      pending.catch(() => this.bodyShapes.delete(body));
    }
    return pending;
  }

  private buildVpgSkeletonNodes(layout: VpgRigLayout): void {
    this.nodes.set("__root__", this.rootNode);
    this.nodes.set("Armature", this.armature);
    this.rest.set("__root__", this.rootNode.position.clone());
    this.rest.set("Armature", this.armature.position.clone());

    const boneByName = new Map<string, Bone>();
    for (const boneSpec of layout.bones) {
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
    this.classicLayout = next;
    this.placeSkeleton(next);
  }

  /** Puts every bone where a layout has it. */
  private placeSkeleton(next: VpgRigLayout): void {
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

  /** Whether the character now has the breast bones of the female rig. */
  get isFemaleRig(): boolean {
    return BREAST_BONES.every((name) => this.rigLayout.byName.has(name));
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
    this.placeRoot();
  }

  private placeRoot(): void {
    const scale = this.heightScale * this.heelScale;
    this.rootNode.scaling.set(scale, scale, this.scene.useRightHandedSystem ? scale : -scale);
    this.rootNode.position.y = this.groundLift * scale;
  }

  setAppearance(options: { visible?: boolean; view?: MeshView; unlit?: boolean }): void {
    if (options.visible !== undefined) this.visible = options.visible;
    if (options.view !== undefined) this.meshView = options.view;
    if (options.unlit !== undefined) this.unlit = options.unlit;
    for (const part of this.parts) this.applyAppearance(part);
  }

  private applyAppearance({ mesh, material, texture, cutOut }: (typeof this.parts)[number]): void {
    const textured = this.meshView === "texture";
    const wire = this.meshView === "wireframe";
    const unlitTex = textured && this.unlit;
    // Eyelashes and painted caps have their shape in their picture.
    mesh.isVisible = this.visible && (textured || !cutOut);
    // The HD parts' vertex colours even out painted skin, so they belong to the texture.
    mesh.useVertexColors = textured;
    material.diffuseTexture = textured ? texture : null;
    material.diffuseColor = textured ? WHITE : wire ? BLACK : CLAY_COLOR;
    material.emissiveTexture = unlitTex ? texture : null;
    material.emissiveColor = wire ? WIRE_COLOR : unlitTex ? WHITE : BLACK;
    material.disableLighting = wire || unlitTex;
    material.wireframe = wire;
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
   * VPG Rig 2.0 skeleton.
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

  /** Puts a classic part into the T-pose of the given layout, rigidly skinned to its bones. */
  private classicPartGeometry({ entry, tile, model, data }: ClassicPart, layout = this.classicLayout): PartGeometry {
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
      rig: this.classicLayout,
    });
    if (this.hd) this.moveToHdBody(skinned.positions, skinned.jointsUint8, this.hd, layout);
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

  /** Moves classic geometry, rigid on one bone per vertex, from the classic joints to the HD body's. */
  private moveToHdBody(positions: Float32Array, joints: Uint8Array, hd: HdModelIndex, layout: VpgRigLayout): void {
    const { scale, offset } = hd.rig.head;
    for (let v = 0; v < positions.length / 3; v += 1) {
      const bone = this.classicLayout.bones[joints[v * 4]];
      const target = layout.bones[joints[v * 4]].worldHead;
      for (let k = 0; k < 3; k += 1) {
        const at = v * 3 + k;
        positions[at] = bone.name === "Head" ? positions[at] * scale[k] + offset[k] : positions[at] + target[k] - bone.worldHead[k];
      }
    }
  }

  /** Creates one dressed slot mesh with its composed tile texture and keeps its export data. */
  private addPart(part: PartGeometry, tile: ComposedSlotTile): void {
    const m = this.manifest;
    const name = part.name ?? (part.slot === m.slots.count ? "held_prop" : m.slots.names[part.slot] ?? `slot_${part.slot}`);
    const vertexData = new VertexData();
    vertexData.positions = part.positions;
    vertexData.normals = part.normals;
    vertexData.uvs = part.uvs;
    if (part.colours) {
      const rgba = new Float32Array((part.colours.length / 3) * 4).fill(1);
      for (let v = 0; v < part.colours.length / 3; v += 1) rgba.set(part.colours.subarray(v * 3, v * 3 + 3), v * 4);
      vertexData.colors = rgba;
    }
    vertexData.indices = part.indices;
    vertexData.matricesIndices = part.matricesIndices;
    vertexData.matricesWeights = part.matricesWeights;

    const mesh = new Mesh(`vpg_${name}`, this.scene);
    vertexData.applyToMesh(mesh, false);
    mesh.skeleton = this.skeleton;
    mesh.numBoneInfluencers = part.influencers;
    mesh.parent = this.armature;
    mesh.isPickable = false;

    const picture = m.pictures[String(tile.source)];
    const wrapU: WrapMode = picture?.wrap?.[0] ?? "repeat";
    const wrapV: WrapMode = picture?.wrap?.[1] ?? "repeat";
    const pixelWidth = tile.pixelWidth ?? tile.width;
    const pixelHeight = tile.pixelHeight ?? tile.height;

    const detailed = Boolean(part.name);
    const rgba = tile.rgba;
    const rgbaCopy = new Uint8Array(rgba.byteLength);
    rgbaCopy.set(rgba);
    const texture = RawTexture.CreateRGBATexture(
      rgbaCopy,
      pixelWidth,
      pixelHeight,
      this.scene,
      detailed,
      false,
      detailed ? Texture.TRILINEAR_SAMPLINGMODE : Texture.BILINEAR_SAMPLINGMODE,
    );
    texture.wrapU = WRAP_MODE[wrapU];
    texture.wrapV = WRAP_MODE[wrapV];
    texture.hasAlpha = true;

    const material = new StandardMaterial(`vpg_${name}_mat`, this.scene);
    material.backFaceCulling = false;
    material.transparencyMode = Material.MATERIAL_ALPHATEST;
    material.alphaCutOff = 0.5;
    material.useAlphaFromDiffuseTexture = detailed;
    if (part.soft) {
      material.transparencyMode = part.soft === "hair" ? Material.MATERIAL_ALPHATESTANDBLEND : Material.MATERIAL_ALPHABLEND;
      material.alphaCutOff = 0.3;
      // Strands hide the ones behind them, whatever order they are drawn in.
      material.forceDepthWrite = part.soft === "hair";
    }
    material.specularColor = new Color3(0.08, 0.08, 0.08);
    material.specularPower = 24;
    material.ambientColor = new Color3(0.45, 0.45, 0.48);
    mesh.material = material;

    if (this.shadows && !part.cutOut) this.shadows.addShadowCaster(mesh, false);

    const drawn = { mesh, material, texture, cutOut: Boolean(part.cutOut) };
    this.applyAppearance(drawn);
    this.parts.push(drawn);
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
      colours: part.colours,
      indices: part.indices,
      jointsUint8: part.jointsUint8,
      weights: part.matricesWeights,
      width: pixelWidth,
      height: pixelHeight,
      rgba,
      wrapU,
      wrapV,
      blend: Boolean(part.soft),
    });
  }

  /** One node of a GLB in `sculpted/`, skinned and with UVs from 0 to 1. */
  private async loadSculptedNode(src: string, node: string): Promise<GlbMeshData> {
    const data = (await this.loadHdGeometry(src)).get(node);
    if (!data?.uvs || !data.normals || !data.joints || !data.weights) throw new Error(`${src} has no skinned node ${node}`);
    return data;
  }

  private softPart(name: string, slot: number, kind: "hair" | "details", data: GlbMeshData): PartGeometry {
    return {
      slot: this.manifest.slots.count + slot,
      name,
      soft: kind,
      cutOut: kind === "details",
      model: 0,
      positions: data.positions,
      normals: data.normals!,
      uvs: data.uvs!,
      indices: data.indices,
      matricesIndices: Float32Array.from(data.joints!),
      matricesWeights: data.weights!,
      jointsUint8: data.joints!,
      influencers: 4,
    };
  }

  /** Loads a sculpted head and paints it in the wrestler's colours. */
  private async loadSculptedHead(
    head: string,
    index: SculptedHeadIndex,
    colours: Pick<HeadPaint, "skin" | "hair">,
  ): Promise<{ tile: ComposedSlotTile; data: GlbMeshData; details: PartGeometry | null }> {
    const spec = index.heads[head];
    if (!spec) throw new Error(`there is no sculpted head ${head}`);
    const paint: HeadPaint = { ...colours, paintedSkin: hexRgb(index.skin), grey: index.grey };
    const [own, details, mask] = await Promise.all([
      this.loadSculptedNode(spec.src, spec.skin),
      spec.details ? this.loadSculptedNode(spec.src, spec.details) : null,
      this.composer.loadPartPicture(spec.mask),
    ]);
    const tile = await this.composer.pictureTile(spec.texture, (picture) => paintHead(picture, mask, paint));
    return {
      tile,
      // Everything that looks at neighbouring skin reads UVs in texels, as the slot tiles have them.
      data: { ...own, uvs: own.uvs!.map((value, i) => value * (i % 2 ? tile.height : tile.width)) },
      details: details && this.softPart("face_details", 1, "details", details),
    };
  }

  /** Loads the hair and beard of a look in the shape that was fitted to `head`, in the wrestler's colour. */
  private loadSculptedHair(look: HdLook, head: string, index: SculptedHeadIndex): Promise<{ geometry: PartGeometry; tile: ComposedSlotTile }[]> {
    const pieces = [
      { name: "hair", slot: 2, spec: look.hair && index.hair[look.hair] },
      { name: "beard", slot: 3, spec: look.beard && index.beards[look.beard] },
    ];
    const paint: HeadPaint = { skin: [0, 0, 0], hair: hexRgb(look.hairColour), paintedSkin: [1, 1, 1], grey: index.grey };
    return Promise.all(
      pieces.flatMap(({ name, slot, spec }) => {
        if (!spec) return [];
        const piece = Promise.all([
          this.loadSculptedNode(spec.src, head),
          this.composer.pictureTile(spec.texture, (picture) => paintHead(picture, null, paint)),
        ]);
        return [piece.then(([data, tile]) => ({ geometry: this.softPart(name, slot, "hair", data), tile }))];
      }),
    );
  }

  /** The part of a hat or hood that is painted on the original head and face, as a piece of its own. */
  private async loadHeadgear(
    recipe: CostumeRecipe,
    tiles: Readonly<Record<number, ComposedSlotTile>>,
    hd: HdModelIndex,
    problems: string[],
  ): Promise<{ geometry: PartGeometry; tile: ComposedSlotTile }[]> {
    const out: { geometry: PartGeometry; tile: ComposedSlotTile }[] = [];
    const wornBy = recipe.plan.slots[HEAD_SLOT].modelFields?.[0];
    if (wornBy !== "hats_caps" && wornBy !== "entrance_attire") return out;
    const { hats: _hats, entrance: _entrance, ...layers } = recipe.plan.layers;
    const bare = await this.composer.compose({ ...recipe.plan, layers });
    for (const entry of recipe.dressed) {
      // What entrance attire paints on a face are glasses, which only fit that face.
      if (entry.slot !== HEAD_SLOT && (entry.slot !== FACE_SLOT || wornBy === "entrance_attire")) continue;
      const tile = tiles[entry.slot];
      const part = hd.models[String(entry.model)];
      const rgba = tile && part && !entry.mesh && bare.tiles[entry.slot] && headgearPicture(tile, bare.tiles[entry.slot]);
      if (!rgba) continue;
      try {
        const data = (await this.loadHdGeometry(part.src)).get(part.node);
        if (!data?.uvs || !data.normals || !data.joints || !data.weights) throw new Error(`no skinned node ${part.node}`);
        out.push({
          tile: { ...tile, rgba },
          geometry: {
            slot: this.manifest.slots.count + 4,
            name: entry.slot === HEAD_SLOT ? "headgear" : "headgear_front",
            cutOut: true,
            model: entry.model,
            positions: data.positions,
            normals: data.normals,
            uvs: texelToTileUvs(data.uvs, tile),
            indices: data.indices,
            matricesIndices: Float32Array.from(data.joints),
            matricesWeights: data.weights,
            jointsUint8: data.joints,
            influencers: 4,
          },
        });
      } catch (err) {
        problems.push(`${part.src}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return out;
  }

  /** The HD path of build(): HD parts, already T-posed and skinned, dressed with the same tiles. */
  private async buildHd(recipe: CostumeRecipe, hd: HdModelIndex): Promise<CharacterBuildSummary | null> {
    const ticket = (this.buildTicket += 1);
    const m = this.manifest;
    const { tiles, problems } = await this.composer.compose(recipe.plan);

    const loadedParts: { entry: CostumeRecipe["dressed"][number]; tile: ComposedSlotTile; data: GlbMeshData }[] = [];
    // Imported meshes and the held prop have no HD version: they keep their own geometry.
    const ownGeometry: ClassicPart[] = [];
    const female = recipe.dressed.some((entry) => entry.slot === FACE_SLOT && !entry.mesh && hd.models[String(entry.model)]?.female);
    const { hd: worn } = recipe;
    const body = worn?.body ?? this.variantForPack(recipe.record.body_type, hd);
    const look = hd.sculpted && (worn?.head || worn?.hair || worn?.beard) ? worn : undefined;
    const sculptedHead = look?.head;
    let shape: BodyShape | null = null;
    const dressed = sculptedHead ? recipe.dressed.filter((entry) => !HEAD_SLOTS.has(entry.slot)) : recipe.dressed;
    const bodySkin = tiles[NECK_SLOT] ? skinColour(tiles[NECK_SLOT].colours) : null;
    await Promise.all(
      dressed.map(async (entry) => {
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
          const node = (female && part.femaleNode) || part.node;
          const data = (await this.loadHdGeometry(part.src)).get(node);
          if (!data?.uvs || !data.joints || !data.weights) problems.push(`${part.src} has no skinned node ${node}`);
          else loadedParts.push({ entry, tile, data });
        } catch (err) {
          problems.push(`${part.src}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }),
    );
    const wrapOf = (tile: ComposedSlotTile) => m.pictures[String(tile.source)]?.wrap ?? (["repeat", "repeat"] as const);
    const softParts: { geometry: PartGeometry; tile: ComposedSlotTile }[] = [];
    if (look) {
      const torso = loadedParts.filter(({ entry }) => THROAT_NEIGHBOURS.has(entry.slot)).map((part) => ({ ...part, wrap: wrapOf(part.tile) }));
      try {
        if (sculptedHead && bodySkin) {
          const colours = { skin: collarSkin(torso, bodySkin), hair: hexRgb(look.hairColour) };
          const { details, ...head } = await this.loadSculptedHead(sculptedHead, hd.sculpted!, colours);
          loadedParts.push({ entry: { slot: HEAD_SLOT, bone: 0, model: 0, pixels: 0, palette: 0 }, ...head });
          if (details) softParts.push({ geometry: details, tile: head.tile });
        }
        const fit = sculptedHead ?? `original-${recipe.record.head_shape}`;
        softParts.push(...(await this.loadSculptedHair(look, fit, hd.sculpted!)));
      } catch (err) {
        problems.push(err instanceof Error ? err.message : String(err));
      }
    }
    const prop = await this.loadPropPart(recipe, problems);
    if (prop) ownGeometry.push(prop);
    if (body) {
      try {
        shape = await this.bodyShape(body, hd);
      } catch (err) {
        problems.push(err instanceof Error ? err.message : String(err));
      }
    }

    if (ticket !== this.buildTicket) return null;
    const layout = this.hdLayout(shape ? body : undefined, hd);

    const waist = loadedParts
      .filter(({ entry }) => ABDOMEN_SLOTS.has(entry.slot) || PELVIS_SLOTS.has(entry.slot) || EXTRA_SLOTS.has(entry.slot))
      .map((part) => ({
        part,
        positions: part.data.positions,
        indices: part.data.indices,
        bare: hd.models[String(part.entry.model)].mode === "body",
      }));
    closeWaist(
      waist.filter(({ part }) => ABDOMEN_SLOTS.has(part.entry.slot)),
      waist.filter(({ part }) => PELVIS_SLOTS.has(part.entry.slot)),
      waist.filter(({ part }) => EXTRA_SLOTS.has(part.entry.slot)),
      hd.rig.waistY,
    );
    for (const { part, positions } of waist) part.data = { ...part.data, positions };
    for (const [thighSlot, calfSlot, bone] of KNEES) {
      const thigh = loadedParts.find((part) => part.entry.slot === thighSlot);
      const calf = loadedParts.find((part) => part.entry.slot === calfSlot);
      if (!thigh || !calf) continue;
      thigh.data = { ...thigh.data, positions: meetRim(thigh.data, calf.data, hd.rig.heads[bone], KNEE_REACH, KNEE_FADE) };
    }

    const modeOf = (model: number) => hd.models[String(model)]?.mode ?? "sculpted";
    // Rigid pieces and boots have edges of their own; everything else is one skin, tails of shirts included.
    const skinned = loadedParts.filter(
      ({ entry, data }) =>
        !["rigid", "boot"].includes(modeOf(entry.model)) ||
        (EXTRA_SLOTS.has(entry.slot) && hangsFromWaist(data.positions, hd.rig.waistY)),
    );
    const booted = new Set(
      loadedParts.filter(({ entry }) => modeOf(entry.model) === "boot").map(({ entry }) => entry.slot),
    );
    const legOf = (slot: number, positions: Float32Array) =>
      booted.has(FOOT_OF_LEG[slot]) ? bootedLeg(positions, hd.rig.bootShaft) : positions;
    // So far everything fits the HD women's body. Hats stay with the head, which no body moves.
    if (shape) {
      for (const part of loadedParts) {
        const { slot } = part.entry;
        if (slot !== HAT_SLOT) part.data = shape.bend({ ...part.data, positions: legOf(slot, part.data.positions) });
      }
      for (const { geometry } of softParts) {
        if (geometry.soft !== "hair") continue;
        const bent = shape.bend({ ...geometry, joints: geometry.jointsUint8, weights: geometry.matricesWeights });
        Object.assign(geometry, { positions: bent.positions, normals: bent.normals });
      }
    }
    sharedNormals(
      skinned.map(({ entry, data }) => ({
        ...data,
        broad: sculptedHead && entry.slot === HEAD_SLOT ? neckVertices(data.positions) : !FINELY_MODELLED.has(entry.slot),
        hidden: entry.slot === NECK_SLOT && data.uvs ? flapVertices(data.uvs) : undefined,
      })),
    ).forEach((normals, i) => {
      skinned[i].data = { ...skinned[i].data, normals };
    });

    const throat = loadedParts.find((p) => p.entry.slot === NECK_SLOT);
    const colours = new Map<number, Float32Array>();
    if (bodySkin) {
      const skin = bodySkin;
      const others = loadedParts.filter((p) => p !== throat).map((p) => ({ ...p, wrap: wrapOf(p.tile) }));
      skinSeamFactors(others, skin).forEach((factors, i) => {
        if (factors) colours.set(others[i].entry.slot, factors);
      });
      if (throat) {
        const around = others
          .filter((p) => THROAT_NEIGHBOURS.has(p.entry.slot))
          .map((p) => ({ ...p, factors: colours.get(p.entry.slot) }));
        throat.tile = paintThroat(throat.data, throat.tile, around, skin);
      }
    }
    const built: { geometry: PartGeometry; tile: ComposedSlotTile }[] = [];
    for (const { entry, tile, data } of loadedParts) {
      const count = data.positions.length / 3;
      const joints = data.joints!;
      const matricesIndices = new Float32Array(count * 4);
      for (let i = 0; i < matricesIndices.length; i += 1) matricesIndices[i] = joints[i];
      built.push({
        geometry: {
          slot: entry.slot,
          ...(sculptedHead && entry.slot === HEAD_SLOT && { name: "head" }),
          model: entry.model,
          positions: shape ? data.positions : legOf(entry.slot, data.positions),
          normals: data.normals ?? new Float32Array(count * 3),
          uvs: texelToTileUvs(data.uvs!, tile),
          colours: colours.get(entry.slot) ?? null,
          indices: data.indices,
          matricesIndices,
          matricesWeights: data.weights!,
          jointsUint8: joints,
          influencers: 4,
        },
        tile,
      });
    }
    for (const part of ownGeometry) built.push({ geometry: this.classicPartGeometry(part, layout), tile: part.tile });
    built.push(...softParts);
    // Smoothing draws an HD hat in, so a head with its original hair has to make room under it as well.
    if (look || built.some(({ geometry }) => geometry.slot === HAT_SLOT)) {
      const skullModel = look?.skull ? hd.models[String(look.skull)] : undefined;
      const [headgear, skull] = await Promise.all([
        this.loadHeadgear(recipe, tiles, hd, problems),
        // Without it the hair only fits less closely under some hats.
        skullModel && this.loadHdGeometry(skullModel.src).then((nodes) => nodes.get(skullModel.node), () => undefined),
      ]);
      if (ticket !== this.buildTicket) return null;
      const wornHats = built.filter(({ geometry }) => geometry.slot === HAT_SLOT);
      const asHats = (painted: boolean) => [...wornHats, ...headgear].map(({ geometry, tile }) => ({
        ...geometry,
        painted: painted && geometry.slot !== HAT_SLOT,
        rgba: tile.rgba,
        width: tile.pixelWidth ?? tile.width,
        height: tile.pixelHeight ?? tile.height,
      }));
      const head = built.flatMap(({ geometry }) => (geometry.slot === HEAD_SLOT || geometry.slot === FACE_SLOT ? [geometry] : []));
      const hair = built.find(({ geometry }) => geometry.name === "hair")?.geometry;
      const tuck = (hats: ReturnType<typeof asHats>, parts: PartGeometry[], over?: PartGeometry) => {
        const fitted = tuckedUnder(hats, joined(parts), over ?? null, over && skull);
        let from = 0;
        for (const part of parts) part.positions = fitted.head.slice(from, (from += part.positions.length));
        if (over && fitted.hair) over.positions = fitted.hair;
      };
      // On a sculpted head the painted part is worn like a hat, but it still belongs under the hat's own mesh.
      if (sculptedHead && wornHats.length && headgear.length) tuck(asHats(true), headgear.map(({ geometry }) => geometry));
      const hats = asHats(!sculptedHead);
      if (hats.length) {
        tuck(hats, head, hair);
        if (hats.some(({ slot }) => slot === HAT_SLOT)) {
          const covering = hats.filter(({ slot, name }) => slot === HAT_SLOT || name === "headgear_front");
          for (const part of [...head.filter(({ slot }) => slot === HEAD_SLOT), ...(hair ? [hair] : [])]) {
            part.indices = bareTriangles(part, covering);
          }
        }
      }
      // An original head has it painted on already.
      if (sculptedHead) built.push(...headgear);
    }
    built.sort((a, b) => a.geometry.slot - b.geometry.slot);

    // Heeled boots reach below the floor of the default layout: lift the character and shrink it to match.
    let lowest = Infinity;
    for (const { geometry } of built) {
      if (!FOOT_SLOTS.has(geometry.slot)) continue;
      for (let i = 1; i < geometry.positions.length; i += 3) lowest = Math.min(lowest, geometry.positions[i]);
    }
    const lift = Number.isFinite(lowest) && lowest < 0 ? -lowest : 0;
    const bonesMoved = layout !== this.rigLayout;
    const rigChanged = bonesMoved || Math.abs(lift - this.groundLift) > 1e-4;
    if (bonesMoved) this.placeSkeleton(layout);
    this.groundLift = lift;
    this.heelScale = heelScale(layout.byName.get("thigh_l")!.worldHead[1], lift);
    this.placeRoot();

    this.disposeParts();
    this.tiles = [];
    this.exportParts = [];
    for (const { geometry, tile } of built) this.addPart(geometry, tile);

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
      deformingBones: this.rigLayout.bones.filter((bone) => !isVpgHelperBone(bone.name)).length,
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
        colours: part.colours,
        indices: part.indices,
        jointsUint8: part.jointsUint8,
        weights: part.weights,
        pngBytes: await rgbaToPngBytes(part.rgba, part.width, part.height),
        wrapU: part.wrapU,
        wrapV: part.wrapV,
        blend: part.blend,
      })),
    );
    return buildVpgCharacterGlb(this.rigLayout, glbParts, {
      name,
      heightScale: this.heightScale * this.heelScale,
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
