import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { RigTarget } from "@/render/viewer/retarget";
import { BREAST_BONES, BREAST_BONE_LENGTH } from "@/content/vpgFemaleRig";

/**
 * Secondary motion for the two breast bones of the female VPG Rig (`vpgFemaleRig.ts`).
 *
 * No clip keys these bones. Each breast is one mass on a damped spring, held to the point of
 * the chest where the rest pose has it, and simulated in world space, so it lags, bounces and
 * settles with whatever the chest does: a step, a slam, a throw. It only draws; nothing in the
 * simulation may read it.
 *
 * Call `update()` once per frame, after the animations and before rendering.
 */
export const BREAST_SPRING = {
  /** Bounces per second of a small movement. */
  frequency: 3.1,
  /** Share of critical damping: lower keeps bouncing for longer. */
  damping: 0.26,
  /** Metres of stretch at which the spring has become twice as stiff, so hard hits do not fly off. */
  stiffening: 0.032,
  /** How much of gravity shows when the chest leans away from upright, where the rest shape already has it. */
  gravity: 0.45,
  /** Share of the movement that shows sideways, up and down, and in and out of the chest. */
  sideways: 0.75,
  vertical: 1,
  forward: 0.6,
  /** Metres the breast can move at most, approached softly. */
  limit: 0.042,
} as const;

/** Share of the movement made by shifting the bone; turning it makes the rest. */
const SHIFT = 0.5;
const GRAVITY = 9.81;
/** Longest simulation step in seconds, so the motion does not depend on the frame rate. */
const STEP = 1 / 240;
/** A frame longer than this (a hidden tab, a slow load) is simulated as if it took this long. */
const LONGEST_FRAME = 0.1;
/** A chest faster than this, in metres per second, was put somewhere else (a clip looping or changing). */
const TELEPORT_SPEED = 20;
const MAX_STRETCH = 5;

interface Breast {
  readonly node: TransformNode;
  readonly restPosition: Vector3;
  readonly restRotation: Quaternion;
  /** World position of the attachment in the last frame. */
  readonly anchor: Vector3;
  /** World velocity of the attachment, once two frames have shown it. */
  chestVelocity: Vector3 | null;
  /** Where the mass is and how fast it moves, both relative to the attachment, in world axes. */
  readonly offset: Vector3;
  readonly velocity: Vector3;
}

export class BreastPhysics {
  /** 0 is off, 1 is normal. */
  strength = 1;
  private settled = false;

  /** Null for a character without breast bones, which is every character on the standard rig. */
  static forRig(rig: RigTarget): BreastPhysics | null {
    const nodes = BREAST_BONES.map((name) => rig.nodes.get(name));
    return nodes.every((node) => node?.parent) ? new BreastPhysics(nodes as TransformNode[]) : null;
  }

  private readonly breasts: readonly Breast[];

  private constructor(nodes: readonly TransformNode[]) {
    this.breasts = nodes.map((node) => ({
      node,
      restPosition: node.position.clone(),
      restRotation: node.rotationQuaternion?.clone() ?? Quaternion.FromEulerVector(node.rotation),
      anchor: new Vector3(),
      chestVelocity: null,
      offset: new Vector3(),
      velocity: new Vector3(),
    }));
  }

  /** Forgets all movement: the next update starts from rest in whatever pose the chest then has. */
  settle(): void {
    this.settled = false;
  }

  /** Moves on by `seconds` of the character's own time: 0 while paused, less than real time in slow motion. */
  update(seconds: number): void {
    const dt = Math.min(Math.max(seconds, 0), LONGEST_FRAME);
    for (const breast of this.breasts) this.move(breast, dt);
    this.settled = true;
  }

  private move(breast: Breast, dt: number): void {
    const { node, anchor, offset, velocity } = breast;
    const chest = (node.parent as TransformNode).computeWorldMatrix(true);
    const rest = Matrix.Compose(Vector3.OneReadOnly, breast.restRotation, breast.restPosition).multiply(chest);
    const target = Vector3.TransformCoordinates(new Vector3(0, BREAST_BONE_LENGTH, 0), rest);
    // The rest shape hangs along the bone's Z. Only the difference to where down now is pulls on it.
    const down = Vector3.TransformNormal(new Vector3(0, 0, 1), rest);
    const scale = down.length() || 1;
    const pull = new Vector3(0, -1, 0).subtractInPlace(down.scaleInPlace(1 / scale)).scaleInPlace(GRAVITY * BREAST_SPRING.gravity);

    const omega = 2 * Math.PI * BREAST_SPRING.frequency;
    const soft = BREAST_SPRING.stiffening * scale;
    const stiffness = () => omega * omega * (1 + Math.min(offset.length() / soft, MAX_STRETCH) ** 2);

    if (!this.settled) {
      breast.chestVelocity = null;
      velocity.setAll(0);
      offset.setAll(0);
      for (let i = 0; i < 12; i += 1) {
        // Halfway each time: the spring stiffens as it stretches, and a full step would swing past.
        Vector3.LerpToRef(offset, pull.scale(1 / stiffness()), 0.5, offset);
      }
    } else if (dt > 0) {
      const before = breast.chestVelocity;
      let chestVelocity: Vector3 | null = target.subtract(anchor).scaleInPlace(1 / dt);
      if (chestVelocity.length() / scale > TELEPORT_SPEED) chestVelocity = before;
      // The mass keeps its own speed when the chest changes speed.
      if (before && chestVelocity) velocity.addInPlace(before).subtractInPlace(chestVelocity);
      breast.chestVelocity = chestVelocity;
      const steps = Math.ceil(dt / STEP);
      const h = dt / steps;
      for (let i = 0; i < steps; i += 1) {
        const k = stiffness();
        const drag = 2 * BREAST_SPRING.damping * Math.sqrt(k);
        velocity.addInPlace(pull.subtract(offset.scale(k)).subtractInPlace(velocity.scale(drag)).scaleInPlace(h));
        offset.addInPlace(velocity.scale(h));
      }
    }
    anchor.copyFrom(target);
    this.pose(breast, Vector3.TransformNormal(offset, Matrix.Invert(rest)));
  }

  /** Puts the bone where the mass is. `moved` is in the bone's own rest axes: X sideways, Y out of the chest, Z down. */
  private pose({ node, restPosition, restRotation }: Breast, moved: Vector3): void {
    moved.x *= BREAST_SPRING.sideways;
    moved.y *= BREAST_SPRING.forward;
    moved.z *= BREAST_SPRING.vertical;
    const length = moved.length();
    const strength = Math.max(this.strength, 0);
    if (length > 0) moved.scaleInPlace((strength * BREAST_SPRING.limit * Math.tanh(length / BREAST_SPRING.limit)) / length);

    const shift = moved.scale(SHIFT);
    const aim = moved.subtract(shift);
    aim.y += BREAST_BONE_LENGTH;
    const turn = Quaternion.FromUnitVectorsToRef(Vector3.UpReadOnly, aim.normalize(), new Quaternion());
    node.position.copyFrom(shift.applyRotationQuaternion(restRotation).addInPlace(restPosition));
    node.rotationQuaternion = restRotation.multiply(turn);
  }
}
