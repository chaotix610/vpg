#!/usr/bin/env node
/**
 * Prints the default VPG Rig 2.0 layout of the modular Character Creator as JSON.
 *
 * The layout comes from `computeVpgRigLayout` in src/content/vpgRig.ts with the
 * creator manifest's skeleton and the default flat-sole settings, exactly as
 * VpgCharacterRig builds it before any part is loaded. The HD part builder
 * (scripts/blender/build_hd_creator_parts.py) takes the bones, their order and
 * the floor from this layout and puts the joints where the Quaternius body has
 * them, so both sides share one source of truth.
 *
 * Usage (Node 22.6+):
 *   node --experimental-strip-types --no-warnings scripts/export-vpg-rig-layout.mjs > layout.json
 */
import { readFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// src/ imports omit the .ts extension (Vite resolves them); add it for Node.
register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    if (specifier.startsWith(".") && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context);
    throw err;
  }
}`),
);

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { computeVpgRigLayout, DEFAULT_AKI_SOLE_Y, DEFAULT_AKI_TOE_Z } = await import(
  pathToFileURL(path.join(repo, "src/content/vpgRig.ts")).href
);
const manifest = JSON.parse(readFileSync(path.join(repo, "public/assets/characters/creator/manifest.json"), "utf8"));

const layout = computeVpgRigLayout(manifest.skeleton.bones, manifest.skeleton.boneOrder, {
  soleY: DEFAULT_AKI_SOLE_Y,
  toeZL: DEFAULT_AKI_TOE_Z,
  toeZR: DEFAULT_AKI_TOE_Z,
  headCenterAki: manifest.skeleton.headCenter,
});

process.stdout.write(
  JSON.stringify({
    scale: layout.scale,
    soleY: layout.soleY,
    hipOffset: layout.hipOffset,
    headCenter: layout.headCenter,
    akiToVpgJoint: layout.akiToVpgJoint,
    akiTpose: layout.akiTpose,
    bones: layout.bones.map((bone) => ({
      jointIndex: bone.jointIndex,
      name: bone.name,
      parent: bone.parent,
      worldHead: bone.worldHead,
      worldRotation: bone.worldRotation,
      localTranslation: bone.localTranslation,
      localRotation: bone.localRotation,
    })),
  }),
);
