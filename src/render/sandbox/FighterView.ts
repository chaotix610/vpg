import type { AnimationGroup } from "@babylonjs/core/Animations/animationGroup";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import "@babylonjs/core/Animations/animatable";

import type { HdModelIndex } from "@/content/characterCatalog";
import type { CharacterManifest, CostumeRecipe } from "@/content/characterLook";
import { FIGHTER_CLIPS } from "@/content/fighterClips";
import { BreastPhysics } from "@/render/character/breastPhysics";
import { VpgCharacterRig } from "@/render/character/VpgCharacterRig";
import { retarget, type LoadedAsset } from "@/render/viewer/retarget";
import type { Motion } from "@/sim/movement/standing";

const CROSSFADE_SECONDS = 0.14;
/** Feet may slide a little rather than whirl. */
const PLAYBACK_LIMITS = [0.5, 1.8] as const;

export type FighterClipAssets = Readonly<Record<Motion, LoadedAsset>>;

/** What a fighter is made of. `hd` is null for the classic Character Editor's parts. */
export interface FighterLook {
  readonly recipe: CostumeRecipe;
  readonly heightScale: number;
  readonly hd: HdModelIndex | null;
}

export interface FighterPose {
  readonly x: number;
  readonly z: number;
  readonly facing: number;
  readonly motion: Motion;
  /** Metres per second over the floor. */
  readonly speed: number;
}

/** One wrestler in the room: a character rig, its clips, and where it stands. */
export class FighterView {
  private readonly place: TransformNode;
  private rig: VpgCharacterRig | null = null;
  private breasts: BreastPhysics | null = null;
  /** Clips fitted to the current rig's bone lengths. */
  private readonly groups = new Map<Motion, AnimationGroup>();
  /** How much each playing clip counts; together always 1. */
  private readonly weights = new Map<Motion, number>();
  private motion: Motion = "stand";
  private ticket = 0;
  private disposed = false;

  constructor(
    name: string,
    private readonly scene: Scene,
    private readonly manifest: CharacterManifest,
    private readonly shadows: ShadowGenerator,
    private readonly clips: FighterClipAssets,
  ) {
    this.place = new TransformNode(name, scene);
  }

  /**
   * Dresses the fighter. The previous look stays until the new one is ready. Returns the problems
   * found, or null when a newer call took over.
   */
  async dress(look: FighterLook): Promise<string[] | null> {
    const ticket = (this.ticket += 1);
    const rig = new VpgCharacterRig(this.scene, this.manifest, { shadows: this.shadows, hd: look.hd });
    // Out of sight until it has its first pose, so nobody flashes up in a T-pose.
    rig.rootNode.setEnabled(false);
    rig.rootNode.parent = this.place;
    rig.setHeightScale(look.heightScale);
    let summary;
    try {
      summary = await rig.build(look.recipe);
    } catch (error) {
      rig.dispose();
      if (ticket !== this.ticket) return null;
      throw error;
    }
    if (!summary || this.disposed || ticket !== this.ticket) {
      rig.dispose();
      return null;
    }

    this.removeRig();
    this.rig = rig;
    this.breasts = rig.isFemaleRig ? BreastPhysics.forRig(rig) : null;
    this.weights.set(this.motion, 1);
    this.group(this.motion)?.setWeightForAllAnimatables(1);
    rig.rootNode.setEnabled(true);
    return summary.problems;
  }

  /** Puts the fighter in place and moves the blend between clips on. Call once per frame. */
  draw(pose: FighterPose, seconds: number): void {
    this.place.position.set(pose.x, 0, pose.z);
    this.place.rotation.y = pose.facing;
    this.motion = pose.motion;
    if (!this.rig) return;

    const current = this.group(pose.motion);
    const { stride } = FIGHTER_CLIPS[pose.motion];
    if (current && stride) {
      const [slowest, fastest] = PLAYBACK_LIMITS;
      current.speedRatio = Math.min(Math.max(pose.speed / stride, slowest), fastest);
    }

    const before = this.weights.get(pose.motion) ?? 0;
    const now = Math.min(1, before + seconds / CROSSFADE_SECONDS);
    // What the current clip gains, the others give up in proportion.
    const rest = before < 1 ? (1 - now) / (1 - before) : 0;
    this.weights.set(pose.motion, now);
    for (const [motion, weight] of this.weights) {
      const next = motion === pose.motion ? now : weight * rest;
      const group = this.groups.get(motion);
      if (next > 0) {
        this.weights.set(motion, next);
        group?.setWeightForAllAnimatables(next);
      } else {
        this.weights.delete(motion);
        group?.stop();
      }
    }
  }

  /** Call after the animations of a frame ran. */
  moveSoftBody(seconds: number): void {
    this.breasts?.update(seconds);
  }

  /** The playing group for a motion, started if need be. */
  private group(motion: Motion): AnimationGroup | null {
    if (!this.rig) return null;
    let group = this.groups.get(motion);
    if (!group) {
      group = retarget(this.clips[motion], this.rig, this.scene).group;
      this.groups.set(motion, group);
    }
    if (!group.isStarted) {
      group.start(true, 1, group.from, group.to);
      group.setWeightForAllAnimatables(0);
    }
    return group;
  }

  private removeRig(): void {
    for (const group of this.groups.values()) group.dispose();
    this.groups.clear();
    this.weights.clear();
    this.breasts = null;
    this.rig?.dispose();
    this.rig = null;
  }

  dispose(): void {
    this.disposed = true;
    this.removeRig();
    this.place.dispose();
  }
}
