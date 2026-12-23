/**
 * The female VPG Rig 2.0: the 71 bones of `VPG_RIG_TEMPLATE`, unchanged and in the same
 * order, followed by the two breast bones (see docs/animations/VPG-RIG.md, "Female Rig").
 *
 * No animation clip keys the breast bones, so every clip plays on both rigs. They are moved
 * at runtime by `src/render/character/breastPhysics.ts`.
 */
import type { Quat } from "./vpgRigTemplate";

/** Added after the 71 standard joints, in this order (skin joints 71 and 72). */
export const BREAST_BONES = ["breast_l", "breast_r"] as const;

/** The bone both hang from. */
export const BREAST_PARENT = "spine_03";

/**
 * World rest rotation [x, y, z, w] of both bones, in glTF axes: local Y points out of the
 * chest (+Z), local Z points down (-Y) and local X stays +X, the character's left.
 */
export const BREAST_REST_ROTATION: Quat = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];

/** Metres from a breast bone's head, inside the chest, forward along its Y to the most forward point of the breast. */
export const BREAST_BONE_LENGTH = 0.07;
