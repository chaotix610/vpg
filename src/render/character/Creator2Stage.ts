/**
 * Babylon.js 9.x 3D stage, VPG Rig 2.0 skeleton host, shading modes,
 * posing, and glTF 2.0 GLB exporter for HD Character Creator 2.
 */

import type { AnimationGroup } from "@babylonjs/core/Animations/animationGroup";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Engine } from "@babylonjs/core/Engines/engine";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import type { Light } from "@babylonjs/core/Lights/light";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { AssetContainer } from "@babylonjs/core/assetContainer";
import { Material } from "@babylonjs/core/Materials/material";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Bone } from "@babylonjs/core/Bones/bone";
import { Skeleton } from "@babylonjs/core/Bones/skeleton";
import { Scene } from "@babylonjs/core/scene";
import { GLTFLoaderAnimationStartMode } from "@babylonjs/loaders/glTF/glTFFileLoader.pure";
import "@babylonjs/core/Animations/animatable";
import "@babylonjs/core/Culling/ray";
import "../registerLoaders";

import { ANIM_DIR, encodePath } from "@/content/animationLibrary";
import { CREATOR_PREVIEW_ANIMATIONS } from "@/content/characterCatalog";
import {
  dyePixels,
  tintEyePixels,
  tintSkinPixels,
  type ComposedCreator2Image,
  type Creator2DataStore,
} from "@/content/creator2Data";
import {
  extractBodyProfile,
  extractHeadProfileFromPrims,
  type BodyShapeProfile,
  type HeadShapeProfile,
} from "@/content/creator2Morph";
import {
  VPG2_INDEX,
  VPG2_METRES,
  assembleRig,
  parsePieceGlb,
  type Vec3,
  type Vpg2AssembledRig,
  type Vpg2ParsedPiece,
} from "@/content/creator2Rig";
import {
  isHidden,
  nearestVertex,
  type SculptMode,
  type SculptPin,
  type SculptPinSpot,
  type SculptSide,
  type SculptView,
} from "@/content/creator2Sculpt";
import { sliderPull, type UnifiedSliderKey } from "@/content/creator2Sliders";
import {
  NECK_DEFAULT,
  classifyRosterHeadPart,
  isKit,
  isMascot,
  planPieces,
  rosterById,
  rosterMaterialIsHair,
  rosterMaterialIsSkin,
  type Creator2CamMode,
  type Creator2State,
  type Creator2ViewId,
  type PlannedPiece,
} from "@/content/creator2Types";
import {
  PAINTED_HAIR,
  assembleUnifiedRig,
  planUnifiedMorphs,
  skinVertexCount,
  type UnifiedAppliedMorph,
  type UnifiedAssembledRig,
  type UnifiedManifest,
  type UnifiedMorphDelta,
  type UnifiedParsedPiece,
  type UnifiedPropEntry,
  type UnifiedSliderBasis,
} from "@/content/creator2Unified";
import { readGlbBaseColor, readGlbNormalMap, type PixelImage } from "@/content/creator2UnifiedStore";
import { composeUnifiedLayers, dyeCloth, muscleNormalStrength, planUnifiedLayers } from "@/content/creator2UnifiedTexture";
import { describeAsset, retarget, type LoadedAsset } from "@/render/viewer/retarget";

/** How far each sculpt view is turned from the front. */
const SCULPT_ANGLES: Record<SculptView, number> = { front: 0, three: 0.635, profile: Math.PI / 2 };

interface LoadedPiece extends PlannedPiece {
  container: AssetContainer;
  src?: Vpg2ParsedPiece;
  parts?: Mesh[];
  offset: Vec3;
  images?: Record<string, ComposedCreator2Image>;
  top?: number;
  unified?: UnifiedPieceInfo;
}

/** Hair takes the hair colour, clothing its own dye. */
interface UnifiedDye {
  tint: "hair" | "dye";
  color: string | null;
}

/** What a piece of the unified base meshes needs besides its Babylon meshes. */
interface UnifiedPieceInfo {
  source: UnifiedParsedPiece;
  target: "body" | "head";
  /** Set on entrance props, which are put on a bone instead of following the skin. */
  prop?: UnifiedPropEntry;
  /** Strength of the normal map in the file. */
  normalStrength?: number;
  /** Textures currently shown, by material, as the recipe they were made from. */
  painted: Map<string, string>;
}

interface OriginalSkinState {
  mat: Material | null;
  tint: boolean;
}

export interface Creator2StageStats {
  bones: number;
  meshes: number;
  triangles: number;
  /** Assembled from the unified base meshes. */
  unified: boolean;
  /** Neck seam gap of the unified base meshes after all morphs, in millimetres. */
  collarGapMm: number | null;
  /** Height of the lowest body vertex of the unified base meshes above the floor, in millimetres. */
  groundMm: number | null;
}

const WRAP_MAP: Record<string, number> = {
  C: Texture.CLAMP_ADDRESSMODE,
  R: Texture.WRAP_ADDRESSMODE,
  M: Texture.MIRROR_ADDRESSMODE,
};

const GLTF_WRAP_MAP: Record<string, number> = {
  C: 33071,
  R: 10497,
  M: 33648,
};

const ALPHA_TO_MODE: Record<ComposedCreator2Image["alpha"], number> = {
  OPAQUE: 0,
  MASK: 1,
  BLEND: 3,
};

async function encodePng(im: ComposedCreator2Image): Promise<Uint8Array> {
  const c = document.createElement("canvas");
  c.width = im.w;
  c.height = im.h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("Could not create 2D canvas for PNG export");
  const copy = new Uint8ClampedArray(im.data.byteLength);
  copy.set(im.data);
  ctx.putImageData(new ImageData(copy, im.w, im.h), 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png"),
  );
  return new Uint8Array(await blob.arrayBuffer());
}

export class Creator2Stage {
  readonly canvas: HTMLCanvasElement;
  readonly data: Creator2DataStore;
  readonly engine: Engine;
  readonly scene: Scene;
  readonly cam: ArcRotateCamera;
  readonly holder: TransformNode;

  private readonly stageLights: Light[];
  private readonly clayLights: Light[];
  private readonly frontClayLight: DirectionalLight;
  private readonly wireMat: StandardMaterial;
  private readonly clayMats = new WeakMap<Material, StandardMaterial>();
  private readonly paintedMats = new WeakSet<Material>();
  private readonly originalSkins = new WeakMap<AbstractMesh, OriginalSkinState>();
  private readonly rosterOrigTextures = new WeakMap<Material, Texture | null>();
  private readonly rosterOrigPixels = new WeakMap<Material, Promise<{ data: Uint8ClampedArray; w: number; h: number } | null>>();
  private readonly bodyProfileCache = new Map<string, BodyShapeProfile>();
  private readonly headProfileCache = new Map<string, HeadShapeProfile>();
  private readonly resizeObserver: ResizeObserver;

  private pieces: LoadedPiece[] = [];
  private rig: Vpg2AssembledRig | null = null;
  private skeleton: Skeleton | null = null;
  private bones: Record<string, TransformNode> = {};
  private rigNodes = new Map<string, TransformNode>();
  private rigRest = new Map<string, Vector3>();
  private idleClip: LoadedAsset | null = null;
  private idleClipPromise: Promise<LoadedAsset | null> | null = null;
  private idleGroup: AnimationGroup | null = null;
  private comparing = false;
  private buildTicket = 0;
  private lastState: Creator2State | null = null;
  private unifiedManifest: UnifiedManifest | null = null;
  private readonly unifiedMorphs = new Map<string, UnifiedMorphDelta>();
  private sliderBasis: { body?: UnifiedSliderBasis | null; head?: UnifiedSliderBasis | null } = {};
  private repaintTicket = 0;
  private sculpt: { mode: SculptMode; onDraw: () => void; hideGear: boolean; radiusLimit: number; seen?: { rig: UnifiedAssembledRig; from: number[] } } | null = null;
  private readonly sculptVertices = new WeakMap<UnifiedParsedPiece, Map<string, number>>();
  private disposed = false;

  camMode: Creator2CamMode = "body";
  view: Creator2ViewId = "tex";
  /** Parts the last build had to leave out, for the screen to report. */
  warnings: string[] = [];

