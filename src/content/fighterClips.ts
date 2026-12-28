import type { Motion } from "@/sim/movement/standing";

export interface FighterClip {
  /** Path relative to public/assets/animations/. */
  readonly path: string;
  /**
   * How fast the feet travel in the clip, in metres per second. The clips walk on the spot, so
   * playback is sped up or slowed down to match the wrestler's real speed. Null plays as authored.
   */
  readonly stride: number | null;
}

const WALKING = "shared/standing/walking/";

/** The clip for each motion, in movement style 0. Strides were measured from the planted foot. */
export const FIGHTER_CLIPS: Readonly<Record<Motion, FighterClip>> = {
  stand: { path: "shared/standing/stances/standing-movement-style-0.glb", stride: null },
  walkForward: { path: `${WALKING}walk-forward-movement-style-0.glb`, stride: 1.45 },
  walkBackward: { path: `${WALKING}walk-backward-movement-style-0.glb`, stride: 1.2 },
  walkRight: { path: `${WALKING}walk-sideways-one-side-movement-style-0.glb`, stride: 0.8 },
  walkLeft: { path: `${WALKING}walk-sideways-other-side-movement-style-0.glb`, stride: 0.8 },
  run: { path: "shared/running/running/run-movement-styles-0-to-3.glb", stride: 5.1 },
};
