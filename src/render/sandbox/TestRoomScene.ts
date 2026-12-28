import { Engine } from "@babylonjs/core/Engines/engine";
import { Scene } from "@babylonjs/core/scene";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { GLTFLoaderAnimationStartMode } from "@babylonjs/loaders/glTF/glTFFileLoader.pure";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import "../registerLoaders";

import { ANIM_DIR } from "@/content/animationLibrary";
import { publicAssetUrl } from "@/content/assetPaths";
import type { CharacterManifest } from "@/content/characterLook";
import { FIGHTER_CLIPS } from "@/content/fighterClips";
import { describeAsset, type LoadedAsset } from "@/render/viewer/retarget";
import { UPDATES_PER_SECOND, wrapAngle, type Motion } from "@/sim/movement/standing";
import { FIGHTER_IDS, ROOM_HALF_SIZE, type FighterId, type FighterState, type TestRoomState } from "@/sim/testRoom";
import { FighterView, type FighterClipAssets, type FighterLook, type FighterPose } from "./FighterView";
import { buildRoom } from "./room";

/** From the south, looking north, so that Up on the D-pad goes into the screen. */
const HOME_VIEW = { alpha: -Math.PI / 2, beta: 1.22, radius: 6.5 } as const;
const CAMERA_HEIGHT = 0.95;
const CAMERA_FOLLOW_PER_SECOND = 7;
const LIGHT_DISTANCE = 16;

/** Draws the Test Room. It holds no rules: the game hands it states through `show()`. */
export class TestRoomScene {
  private readonly engine: Engine;
  private readonly scene: Scene;
  private readonly camera: ArcRotateCamera;
  private readonly key: DirectionalLight;
  private readonly fighters: Record<FighterId, FighterView>;
  private readonly resizeObserver: ResizeObserver;
  private disposed = false;

  /** `onFrame` runs before each picture with the seconds since the last one, and is expected to call `show()`. */
  static async create(
    canvas: HTMLCanvasElement,
    manifest: CharacterManifest,
    onFrame: (seconds: number) => void,
  ): Promise<TestRoomScene> {
    const engine = new Engine(canvas, true, { stencil: true, preserveDrawingBuffer: true });
    try {
      const scene = new Scene(engine);
      return new TestRoomScene(canvas, engine, scene, manifest, await loadClips(scene), onFrame);
    } catch (error) {
      engine.dispose();
      throw error;
    }
  }

