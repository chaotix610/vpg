import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AnimationGroup } from "@babylonjs/core/Animations/animationGroup";
import type { Material } from "@babylonjs/core/Materials/material";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { ANIM_DIR, CHAR_DIR, dirName, encodePath, naturalSort, resolveAssets } from "@/content/animationLibrary";
import { loadBundledWrestler, loadCreatorCatalog, loadCreatorManifest } from "@/content/characterCatalog";
import { CharacterLookBook, heightScaleFor } from "@/content/characterLook";
import { savedBundledEdit, savedCreatedById, savedCustomCharactersForViewer } from "@/save/characterStore";
import { BreastPhysics } from "@/render/character/breastPhysics";
import { VpgCharacterRig } from "@/render/character/VpgCharacterRig";
import { describeAsset, retarget, type LoadedAsset, type RigTarget } from "./retarget";
import { CAMERA_HOME, createViewer } from "./scene";

const DEFAULT_CLIP = "shared/standing/stances/standing-movement-style-0.glb";
export const CUSTOM_CHARACTER_PREFIX = "custom:";

/** Everything the viewer can show, sorted. Clip paths are relative to ANIM_DIR. */
export interface ViewerCatalog {
  characters: string[];
  /** Friendly labels for custom created characters (keyed by entry in `characters`). */
  characterLabels: Map<string, string>;
  clips: string[];
  /** Folder path -> the clips directly inside it, in folder order. */
  folders: Map<string, string[]>;
  /** The character and clip picked on start-up (from the URL hash, or the defaults). */
  startCharacter: string;
  startClip: string;
}

/** What the screen needs to draw. Sent whenever it changes, including every frame while a clip plays. */
export interface ViewerState {
  status: string;
  error: boolean;
  /** Character path within CHAR_DIR, once loaded. */
  character: string | null;
  /** The character is on the female rig, so `setJiggle()` shows. */
  canJiggle: boolean;
  /** Clip path within ANIM_DIR, once loaded. */
  clip: string | null;
  /** Display name of the playing clip. */
  clipName: string;
  hasClip: boolean;
  playing: boolean;
  frame: number;
  from: number;
  to: number;
  fps: number;
}

export type ViewerCamMode = "body" | "face";
export type ViewerMeshView = "tex" | "texlit" | "wire" | "clay" | "claylit";

export interface PlaybackOptions {
  speed: number;
  loop: boolean;
  follow: boolean;
  /** Strength of the breast movement: 0 is off, 1 is normal. */
  jiggle: number;
  camMode?: ViewerCamMode;
  viewMode?: ViewerMeshView;
}

export interface AnimationViewerHandle {
  /** Resolves with the catalog once the file lists are in, or null when they could not be read. */
  ready: Promise<ViewerCatalog | null>;
  /** Swaps the character, keeping the clip, its time and its play/pause state. */
  loadCharacter(file: string): void;
  loadClip(path: string): void;
  togglePlay(): void;
  /** Pauses and moves by whole 30 fps frames. */
  stepFrame(delta: number): void;
  /** Pauses on a frame, for the timeline. */
  seek(frame: number): void;
  setSpeed(speed: number): void;
  setLoop(loop: boolean): void;
  setFollow(follow: boolean): void;
  setJiggle(strength: number): void;
  setCamMode(mode: ViewerCamMode): void;
  setViewMode(mode: ViewerMeshView): void;
  /** Orbits the camera, in radians. */
  orbit(alpha: number, beta: number): void;
  /** Scales the camera distance; below 1 moves in. */
  zoom(factor: number): void;
  dispose(): void;
}

interface ClipTime {
  frame: number;
  playing: boolean;
}

/**
 * Runs the animation viewer on `canvas`. The viewer owns the Babylon scene and
 * playback only: all of its UI, and all input apart from the mouse orbiting the
 * camera, belongs to the screen that hosts it (AnimationViewer.vue).
 */
