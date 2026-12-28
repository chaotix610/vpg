import type { PadControl } from "@/input/controls";

/**
 * How a wrestler on their feet moves: standing, walking and running, after
 * docs/combat/COMBAT.md §2–3. Distances are metres, time is counted in updates.
 *
 * World axes: +Z is north and +X is east. A facing of 0 looks north and grows
 * clockwise, so PI / 2 looks east.
 */

export const UPDATES_PER_SECOND = 30;

/** Size of one original game unit, from the scale of the HD creator's rig (`hd-models.json`). */
const UNIT = 0.0099;
const TURN_PER_UPDATE = Math.PI / 6;
/** Forward walking speed in units per update by speed level. The guide gives levels 0 and 3; 1 and 2 lie evenly between. */
const WALK_UNITS = [4.5, 5.25, 6, 6.75] as const;
const RUN_FACTOR = 2;
/** The guide says only that walking away is slower. Placeholder until MOVEMENT.md is in the repository. */
const BACKWARD_FACTOR = 0.75;

export interface Vec2 {
  readonly x: number;
  readonly z: number;
}

/** What the wrestler is doing. The renderer picks the clip from it. */
export type Motion = "stand" | "walkForward" | "walkBackward" | "walkLeft" | "walkRight" | "run";

export interface StandingState {
  readonly position: Vec2;
  readonly facing: number;
  readonly motion: Motion;
  /** Where a run is heading (unit length). It carries on after the buttons are let go. */
  readonly runDirection: Vec2 | null;
}

/** The part of a pad that the rules read, so tests and AI can pass plain sets. */
export interface PadInput {
  readonly held: ReadonlySet<PadControl>;
  readonly pressed: ReadonlySet<PadControl>;
}

const D_PAD: readonly PadControl[] = ["dpadUp", "dpadDown", "dpadLeft", "dpadRight"];

/** The D-pad as a world direction of length 1, or null when it is not held. Up is always north. */
export function padDirection(held: ReadonlySet<PadControl>): Vec2 | null {
  const x = Number(held.has("dpadRight")) - Number(held.has("dpadLeft"));
  const z = Number(held.has("dpadUp")) - Number(held.has("dpadDown"));
  const length = Math.hypot(x, z);
  return length ? { x: x / length, z: z / length } : null;
}

/** An angle between -PI and PI. */
export function wrapAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

export function angleOf(direction: Vec2): number {
  return Math.atan2(direction.x, direction.z);
}

export function turnTowards(facing: number, goal: number, most = TURN_PER_UPDATE): number {
  const turn = wrapAngle(goal - facing);
  return wrapAngle(facing + Math.min(Math.max(turn, -most), most));
}

/** Metres per update when walking forward. `speed` is the wrestler's speed rating, 1 to 3. */
export function walkSpeed(speed: number): number {
  const level = Math.min(Math.max(Math.round(speed), 0), WALK_UNITS.length - 1);
  return WALK_UNITS[level] * UNIT;
}

/** Which way a step goes as seen by the wrestler. Diagonals count as forward or backward. */
function walkMotion(direction: Vec2, facing: number): Motion {
  const angle = wrapAngle(angleOf(direction) - facing);
  if (Math.abs(angle) <= Math.PI / 3) return "walkForward";
  if (Math.abs(angle) >= (Math.PI * 2) / 3) return "walkBackward";
  return angle > 0 ? "walkRight" : "walkLeft";
}

function moved(position: Vec2, direction: Vec2, distance: number): Vec2 {
  return { x: position.x + direction.x * distance, z: position.z + direction.z * distance };
}

/** One update of a wrestler on their feet. `focus` is where the opponent they face is; null keeps their facing. */
export function stepStanding(state: StandingState, pad: PadInput, focus: Vec2 | null, speed: number): StandingState {
  const direction = padDirection(pad.held);
  const toFocus = focus && { x: focus.x - state.position.x, z: focus.z - state.position.z };
  const focusDistance = toFocus ? Math.hypot(toFocus.x, toFocus.z) : 0;

  let runDirection = state.runDirection;
  if (runDirection) {
    // Any fresh D-pad or Run press ends the run.
    if (pad.pressed.has("cDown") || D_PAD.some((control) => pad.pressed.has(control))) runDirection = null;
  } else if (pad.pressed.has("cDown")) {
    const ahead = { x: Math.sin(state.facing), z: Math.cos(state.facing) };
    runDirection = direction ?? (toFocus && focusDistance > 0
      ? { x: toFocus.x / focusDistance, z: toFocus.z / focusDistance }
      : ahead);
  }

  if (runDirection) {
    return {
      position: moved(state.position, runDirection, walkSpeed(speed) * RUN_FACTOR),
      facing: turnTowards(state.facing, angleOf(runDirection)),
      motion: "run",
      runDirection,
    };
  }

  const facing = toFocus && focusDistance > 0 ? turnTowards(state.facing, angleOf(toFocus)) : state.facing;
  if (!direction) return { position: state.position, facing, motion: "stand", runDirection: null };

  const motion = walkMotion(direction, facing);
  const distance = walkSpeed(speed) * (motion === "walkBackward" ? BACKWARD_FACTOR : 1);
  return { position: moved(state.position, direction, distance), facing, motion, runDirection: null };
}