  private constructor(
    canvas: HTMLCanvasElement,
    engine: Engine,
    scene: Scene,
    manifest: CharacterManifest,
    clips: FighterClipAssets,
    onFrame: (seconds: number) => void,
  ) {
    this.engine = engine;
    this.scene = scene;
    engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 2));
    scene.clearColor = new Color4(0.043, 0.055, 0.078, 1);

    const camera = new ArcRotateCamera(
      "testRoomCamera", HOME_VIEW.alpha, HOME_VIEW.beta, HOME_VIEW.radius, new Vector3(0, CAMERA_HEIGHT, 0), scene,
    );
    camera.attachControl(canvas, true);
    // Keys belong to the wrestler, and panning would fight the camera that follows them.
    camera.inputs.removeByType("ArcRotateCameraKeyboardMoveInput");
    camera.panningSensibility = 0;
    camera.minZ = 0.05;
    camera.fov = 0.8;
    camera.lowerRadiusLimit = 1.2;
    camera.upperRadiusLimit = 24;
    camera.lowerBetaLimit = 0.1;
    camera.upperBetaLimit = Math.PI / 2;
    camera.wheelDeltaPercentage = 0.012;
    camera.pinchDeltaPercentage = 0.012;
    this.camera = camera;

    // The same lights as in the character editors, so the wrestlers look the same here.
    const sky = new HemisphericLight("sky", new Vector3(0.15, 1, -0.35), scene);
    sky.intensity = 0.78;
    sky.groundColor = new Color3(0.28, 0.26, 0.32);
    this.key = new DirectionalLight("key", new Vector3(-0.4, -1.15, 0.8).normalize(), scene);
    this.key.intensity = 1.1;
    this.key.shadowMinZ = 1;
    this.key.shadowMaxZ = LIGHT_DISTANCE * 2.5;

    const shadows = new ShadowGenerator(2048, this.key);
    shadows.usePercentageCloserFiltering = true;
    shadows.bias = 0.0005;
    shadows.normalBias = 0.01;
    shadows.darkness = 0.45;

    buildRoom(scene, ROOM_HALF_SIZE);
    this.fighters = {
      player: new FighterView("player", scene, manifest, shadows, clips),
      opponent: new FighterView("opponent", scene, manifest, shadows, clips),
    };

    const seconds = () => Math.min(engine.getDeltaTime() / 1000, 0.1);
    scene.onBeforeAnimationsObservable.add(() => onFrame(seconds()));
    scene.onAfterAnimationsObservable.add(() => {
      for (const id of FIGHTER_IDS) this.fighters[id].moveSoftBody(seconds());
    });
    engine.runRenderLoop(() => scene.render());
    this.resizeObserver = new ResizeObserver(() => engine.resize());
    this.resizeObserver.observe(canvas);
  }

  dress(id: FighterId, look: FighterLook): Promise<string[] | null> {
    return this.fighters[id].dress(look);
  }

  /** Draws the moment `part` (0 to 1) of the way from one update's state to the next. */
  show(before: TestRoomState, now: TestRoomState, part: number, seconds: number): void {
    for (const id of FIGHTER_IDS) this.fighters[id].draw(poseBetween(before[id], now[id], part), seconds);

    const { x, z } = poseBetween(before.player, now.player, part);
    const follow = 1 - Math.exp(-CAMERA_FOLLOW_PER_SECOND * seconds);
    const { target } = this.camera;
    target.set(target.x + (x - target.x) * follow, CAMERA_HEIGHT, target.z + (z - target.z) * follow);
    // The light comes along so that the depth range of its shadows always covers the fighters.
    this.key.position.copyFrom(target).subtractInPlace(this.key.direction.scale(LIGHT_DISTANCE));
  }

  resetCamera(): void {
    this.camera.alpha = HOME_VIEW.alpha;
    this.camera.beta = HOME_VIEW.beta;
    this.camera.radius = HOME_VIEW.radius;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resizeObserver.disconnect();
    this.engine.stopRenderLoop();
    for (const id of FIGHTER_IDS) this.fighters[id].dispose();
    this.scene.dispose();
    this.engine.dispose();
  }
}

function poseBetween(before: FighterState, now: FighterState, part: number): FighterPose {
  const x = now.position.x - before.position.x;
  const z = now.position.z - before.position.z;
  return {
    x: before.position.x + x * part,
    z: before.position.z + z * part,
    facing: before.facing + wrapAngle(now.facing - before.facing) * part,
    motion: now.motion,
    speed: Math.hypot(x, z) * UPDATES_PER_SECOND,
  };
}

async function loadClips(scene: Scene): Promise<FighterClipAssets> {
  const base = import.meta.env.VITE_ASSET_BASE || import.meta.env.BASE_URL;
  const entries = await Promise.all(
    Object.entries(FIGHTER_CLIPS).map(async ([motion, { path }]): Promise<[string, LoadedAsset]> => {
      const container = await LoadAssetContainerAsync(publicAssetUrl(ANIM_DIR + path, base), scene, {
        pluginExtension: ".glb",
        pluginOptions: { gltf: { animationStartMode: GLTFLoaderAnimationStartMode.NONE } },
      });
      return [motion, describeAsset(path, container)];
    }),
  );
  return Object.fromEntries(entries) as Record<Motion, LoadedAsset>;
}