  constructor(canvas: HTMLCanvasElement, data: Creator2DataStore) {
    this.canvas = canvas;
    this.data = data;
    this.engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: false }, true);
    this.scene = new Scene(this.engine);
    this.scene.useRightHandedSystem = true;
    this.scene.clearColor = new Color4(0, 0, 0, 0);

    this.cam = new ArcRotateCamera("cam", Math.PI / 2 - 0.35, 1.45, 40, new Vector3(0, 9.3, 0), this.scene);
    this.cam.fov = 0.55;
    this.cam.minZ = 0.5;
    this.cam.lowerRadiusLimit = 7;
    this.cam.upperRadiusLimit = 80;
    this.cam.upperBetaLimit = 1.75;
    this.cam.wheelDeltaPercentage = 0.02;
    this.cam.pinchDeltaPercentage = 0.01;
    this.cam.panningSensibility = 90;
    this.cam.attachControl(canvas, true);

    this.holder = new TransformNode("holder", this.scene);

    // Grounded contact shadow disc under the wrestler's feet
    const disc = MeshBuilder.CreateDisc("shadow", { radius: 4.2, tessellation: 48 }, this.scene);
    const shMat = new StandardMaterial("sh", this.scene);
    const st = new DynamicTexture("st", 128, this.scene, false);
    const g = st.getContext();
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
    grad.addColorStop(0, "rgba(10,12,24,.58)");
    grad.addColorStop(1, "rgba(10,12,24,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    st.update();
    st.hasAlpha = true;
    shMat.diffuseTexture = st;
    shMat.useAlphaFromDiffuseTexture = true;
    shMat.disableLighting = true;
    shMat.emissiveColor = new Color3(0.06, 0.06, 0.12);
    shMat.backFaceCulling = false;
    disc.material = shMat;
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = -0.02;
    disc.isPickable = false;

    const sky = (name: string, intensity: number, ground: Color3) => {
      const l = new HemisphericLight(name, Vector3.Up(), this.scene);
      l.intensity = intensity;
      l.groundColor = ground;
      l.specular = Color3.Black();
      return l;
    };
    const sun = (name: string, intensity: number, dir: Vector3, col: Color3) => {
      const l = new DirectionalLight(name, dir, this.scene);
      l.intensity = intensity;
      l.diffuse = col;
      return l;
    };

    this.stageLights = [
      sky("sky", 0.55, new Color3(0.32, 0.34, 0.4)),
      sun("key", 1.15, new Vector3(0.75, -0.7, -1), new Color3(1, 0.96, 0.88)),
      sun("rim", 0.7, new Vector3(-0.8, -0.35, 0.9), new Color3(0.72, 0.84, 1)),
    ];
    this.frontClayLight = sun("front", 0.75, Vector3.Forward(), Color3.White());
    this.frontClayLight.specular = Color3.Black();
    this.clayLights = [sky("soft", 0.38, new Color3(0.7, 0.7, 0.7)), this.frontClayLight];

    this.scene.onBeforeRenderObservable.add(() => {
      if (this.view === "clay") {
        this.frontClayLight.direction = this.cam.getForwardRay().direction;
      }
    });

    this.wireMat = new StandardMaterial("wire", this.scene);
    this.wireMat.wireframe = true;
    this.wireMat.disableLighting = true;
    this.wireMat.emissiveColor = new Color3(0.72, 0.92, 1);
    this.wireMat.backFaceCulling = false;

    this.engine.runRenderLoop(() => {
      if (!this.disposed) this.scene.render();
    });

    this.resizeObserver = new ResizeObserver(() => {
      if (this.disposed) return;
      this.engine.resize();
      this.frame();
    });
    this.resizeObserver.observe(canvas);

    void this.ensureIdleClip().then(() => {
      if (!this.disposed && this.rig && !this.idleGroup) {
        this.applyIdleAnimation(false);
      }
    });
  }

  // ------------------------------------------------------------------ Face and Body Sculpt

  /** Hold the wrestler in the rest pose so that each handle follows a skin vertex. */
  startSculpt(mode: SculptMode, onDraw: () => void): boolean {
    if (!this.unifiedRig || !this.sliderBasis[mode === "body" ? "body" : "head"] || this.disposed) return false;
    this.sculpt = { mode, onDraw, hideGear: false, radiusLimit: this.cam.lowerRadiusLimit ?? 7 };
    this.cam.lowerRadiusLimit = 3;
    this.applyRig(this.unifiedRig);
    this.setSculptView("front", "right");
    this.scene.onAfterRenderObservable.add(onDraw);
    return true;
  }

  stopSculpt(): void {
    if (!this.sculpt) return;
    const { onDraw, radiusLimit } = this.sculpt;
    this.scene.onAfterRenderObservable.removeCallback(onDraw);
    this.sculpt = null;
    this.cam.lowerRadiusLimit = radiusLimit;
    this.cam.alpha = Math.PI / 2 - 0.35;
    this.cam.beta = 1.45;
    this.showPieces();
    this.applyIdleAnimation(false);
    this.frame();
  }

  // Looking slightly down the arm in profile keeps the hand, elbow and
  // shoulder separated on screen while the depth axis remains horizontal.
  private sculptBeta(view: SculptView): number {
    return Math.PI / 2 - (view === "profile" && this.sculpt?.mode === "body" ? .36 : 0);
  }

  /** Turn to the front, or to the wrestler's left or right side. */
  setSculptView(view: SculptView, side: SculptSide): void {
    this.cam.inertialAlphaOffset = this.cam.inertialBetaOffset = this.cam.inertialRadiusOffset = 0;
    this.cam.alpha = Math.PI / 2 + SCULPT_ANGLES[view] * (side === "left" ? -1 : 1);
    this.cam.beta = this.sculptBeta(view);
    this.frame();
  }

  /** Temporarily hide head attachments for face edits, or all 3D gear for body edits. */
  setSculptGear(hidden: boolean): void {
    if (!this.sculpt) return;
    this.sculpt.hideGear = hidden;
    this.showPieces();
  }

  private showPieces(): void {
    const bare = this.sculpt?.hideGear ?? false;
    this.pieces.forEach((p, i) => {
      p.parts?.forEach((m) => m.setEnabled(!(bare && i > 1 && (this.sculpt?.mode === "body" || p.unified?.target === "head"))));
    });
  }

  /** The skin vertex of a pin: the one nearest to its place on the base mesh. */
  private sculptVertex(pin: SculptPin): number {
    const source = this.pieces[pin.on === "body" ? 0 : 1].unified!.source;
    let found = this.sculptVertices.get(source);
    if (!found) this.sculptVertices.set(source, (found = new Map()));
    let v = found.get(pin.id);
    if (v === undefined) {
      v = nearestVertex(source.prims[0].positions, pin.at);
      found.set(pin.id, v);
    }
    return v;
  }

  /** A position on the canvas in CSS pixels, and which way round the camera sees it. */
  private toCanvas(at: Vector3): { x: number; y: number } {
    const { width, height } = this.cam.viewport;
    const w = this.canvas.clientWidth * width;
    const h = this.canvas.clientHeight * height;
    const p = Vector3.Project(at, Matrix.IdentityReadOnly, this.scene.getTransformMatrix(), new Viewport(0, 0, w, h));
    return { x: p.x, y: p.y };
  }

  /**
   * Where the pins are on the model as it is now drawn, and whether the camera can see them. Null
   * when neither the model nor the camera has changed since the last call.
   */
  projectPins(pins: readonly SculptPin[]): SculptPinSpot[] | null {
    if (!this.sculpt || !this.unifiedRig) return null;
    const eye = this.cam.globalPosition;
    const seen = [...this.scene.getTransformMatrix().asArray(), this.canvas.clientWidth, this.canvas.clientHeight];
    const last = this.sculpt.seen;
    if (last?.rig === this.unifiedRig && seen.every((x, i) => x === last.from[i])) return null;
    this.sculpt.seen = { rig: this.unifiedRig, from: seen };
    const head = this.unifiedRig.pieces[1][0];
    const body = this.sculpt.mode === "body" ? this.unifiedRig.pieces[0][0] : null;
    // Both skin pieces live in the same rest space, including the moving neck.
    const localEye = Vector3.TransformCoordinates(eye, Matrix.Invert(this.pieces[1].parts![0].getWorldMatrix()));
    const from: Vec3 = [localEye.x, localEye.y, localEye.z];
    return pins.map((pin) => {
      const piece = pin.on === "body" ? 0 : 1;
      const mesh = this.pieces[piece].parts![0];
      const { positions, normals } = this.unifiedRig!.pieces[piece][0];
      const v = this.sculptVertex(pin) * 3;
      const world = mesh.getWorldMatrix();
      const at = Vector3.TransformCoordinates(Vector3.FromArray(positions, v), world);
      const normal = Vector3.TransformNormal(Vector3.FromArray(normals, v), world).normalize();
      const toEye = eye.subtract(at).normalize();
      const far = pin.side !== null && (pin.side === "left" ? 1 : -1) * toEye.x < -0.8;
      // The ears and the jaw line are seen edge on from the front, so what is just before a pin does not count
      const to: Vec3 = [positions[v], positions[v + 1], positions[v + 2]];
      const visible =
        !far &&
        Vector3.Dot(normal, toEye) > -0.5 &&
        !isHidden(head.positions, head.indices, from, to, 0.015) &&
        !(body && isHidden(body.positions, body.indices, from, to, 0.02));
      return { ...this.toCanvas(at), visible };
    });
  }

  /** How many canvas pixels a pin moves right and down when its slider goes from 0 to +100. */
  sculptPull(pin: SculptPin, key: UnifiedSliderKey): { x: number; y: number; depth: number } {
    const on = pin.on === "body" ? "body" : "head";
    const basis = this.sliderBasis[on];
    if (!this.sculpt || !this.unifiedRig || !basis) return { x: 0, y: 0, depth: 0 };
    const piece = on === "body" ? 0 : 1;
    const v = this.sculptVertex(pin);
    const d = sliderPull(basis, key, v, this.lastState?.unified?.sex === "female");
    // In body profile, pulling toward the front increases depth. A point
    // on top of the deltoid can itself move backwards as the muscle grows.
    if (this.sculpt.mode === "body" && this.sculptTurn > .85 && (key.endsWith("Depth") || key === "handsWidth")) {
      d[2] = Math.max(.01, Math.abs(d[2]));
    }
    const world = this.pieces[piece].parts![0].getWorldMatrix();
    const from = Vector3.FromArray(this.unifiedRig.pieces[piece][0].positions, v * 3);
    const a = this.toCanvas(Vector3.TransformCoordinates(from, world));
    const b = this.toCanvas(Vector3.TransformCoordinates(from.add(Vector3.FromArray(d)), world));
    return { x: b.x - a.x, y: b.y - a.y, depth: d[2] };
  }

  /** The view the camera is in, null once it has been orbited out of it. */
  get sculptView(): SculptView | null {
    const at = Math.abs(Math.atan2(Math.cos(this.cam.alpha), Math.sin(this.cam.alpha)));
    return (Object.keys(SCULPT_ANGLES) as SculptView[]).find(
      (v) => Math.abs(SCULPT_ANGLES[v] - at) < 0.02 && Math.abs(this.cam.beta - this.sculptBeta(v)) < 0.02,
    ) ?? null;
  }

  /** How far the camera has turned to a side: 0 in front, 1 in profile. Behind the head it stays 1. */
  get sculptTurn(): number {
    const forward = Math.sin(this.cam.alpha);
    return forward < 0 ? 1 : Math.abs(Math.cos(this.cam.alpha));
  }

  /** Compare the two calibration shapes from the same angle in their bind pose. */
  setComparison(active: boolean): void {
    if (active === this.comparing) return;
    this.comparing = active;
    this.cam.alpha = active ? Math.PI / 2 : Math.PI / 2 - .35;
    this.cam.beta = active ? Math.PI / 2 : 1.45;
    this.cam.inertialAlphaOffset = this.cam.inertialBetaOffset = this.cam.inertialRadiusOffset = 0;
    if (this.unifiedRig) {
      this.applyRig(this.unifiedRig);
      this.frame();
    }
  }

  private frameRestPose(full: boolean): void {
    let [low, high] = [Infinity, -Infinity];
    let [back, front] = [Infinity, -Infinity];
    const { positions } = this.unifiedRig!.pieces[1][0];
    for (let i = 1; i < positions.length; i += 3) {
      low = Math.min(low, positions[i]);
      high = Math.max(high, positions[i]);
      back = Math.min(back, positions[i + 1]);
      front = Math.max(front, positions[i + 1]);
    }
    const units = this.unifiedRig!.scale / VPG2_METRES;
    const aspect = Math.max(0.2, this.engine.getAspectRatio(this.cam));
    let tall = Math.max((high - low) * 1.42, 0.34 / aspect) * units;
    if (full) {
      const body = this.unifiedRig!.pieces[0][0].positions;
      let reach = 0;
      for (let i = 0; i < body.length; i += 3) reach = Math.max(reach, Math.abs(body[i]));
      low = 0;
      // Reserve room for the entire hand pin, including near the edges of narrow canvases.
      const span = this.sculpt ? 2.28 : 2.18;
      tall = Math.max(high * 1.34, reach * span / aspect) * units;
    }
    // A new target would otherwise turn the camera, to keep it where it stands
    const { alpha, beta } = this.cam;
    this.cam.target = new Vector3(0, (low + high) * .5 * units, this.comparing ? (front + back) * .5 * units : 0);
    [this.cam.alpha, this.cam.beta] = [alpha, beta];
    this.cam.radius = tall / 2 / Math.tan(this.cam.fov / 2) + 1;
  }

  get currentRig(): Vpg2AssembledRig | null {
    return this.rig;
  }

  private get unifiedRig(): UnifiedAssembledRig | null {
    return this.rig && "collarGap" in this.rig ? (this.rig as UnifiedAssembledRig) : null;
  }

  getStats(): Creator2StageStats | null {
    if (!this.rig) return null;
    let meshes = 0;
    let triangles = 0;
    for (const p of this.rig.pieces) {
      for (const prim of p) {
        meshes += 1;
        triangles += Math.floor(prim.indices.length / 3);
      }
    }
    const unified = this.unifiedRig;
    return {
      bones: this.rig.bones.length,
      meshes,
      triangles,
      unified: Boolean(unified),
      collarGapMm: unified ? unified.collarGap * 1000 : null,
      groundMm: unified ? unified.ground * 1000 : null,
    };
  }

  nudgeCamera(deltaAlpha: number, deltaRadius: number): void {
    this.cam.alpha += deltaAlpha;
    this.cam.radius = Math.min(this.cam.upperRadiusLimit ?? 80, Math.max(this.cam.lowerRadiusLimit ?? 7, this.cam.radius + deltaRadius));
  }

  private clayCut(mat: PBRMaterial): void {
    const c = this.clayMats.get(mat);
    if (!c) return;
    const cut = Boolean(mat.transparencyMode && mat.albedoTexture);
    c.opacityTexture = cut ? mat.albedoTexture : null;
    c.transparencyMode = cut ? 1 : 0;
    c.alphaCutOff = mat.transparencyMode === 1 ? mat.alphaCutOff : 0.25;
  }

  private clayOf(mat: Material | null): StandardMaterial {
    if (!mat) return this.wireMat;
    const existing = this.clayMats.get(mat);
    if (existing) return existing;
    const c = new StandardMaterial("clay", this.scene);
    c.diffuseColor = new Color3(0.76, 0.64, 0.56);
    c.specularColor = new Color3(0.06, 0.06, 0.06);
    c.specularPower = 24;
    c.backFaceCulling = mat.backFaceCulling;
    c.twoSidedLighting = true;
    c.sideOrientation = mat.sideOrientation;
    this.clayMats.set(mat, c);
    mat.onDisposeObservable.add(() => c.dispose());
    this.clayCut(mat as PBRMaterial);
    return c;
  }

  applyView(): void {
    const lit = this.view === "texlit";
    const clay = this.view === "clay" || this.view === "claylit";
    for (const l of this.stageLights) l.setEnabled(lit || this.view === "claylit");
    for (const l of this.clayLights) l.setEnabled(this.view === "clay");
    const intensities = lit ? [0.95, 2.1, 1.1] : [0.42, 0.78, 0.5];
    this.stageLights.forEach((l, i) => {
      l.intensity = intensities[i];
    });
    for (const p of this.pieces) {
      if (!p.parts) continue;
      for (const m of p.container.materials) {
        const pbr = m as PBRMaterial;
        pbr.unlit = !lit;
        pbr.metallic = 0;
        pbr.roughness = 0.8;
        pbr.twoSidedLighting = true;
      }
      for (const m of p.parts) {
        let skin0 = this.originalSkins.get(m);
        if (!skin0) {
          skin0 = { mat: m.material, tint: m.useVertexColors };
          this.originalSkins.set(m, skin0);
        }
        m.material = clay ? this.clayOf(skin0.mat) : this.view === "wire" ? this.wireMat : skin0.mat;
        m.useVertexColors = skin0.tint && (lit || this.view === "tex");
      }
    }
  }

  private headTop(): number {
    const h = this.pieces.find((p) => p.role === "head");
    if (!h?.src) return 0;
    if (h.top == null) {
      let max = 0;
      for (const { positions: v } of h.src.prims) {
        for (let i = 1; i < v.length; i += 3) max = Math.max(max, v[i]);
      }
      h.top = max;
    }
    return h.top + (h.offset?.[1] ?? 0);
  }

  frame(): void {
    if (!this.lastState || !this.data.catalog) return;
    if ((this.sculpt || this.comparing) && this.unifiedRig) {
      this.frameRestPose(this.sculpt ? this.sculpt.mode === "body" : this.camMode === "body");
      return;
    }
    const s = this.lastState;
    const face = this.camMode === "face";
    let neck: number;
    let top: number;
    const unified = this.unifiedRig;
    if (unified) {
      const units = unified.scale / VPG2_METRES;
      neck = unified.bones[VPG2_INDEX.neck_01].head[1] * units;
      top = 0;
      for (const { positions: v } of unified.pieces[1]) {
        for (let i = 1; i < v.length; i += 3) top = Math.max(top, v[i] * units);
      }
    } else {
      const bodyNeck =
        isKit(s.body.src) || isMascot(s.body.src)
          ? NECK_DEFAULT
          : (rosterById(this.data.catalog, s.body.src)?.neck ?? NECK_DEFAULT);
      neck = bodyNeck[1] * s.height;
      top = Math.max(neck * 1.24, this.headTop() * s.height);
    }
    const high = top;
    const tall = face ? Math.max(5.5, (top - neck) * 1.7) : high * 1.34;
    const wide = face ? 5.5 : 10;
    const aspect = Math.max(0.2, this.engine.getAspectRatio(this.cam));
    this.cam.target = new Vector3(0, face ? neck * 0.86 + (top - neck) * 0.28 : high * 0.52, 0);
    this.cam.radius = Math.max(tall, wide / aspect) / 2 / Math.tan(this.cam.fov / 2) + (face ? 1.8 : 1.4);
  }

  private ensureIdleClip(): Promise<LoadedAsset | null> {
    if (this.idleClip) return Promise.resolve(this.idleClip);
    if (this.idleClipPromise) return this.idleClipPromise;

    const clipPath = CREATOR_PREVIEW_ANIMATIONS[0]?.clip;
    if (!clipPath) return Promise.resolve(null);

    this.idleClipPromise = (async () => {
      const base = import.meta.env.VITE_ASSET_BASE || import.meta.env.BASE_URL;
      const prefix = base.endsWith("/") ? base : `${base}/`;
      const url = prefix + encodePath(ANIM_DIR + clipPath);
      const container = await LoadAssetContainerAsync(url, this.scene, {
        pluginExtension: ".glb",
        pluginOptions: { gltf: { animationStartMode: GLTFLoaderAnimationStartMode.NONE } },
      });
      if (this.disposed) {
        container.dispose();
        return null;
      }
      this.idleClip = describeAsset(clipPath, container);
      return this.idleClip;
    })().catch((err) => {
      console.warn("Failed to load idle animation clip:", err);
      this.idleClipPromise = null;
      return null;
    });

    return this.idleClipPromise;
  }

  private buildSkeleton(): void {
    if (!this.rig) return;
    for (const p of this.pieces) {
      for (const m of p.parts ?? []) m.skeleton = null;
    }
    this.bones.root?.dispose();
    this.skeleton?.dispose();
    this.skeleton = new Skeleton("VPG_Rig_2_0", "vpg", this.scene);
    this.bones = {};
    this.rigNodes = new Map();
    this.rigRest = new Map();
    const made: Bone[] = [];
    for (const b of this.rig.bones) {
      const node = new TransformNode(b.name, this.scene);
      const at = Vector3.FromArray(b.translation);
      const q = Quaternion.FromArray(b.rotation);
      const up = b.parent >= 0 ? this.rig.bones[b.parent] : undefined;
      node.parent = up ? this.bones[up.name] : this.holder;
      node.position = at;
      node.rotationQuaternion = q;
      this.bones[b.name] = node;
      this.rigNodes.set(b.name, node);
      this.rigRest.set(b.name, at.clone());
      const bone = new Bone(b.name, this.skeleton, b.parent >= 0 ? made[b.parent] : null, Matrix.Compose(Vector3.One(), q, at));
      bone.linkTransformNode(node);
      made.push(bone);
    }
  }

  private async ensureShapeProfiles(state: Creator2State): Promise<void> {
    const bmSrc = state.bodyMorph.shapeSrc;
    if (bmSrc && state.bodyMorph.shapeAmount > 0.01 && !this.bodyProfileCache.has(bmSrc)) {
      const id = `${bmSrc}_B`;
      await this.data.loadBytes(id);
      const bytes = this.data.bytes.get(id);
      if (bytes) this.bodyProfileCache.set(bmSrc, extractBodyProfile(parsePieceGlb(bytes)));
    }
    const hmSrc = state.headMorph.shapeSrc;
    if (hmSrc && state.headMorph.shapeAmount > 0.01 && !this.headProfileCache.has(hmSrc)) {
      const id = `${hmSrc}_H`;
      await this.data.loadBytes(id);
      const bytes = this.data.bytes.get(id);
      if (bytes) {
        const parsed = parsePieceGlb(bytes);
        const hPos = parsed.joints.Head ?? [0, 17.5, 0];
        const nPos = parsed.joints.neck_01 ?? [0, 16.7, 0];
        const scale = VPG2_METRES;
        const scaledPrims = parsed.prims.map((p) => {
          const out = new Float32Array(p.positions.length);
          for (let i = 0; i < p.positions.length; i += 3) {
            out[i] = p.positions[i] * scale;
            out[i + 1] = p.positions[i + 1] * scale;
            out[i + 2] = p.positions[i + 2] * scale;
          }
          return { ...p, positions: out };
        });
        this.headProfileCache.set(
          hmSrc,
          extractHeadProfileFromPrims(
            scaledPrims,
            [hPos[0] * scale, hPos[1] * scale, hPos[2] * scale],
            [nPos[0] * scale, nPos[1] * scale, nPos[2] * scale],
          ),
        );
      }
    }
  }

  fitRig(state: Creator2State): void {
    this.lastState = state;
    if (!this.pieces.length || !this.pieces.every((p) => p.src && p.parts) || !this.data.catalog) return;
    if (this.pieces[0].unified) {
      this.fitUnifiedRig(state);
      return;
    }

    const female = Boolean(
      rosterById(this.data.catalog, state.body.src)?.female ||
      state.bodyMorph.feminine >= 0.5 ||
      (state.bodyMorph.shapeSrc &&
        state.bodyMorph.shapeAmount >= 0.5 &&
        rosterById(this.data.catalog, state.bodyMorph.shapeSrc)?.female),
    );
    const targetBodyProfile =
      state.bodyMorph.shapeSrc && state.bodyMorph.shapeAmount > 0.01
        ? (this.bodyProfileCache.get(state.bodyMorph.shapeSrc) ?? null)
        : null;
    const targetHeadProfile =
      state.headMorph.shapeSrc && state.headMorph.shapeAmount > 0.01
        ? (this.headProfileCache.get(state.headMorph.shapeSrc) ?? null)
        : null;

    this.applyRig(
      assembleRig(
        this.pieces.map((p) => ({ role: p.role, src: p.src!, offset: p.offset })),
        {
          height: state.height,
          bulk: state.bulk,
          female,
          bodyMorph: state.bodyMorph,
          headMorph: state.headMorph,
          targetBodyProfile,
          targetHeadProfile,
        },
      ),
    );
  }

  /** Put assembled geometry on the Babylon meshes, on a new skeleton, and carry on the idle clip. */
  private applyRig(rig: Vpg2AssembledRig): void {
    const prevFrame = this.idleGroup ? this.idleGroup.getCurrentFrame() : null;
    this.idleGroup?.dispose();
    this.idleGroup = null;
    this.rig = rig;
    this.buildSkeleton();
    this.pieces.forEach((p, i) => {
      p.parts!.forEach((m, k) => {
        const g = this.rig!.pieces[i][k];
        const d = new VertexData();
        d.positions = g.positions;
        d.normals = g.normals;
        d.uvs = g.uvs;
        if (g.colors) d.colors = g.colors;
        d.indices = g.indices;
        d.matricesIndices = Float32Array.from(g.joints);
        d.matricesWeights = g.weights;
        d.applyToMesh(m, true);
        m.numBoneInfluencers = 4;
        m.skeleton = this.skeleton;
      });
    });
    this.holder.scaling.setAll(this.rig.scale / VPG2_METRES);
    this.applyIdleAnimation(prevFrame !== null, prevFrame);
  }

  private applyIdleAnimation(preserveTime: boolean, prevFrame: number | null = null): void {
    if (this.disposed || !this.rig || !this.idleClip || this.sculpt || this.comparing) return;
    const frame = preserveTime ? (prevFrame ?? this.idleGroup?.getCurrentFrame() ?? null) : null;
    this.idleGroup?.dispose();
    this.idleGroup = null;

    const { group } = retarget(
      this.idleClip,
      { nodes: this.rigNodes, rest: this.rigRest },
      this.scene,
    );
    this.idleGroup = group;
    group.start(true, 1.0, group.from, group.to);
    if (frame !== null) {
      group.goToFrame(Math.min(Math.max(frame, group.from), group.to));
    }
  }

  private readRosterMaterialPixels(
    p: LoadedPiece,
    mat: PBRMaterial,
  ): Promise<{ data: Uint8ClampedArray; w: number; h: number } | null> {
    const cached = this.rosterOrigPixels.get(mat);
    if (cached) return cached;
    const task = (async () => {
      const bytes = this.data.bytes.get(p.id);
      if (!bytes) return null;
      const glb = p.src?.glb ?? parsePieceGlb(bytes).glb;
      const at = glb.j.materials.findIndex((m) => m.name === mat.name);
      if (glb.j.materials[at]?.pbrMetallicRoughness?.baseColorTexture == null) return null;
      return readGlbBaseColor(glb, at);
    })().catch(() => null);
    this.rosterOrigPixels.set(mat, task);
    return task;
  }

  private async paintPiece(state: Creator2State, p: LoadedPiece): Promise<void> {
    if (!p.kit) {
      // Roster piece: support live skin-tone tinting on skin materials (NEVER eyes/teeth!)
      // and live eye-color tinting on eye materials, restoring ORIG cleanly when null.
      p.images = {};
      if (p.role === "head" || p.role === "body") {
        const bytes = this.data.bytes.get(p.id);
        const parsed = p.src ?? (bytes ? parsePieceGlb(bytes) : undefined);
        const gltfMats = parsed?.glb.j.materials ?? [];
        const primByMatName = new Map<string, Float32Array>();
        if (parsed) {
          for (const pr of parsed.prims) {
            const mName = gltfMats[pr.material]?.name;
            if (mName && !primByMatName.has(mName)) primByMatName.set(mName, pr.positions);
          }
        }
        for (const m of p.container.materials) {
          const pbr = m as PBRMaterial;
          const gltfMat = gltfMats.find((gm) => gm.name === pbr.name);
          const positions = primByMatName.get(pbr.name);
          const headKind =
            p.role === "head"
              ? classifyRosterHeadPart(pbr.name, gltfMat?.alphaMode, positions)
              : null;
          const isSkin =
            p.role === "head"
              ? headKind === "skin"
              : rosterMaterialIsSkin(pbr.name, p.role, gltfMat?.alphaMode, positions);
          const isEye = p.role === "head" && headKind === "eye";
          if (!isSkin && !isEye) continue;

          if (!this.rosterOrigTextures.has(pbr)) {
            this.rosterOrigTextures.set(pbr, (pbr.albedoTexture as Texture | null) ?? null);
          }
          const origTex = this.rosterOrigTextures.get(pbr) ?? null;
          const targetColor = isEye ? state.eyeColor : state.skin;
          if (!targetColor) {
            if (pbr.albedoTexture && pbr.albedoTexture !== origTex) {
              pbr.albedoTexture.dispose();
            }
            pbr.albedoTexture = origTex;
            continue;
          }
          const px = await this.readRosterMaterialPixels(p, pbr);
          if (!px) continue;
          const tinted = isEye
            ? tintEyePixels(px.data, targetColor)
            : tintSkinPixels(px.data, targetColor, p.role === "head");
          const im: ComposedCreator2Image = { data: tinted, w: px.w, h: px.h, alpha: "OPAQUE" };
          p.images[pbr.name] = im;
          const t = new RawTexture(
            tinted,
            px.w,
            px.h,
            Engine.TEXTUREFORMAT_RGBA,
            this.scene,
            false,
            false,
            Texture.NEAREST_SAMPLINGMODE,
          );
          if (origTex) {
            t.wrapU = origTex.wrapU;
            t.wrapV = origTex.wrapV;
          }
          if (pbr.albedoTexture && pbr.albedoTexture !== origTex) {
            pbr.albedoTexture.dispose();
          }
          pbr.albedoTexture = t;
          if (!this.paintedMats.has(pbr)) {
            this.paintedMats.add(pbr);
            pbr.onDisposeObservable.add(() => {
              if (pbr.albedoTexture && pbr.albedoTexture !== origTex) pbr.albedoTexture.dispose();
              origTex?.dispose();
            });
          }
        }
      }
      return;
    }
    p.images = {};
    for (const m of p.container.materials) {
      const pbr = m as PBRMaterial;
      const [slot, def, wrap] = pbr.name.split("|");
      if (!def || !wrap) continue;
      if (p.hairOnly === "10" && !pbr.name.startsWith("o:")) continue;
      const im = await this.data.composeSlot(state, p.kit, slot, def, p);
      if (!im) continue;
      p.images[pbr.name] = im;
      this.showImage(pbr, im, wrap);
    }
  }

  /** Put a composed picture on a material this stage paints itself. */
  private showImage(pbr: PBRMaterial, im: ComposedCreator2Image, wrap: string): void {
    const t = new RawTexture(
      im.data,
      im.w,
      im.h,
      Engine.TEXTUREFORMAT_RGBA,
      this.scene,
      Boolean(im.smooth),
      false,
      im.smooth ? Texture.TRILINEAR_SAMPLINGMODE : Texture.NEAREST_SAMPLINGMODE,
    );
    t.wrapU = WRAP_MAP[wrap[0]] ?? Texture.CLAMP_ADDRESSMODE;
    t.wrapV = WRAP_MAP[wrap[1]] ?? Texture.CLAMP_ADDRESSMODE;
    t.hasAlpha = im.alpha !== "OPAQUE";
    pbr.albedoTexture?.dispose();
    pbr.albedoTexture = t;
    if (!this.paintedMats.has(pbr)) {
      this.paintedMats.add(pbr);
      pbr.onDisposeObservable.add(() => pbr.albedoTexture?.dispose());
    }
    pbr.useAlphaFromAlbedoTexture = true;
    pbr.transparencyMode = ALPHA_TO_MODE[im.alpha];
    pbr.needDepthPrePass = im.alpha === "BLEND";
    this.clayCut(pbr);
  }

  private takeParts(p: LoadedPiece): void {
    const c = p.container;
    c.addAllToScene();
    c.animationGroups.forEach((a) => a.stop());
    const bytes = this.data.bytes.get(p.id);
    if (!bytes) throw new Error(`Missing loaded bytes for ${p.id}`);
    p.src = parsePieceGlb(bytes);
    const allParts = c.meshes.filter((m): m is Mesh => m instanceof Mesh && m.getTotalVertices() > 0);
    if (allParts.length !== p.src.prims.length) {
      throw new Error(`${p.id} did not load as expected`);
    }

    // Filter primitives cleanly for stripRosterHair (hiding built-in roster 3D hair)
    // or hairOnly ("10" = keep o:* hair from 2010 head; "r" = keep roster hair primitives)
    const mats = p.src.glb.j.materials;
    const keepIdx: number[] = [];
    const dropMeshes: Mesh[] = [];
    for (let k = 0; k < allParts.length; k += 1) {
      const prim = p.src.prims[k];
      const gMat = mats[prim.material];
      let keep = true;
      if (p.stripRosterHair) {
        keep = !rosterMaterialIsHair(gMat?.name, gMat?.alphaMode);
      } else if (p.hairOnly === "10") {
        keep = Boolean(gMat?.name?.startsWith("o:"));
      } else if (p.hairOnly === "r") {
        keep = rosterMaterialIsHair(gMat?.name, gMat?.alphaMode);
      }
      if (keep) keepIdx.push(k);
      else dropMeshes.push(allParts[k]);
    }
    for (const dm of dropMeshes) dm.dispose(false, false);

    p.parts = keepIdx.map((k) => allParts[k]);
    p.src = {
      ...p.src,
      prims: keepIdx.map((k) => {
        const pr = p.src!.prims[k];
        if (!p.hairOnly) return pr;
        // Re-skin extracted hair 100% to Head so it tracks cleanly on any target head
        const nv = pr.positions.length / 3;
        const joints = new Uint8Array(nv * 4);
        const weights = new Float32Array(nv * 4);
        for (let v = 0; v < nv; v += 1) {
          joints[v * 4] = VPG2_INDEX.Head;
          weights[v * 4] = 1;
        }
        return { ...pr, joints, weights };
      }),
    };

    for (const m of p.parts) {
      m.skeleton = null;
      m.parent = this.holder;
      m.position.setAll(0);
      m.rotationQuaternion = null;
      m.rotation.setAll(0);
      m.scaling.setAll(1);
      m.alwaysSelectAsActiveMesh = true;
      m.isPickable = false;
    }
    c.skeletons.forEach((s) => s.dispose());
    c.skeletons = [];
    const rest = [...c.transformNodes, ...c.meshes].filter((n) => !p.parts!.includes(n as Mesh));
    rest.forEach((n) => n.dispose(true));
    c.transformNodes = [];
    c.meshes = [...p.parts];
    c.rootNodes = [...p.parts];
  }

  async build(state: Creator2State): Promise<boolean> {
    if (this.disposed || !this.data.catalog) return false;
    this.lastState = state;
    const run = (this.buildTicket += 1);
    this.warnings = [];
    if (state.unified) {
      const manifest = await this.data.unified.manifest();
      if (run !== this.buildTicket || this.disposed) return false;
      if (manifest) return this.buildUnified(state, manifest, run);
      this.warnings.push(this.data.unified.problem ?? "Unified base meshes are not installed; showing the 2010 kit");
    }
    const list = planPieces(state, this.data.catalog);

    const kits = new Set(list.map((p) => p.kit).filter((k): k is "09" | "10" => Boolean(k)));
    await Promise.all([
      ...([...kits].map((k) => this.data.loadKit(k))),
      ...(list.map((p) => this.data.loadBytes(p.id))),
      this.ensureShapeProfiles(state),
    ]);
    if (run !== this.buildTicket || this.disposed) return false;

    const next: LoadedPiece[] = [];
    const dropUnused = () => {
      for (const p of next) {
        if (!this.pieces.includes(p)) p.container.dispose();
      }
    };

    for (const planned of list) {
      const old = this.pieces.find(
        (o) =>
          o.id === planned.id &&
          o.role === planned.role &&
          Boolean(o.stripRosterHair) === Boolean(planned.stripRosterHair) &&
          o.hairOnly === planned.hairOnly &&
          !next.includes(o),
      );
      let piece: LoadedPiece;
      if (old) {
        old.color = planned.color;
        old.special = planned.special;
        piece = old;
      } else {
        const bytes = this.data.bytes.get(planned.id)!;
        const container = await LoadAssetContainerAsync(bytes, this.scene, {
          pluginExtension: ".glb",
          name: planned.id,
        });
        piece = { ...planned, container, offset: [0, 0, 0] };
      }
      next.push(piece);
      if (run !== this.buildTicket || this.disposed) {
        dropUnused();
        return false;
      }
      await this.paintPiece(state, piece);
      if (run !== this.buildTicket || this.disposed) {
        dropUnused();
        return false;
      }
    }

    for (const old of this.pieces) {
      if (!next.includes(old)) old.container.dispose();
    }
    this.pieces = next;

    const body = this.pieces[0];
    const head = this.pieces.find((p) => p.role === "head");
    if (!body || !head) return false;

    for (const p of this.pieces) {
      if (!p.parts) this.takeParts(p);
    }
    const bodyNeck = body.neck ?? NECK_DEFAULT;
    for (const p of this.pieces) {
      if (!p.attach) {
        if (p === body) {
          p.offset = [0, 0, 0];
        } else {
          const pn = p.neck ?? NECK_DEFAULT;
          p.offset = [
            Math.abs(bodyNeck[0] - pn[0]) < 0.01 ? 0 : bodyNeck[0] - pn[0],
            Math.abs(bodyNeck[1] - pn[1]) < 0.01 ? 0 : bodyNeck[1] - pn[1],
            Math.abs(bodyNeck[2] - pn[2]) < 0.01 ? 0 : bodyNeck[2] - pn[2],
          ];
        }
      }
    }
    for (const p of this.pieces) {
      if (p.attach && head.src?.joints.Head) {
        const hj = head.src.joints.Head;
        if (p.hairOnly && p.src?.joints.Head) {
          // Extracted 2010 or roster hair is already in world coordinates around its own Head joint
          const pj = p.src.joints.Head;
          p.offset = [
            hj[0] + head.offset[0] - pj[0],
            hj[1] + head.offset[1] - pj[1],
            hj[2] + head.offset[2] - pj[2],
          ];
        } else {
          p.offset = [hj[0] + head.offset[0], hj[1] + head.offset[1], hj[2] + head.offset[2]];
        }
      }
    }

    this.fitRig(state);
    this.applyView();
    return true;
  }

  // -------------------------------------------------------------- unified base meshes

  /** Assemble a wrestler from the unified base body, bald head, hair and garments. */
  private async buildUnified(state: Creator2State, manifest: UnifiedManifest, run: number): Promise<boolean> {
    const u = state.unified!;
    const store = this.data.unified;
    const stale = () => run !== this.buildTicket || this.disposed;
    const warnings: string[] = [];
    /** Parts other than the base meshes may be missing without stopping the build. */
    const optional = <T>(job: Promise<T>): Promise<T | null> =>
      job.catch((err: unknown) => {
        warnings.push(err instanceof Error ? err.message : String(err));
        return null;
      });

    interface Wanted extends UnifiedDye {
      role: PlannedPiece["role"];
      file: string;
      target: "body" | "head";
      prop?: UnifiedPropEntry;
    }
    const wanted: Wanted[] = [
      { role: "body", file: manifest.baseBody, target: "body", tint: "dye", color: null },
      { role: "head", file: manifest.baseHead, target: "head", tint: "dye", color: null },
    ];
    const hair = manifest.hairMeshes.find((h) => h.id === u.hair);
    if (hair) wanted.push({ role: "hair", file: hair.file, target: "head", tint: "hair", color: state.hairColor });
    else if (u.hair && u.hair !== PAINTED_HAIR) warnings.push(`Unified hair ${u.hair} is not in the manifest`);
    const front = manifest.frontHairMeshes?.find((h) => h.id === u.frontHair);
    if (front) wanted.push({ role: "hair", file: front.file, target: "head", tint: "hair", color: state.hairColor });
    else if (u.frontHair && !manifest.hairlines.some((h) => h.id === u.frontHair)) {
      warnings.push(`Unified front hair ${u.frontHair} is not in the manifest`);
    }
    const garments = [...u.meshes, ...(u.hat ? [{ id: u.hat, color: u.hatColor }] : [])];
    if (u.previewEntrance) {
      // Entrance clothing painted on the skin is part of the body's texture
      garments.push(...u.entranceAttire.filter((p) => !manifest.clothingLayers.some((e) => e.id === p.id)));
    }
    for (const pick of garments) {
      const entry = manifest.clothingMeshes.find((m) => m.id === pick.id);
      if (!entry) {
        warnings.push(`Unified clothing ${pick.id} is not in the manifest`);
        continue;
      }
      const color = entry.dyeable === false ? null : pick.color;
      wanted.push({ role: "acc", file: entry.file, target: entry.target, tint: "dye", color });
    }
    for (const pick of u.previewEntrance ? u.entranceProps : []) {
      const prop = manifest.entranceProps?.find((e) => e.id === pick.id);
      if (!prop) {
        warnings.push(`Entrance prop ${pick.id} is not in the manifest`);
        continue;
      }
      const color = prop.dyeable === false ? null : pick.color;
      wanted.push({ role: "acc", file: prop.file, target: "body", tint: "dye", color, prop });
    }

    const basis = async (target: "body" | "head"): Promise<UnifiedSliderBasis | null> => {
      const profile = u.sliderProfile === "refined" ? manifest.refinedSliders
        : u.sliderProfile === "calibrated" ? manifest.calibratedSliders : manifest.sliders;
      const file = profile?.[target];
      if (!file) return null;
      const [loaded, mesh] = await Promise.all([
        optional(store.sliderBasis(file)),
        store.piece(target === "body" ? manifest.baseBody : manifest.baseHead, "base"),
      ]);
      if (!loaded) return null;
      const { target: made, vertexCount } = loaded.manifest;
      if (made === target && vertexCount === skinVertexCount(mesh)) return loaded;
      warnings.push(`${file} was made for another mesh (${made}, ${vertexCount} vertices)`);
      return null;
    };
    const [sources, bodyBasis, headBasis] = await Promise.all([
      Promise.all(
        wanted.map((w, i) => (i < 2 ? store.piece(w.file, "base") : optional(store.piece(w.file, "part")))),
      ),
      basis("body"),
      basis("head"),
      ...(["body", "head"] as const)
        .flatMap((target) => planUnifiedMorphs({ ...u, bodyAmount: 0.5, headAmount: 0.5 }, manifest, target))
        .map(async ({ entry }) => {
          const delta = await optional(store.morph(entry.file));
          if (delta) this.unifiedMorphs.set(entry.file, entry.female ? { ...delta, female: true } : delta);
        }),
    ]);
    if (stale()) return false;

    const next: LoadedPiece[] = [];
    const dropUnused = () => next.filter((p) => !this.pieces.includes(p)).forEach((p) => p.container.dispose());
    try {
      for (const [i, w] of wanted.entries()) {
        const source = sources[i];
        if (!source) continue;
        const id = `unified/${w.file}`;
        const old = this.pieces.find(
          (p) => p.unified && p.id === id && p.role === w.role && p.unified.prop === w.prop && !next.includes(p),
        );
        const piece = old ?? this.makeUnifiedPiece(id, w.role, w.target, source, w.prop);
        next.push(piece);
        await this.paintUnifiedPiece(piece, w, state, manifest, warnings, stale);
        if (stale()) {
          dropUnused();
          return false;
        }
      }
    } catch (err) {
      dropUnused();
      throw err;
    }

    for (const old of this.pieces) if (!next.includes(old)) old.container.dispose();
    this.pieces = next;
    this.unifiedManifest = manifest;
    this.sliderBasis = { body: bodyBasis, head: headBasis };
    // Sliders may have moved on while the parts were loading
    const latest = this.lastState?.unified ? this.lastState : state;
    this.fitRig(latest);
    if (latest !== state) void this.repaintBody(latest);
    this.applyView();
    this.warnings = warnings;
    const gap = this.unifiedRig?.baseCollarGap ?? 0;
    if (gap > 1e-4) console.warn(`Unified base meshes: the neck seam is open by ${(gap * 1000).toFixed(2)} mm`);
    return true;
  }

  private makeUnifiedPiece(
    id: string,
    role: PlannedPiece["role"],
    target: "body" | "head",
    source: UnifiedParsedPiece,
    prop?: UnifiedPropEntry,
  ): LoadedPiece {
    const container = new AssetContainer(this.scene);
    const listed = source.glb.j.materials ?? [];
    // One entry per primitive, with names the painter and the exporter can rely on.
    const taken = new Set<string>();
    const materials = source.prims.map((prim) => {
      const from = listed[prim.material];
      const base = from?.name || `${role}_${prim.surface}`;
      let name = base;
      for (let n = 2; taken.has(name); n += 1) name = `${base}_${n}`;
      taken.add(name);
      return {
        name,
        doubleSided: from?.doubleSided,
        alphaMode: from?.alphaMode,
        alphaCutoff: from?.alphaCutoff,
        pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.8 },
      };
    });
    const parts = source.prims.map((prim, i) => {
      const from = materials[i];
      const mesh = new Mesh(`${id}#${i}`, this.scene);
      const mat = new PBRMaterial(from.name, this.scene);
      mat.backFaceCulling = !from.doubleSided;
      mat.alphaCutOff = from.alphaCutoff ?? 0.5;
      mesh.material = mat;
      mesh.sideOrientation = Material.CounterClockWiseSideOrientation;
      mesh.parent = this.holder;
      mesh.alwaysSelectAsActiveMesh = true;
      mesh.isPickable = false;
      mesh.useVertexColors = Boolean(prim.colors);
      mesh.setEnabled(false);
      container.meshes.push(mesh);
      container.materials.push(mat);
      return mesh;
    });
    return {
      role,
      id,
      container,
      offset: [0, 0, 0],
      parts,
      images: {},
      src: {
        ...source,
        glb: {
          j: { nodes: [], meshes: [], accessors: [], bufferViews: [], materials },
          b: new Uint8Array(0),
        },
        prims: source.prims.map((prim, i) => ({ ...prim, material: i })),
      },
      unified: { source, target, prop, painted: new Map() },
    };
  }

  private async paintUnifiedPiece(
    p: LoadedPiece,
    dye: UnifiedDye,
    state: Creator2State,
    manifest: UnifiedManifest,
    warnings: string[],
    stale: () => boolean,
  ): Promise<void> {
    const info = p.unified!;
    const store = this.data.unified;
    const base = p.role === "body" || p.role === "head";
    for (const [i, prim] of info.source.prims.entries()) {
      const mat = p.container.materials[i] as PBRMaterial;
      const layers = base ? planUnifiedLayers(info.target, prim.surface, state, manifest) : [];
      const recipe = JSON.stringify(base ? layers : [dye.tint, dye.color]);
      if (info.painted.get(mat.name) === recipe) continue;

      let im: ComposedCreator2Image;
      if (base) {
        const load = (file: string): Promise<PixelImage | null> =>
          store.pixels(file).catch((err: unknown) => {
            warnings.push(err instanceof Error ? err.message : String(err));
            return null;
          });
        const [images, mixes] = await Promise.all([
          Promise.all(layers.map((layer) => load(layer.file))),
          Promise.all(layers.map((layer) => (layer.mix ? load(layer.mix.file) : null))),
        ]);
        // Without its base picture a surface keeps the look the GLB came with.
        const bottom = images[0] ?? (await readGlbBaseColor(info.source.glb, prim.material));
        const stack = layers.flatMap((layer, k) => {
          const image = k === 0 ? bottom : images[k];
          return image ? [{ image, layer, mix: mixes[k] }] : [];
        });
        im = prim.surface === "skin" ? composeUnifiedLayers(stack) : composeUnifiedLayers(stack, bottom.w, bottom.h);
      } else {
        const own = await readGlbBaseColor(info.source.glb, prim.material);
        const mode = info.source.glb.j.materials?.[prim.material]?.alphaMode;
        const data = !dye.color
          ? own.data
          : dye.tint === "hair"
            ? dyePixels(own.data, dye.color, true)
            : dyeCloth(own.data, dye.color);
        im = {
          w: own.w,
          h: own.h,
          data,
          alpha: mode === "BLEND" || mode === "MASK" ? mode : "OPAQUE",
          wrap: own.wrap,
          smooth: true,
        };
      }
      // A newer build may already have painted this piece.
      if (stale()) return;
      p.images![mat.name] = im;
      this.showImage(mat, im, im.wrap ?? "CC");
      info.painted.set(mat.name, recipe);
    }
    if (p.role === "body") await this.embossBody(p, state, stale);
  }

  /** Put the body's own normal map on it, as strong as the Muscle Definition slider asks. */
  private async embossBody(p: LoadedPiece, state: Creator2State, stale: () => boolean): Promise<void> {
    const info = p.unified!;
    const at = info.source.prims.findIndex((prim) => prim.surface === "skin");
    const mat = p.container.materials[at] as PBRMaterial | undefined;
    if (!mat) return;
    if (info.normalStrength === undefined) {
      const map = await readGlbNormalMap(info.source.glb, info.source.prims[at].material).catch(() => null);
      if (stale() || info.normalStrength !== undefined) return;
      info.normalStrength = map?.strength ?? 0;
      if (map) {
        const { data, w, h } = map.image;
        const t = new RawTexture(data, w, h, Engine.TEXTUREFORMAT_RGBA, this.scene, true, false, Texture.TRILINEAR_SAMPLINGMODE);
        mat.bumpTexture = t;
        // glTF normal maps in a right-handed scene
        mat.invertNormalMapX = false;
        mat.invertNormalMapY = true;
        mat.onDisposeObservable.add(() => t.dispose());
      }
    }
    if (mat.bumpTexture) {
      mat.bumpTexture.level = muscleNormalStrength(state.unified?.sliders.muscleDefinition ?? 0, info.normalStrength);
    }
  }

  /** Repaint only the body's skin, for dragging the Muscle Definition slider. */
  async repaintBody(state: Creator2State): Promise<void> {
    const body = this.pieces[0];
    if (!body?.unified || !this.unifiedManifest) return;
    this.lastState = state;
    const run = this.buildTicket;
    const mine = (this.repaintTicket += 1);
    const stale = () => this.disposed || run !== this.buildTicket || mine !== this.repaintTicket;
    await this.paintUnifiedPiece(body, { tint: "dye", color: null }, state, this.unifiedManifest, [], stale);
  }

  private fitUnifiedRig(state: Creator2State): void {
    const manifest = this.unifiedManifest;
    if (!manifest || !state.unified) return;
    const [body, head, ...rest] = this.pieces.map((p) => p.unified!);
    const morphs = (target: "body" | "head"): UnifiedAppliedMorph[] =>
      planUnifiedMorphs(state.unified!, manifest, target).flatMap(({ entry, amount }) => {
        const delta = this.unifiedMorphs.get(entry.file);
        return delta ? [{ delta, amount }] : [];
      });
    const rig = assembleUnifiedRig({
      manifest,
      body: body.source,
      head: head.source,
      attachments: rest.flatMap(({ source, target, prop }) => (prop ? [] : [{ src: source, target }])),
      props: rest.flatMap(({ source, prop }) => (prop ? [{ ...prop, src: source }] : [])),
      bodyMorphs: morphs("body"),
      headMorphs: morphs("head"),
      bodySliders: state.bodyMorph,
      headSliders: state.headMorph,
      sliders: state.unified.sliders,
      asymmetry: state.unified.asymmetry,
      sliderBasis: this.sliderBasis,
      sex: state.unified.sex,
      height: state.height,
      bulk: state.bulk,
    });
    // `makeUnifiedPiece` lists one material per primitive; the exporter looks them up there.
    for (const prims of rig.pieces) prims.forEach((prim, i) => (prim.material = i));
    this.applyRig(rig);
    this.showPieces();
  }

  capturePng(): Promise<Blob | null> {
    this.scene.render();
    return new Promise((resolve) => this.canvas.toBlob((b) => resolve(b), "image/png"));
  }

  async exportGlb(wrestlerName: string): Promise<Uint8Array> {
    if (!this.rig) throw new Error("No wrestler assembled yet");
    const rig = this.rig;

    const J: {
      asset: { version: string; generator: string };
      scene: number;
      scenes: Array<{ name: string; nodes: number[] }>;
      nodes: Array<Record<string, unknown>>;
      meshes: Array<Record<string, unknown>>;
      skins: Array<Record<string, unknown>>;
      materials: Array<Record<string, unknown>>;
      textures: Array<Record<string, unknown>>;
      images: Array<Record<string, unknown>>;
      samplers: Array<Record<string, unknown>>;
      accessors: Array<Record<string, unknown>>;
      bufferViews: Array<Record<string, unknown>>;
      buffers: Array<{ byteLength: number }>;
      extensionsUsed: string[];
    } = {
      asset: { version: "2.0", generator: "VPG HD Character Creator 2 (VPG Rig 2.0)" },
      scene: 0,
      scenes: [{ name: wrestlerName, nodes: [] }],
      nodes: [],
      meshes: [],
      skins: [],
      materials: [],
      textures: [],
      images: [],
      samplers: [],
      accessors: [],
      bufferViews: [],
      buffers: [],
      extensionsUsed: ["KHR_materials_unlit"],
    };

    const chunks: Uint8Array[] = [];
    let size = 0;
    const push = (u8: Uint8Array) => {
      const pad = -size & 3;
      if (pad) {
        chunks.push(new Uint8Array(pad));
        size += pad;
      }
      const o = size;
      chunks.push(u8);
      size += u8.length;
      return o;
    };
    const addView = (d: ArrayBufferView, target?: number) =>
      J.bufferViews.push({
        buffer: 0,
        byteOffset: push(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)),
        byteLength: d.byteLength,
        ...(target ? { target } : {}),
      }) - 1;

    const widths: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
    const compType = (d: Uint8Array | Uint16Array | Float32Array) =>
      d instanceof Uint8Array ? 5121 : d instanceof Uint16Array ? 5123 : 5126;

    const addData = (
      d: Uint8Array | Uint16Array | Float32Array,
      type: keyof typeof widths,
      target?: number,
      more?: Record<string, unknown>,
    ) =>
      J.accessors.push({
        bufferView: addView(d, target),
        componentType: compType(d),
        count: d.length / widths[type],
        type,
        ...more,
      }) - 1;

    const bounds = (v: Float32Array) => {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < v.length; i += 1) {
        min[i % 3] = Math.min(min[i % 3], v[i]);
        max[i % 3] = Math.max(max[i % 3], v[i]);
      }
      return { min, max };
    };

    for (const b of rig.bones) {
      J.nodes.push({ name: b.name, translation: b.translation, rotation: b.rotation });
      if (b.parent >= 0) {
        const parentNode = J.nodes[b.parent];
        const children = (parentNode.children as number[] | undefined) ?? [];
        children.push(J.nodes.length - 1);
        parentNode.children = children;
      }
    }

    J.skins.push({
      name: "VPG_Rig_2_0",
      skeleton: 0,
      joints: rig.bones.map((_, i) => i),
      inverseBindMatrices: addData(Float32Array.from(rig.bones.flatMap((b) => b.inverseBind)), "MAT4"),
    });

    const arm: Record<string, unknown> = { name: "Armature", children: [] as number[] };
    if (Math.abs(rig.scale - 1) > 1e-4) arm.scale = [rig.scale, rig.scale, rig.scale];

    for (const [i, p] of this.pieces.entries()) {
      if (!rig.pieces[i].length) continue;
      const { j, b } = p.src!.glb;
      const base = {
        materials: J.materials.length,
        textures: J.textures.length,
        images: J.images.length,
        samplers: J.samplers.length,
      };
      for (const x of j.images ?? []) {
        const v = j.bufferViews[x.bufferView];
        const o = v.byteOffset ?? 0;
        J.images.push({ ...x, name: x.name || undefined, bufferView: addView(b.subarray(o, o + v.byteLength)) });
      }
      for (const x of j.samplers ?? []) J.samplers.push(x);
      for (const x of j.textures ?? []) {
        J.textures.push({ ...x, source: x.source + base.images, sampler: x.sampler + base.samplers });
      }
      for (const m of j.materials) {
        const n = structuredClone(m);
        const im = m.name ? p.images?.[m.name] : undefined;
        if (im && m.name) {
          const [slot, def, wrap] = m.name.split("|");
          const wrapStr = wrap ?? im.wrap ?? "CC";
          J.images.push({
            name: slot.replace(":", "_"),
            mimeType: "image/png",
            bufferView: addView(await encodePng(im)),
          });
          J.samplers.push({
            magFilter: im.smooth ? 9729 : 9728,
            minFilter: im.smooth ? 9987 : 9728,
            wrapS: GLTF_WRAP_MAP[wrapStr[0]] ?? 33071,
            wrapT: GLTF_WRAP_MAP[wrapStr[1]] ?? 33071,
          });
          J.textures.push({ source: J.images.length - 1, sampler: J.samplers.length - 1 });
          n.name = def ? (slot[0] === "o" ? def : slot.replace(":", "_")) : m.name;
          n.pbrMetallicRoughness ??= {};
          n.pbrMetallicRoughness.baseColorTexture = { index: J.textures.length - 1 };
          delete n.alphaMode;
          if (im.alpha !== "OPAQUE") n.alphaMode = im.alpha;
        } else if (n.pbrMetallicRoughness?.baseColorTexture) {
          n.pbrMetallicRoughness.baseColorTexture.index += base.textures;
        }
        J.materials.push(n);
      }

      const primitives = rig.pieces[i].map((g) => ({
        attributes: {
          POSITION: addData(g.positions, "VEC3", 34962, bounds(g.positions)),
          NORMAL: addData(g.normals, "VEC3", 34962),
          TEXCOORD_0: addData(g.uvs, "VEC2", 34962),
          ...(g.colors ? { COLOR_0: addData(g.colors, "VEC4", 34962) } : {}),
          JOINTS_0: addData(g.joints, "VEC4", 34962),
          WEIGHTS_0: addData(g.weights, "VEC4", 34962),
        },
        indices: addData(g.indices, "SCALAR", 34963),
        material: g.material + base.materials,
      }));
      J.meshes.push({ name: p.id, primitives });
      (arm.children as number[]).push(J.nodes.push({ name: p.id, mesh: J.meshes.length - 1, skin: 0 }) - 1);
    }

    (arm.children as number[]).push(0);
    J.scenes[0].nodes.push(J.nodes.push(arm) - 1);

    for (const k of ["textures", "images", "samplers"] as const) {
      if (!J[k].length) delete (J as Record<string, unknown>)[k];
    }

    push(new Uint8Array(0));
    const bin = size + (-size & 3);
    J.buffers = [{ byteLength: bin }];

    const js = new TextEncoder().encode(JSON.stringify(J));
    const jl = js.length + (-js.length & 3);
    const out = new Uint8Array(28 + jl + bin);
    const dv = new DataView(out.buffer);
    out.fill(32, 20, 20 + jl);
    out.set(js, 20);
    [0x46546c67, 2, out.length, jl, 0x4e4f534a].forEach((x, idx) => dv.setUint32(idx * 4, x, true));
    dv.setUint32(20 + jl, bin, true);
    dv.setUint32(24 + jl, 0x4e4942, true);
    let offset = 28 + jl;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  dispose(): void {
    this.disposed = true;
    this.resizeObserver.disconnect();
    this.idleGroup?.dispose();
    this.idleGroup = null;
    this.idleClip?.container.dispose();
    this.idleClip = null;
    for (const p of this.pieces) p.container.dispose();
    this.pieces = [];
    this.skeleton?.dispose();
    this.wireMat.dispose();
    this.scene.dispose();
    this.engine.dispose();
  }
}