export function startAnimationViewer(
  canvas: HTMLCanvasElement,
  onState: (state: ViewerState) => void,
  options: PlaybackOptions,
): AnimationViewerHandle {
  const playback = {
    ...options,
    camMode: options.camMode ?? ("body" as ViewerCamMode),
    viewMode: options.viewMode ?? ("texlit" as ViewerMeshView),
  };
  const state = {
    disposed: false,
    assetBase: "",
    char: null as LoadedAsset | null,
    customChar: null as { path: string; rig: VpgCharacterRig } | null,
    breasts: null as BreastPhysics | null,
    clip: null as LoadedAsset | null,
    group: null as AnimationGroup | null,     // retargeted clip playing on the character
    fps: 60,
    clipFrame: null as ClipTime | null,       // carried across a character switch
  };
  const activeRig = (): RigTarget | null => state.customChar?.rig ?? state.char;
  const activeCharPath = (): string | null => state.customChar?.path ?? state.char?.path ?? null;
  const view: ViewerState = {
    status: "Starting…",
    error: false,
    character: null,
    canJiggle: false,
    clip: null,
    clipName: "",
    hasClip: false,
    playing: false,
    frame: 0,
    from: 0,
    to: 0,
    fps: 60,
  };

  const viewer = createViewer(canvas);
  const { scene, camera, shadows, hemi, sun, clayHemi, frontClayLight } = viewer;
  // The pad's bindings drive the camera instead (C buttons); Babylon's own arrow
  // keys would otherwise spin it while the menu cursor moves.
  camera.inputs.removeByType("ArcRotateCameraKeyboardMoveInput");

  // -------------------------------------------------------------- shading & camera framing

  interface OriginalMeshLook {
    mat: Material | null;
    useVertexColors: boolean;
  }

  interface OriginalMatLook {
    unlit?: boolean;
    disableLighting?: boolean;
    emissiveTexture?: BaseTexture | null;
    emissiveColor?: Color3;
  }

  const originalMeshLooks = new WeakMap<AbstractMesh, OriginalMeshLook>();
  const originalMatLooks = new WeakMap<Material, OriginalMatLook>();
  const clayMats = new WeakMap<Material, StandardMaterial>();

  const wireMat = new StandardMaterial("viewerWire", scene);
  wireMat.wireframe = true;
  wireMat.disableLighting = true;
  wireMat.emissiveColor = new Color3(0.72, 0.92, 1);
  wireMat.backFaceCulling = false;

  function clayOf(mat: Material | null): StandardMaterial {
    if (!mat) return wireMat;
    const existing = clayMats.get(mat);
    if (existing) return existing;
    const c = new StandardMaterial("viewerClay", scene);
    c.diffuseColor = new Color3(0.76, 0.64, 0.56);
    c.specularColor = new Color3(0.06, 0.06, 0.06);
    c.specularPower = 24;
    c.backFaceCulling = mat.backFaceCulling;
    c.twoSidedLighting = true;
    c.sideOrientation = mat.sideOrientation;
    if (mat instanceof PBRMaterial && mat.transparencyMode && mat.albedoTexture) {
      c.opacityTexture = mat.albedoTexture;
      c.transparencyMode = 1;
      c.alphaCutOff = mat.transparencyMode === 1 ? mat.alphaCutOff : 0.25;
    } else if (mat instanceof StandardMaterial && mat.diffuseTexture && mat.useAlphaFromDiffuseTexture) {
      c.opacityTexture = mat.diffuseTexture;
      c.transparencyMode = 1;
      c.alphaCutOff = 0.25;
    }
    clayMats.set(mat, c);
    mat.onDisposeObservable.add(() => c.dispose());
    return c;
  }

  function applyViewMode() {
    const mode = playback.viewMode;
    const lit = mode === "texlit";
    const clay = mode === "clay" || mode === "claylit";

    // Lighting setup matches Creator2Stage while keeping the reference floor grid visible.
    hemi.setEnabled(mode !== "clay");
    hemi.intensity = mode === "claylit" ? 0.42 : 0.6;
    sun.setEnabled(lit || mode === "claylit");
    sun.intensity = mode === "claylit" ? 0.85 : 1.8;
    clayHemi.setEnabled(mode === "clay");
    frontClayLight.setEnabled(mode === "clay");

    if (state.customChar) {
      state.customChar.rig.setAppearance({
        view: mode === "wire" ? "wireframe" : clay ? "clay" : "texture",
        unlit: mode === "tex",
      });
    }

    if (state.char) {
      for (const m of state.char.container.materials) {
        let orig = originalMatLooks.get(m);
        if (!orig) {
          if (m instanceof PBRMaterial) {
            orig = { unlit: m.unlit };
          } else if (m instanceof StandardMaterial) {
            orig = {
              disableLighting: m.disableLighting,
              emissiveTexture: m.emissiveTexture,
              emissiveColor: m.emissiveColor.clone(),
            };
          } else {
            orig = {};
          }
          originalMatLooks.set(m, orig);
        }
        if (m instanceof PBRMaterial) {
          m.unlit = mode === "tex" ? true : (orig.unlit ?? false);
        } else if (m instanceof StandardMaterial) {
          if (mode === "tex") {
            m.disableLighting = true;
            m.emissiveTexture = m.diffuseTexture;
            m.emissiveColor = m.diffuseTexture ? Color3.White() : m.diffuseColor.clone();
          } else {
            m.disableLighting = orig.disableLighting ?? false;
            m.emissiveTexture = orig.emissiveTexture ?? null;
            if (orig.emissiveColor) m.emissiveColor.copyFrom(orig.emissiveColor);
          }
        }
      }
      for (const mesh of state.char.container.meshes) {
        if (mesh.getTotalVertices() === 0) continue;
        let orig = originalMeshLooks.get(mesh);
        if (!orig) {
          orig = { mat: mesh.material, useVertexColors: mesh.useVertexColors };
          originalMeshLooks.set(mesh, orig);
        }
        mesh.material = clay ? clayOf(orig.mat) : mode === "wire" ? wireMat : orig.mat;
        mesh.useVertexColors = orig.useVertexColors && (lit || mode === "tex");
      }
    }
  }

  function faceTargetPosition(out: Vector3): boolean {
    const rig = activeRig();
    if (!rig) return false;
    const head = rig.nodes.get("head");
    if (head) {
      head.computeWorldMatrix(true);
      const p = head.getAbsolutePosition();
      out.set(p.x, p.y + 0.08, p.z);
      return true;
    }
    const neck = rig.nodes.get("neck_01");
    if (neck) {
      neck.computeWorldMatrix(true);
      const p = neck.getAbsolutePosition();
      out.set(p.x, p.y + 0.18, p.z);
      return true;
    }
    return false;
  }

  function bodyTargetPosition(out: Vector3): void {
    const pelvis = activeRig()?.nodes.get("pelvis");
    if (pelvis) {
      pelvis.computeWorldMatrix(true);
      const p = pelvis.getAbsolutePosition();
      out.set(p.x, CAMERA_HOME.y, p.z);
      return;
    }
    out.copyFrom(CAMERA_HOME);
  }

  function frameCamera() {
    if (playback.camMode === "face") {
      if (!faceTargetPosition(camera.target)) {
        camera.target.set(CAMERA_HOME.x, CAMERA_HOME.y + 0.65, CAMERA_HOME.z);
      }
      camera.beta = 1.45;
      camera.radius = 0.95;
    } else {
      bodyTargetPosition(camera.target);
      camera.beta = 1.25;
      camera.radius = 4.4;
    }
  }

  applyViewMode();

  function emit() {
    if (state.disposed) return;
    const g = state.group;
    view.character = activeCharPath();
    view.canJiggle = !!state.breasts;
    view.clip = state.clip?.path ?? null;
    view.hasClip = !!g;
    view.clipName = g?.name ?? "";
    view.playing = !!g?.isPlaying;
    view.frame = g ? g.getCurrentFrame() : 0;
    view.from = g?.from ?? 0;
    view.to = g?.to ?? 0;
    view.fps = state.fps;
    onState({ ...view });
  }

  function setStatus(text: string, isError = false) {
    view.status = text;
    view.error = isError;
    emit();
  }

  const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
  const loadContainer = (path: string) => viewer.loadContainer(state.assetBase + encodePath(path));

  function applyClip() {
    state.group?.dispose();
    state.group = null;
    const rig = activeRig();
    if (!rig || !state.clip) return emit();

    const { group, fps } = retarget(state.clip, rig, scene);
    state.group = group;
    state.fps = fps;
    group.onAnimationGroupEndObservable.add(emit);
    group.start(playback.loop, playback.speed, group.from, group.to);
    emit();
  }

  // -------------------------------------------------------------- loading

  let charToken = 0;
  async function loadCharacter(file: string) {
    const token = ++charToken;
    setStatus(`Loading character ${file}…`);
    try {
      if (file.startsWith(CUSTOM_CHARACTER_PREFIX)) {
        const id = file.slice(CUSTOM_CHARACTER_PREFIX.length);
        const manifest = await loadCreatorManifest();
        const created = savedCreatedById(id);
        let doc = created;
        if (!doc) {
          const bundled = await loadBundledWrestler(id);
          const edit = savedBundledEdit(id);
          doc = edit ? { ...structuredClone(bundled), profile: edit.profile, look: edit.look } : structuredClone(bundled);
        }
        const look = new CharacterLookBook(manifest, await loadCreatorCatalog());
        const costume = look.normalise(structuredClone(doc.look.costumes[0]));
        const recipe = look.recipe(costume, { entrance: false, weapon: doc.profile.attributes });
        const rig = new VpgCharacterRig(scene, manifest, { shadows });
        rig.setHeightScale(heightScaleFor(doc.profile.heightRaw ?? 13));
        const built = await rig.build(recipe);
        if (state.disposed || token !== charToken || !built) {
          rig.dispose();
          return;
        }
        state.group?.dispose();
        state.group = null;
        state.char?.container.dispose();
        state.char = null;
        state.customChar?.rig.dispose();
        state.customChar = { path: file, rig };
      } else {
        const container = await loadContainer(CHAR_DIR + file);
        if (state.disposed || token !== charToken) return container.dispose();
        const char = describeAsset(file, container);
        state.group?.dispose();
        state.group = null;
        state.customChar?.rig.dispose();
        state.customChar = null;
        state.char?.container.dispose();
        container.addAllToScene();
        for (const mesh of container.meshes) {
          if (mesh.getTotalVertices() > 0) shadows.addShadowCaster(mesh, false);
        }
        state.char = char;
      }
      state.breasts = BreastPhysics.forRig(activeRig()!);
      if (state.breasts) state.breasts.strength = playback.jiggle;
      const carried = state.clipFrame;
      state.clipFrame = null;
      applyClip();
      if (carried) restoreTime(carried);
      applyViewMode();
      if (playback.camMode === "face") frameCamera();
      setStatus(describe());
    } catch (err) {
      if (!state.disposed && token === charToken) setStatus(`Couldn't load ${file}: ${errorText(err)}`, true);
    }
    saveHash();
  }

  let clipToken = 0;
  async function loadClip(path: string) {
    const token = ++clipToken;
    setStatus(`Loading ${path}…`);
    try {
      const container = await loadContainer(ANIM_DIR + path);
      if (state.disposed || token !== clipToken) return container.dispose();
      state.clip?.container.dispose();
      state.clip = describeAsset(path, container);
      applyClip();
      setStatus(describe());
    } catch (err) {
      if (!state.disposed && token === clipToken) setStatus(`Couldn't load ${path}: ${errorText(err)}`, true);
    }
    saveHash();
  }

  function restoreTime({ frame, playing }: ClipTime) {
    const g = state.group;
    if (!g) return;
    g.goToFrame(Math.min(Math.max(frame, g.from), g.to));
    if (!playing) g.pause();
    emit();
  }

  function describe() {
    const charPath = activeCharPath();
    if (!state.clip) return charPath ? `${charPath} loaded` : "";
    const g = state.group;
    const secs = g ? ((g.to - g.from) / state.fps).toFixed(2) : "?";
    return `${ANIM_DIR}${state.clip.path} · ${secs}s` + (state.assetBase ? ` · from ${new URL(state.assetBase, location.href).host}` : "");
  }

  // -------------------------------------------------------------- transport

  /** Starts a group that was never started (or was stopped) in a paused state, so it can be posed. */
  function ensureStarted(g: AnimationGroup) {
    if (!g.isStarted) {
      g.start(playback.loop, playback.speed, g.from, g.to);
      g.pause();
    }
  }

  function togglePlay() {
    const g = state.group;
    if (!g) return;
    if (g.isPlaying) g.pause();
    else if (!g.isStarted || (!playback.loop && g.getCurrentFrame() >= g.to)) {
      g.stop();
      g.start(playback.loop, playback.speed, g.from, g.to);
    } else g.play(playback.loop);
    emit();
  }

  /** Seconds of the clip passed by stepping since the last frame was drawn. */
  let stepped = 0;

  function pauseAt(g: AnimationGroup, frame: number) {
    ensureStarted(g);
    g.pause();
    g.goToFrame(Math.min(Math.max(frame, g.from), g.to));
    emit();
  }

  function seek(frame: number) {
    const g = state.group;
    if (!g) return;
    stepped = 0;
    state.breasts?.settle();
    pauseAt(g, frame);
  }

  function stepFrame(delta: number) {
    const g = state.group;
    if (!g) return;
    // Clips are authored at 30 fps; one step is one authored frame whatever the file's tick rate.
    const step = state.fps / 30;
    const current = Math.round((g.getCurrentFrame() - g.from) / step);
    const count = Math.round((g.to - g.from) / step);
    let next = current + delta;
    if (next < 0) next = count;          // wrap, so the pose loops like the clip
    else if (next > count) next = 0;
    // One frame on is the clip playing, so the breasts move with it. Any other jump starts them from rest.
    if (next !== current + 1) return seek(g.from + next * step);
    stepped += 1 / 30;
    pauseAt(g, g.from + next * step);
  }

  // -------------------------------------------------------------- URL hash (bookmarkable)

  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    return { character: p.get("character"), animation: p.get("animation") };
  }

  function saveHash() {
    if (state.disposed) return;
    const p = new URLSearchParams();
    const charPath = activeCharPath();
    if (charPath) p.set("character", charPath);
    if (state.clip) p.set("animation", state.clip.path);
    history.replaceState(null, "", "#" + p.toString().replace(/%2F/g, "/"));
  }

  // -------------------------------------------------------------- per-frame updates

  const followTarget = new Vector3();
  scene.onBeforeRenderObservable.add(() => {
    if (playback.viewMode === "clay") {
      frontClayLight.direction = camera.getForwardRay().direction;
    }
    const playing = !!state.group?.isPlaying;
    const paused = !playing && !!state.group?.isStarted;
    // On the clip's clock: slow motion slows the bounce down too and a pause holds it. After the
    // last frame of a clip that does not loop, it swings out.
    state.breasts?.update(paused ? stepped : (viewer.engine.getDeltaTime() / 1000) * playback.speed);
    stepped = 0;
    if (playback.follow && state.group) {
      if (playback.camMode === "face") {
        if (faceTargetPosition(followTarget)) {
          Vector3.LerpToRef(camera.target, followTarget, 0.14, camera.target);
        }
      } else {
        const pelvis = activeRig()?.nodes.get("pelvis");
        if (pelvis) {
          const p = pelvis.getAbsolutePosition();
          followTarget.set(p.x, CAMERA_HOME.y, p.z);
          Vector3.LerpToRef(camera.target, followTarget, 0.08, camera.target);
        }
      }
    }
    if (playing) emit();
  });

  // -------------------------------------------------------------- start up

  async function init(): Promise<ViewerCatalog | null> {
    setStatus("Indexing animations…");
    let listing;
    try {
      listing = await resolveAssets();
    } catch (err) {
      setStatus(`Couldn't list the animation files: ${errorText(err)}.`, true);
      return null;
    }
    if (state.disposed) return null;
    state.assetBase = listing.assetBase;
    const folders = new Map<string, string[]>();
    for (const p of listing.animations) {
      const d = dirName(p);
      const list = folders.get(d);
      if (list) list.push(p);
      else folders.set(d, [p]);
    }

    const want = readHash();
    const characterLabels = new Map<string, string>();
    const customEntries = savedCustomCharactersForViewer();
    const customKeys: string[] = [];
    for (const item of customEntries) {
      const key = `${CUSTOM_CHARACTER_PREFIX}${item.id}`;
      customKeys.push(key);
      characterLabels.set(key, `${item.name} (${item.custom ? "Custom" : "Edited"})`);
    }
    const characters = [...listing.characters, ...customKeys];
    const clips = listing.animations;
    const startCharacter = want.character && characters.includes(want.character) ? want.character
      : listing.characters.find((f) => /mannequin/i.test(f)) ?? characters[0];
    const startClip = [want.animation, DEFAULT_CLIP].find((p): p is string => !!p && clips.includes(p)) ?? clips[0];

    // Character first, then the clip, so the clip retargets onto it straight away.
    void loadCharacter(startCharacter).then(() => {
      if (!state.disposed) void loadClip(startClip);
    });

    return {
      characters,
      characterLabels,
      clips,
      folders: new Map([...folders].sort(([a], [b]) => naturalSort(a, b))),
      startCharacter,
      startClip,
    };
  }

  return {
    ready: init(),
    loadCharacter(file) {
      state.clipFrame = state.group ? { frame: state.group.getCurrentFrame(), playing: state.group.isPlaying } : null;
      void loadCharacter(file);
    },
    loadClip(path) {
      void loadClip(path);
    },
    togglePlay,
    stepFrame,
    seek,
    setSpeed(speed) {
      playback.speed = speed;
      if (state.group) state.group.speedRatio = speed;
    },
    setLoop(loop) {
      playback.loop = loop;
      if (state.group) state.group.loopAnimation = loop;
    },
    setFollow(follow) {
      playback.follow = follow;
      if (!follow) {
        if (playback.camMode === "face") {
          if (!faceTargetPosition(camera.target)) {
            camera.target.set(CAMERA_HOME.x, CAMERA_HOME.y + 0.65, CAMERA_HOME.z);
          }
        } else {
          camera.target.copyFrom(CAMERA_HOME);
        }
      }
    },
    setJiggle(strength) {
      playback.jiggle = strength;
      if (state.breasts) state.breasts.strength = strength;
    },
    setCamMode(mode) {
      playback.camMode = mode;
      frameCamera();
    },
    setViewMode(mode) {
      playback.viewMode = mode;
      applyViewMode();
    },
    orbit(alpha, beta) {
      camera.alpha += alpha;
      camera.beta = Math.min(Math.max(camera.beta + beta, 0.1), camera.upperBetaLimit ?? Math.PI);
    },
    zoom(factor) {
      const lower = camera.lowerRadiusLimit ?? 0.1;
      const upper = camera.upperRadiusLimit ?? 100;
      camera.radius = Math.min(Math.max(camera.radius * factor, lower), upper);
    },
    dispose() {
      state.disposed = true;
      state.customChar?.rig.dispose();
      state.customChar = null;
      viewer.dispose();
      // Back on the menu, the URL no longer points at a clip.
      history.replaceState(null, "", location.pathname + location.search);
    },
  };
}
