import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodePngRgba } from "@/content/characterLook";
import { VPG2_INDEX, VPG2_TEMPLATE } from "@/content/creator2Rig";
import {
  applyVertexDeltaMorph,
  assembleUnifiedRig,
  bindMeshToSurface,
  BODY_SLIDER_KEYS,
  calibrationState,
  computeNeckCollarMaxGap,
  deformBoundMesh,
  FACE_SLIDER_KEYS,
  HEAD_SLIDER_KEYS,
  newUnifiedBase,
  newUnifiedState,
  normalizeUnifiedState,
  parseSliderManifest,
  parseUnifiedGlb,
  parseUnifiedManifest,
  parseUnifiedMorph,
  parseUnifiedRosterPreset,
  planUnifiedMorphs,
  readSliderBasis,
  skinVertexCount,
  UNIFIED_SLIDER_KEYS,
  unifiedStateFromPreset,
  type Creator2UnifiedState,
  type UnifiedAssembledRig,
  type UnifiedFileEntry,
  type UnifiedSex,
  type UnifiedSliders,
} from "@/content/creator2Unified";
import { setSliderSides } from "@/content/creator2Sliders";
import type { PixelImage } from "@/content/creator2UnifiedStore";
import { composeUnifiedLayers, planUnifiedLayers, UNIFIED_CANVAS, type UnifiedPaintState } from "@/content/creator2UnifiedTexture";

const repo = new URL("../../../", import.meta.url);
const assets = new URL("public/assets/characters/creator2/unified/", repo);
const readJson = (url: URL) => JSON.parse(readFileSync(url, "utf8"));
const loadGlb = (file: string, kind: "base" | "part" = "base") =>
  parseUnifiedGlb(Uint8Array.from(readFileSync(new URL(file, assets))), kind);
const readMorph = (file: string) => parseUnifiedMorph(readJson(new URL(file, assets)));

const rawManifest = readJson(new URL("manifest.json", assets));
const manifest = parseUnifiedManifest(rawManifest);
const body = loadGlb(manifest.baseBody);
const head = loadGlb(manifest.baseHead);
const rigNames = VPG2_TEMPLATE.map(({ name }) => name);
const morphPlans = (sex: "male" | "female", target: "body" | "head") =>
  planUnifiedMorphs(newUnifiedState(sex), manifest, target);
const loadMorphPlan = (plan: ReturnType<typeof morphPlans>) =>
  plan.map(({ entry, amount }) => ({ delta: readMorph(entry.file), amount }));
const loadSliderBasis = (target: "body" | "head", profile = manifest.sliders) => {
  const file = profile?.[target];
  if (!file) throw new Error(`The shipped manifest is missing its ${target} slider basis`);
  const descriptor = parseSliderManifest(readJson(new URL(file, assets)));
  return readSliderBasis(descriptor, readFileSync(new URL(descriptor.binFile, assets)));
};
const sliderBasis = { body: loadSliderBasis("body"), head: loadSliderBasis("head") };
const calibrated = {
  body: loadSliderBasis("body", manifest.calibratedSliders),
  head: loadSliderBasis("head", manifest.calibratedSliders),
};
const refined = {
  body: loadSliderBasis("body", manifest.refinedSliders),
  head: loadSliderBasis("head", manifest.refinedSliders),
};
const proportions = { head: refined.head, body: loadSliderBasis("body", manifest.proportionSliders) };
const highpoly = {
  body: loadSliderBasis("body", manifest.highpolySliders),
  head: loadSliderBasis("head", manifest.highpolySliders),
};
const profiles = { calibrated, refined, proportions, highpoly };
const report = readJson(new URL("scripts/blender/slider_calibration.json", repo));
const manifestFiles = [...new Set([
  manifest.baseBody, manifest.baseHead, ...Object.values(manifest.textures),
  ...[
    manifest.bodyMorphs, manifest.headMorphs, manifest.hairMeshes, manifest.clothingLayers, manifest.bodySkins,
    manifest.clothingMeshes, manifest.faces, manifest.facialHair, manifest.hairlines, manifest.tattoos,
    manifest.eyeTypes, manifest.eyebrows, manifest.eyelashes, manifest.makeup, manifest.facepaint,
    manifest.frontHairMeshes, manifest.entranceProps, manifest.rosterPresets,
  ].flatMap((entries) => (entries ?? []).map(({ file }) => file)),
  ...(manifest.sliders ? Object.values(manifest.sliders) : []),
  sliderBasis.body.manifest.binFile, sliderBasis.head.manifest.binFile,
  ...Object.values(manifest.highpolySliders!), highpoly.body.manifest.binFile, highpoly.head.manifest.binFile,
  ...Object.values(manifest.proportionSliders!), proportions.body.manifest.binFile,
  ...Object.values(manifest.refinedSliders!), refined.body.manifest.binFile, refined.head.manifest.binFile,
  ...Object.values(manifest.calibratedSliders!), calibrated.body.manifest.binFile, calibrated.head.manifest.binFile,
])];

function listed<T extends UnifiedFileEntry>(entries: readonly T[] | undefined, id: string): T {
  const entry = entries?.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`The shipped manifest does not list ${id}`);
  return entry;
}

function loadPreset(id: string) {
  const entry = listed(manifest.rosterPresets, id);
  return parseUnifiedRosterPreset(readJson(new URL(entry.file, assets)));
}

function presetPaint(id: string) {
  return { ...unifiedStateFromPreset(loadPreset(id), manifest), inkOver: false };
}

const decodedPngs = new Map<string, Promise<PixelImage>>();
function loadPng(file: string): Promise<PixelImage> {
  let job = decodedPngs.get(file);
  if (!job) {
    job = decodePngRgba(readFileSync(new URL(file, assets))).then(({ width, height, rgba }) => ({ w: width, h: height, data: rgba }));
    decodedPngs.set(file, job);
  }
  return job;
}

async function composePlan(plan: ReturnType<typeof planUnifiedLayers>) {
  return composeUnifiedLayers(await Promise.all(plan.map(async (layer) => ({
    layer,
    image: await loadPng(layer.file),
    mix: layer.mix ? await loadPng(layer.mix.file) : undefined,
  }))));
}

function assemblePreset(state: Creator2UnifiedState): UnifiedAssembledRig {
  const hair = [state.hair, state.frontHair].filter(Boolean).map((id) => ({
    src: loadGlb(listed([...manifest.hairMeshes, ...(manifest.frontHairMeshes ?? [])], id).file, "part"),
    target: "head" as const,
  }));
  // As in Creator2Stage.ts, entrance attire is worn only in the entrance preview
  const entrance = state.previewEntrance
    ? state.entranceAttire.filter(({ id }) => !manifest.clothingLayers.some((layer) => layer.id === id))
    : [];
  const garments = [...[...state.meshes, ...entrance].map(({ id }) => id), state.hat].filter(Boolean).map((id) => {
    const { file, target } = listed(manifest.clothingMeshes, id);
    return { src: loadGlb(file, "part"), target };
  });
  return assembleUnifiedRig({
    manifest, body, head,
    sliderBasis: state.sliderProfile ? profiles[state.sliderProfile] : sliderBasis,
    asymmetry: state.asymmetry,
    bodyMorphs: loadMorphPlan(planUnifiedMorphs(state, manifest, "body")),
    headMorphs: loadMorphPlan(planUnifiedMorphs(state, manifest, "head")),
    sliders: state.sliders,
    sex: state.sex,
    attachments: [...hair, ...garments],
  });
}

function expectPilotRig(rig: UnifiedAssembledRig, boneCount: number, attachmentCount: number, label: string) {
  expect(rig.collarGap, label).toBeLessThan(1e-6);
  expect(Math.abs(rig.ground), label).toBeLessThanOrEqual(0.001);
  expect(rig.bones, label).toHaveLength(boneCount);
  expect(rig.pieces, label).toHaveLength(2 + attachmentCount);
  for (const [i, piece] of rig.pieces.entries()) {
    expect(piece.length, `${label} piece ${i}`).toBeGreaterThan(0);
    expect(piece.every(({ positions, normals, weights }) =>
      positions.length > 0 && normals.length === positions.length && weights.length === positions.length / 3 * 4 &&
      positions.every(Number.isFinite) && normals.every(Number.isFinite) && weights.every(Number.isFinite),
    ), `${label} piece ${i}`).toBe(true);
  }
}

/** Signed area on each rest triangle's plane. A zero also catches a collapsed face. */
function expectOrientation(rest: Float32Array, fitted: Float32Array, indices: Uint16Array, label: string) {
  const normal = (p: Float32Array, a: number, b: number, c: number) => {
    const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2];
    const u = p[c] - p[a], v = p[c + 1] - p[a + 1], w = p[c + 2] - p[a + 2];
    return [y * w - z * v, z * u - x * w, x * v - y * u];
  };
  const bad = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2];
    const [x, y, z] = normal(rest, a, b, c);
    const [u, v, w] = normal(fitted, a, b, c);
    if (!(x * u + y * v + z * w > 0)) bad.push(i / 3);
  }
  expect(bad, label).toEqual([]);
}

function expectOpaqueTexture({ w, h, data, alpha }: Awaited<ReturnType<typeof composePlan>>) {
  expect([w, h, alpha]).toEqual([UNIFIED_CANVAS, UNIFIED_CANVAS, "OPAQUE"]);
  expect(data).toHaveLength(w * h * 4);
  expect(data.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true);
}

const originalPilots = [
  { id: "2010_Eve", sex: "female", bones: 73, attachments: 2 },
  { id: "goldberg", sex: "male", bones: 71, attachments: 4 },
  { id: "2010_Jeff", sex: "male", bones: 71, attachments: 6 },
  { id: "2010_Taker", sex: "male", bones: 71, attachments: 4 },
] as const;
const malePilots = [
  { id: "2010_HHH", attachments: 4 },
  { id: "2010_Shawn", attachments: 2 },
  { id: "2010_Bigshow", attachments: 3 },
  { id: "2010_Jericho", attachments: 3 },
  { id: "2010_Christian", attachments: 3 },
  { id: "2010_Edge", attachments: 3 },
  { id: "2010_Matt", attachments: 3 },
  { id: "2009_JBL", attachments: 3 },
].map((row) => ({ ...row, sex: "male" as const, bones: 71 }));
const phase3 = [...malePilots, { id: "2010_Stephanie", sex: "female" as const, bones: 73, attachments: 2 }];
const pilots = [...originalPilots, ...phase3];
// Maximum extra mean error in mm for the frozen refined profile. Keep
// strict improvement on every other body and head, including the original ten.
const profileTradeoffs: Record<string, number> = {
  "2010_Christian.head": .15, "2010_Jericho.head": .01, "2010_Matt.body": .10, "2010_Stephanie.head": .05, "goldberg.head": .35,
};

describe("HD Character Creator 2 unified assets", () => {
  it("loads the version 1 manifest and resolves every referenced file", () => {
    // The loader permits omitted lists for older manifests. The shipped manifest declares them all.
    expect(rawManifest).toEqual(manifest);
    expect(manifest.version).toBe(1);
    expect([manifest.baseBody, manifest.baseHead]).toEqual(["base_body.glb", "base_head.glb"]);
    expect(manifest.neckCollar.bodyVertexIndices).toHaveLength(31);
    expect(manifest.neckCollar.headVertexIndices).toHaveLength(31);
    expect(manifest.hairMeshes.map(({ id }) => id)).toEqual(
      expect.arrayContaining(["sample_short_hair", "sample_long_hair"]),
    );

    expect(manifest.rosterPresets?.map(({ id }) => id).sort()).toEqual(pilots.map(({ id }) => id).sort());
    for (const file of manifestFiles) {
      expect(statSync(new URL(file, assets)).isFile(), file).toBe(true);
    }
  });

  it("decodes every manifest PNG at its authored resolution", async () => {
    // Eye and teeth art ships below the 512px body/head compositing resolution.
    const authoredSizes: Record<string, number> = {
      [manifest.textures.eyes]: 256,
      [manifest.textures.teeth]: 128,
      ...Object.fromEntries((manifest.eyeTypes ?? []).map(({ file }) => [file, 256])),
    };
    for (const file of manifestFiles.filter((path) => path.endsWith(".png"))) {
      const dimension = authoredSizes[file] ?? UNIFIED_CANVAS;
      const { w, h, data } = await loadPng(file);
      expect([w, h, data.length], file).toEqual([dimension, dimension, dimension * dimension * 4]);
    }
  }, 15_000);

  it("decodes every manifest GLB with complete glTF 2.0 JSON and BIN chunks", () => {
    for (const file of manifestFiles.filter((path) => path.endsWith(".glb"))) {
      const bytes = readFileSync(new URL(file, assets));
      expect(bytes.toString("ascii", 0, 4), file).toBe("glTF");
      expect(bytes.readUInt32LE(4), file).toBe(2);
      expect(bytes.readUInt32LE(8), file).toBe(bytes.length);
      const binHeader = 20 + bytes.readUInt32LE(12);
      expect(bytes.toString("ascii", 16, 20), file).toBe("JSON");
      expect(bytes.toString("ascii", binHeader + 4, binHeader + 8), file).toBe("BIN\0");
      expect(binHeader + 8 + bytes.readUInt32LE(binHeader), file).toBe(bytes.length);
      const kind = file === manifest.baseBody || file === manifest.baseHead ? "base" : "part";
      const mesh = parseUnifiedGlb(Uint8Array.from(bytes), kind);
      expect(mesh.prims.length, file).toBeGreaterThan(0);
      expect(mesh.prims.every(({ positions, indices }) => positions.length > 0 && indices.length > 0), file).toBe(true);
    }
  });

  it.each(pilots)("resolves every $id preset pick and normalizes its 75 sliders", ({ id, sex }) => {
    const entry = listed(manifest.rosterPresets, id);
    const preset = loadPreset(id);
    expect(preset).toMatchObject({ id: entry.id, name: entry.label, sex });
    const { unified } = unifiedStateFromPreset(preset, manifest);
    const singlePicks = {
      face: manifest.faces, bodySkin: manifest.bodySkins, hair: manifest.hairMeshes, hairline: manifest.hairlines, facialHair: manifest.facialHair,
      frontHair: [...(manifest.frontHairMeshes ?? []), ...manifest.hairlines], eyeType: manifest.eyeTypes,
      eyebrows: manifest.eyebrows, eyelashes: manifest.eyelashes, makeup: manifest.makeup, facepaint: manifest.facepaint,
      hat: manifest.clothingMeshes.filter(({ category }) => category === "hats_caps"),
    };
    for (const field of Object.keys(singlePicks) as (keyof typeof singlePicks)[]) {
      const pick = preset[field] ?? "";
      if (pick) listed(singlePicks[field], pick);
      expect(unified[field], field).toBe(pick);
    }

    expect(unified.tattoos).toEqual(preset.tattoos ?? []);
    for (const tattoo of unified.tattoos) listed(manifest.tattoos, tattoo);
    const stacks = {
      layers: manifest.clothingLayers, meshes: manifest.clothingMeshes,
      entranceAttire: [...manifest.clothingLayers, ...manifest.clothingMeshes], entranceProps: manifest.entranceProps,
    };
    for (const field of Object.keys(stacks) as (keyof typeof stacks)[]) {
      expect(unified[field], field).toEqual(preset[field] ?? []);
      for (const { id: pick } of unified[field]) listed<UnifiedFileEntry>(stacks[field], pick);
    }
    expect(normalizeUnifiedState(unified)).toEqual(unified);
    expect(unified).toMatchObject({
      sex,
      bodyMorph: preset.bodyMorph ?? null,
      headMorph: preset.headMorph ?? null,
    });
    expect(unified.sliders).toEqual(Object.fromEntries(UNIFIED_SLIDER_KEYS.map((key) => [key, preset.sliders[key] ?? 0])));
    expect(Object.values(unified.sliders).every((value) => Number.isFinite(value) && Math.abs(value) <= 100)).toBe(true);
  });

  it("assembles the dressed presets with their shipped attachments in anatomical height order", () => {
    let previousHeight = 0;
    for (const { id, sex, bones, attachments } of originalPilots) {
      const rig = assemblePreset(presetPaint(id).unified);
      expectPilotRig(rig, bones, attachments, id);
      expect(rig.female, id).toBe(sex === "female");
      const headTop = rig.pieces[1][0].positions.reduce((top, value, i) => i % 3 === 1 ? Math.max(top, value) : top, -Infinity);
      const height = headTop - rig.ground;
      expect(height, id).toBeGreaterThan(previousHeight);
      previousHeight = height;
    }
  });

  it.each(phase3)("assembles $id from editable sliders without an identity morph", ({ id, bones, attachments }) => {
    const state = presetPaint(id).unified;
    expect(state.sliderProfile).toBe("highpoly");
    expect(state).toMatchObject({ bodyMorph: null, headMorph: null });
    expect(Object.keys(loadPreset(id).sliders)).toHaveLength(75);
    const fit = manifest.calibrationRoster!.find((entry) => entry.id === id)!;
    expect(fit.reconstruction!.profile).toBe("highpoly");
    expect(state.sliders).toMatchObject(fit.reconstruction!.sliders);
    const rig = assemblePreset(state);
    expectPilotRig(rig, bones, attachments, id);
    for (const [i, part] of [body, head].entries()) {
      for (const [j, p] of part.prims.entries()) {
        expectOrientation(p.positions, rig.pieces[i][j].positions, p.indices, id + " " + p.surface);
      }
    }
  });

  it("keeps Jeff’s removable front hair close to the reference scalp and temples", () => {
    const rig = assemblePreset(presetPaint("2010_Jeff").unified);
    const crown = (p: Float32Array) => p.reduce((top, v, i) => i % 3 === 1 ? Math.max(top, v) : top, -Infinity);
    const top = crown(rig.pieces[1][0].positions);
    const hair = rig.pieces[3][0].positions;
    expect(crown(hair) - top).toBeGreaterThan(0.003);
    expect(crown(hair) - top).toBeLessThan(0.008);
    let halfWidth = 0;
    for (let i = 0; i < hair.length; i += 3) {
      if (hair[i + 1] > top - 0.08 && hair[i + 2] > -0.015) halfWidth = Math.max(halfWidth, Math.abs(hair[i]));
    }
    expect(halfWidth).toBeGreaterThan(0.085);
    expect(halfWidth).toBeLessThan(0.099);
  });

  it("keeps every registered reference separate from its dressed preset", () => {
    const rows = manifest.calibrationRoster!;
    expect(rows.map((row) => row.id)).toEqual([
      "2010_Taker", "2010_Jeff", "2010_Edge", "2010_Bigshow", "2010_HHH",
      "2010_Shawn", "2010_Benjamin", "2010_Eve", "2010_Stephanie", "2010_KellyKelly",
      "2010_Jericho", "2010_Christian", "2010_Matt", "2009_JBL", "goldberg",
    ]);
    expect(rows.filter((row) => row.sex === "female")).toHaveLength(3);
    const models = "public/assets/characters/models/";
    const files = readdirSync(new URL(models, repo)).filter((name) => name.endsWith("-highpoly.glb"));
    const highPoly = rows.filter((row) => row.source === "high-poly");
    const sources = highPoly.map(({ id, label, morph }) => {
      expect(manifest.rosterPresets!.some((preset) => preset.id === id)).toBe(true);
      expect(morph).toMatch(/_exact$/);
      const slug = morph.replace(/_exact$/, "");
      const analysis = readJson(new URL(`scripts/blender/exact_head_fits/${slug}_head_delta_analysis.json`, repo));
      const fileStem = id === "2010_HHH" ? "hhh" : label.toLowerCase().replaceAll(" ", "-");
      expect(analysis.targetGlb.toLowerCase()).toBe(models + fileStem + "-highpoly.glb");
      expect(analysis).toMatchObject({ character: slug, label });
      expect(analysis.headToBodyProportions.target.torsoMesh).toBeTruthy();
      expect(analysis.fitQuality.frontFace.meanMm).toBeLessThan(2);
      const exposed = analysis.fitQuality.outsidePadBounds ?? analysis.fitQuality.bodyAndNeckSurface;
      expect(exposed.meanMm).toBeLessThan(2.1);
      expect(analysis.morphFile).toBe(`public/assets/characters/creator2/unified/morphs/head/${morph}.json`);
      expect(analysis.bodyMorphFile).toBe(`public/assets/characters/creator2/unified/morphs/body/${morph}.json`);
      expect(analysis.fitQuality.eyeSeat.lidOverEyeMm[0]).toBeGreaterThan(0);
      expect(analysis.fitQuality.eyeSeat.socketUnderEyeMm[1]).toBeLessThan(0);
      expect(analysis.fitQuality).toMatchObject({ bodyFlips: 0, headFlips: 0, collarGapMm: 0, groundMm: 0 });
      return analysis.targetGlb;
    });
    expect(sources.sort()).toEqual(files.map((file) => models + file).sort());
    expect(new Set(rows.map((r) => r.morph)).size).toBe(rows.length);
    expect(() => parseUnifiedManifest({ ...rawManifest, calibrationRoster: [rows[0], rows[0]] })).toThrow(/duplicate/);
    expect(() => parseUnifiedManifest({ ...rawManifest, calibrationRoster: [{ ...rows[0], morph: "missing" }] }))
      .toThrow(/matching head and body/);
    expect(() => parseUnifiedManifest({ ...rawManifest, calibrationRoster: [{ ...rows[0], sex: "female" }] }))
      .toThrow(/matching head and body/);
  });

  it("keeps the split, basis version and 74 bounded geometric values together", () => {
    const rows = manifest.calibrationRoster!;
    const independent = ["2009_JBL", "2010_Christian", "2010_Edge", "2010_Jericho", "2010_Matt", "2010_Shawn", "goldberg"];
    const highpolyHoldout = ["2010_Edge", "2010_Matt", "2010_Shawn"];
    expect(rows.filter((r) => r.reconstruction?.split === "holdout").map((r) => r.id).sort())
      .toEqual(highpolyHoldout);
    expect(report.highpolyHoldout).toEqual(highpolyHoldout);
    expect(report.productionHoldout).toEqual(independent);
    expect(report.holdout).toEqual([...independent, "2010_KellyKelly"].sort());
    expect(newUnifiedBase("male", manifest).sliderProfile).toBe("highpoly");
    expect(normalizeUnifiedState({ sex: "male", sliderProfile: "highpoly" })?.sliderProfile).toBe("highpoly");
    expect(normalizeUnifiedState({ sex: "male", sliderProfile: "calibrated" })?.sliderProfile).toBe("calibrated");
    expect(normalizeUnifiedState({ sex: "female", sliders: { height: 14 } })?.sliderProfile).toBeUndefined();
    for (const { id } of originalPilots) expect(presetPaint(id).unified.sliderProfile).toBeUndefined();
    const row = rows[0], reconstruction = row.reconstruction!;
    const invalid = (extra: object) => parseUnifiedManifest({ ...rawManifest, calibrationRoster: [
      { ...row, reconstruction: { ...reconstruction, sliders: { ...reconstruction.sliders, ...extra } } },
    ] });
    expect(() => invalid({ noseAngle: 101 })).toThrow(/geometry sliders/);
    expect(() => invalid({ neckDepth: null })).toThrow(/geometry sliders/);
    expect(() => invalid({ muscleDefinition: 5 })).toThrow(/geometry sliders/);
    expect(() => parseUnifiedManifest({ ...rawManifest, highpolySliders: undefined })).toThrow(/reconstruction/);
    expect(() => parseUnifiedManifest({ ...rawManifest, calibratedSliders: { head: "../x" } })).toThrow();
  });

  it.each(manifest.calibrationRoster!)("reproduces the $label residuals using only the shared sliders", (row) => {
    const target = assemblePreset(calibrationState(row, manifest, false));
    const state = calibrationState(row, manifest, true);
    expect(state).toMatchObject({ bodyMorph: null, headMorph: null, sliderProfile: "highpoly" });
    expect(state.sliders.muscleDefinition).toBe(0);
    expect(normalizeUnifiedState(state)).toEqual(state);
    for (const part of ["head", "body"] as const) {
      const plan = planUnifiedMorphs(state, manifest, part);
      expect(plan.map(({ entry }) => entry.id)).toEqual(row.sex === "female" ? ["female_base"] : []);
    }
    const result = report.characters[row.id];
    expect(row.reconstruction!.split).toBe(result.highpolySplit);
    const prior = newUnifiedBase(row.sex, manifest);
    prior.sliderProfile = "refined";
    Object.assign(prior.sliders, result.calibratedSliders);
    const updated = { ...prior, sliderProfile: "proportions" as const };
    if (result.proportions) {
      // The frozen proportions profile improves Eve and Kelly. It is a worse
      // fit for the new suited Stephanie target, which stays on refined.
      if (row.id === "2010_Stephanie") {
        expect(result.calibrated.body.mean).toBeLessThan(result.proportions.body.mean);
      } else {
        expect(result.proportions.body.mean).toBeLessThan(result.calibrated.body.mean);
      }
      if (row.id === "2010_KellyKelly") {
        expect(result.highpoly.body.mean).toBeLessThan(result.proportions.body.mean);
      }
      expect(assemblePreset(prior).pieces[1][0].positions).toEqual(assemblePreset(updated).pieces[1][0].positions);
    }
    const legacy = newUnifiedState(row.sex);
    Object.assign(legacy.sliders, result.baselineSliders);
    const previous = newUnifiedState(row.sex);
    previous.sliderProfile = "calibrated";
    Object.assign(previous.sliders, result.previousSliders);
    const versions = [
      [state, result.highpoly],
      [prior, result.calibrated],
      [previous, result.previous],
      [legacy, result.baseline],
      ...(result.proportions ? [[updated, result.proportions] as const] : []),
    ] as const;
    for (const [test, measures] of versions) {
      const rig = assemblePreset(test);
      expectPilotRig(rig, row.sex === "female" ? 73 : 71, 0, row.label);
      expect((rig.collarGap * 1000).toFixed(4)).toBe("0.0000");
      expect((rig.ground * 1000).toFixed(4)).toBe("0.0000");
      for (const [i, part] of (["body", "head"] as const).entries()) {
        const a = rig.pieces[i][0].positions;
        const b = target.pieces[i][0].positions;
        let distance = 0;
        for (let v = 0; v < a.length; v += 3) {
          distance += Math.hypot(1000 * (a[v] - b[v]), 1000 * (a[v+1] - b[v+1]), 1000 * (a[v+2] - b[v+2]) + measures.alignZ);
        }
        expect(distance / (a.length / 3), part).toBeCloseTo(measures[part].mean, 2);
        // Highpoly strictly beats refined on every high-poly and training target,
        // matching calibrate_creator2_sliders.py's 0.05 mm tolerance on low-poly roster holdouts.
        const hpTolerance = row.source === "roster" && result.highpolySplit === "holdout" ? 0.05 : 0;
        expect(result.highpoly[part].mean).toBeLessThan(result.calibrated[part].mean + hpTolerance);
        // The published profiles predate these GLBs. Bound the three
        // regressions against calibrated and require improvement over baseline.
        const tolerance = profileTradeoffs[`${row.id}.${part}`] ?? 0;
        expect(result.calibrated[part].mean).toBeLessThan(result.previous[part].mean + tolerance);
        expect(result.calibrated[part].mean).toBeLessThan(result.baseline[part].mean);
        expect(result.previous[part].mean).toBeLessThan(result.baseline[part].mean);
        if (test === state || test === prior || test === updated) {
          for (const [j, p] of [body, head][i].prims.entries()) {
            expectOrientation(p.positions, rig.pieces[i][j].positions, p.indices, row.label + " " + p.surface);
          }
        }
      }
    }
  });

  it("brings Kelly closer to the reference across the torso, shoulders and legs", () => {
    const { calibrated, proportions } = report.characters["2010_KellyKelly"];
    expect(proportions.body.mean).toBeLessThan(4);
    for (const zone of ["chest", "shoulders", "waist", "hips", "legs"]) {
      expect(proportions.regions[zone].mean, zone).toBeLessThan(calibrated.regions[zone].mean);
    }
  });

  it("reduces the eyelid, opening, jaw, shoulder and female proportion errors on both splits", () => {
    for (const split of ["training", "holdout"]) {
      const rows = manifest.calibrationRoster!.filter((r) => report.characters[r.id].split === split);
      for (const zone of ["eyelids", "opening", "jaw", "shoulders", "waist", "hips", "legs"]) {
        const subjects = rows.filter((r) => !["waist", "hips", "legs"].includes(zone) || r.sex === "female");
        const total = (profile: string) => subjects.reduce((sum, row) => {
          const m = report.characters[row.id][profile];
          return sum + (zone === "opening" ? m.openingError : m.regions[zone].mean);
        }, 0);
        expect(total("calibrated"), split + " " + zone).toBeLessThan(total("previous"));
      }
    }
  });

  it.each(["male", "female"] as const)("moves the %s arm, fingers and joints on the selected side", (sex) => {
    const state = newUnifiedBase(sex, manifest);
    const rest = assemblePreset(state);
    setSliderSides(state, "armsHeight", 45, 0);
    const left = assemblePreset(state);
    expectPilotRig(left, sex === "female" ? 73 : 71, 0, sex);
    for (const part of ["hand", "ik_hand", "index_01"]) {
      const l = VPG2_INDEX[part + "_l"], r = VPG2_INDEX[part + "_r"];
      expect(left.bones[l].head[0] - rest.bones[l].head[0]).toBeGreaterThan(.03);
      // The first slider also grounds the imported base by a fraction of a micron.
      left.bones[r].head.forEach((v, i) => expect(v).toBeCloseTo(rest.bones[r].head[i], 6));
    }
    const a = rest.pieces[0][0].positions, b = left.pieces[0][0].positions;
    for (let v = 0; v < a.length; v += 3) {
      if (a[v] < -.65) expect(b[v]).toBe(a[v]);
      if (a[v] > .72) expect(b[v]).toBeGreaterThan(a[v] + .03);
    }
    setSliderSides(state, "shouldersHeight", 20, -15);
    setSliderSides(state, "legsWidth", 0, 25);
    setSliderSides(state, "feetWidth", -25, 0);
    const edited = assemblePreset(normalizeUnifiedState(state)!);
    expect((edited.collarGap * 1000).toFixed(4)).toBe("0.0000");
    expect(Math.abs(edited.ground)).toBeLessThan(1e-6);
    expectOrientation(body.prims[0].positions, edited.pieces[0][0].positions, body.prims[0].indices, sex);
  });

  it.each([["male", "refined"], ["female", "refined"], ["female", "proportions"], ["male", "highpoly"], ["female", "highpoly"]] as const)(
    "checks all %s %s endpoints including the carried neck", (sex, profile) => {
      const state = newUnifiedBase(sex, manifest);
      state.sliderProfile = profile;
      for (const key of UNIFIED_SLIDER_KEYS) {
        if (key === "muscleDefinition") continue;
        for (const v of [-100, 100]) {
          state.sliders[key] = v;
          const rig = assemblePreset(state);
          const label = key + " " + v;
          expect((rig.collarGap * 1000).toFixed(4), label).toBe("0.0000");
          expect(Math.abs(rig.ground), label).toBeLessThan(1e-6);
          for (const [i, piece] of [body, head].entries()) {
            expectOrientation(piece.prims[0].positions, rig.pieces[i][0].positions, piece.prims[0].indices, label);
          }
        }
        state.sliders[key] = 0;
      }
    }, 30_000);

  it.each(manifest.calibrationRoster!)("assembles the paired $label calibration target without folds or collar drift", (row) => {
    const state = newUnifiedBase(row.sex, manifest);
    state.headMorph = state.bodyMorph = row.morph;
    const [bd, hd] = (["body", "head"] as const).map((part) => {
      const plan = planUnifiedMorphs(state, manifest, part);
      expect(plan).toHaveLength(1);
      const delta = readMorph(plan[0].entry.file);
      expect(delta).toMatchObject({ id: row.morph, target: part, female: row.sex === "female" });
      return delta;
    });
    const { bodyVertexIndices: bi, headVertexIndices: hi } = manifest.neckCollar;
    const b = applyVertexDeltaMorph(body.prims[0].positions, bd.deltas, 1);
    const h = applyVertexDeltaMorph(head.prims[0].positions, Float32Array.from(hd.deltas).subarray(0, head.prims[0].positions.length), 1);
    expect(computeNeckCollarMaxGap(b, bi, h, hi)).toBeLessThan(5e-8);
    expect(bd.boneHeadDeltas?.Head).toEqual(hd.boneHeadDeltas?.Head);
    expect(bd.boneHeadDeltas?.neck_01).toEqual(hd.boneHeadDeltas?.neck_01);
    if (row.sex === "female") expect(bd.breastHeads?.breast_l[1]).toBeGreaterThan(1.2);
    const rig = assemblePreset(state);
    expectPilotRig(rig, row.sex === "female" ? 73 : 71, 0, row.label);
    expect(rig.collarGap).toBeLessThan(5e-8);
    expect(Math.abs(rig.ground)).toBeLessThan(5e-8);
    for (const [i, part] of [body, head].entries()) {
      for (const [j, p] of part.prims.entries()) {
        expectOrientation(p.positions, rig.pieces[i][j].positions, p.indices, row.label + " " + p.surface);
      }
    }
    if (row.source === "roster") {
      const report = readJson(new URL(`scripts/blender/exact_head_fits/${row.morph}_analysis.json`, repo));
      expect(report).toMatchObject({ id: row.id, morph: row.morph, sex: row.sex });
      for (const path of [report.source.head, report.source.body]) {
        expect(statSync(new URL("../" + path, assets)).isFile()).toBe(true);
      }
      const crown = h.reduce((top, n, j) => j % 3 === 1 ? Math.max(top, n) : top, -Infinity) * 1000;
      expect(crown).toBeCloseTo(report.fitQuality.fittedCrownMm, 1);
      expect(Math.abs(crown - report.source.measuredCrownMm)).toBeLessThan(20);
      expect(Math.abs(report.fitQuality.fittedChinMm - report.source.chinMm)).toBeLessThan(10);
      expect(Math.abs(report.fitQuality.fittedArmSpanMm - report.source.armSpanMm)).toBeLessThan(1);
      expect(report.fitQuality.eyeSeat.socketUnderEyeMm[1]).toBeLessThan(0);
      expect(report.fitQuality.eyeSeat.lidOverEyeMm[0]).toBeGreaterThan(0);
    }
    Object.assign(state.sliders, { neckWidth: 25, neckDepth: -8, jawWidth: -20, eyeYAxis: 7 });
    const edited = assemblePreset(state);
    expect(edited.collarGap).toBeLessThan(5e-8);
    expect(Math.abs(edited.ground)).toBeLessThan(5e-8);
    expect(edited.pieces[1][0].positions.some((v, i) => Math.abs(v - rig.pieces[1][0].positions[i]) > .0001)).toBe(true);
  });

  it("fits the removable high-poly gear to its wearer, and to someone else", () => {
    const gear = {
      "2010_Taker": ["undertaker_gloves_3d", "undertaker_elbow_pad_3d"],
      "2010_Jeff": ["jeff_hardy_necklace", "jeff_hardy_earrings"],
    };
    // Distance from each gear vertex to the closest skin vertex, whose spacing is up to 25 mm
    const reach = (rig: UnifiedAssembledRig, piece: number) => {
      const skin = rig.pieces.slice(0, 2).flat().map(({ positions }) => positions);
      const p = rig.pieces[piece].flatMap(({ positions }) => Array.from(positions));
      let worst = 0;
      for (let i = 0; i < p.length; i += 3 * 7) {
        let best = Infinity;
        for (const q of skin) {
          for (let k = 0; k < q.length; k += 3) {
            best = Math.min(best, (p[i] - q[k]) ** 2 + (p[i + 1] - q[k + 1]) ** 2 + (p[i + 2] - q[k + 2]) ** 2);
          }
        }
        worst = Math.max(worst, Math.sqrt(best));
      }
      return worst;
    };
    for (const [id, ids] of Object.entries(gear)) {
      const own = presetPaint(id).unified;
      const other = presetPaint(id === "2010_Jeff" ? "2010_Taker" : "2010_Jeff").unified;
      expect(own.meshes.map((pick) => pick.id)).toEqual(expect.arrayContaining(ids));
      for (const wearer of [own, other]) {
        const meshes = ids.map((mesh) => ({ id: mesh, color: null }));
        const rig = assemblePreset({ ...wearer, hair: "", frontHair: "", hat: "", meshes });
        expect(rig.pieces).toHaveLength(4);
        for (const [k, mesh] of ids.entries()) {
          expect(reach(rig, 2 + k), `${mesh} on ${wearer === own ? "its owner" : "the other pilot"}`).toBeLessThan(0.03);
        }
        expect(rig.collarGap).toBeLessThan(5e-8);
        expect(assemblePreset({ ...wearer, hair: "", frontHair: "", hat: "", meshes: [] }).pieces).toHaveLength(2);
      }
    }
    // The 3D gloves and pad replace the paint instead of covering it
    const paint = presetPaint("2010_Taker").unified.layers.map(({ id }) => id);
    expect(paint).not.toContain("undertaker_gloves_2010");
    expect(paint).not.toContain("undertaker_elbow_pads");
  });

  it("assembles Goldberg with independently removable skin, gear, ink and facial hair", () => {
    const state = presetPaint("goldberg");
    const u = state.unified;
    expect(u.hair).toBe("");
    expect(u.bodySkin).toBe("goldberg");
    expect(planUnifiedLayers("body", "skin", state, manifest).map((p) => p.file)).toEqual([
      "textures/goldberg_body.png", "tattoos/goldberg_tribal.png", "clothing_layers/goldberg_trunks.png",
    ]);
    expect(planUnifiedLayers("head", "skin", state, manifest).map((p) => p.file)).toEqual([
      "faces/goldberg.png", "facial_hair/goldberg_goatee.png",
    ]);
    expect(u.meshes.map((p) => p.id)).toEqual([
      "goldberg_gloves", "goldberg_elbow_pads", "goldberg_knee_pads", "goldberg_boots",
    ]);
    const rig = assemblePreset(u);
    const boots = rig.pieces[2 + u.meshes.findIndex((p) => p.id === "goldberg_boots")][0];
    const sole = Math.min(...boots.positions.filter((_, i) => i % 3 === 1));
    expect(sole).toBeGreaterThanOrEqual(0);
    expect(sole).toBeLessThan(.0001);
    const bare = { ...u, bodySkin: "", tattoos: [], facialHair: "", meshes: [] };
    const skin = assemblePreset(bare);
    expect(skin.pieces).toHaveLength(2);
    expect(skin.pieces[0][0].positions).toEqual(rig.pieces[0][0].positions);
    expect(planUnifiedLayers("body", "skin", { ...state, unified: bare }, manifest)[0].file).toBe(manifest.textures.bodySkin);
    const report = readJson(new URL("scripts/blender/exact_head_fits/goldberg_rigged_head_delta_analysis.json", repo));
    expect(statSync(new URL(report.targetGlb, repo)).isFile()).toBe(true);
    expect(report.fitQuality.frontFace.meanMm).toBeLessThan(1);
    expect(report.fitQuality.insidePadBounds.vertices + report.fitQuality.outsidePadBounds.vertices)
      .toBe(report.fitQuality.bodyAndNeckSurface.vertices);
    expect(report.fitQuality.bodyAndNeckSurface.meanMm).toBeLessThan(7);
    expect(report.targetGlb).toBe("public/assets/characters/models/goldberg-highpoly.glb");
    expect(report.headToBodyProportions.fittedCrownM).toBeCloseTo(report.headToBodyProportions.target.skullTopM, 3);
  });

  it("wears Undertaker's hat and trench coat in the entrance only", () => {
    const { unified } = presetPaint("2010_Taker");
    expect(unified.entranceAttire.map(({ id }) => id)).toEqual(["undertaker_hat", "undertaker_trench_coat"]);
    expect(unified.previewEntrance).toBe(false);
    const ring = assemblePreset(unified);
    const entrance = assemblePreset({ ...unified, previewEntrance: true });
    expect(entrance.pieces).toHaveLength(ring.pieces.length + 2);
    expect(entrance.collarGap).toBeLessThan(5e-8);
    const [hat, coat] = entrance.pieces.slice(-2).map(([{ positions }]) => {
      const y = Array.from(positions).filter((_, i) => i % 3 === 1);
      return { low: Math.min(...y), high: Math.max(...y) };
    });
    const crown = Array.from(entrance.pieces[1][0].positions).filter((_, i) => i % 3 === 1).reduce((a, b) => Math.max(a, b));
    expect(hat.high).toBeGreaterThan(crown);
    expect(hat.low).toBeGreaterThan(crown - 0.16);
    expect(coat.low).toBeGreaterThan(0.1);
    expect(coat.low).toBeLessThan(0.35);
    expect(coat.high).toBeGreaterThan(1.45);
  });

  it.each([
    ["2010_Taker", "undertaker_exact"],
    ["2010_Jeff", "jeff_hardy_exact"],
    ["goldberg", "goldberg_rigged_exact"],
  ])("fits %s with a shared moving collar, fitted joints and no inverted triangles", (id, morph) => {
    const { unified: state } = presetPaint(id);
    expect(state).toMatchObject({ bodyMorph: morph, headMorph: morph, bodyAmount: 1, headAmount: 1 });
    expect(UNIFIED_SLIDER_KEYS.filter(key => state.sliders[key] !== 0)).toEqual(["muscleDefinition"]);
    const bd = readMorph(listed(manifest.bodyMorphs, morph).file);
    const hd = readMorph(listed(manifest.headMorphs, morph).file);
    expect(bd.vertexCount).toBe(skinVertexCount(body));
    expect(hd.vertexCount).toBe(head.prims.reduce((n, p) => n + p.positions.length / 3, 0));
    const { bodyVertexIndices: bi, headVertexIndices: hi } = manifest.neckCollar;
    const raw = (p: Float32Array, delta: ArrayLike<number>) =>
      applyVertexDeltaMorph(p, Float32Array.from(delta).subarray(0, p.length), 1);
    // Check the files independently before carryHead can compensate for a mismatched ring.
    const b = raw(body.prims[0].positions, bd.deltas);
    const h = raw(head.prims[0].positions, hd.deltas);
    expect(bi.every(i => bd.deltas[3 * i + 1] > 0.05)).toBe(true);
    expect(computeNeckCollarMaxGap(b, bi, h, hi)).toBeLessThan(5e-8);
    const rig = assemblePreset(state);
    expect(rig.collarGap).toBeLessThan(5e-8);
    expect(Math.abs(rig.ground)).toBeLessThan(5e-8);
    for (const [i, part] of [body, head].entries()) {
      for (const [j, p] of part.prims.entries()) {
        expectOrientation(p.positions, rig.pieces[i][j].positions, p.indices, `${id} piece ${i} ${p.surface}`);
      }
    }
    for (const name of ["neck_01", "Head"]) expect(hd.boneHeadDeltas?.[name]).toEqual(bd.boneHeadDeltas?.[name]);
    for (const name of ["spine_03", "neck_01", "Head", "upperarm_l", "hand_r", "calf_l", "foot_r"]) {
      const delta = bd.boneHeadDeltas?.[name];
      expect(delta, name).toBeDefined();
      const fitted = rig.bones[VPG2_INDEX[name]].head;
      for (let k = 0; k < 3; k++) expect(fitted[k]).toBeCloseTo(body.joints[name][k] + delta![k], 6);
    }
  });

  it.each([
    ["2010_Taker", "2010_Jeff"], ["2010_Jeff", "2010_Taker"],
  ])("moves the %s collar with the %s head through neck edits", (wearer, donor) => {
    const state = presetPaint(wearer).unified;
    state.headMorph = presetPaint(donor).unified.headMorph;
    Object.assign(state.sliders, { neckHeight: 45, neckWidth: -20, neckDepth: 20 });
    const rig = assemblePreset(state);
    expect(rig.collarGap).toBeLessThan(5e-8);
    expect(Math.abs(rig.ground)).toBeLessThan(5e-8);
  });

  it.each(pilots)("composites the $id body, head, eyes and teeth from shipped PNGs", async ({ id }) => {
    const state = presetPaint(id);
    const { unified } = state;
    const headPlan = planUnifiedLayers("head", "skin", state, manifest);
    expect(headPlan[0].file).toBe(listed(manifest.faces, unified.face).file);
    const bodyPlan = planUnifiedLayers("body", "skin", state, manifest);
    const attire = unified.layers.map(({ id: layer }) => listed(manifest.clothingLayers, layer).file);
    expect(attire.length).toBeGreaterThan(0);
    expect(bodyPlan.map(({ file }) => file)).toEqual(expect.arrayContaining(attire));
    for (const [part, surface] of [["body", "skin"], ["head", "skin"], ["head", "eyes"], ["head", "teeth"]] as const) {
      expectOpaqueTexture(await composePlan(planUnifiedLayers(part, surface, state, manifest)));
    }
    const [dressed, skin] = await Promise.all([
      composePlan(bodyPlan), composePlan(bodyPlan.filter(({ file }) => !attire.includes(file))),
    ]);
    expect(dressed.data.some((value, i) => value !== skin.data[i])).toBe(true);
  });

  it.each(["2010_Jeff", "2010_Taker"])("hides the %s painted hairstyle when bald", async (id) => {
    const state = presetPaint(id);
    const full = planUnifiedLayers("head", "skin", state, manifest);
    const hairline = listed(manifest.hairlines, state.unified.hairline).file;
    expect(full.map(({ file }) => file)).toContain(hairline);
    const bald = planUnifiedLayers("head", "skin", { ...state, unified: { ...state.unified, hair: "" } }, manifest);
    expect(bald).toEqual(full.filter(({ file }) => file !== hairline));
    const [withHairline, withoutHairline] = await Promise.all([composePlan(full), composePlan(bald)]);
    expect(withHairline.data.some((value, i) => value !== withoutHairline.data[i])).toBe(true);
  });

  it.each([
    ["2010_Jeff", ["jeff_hardy_neck"], []],
    ["goldberg", [], ["goldberg_tribal"]],
    ["2010_Taker", ["undertaker_neck"], ["undertaker_arms", "undertaker_chest"]],
  ] as const)("routes %s neck ink to the head and body ink beneath clothing layers", async (id, neckTattoos, bodyTattoos) => {
    const state = presetPaint(id);
    const tattooFiles = (ids: readonly string[]) => ids.map((tattoo) => listed(manifest.tattoos, tattoo).file);
    const headInk = tattooFiles(neckTattoos);
    const bodyInk = tattooFiles(bodyTattoos);
    const allInk = [...headInk, ...bodyInk];
    const withoutInk: UnifiedPaintState = { ...state, unified: { ...state.unified, tattoos: [] } };
    for (const [part, ink] of [["head", headInk], ["body", bodyInk]] as const) {
      const plan = planUnifiedLayers(part, "skin", state, manifest);
      const files = plan.map(({ file }) => file);
      expect(files.filter((file) => allInk.includes(file))).toEqual(ink);
      expect(files.slice(1, 1 + ink.length)).toEqual(ink);
      for (const { id: layer } of part === "body" ? state.unified.layers : []) {
        expect(files.indexOf(listed(manifest.clothingLayers, layer).file)).toBeGreaterThan(ink.length);
      }
      const [withTattoos, withoutTattoos] = await Promise.all([
        composePlan(plan), composePlan(planUnifiedLayers(part, "skin", withoutInk, manifest)),
      ]);
      expect(withTattoos.data.some((value, i) => value !== withoutTattoos.data[i])).toBe(ink.length > 0);
    }
  });

  it.each([
    { name: "Jeff's 2009 pants and 2008 sleeves on Undertaker", wearer: "2010_Taker", mesh: "jeff_hardy_pants_2009", layer: "jeff_hardy_sleeves_2008", attachments: 2 },
    { name: "Undertaker's 2009 tights on the male base", layer: "undertaker_tights_2009", attachments: 0 },
    { name: "Undertaker's 2008 tights on the male base", layer: "undertaker_tights_2008", attachments: 0 },
    { name: "Eve's dress on the male base", mesh: "eve_dress_2010", attachments: 1 },
  ])("assembles $name with a closed collar", async ({ name, wearer, mesh, layer, attachments }) => {
    const state = wearer ? presetPaint(wearer) : { skin: null, eyeColor: null, hairColor: "#4a2f1d", inkOver: false, unified: newUnifiedState() };
    state.unified.layers = layer ? [{ id: layer, color: null }] : [];
    state.unified.meshes = mesh ? [{ id: mesh, color: null }] : [];
    expectPilotRig(assemblePreset(state.unified), 71, attachments, name);
    if (layer) {
      const files = planUnifiedLayers("body", "skin", state, manifest);
      expect(files.map(({ file }) => file)).toContain(listed(manifest.clothingLayers, layer).file);
      const [withClothing, withoutClothing] = await Promise.all([
        composePlan(files),
        composePlan(planUnifiedLayers("body", "skin", { ...state, unified: { ...state.unified, layers: [] } }, manifest)),
      ]);
      expectOpaqueTexture(withClothing);
      expect(withClothing.data.some((value, i) => value !== withoutClothing.data[i])).toBe(true);
    }
  });

  it("ships exact binary coverage for 27 body and 47 head sliders", () => {
    expect(new Set(UNIFIED_SLIDER_KEYS).size).toBe(75);
    expect(Object.keys(sliderBasis.body.manifest.sliders).sort()).toEqual(
      BODY_SLIDER_KEYS.filter((key) => key !== "muscleDefinition").sort(),
    );
    expect(Object.keys(sliderBasis.head.manifest.sliders).sort()).toEqual([...HEAD_SLIDER_KEYS, ...FACE_SLIDER_KEYS].sort());
    for (const [target, piece] of [["body", body], ["head", head]] as const) {
      const { manifest: descriptor, data } = sliderBasis[target];
      expect(descriptor.target).toBe(target);
      expect(descriptor.vertexCount).toBe(skinVertexCount(piece));
      const channelBytes = descriptor.vertexCount * 6;
      const offsets = Object.values(descriptor.sliders).flatMap(({ posOffset, negOffset, femalePosOffset, femaleNegOffset }) =>
        [posOffset, negOffset, femalePosOffset, femaleNegOffset].filter((offset) => offset !== undefined),
      ).sort((a, b) => a - b);
      expect(offsets).toEqual(offsets.map((_, index) => index * channelBytes));
      expect(statSync(new URL(descriptor.binFile, assets)).size).toBe(offsets.length * channelBytes);
      for (const offset of offsets) {
        expect(data.subarray(offset / 2, (offset + channelBytes) / 2).some((value) => value !== 0), `${target} at byte ${offset}`).toBe(true);
      }
    }
  });

  it.each([
    ["male", -100], ["male", 100], ["female", -100], ["female", 100],
  ] as const)("keeps the %s rig finite and grounded with a closed collar at %i", (sex, endpoint) => {
    const input = {
      manifest, body, head, sex, sliderBasis,
      bodyMorphs: loadMorphPlan(morphPlans(sex, "body")),
      headMorphs: loadMorphPlan(morphPlans(sex, "head")),
    };
    const neutral = assembleUnifiedRig(input);
    const checkRig = (sliders: Partial<UnifiedSliders>, label: string) => {
      const rig = assembleUnifiedRig({ ...input, sliders });
      expect((rig.collarGap * 1000).toFixed(4), label).toBe("0.0000");
      const bodyPositions = rig.pieces[0][0].positions;
      const lowestY = bodyPositions.reduce((min, p, index) => index % 3 === 1 ? Math.min(min, p) : min, Infinity);
      expect(lowestY, label).toBeGreaterThanOrEqual(-0.001);
      expect(lowestY, label).toBeLessThanOrEqual(0.001);
      expect(rig.pieces.flat().every(({ positions, normals }) => positions.every(Number.isFinite) && normals.every(Number.isFinite)), label).toBe(true);
      expect(rig.bones.every(({ translation, rotation, head, inverseBind }) =>
        [...translation, ...rotation, ...head, ...inverseBind].every(Number.isFinite),
      ), label).toBe(true);
      return rig;
    };
    for (const key of UNIFIED_SLIDER_KEYS) {
      const rig = checkRig({ [key]: endpoint }, key);
      const moved = rig.pieces.some((piece, i) => piece.some(({ positions }, j) =>
        positions.some((p, k) => p !== neutral.pieces[i][j].positions[k]),
      ));
      expect(moved, key).toBe(key !== "muscleDefinition");
    }
    checkRig(Object.fromEntries(UNIFIED_SLIDER_KEYS.map((key) => [key, endpoint])), "all sliders together");
  });

  it.each([
    ["male", "base_body_skin"], ["female", "base_body_skin_female"],
  ] as const)("uses the shipped Muscle Definition image pair for the %s base", (sex: UnifiedSex, filename) => {
    const unified = newUnifiedBase(sex, manifest);
    const state = { skin: null, eyeColor: null, hairColor: "#4a2f1d", inkOver: false, unified };
    for (const [value, image] of [[-100, "soft"], [100, "ripped"]] as const) {
      unified.sliders.muscleDefinition = value;
      expect(planUnifiedLayers("body", "skin", state, manifest)[0]?.mix).toEqual({
        file: `textures/${filename}_${image}.png`, amount: 1,
      });
    }
  });

  it("loads both GLBs with the complete 71-joint VPG Rig 2.0 skin", () => {
    expect(rigNames).toHaveLength(71);
    for (const [file, piece] of [[manifest.baseBody, body], [manifest.baseHead, head]] as const) {
      expect(piece.skinned, file).toBe(true);
      expect(Object.keys(piece.joints).sort(), file).toEqual([...rigNames].sort());
      expect(piece.prims.every(({ unskinned }) => !unskinned), file).toBe(true);
    }
  });

  it.each(["male", "female"] as const)("assembles the %s base with the correct rig and a closed collar", (sex) => {
    const bodyPlan = morphPlans(sex, "body");
    const headPlan = morphPlans(sex, "head");
    for (const plan of [bodyPlan, headPlan]) {
      expect(plan.map(({ entry, amount }) => [entry.id, amount])).toEqual(sex === "female" ? [["female_base", 1]] : []);
    }
    const rig = assembleUnifiedRig({
      manifest,
      body,
      head,
      bodyMorphs: loadMorphPlan(bodyPlan),
      headMorphs: loadMorphPlan(headPlan),
    });
    expect(rig.female).toBe(sex === "female");
    expect(rig.bones).toHaveLength(sex === "female" ? 73 : 71);
    expect(rig.bones.map(({ name }) => name)).toEqual(sex === "female" ? [...rigNames, "breast_l", "breast_r"] : rigNames);

    const { bodyVertexIndices, headVertexIndices } = manifest.neckCollar;
    const gapMm = 1000 * computeNeckCollarMaxGap(
      rig.pieces[0][0].positions, bodyVertexIndices, rig.pieces[1][0].positions, headVertexIndices,
    );
    expect(gapMm).toBeLessThan(0.01);
    expect(gapMm.toFixed(4)).toBe("0.0000");
    expect(gapMm).toBe(rig.collarGap * 1000);
  });

  it.each(["index", "middle", "ring", "pinky", "thumb"])("balances all three %s joints on both hands", (finger) => {
    const { joints, weights } = body.prims[0];
    for (const joint of ["01", "02", "03"]) {
      const name = `${finger}_${joint}`;
      const left = weights.filter((w, i) => w > 0 && joints[i] === VPG2_INDEX[`${name}_l`]).sort();
      const right = weights.filter((w, i) => w > 0 && joints[i] === VPG2_INDEX[`${name}_r`]).sort();
      expect(left.length, name).toBeGreaterThan(0);
      expect(right, name).toHaveLength(left.length);
      const sum = (values: Float32Array) => values.reduce((total, w) => total + w, 0);
      expect(sum(left), name).toBeCloseTo(sum(right), 3);
      const largestDifference = left.reduce((max, w, i) => Math.max(max, Math.abs(w - right[i])), 0);
      expect(largestDifference, name).toBeLessThan(0.0001);
    }
  });

  it("keeps head skin, eyes, and teeth on independent meshes and materials", () => {
    const { j } = head.glb;
    const meshMaterials = j.nodes.flatMap(({ name, mesh }) =>
      mesh == null ? [] : j.meshes[mesh].primitives.map(({ material }) => [name, j.materials[material].name]),
    );
    expect(meshMaterials).toHaveLength(3);
    expect(meshMaterials).toEqual(expect.arrayContaining([
      ["UnifiedHead", "unified_head_skin"],
      ["UnifiedEyes", "unified_eyes"],
      ["UnifiedTeeth", "unified_teeth"],
    ]));
    expect(head.prims.map(({ surface, material }) => [surface, j.materials[material].name])).toEqual([
      ["skin", "unified_head_skin"], ["eyes", "unified_eyes"], ["teeth", "unified_teeth"],
    ]);
  });

  it.each([
    { target: "body", piece: body, vertexCount: 5604 },
    { target: "head", piece: head, vertexCount: 3843 },
  ] as const)("applies the female $target morph by post-export skin vertex order", ({ target, piece, vertexCount }) => {
    const file = `morphs/${target}/female_base.json`;
    const delta = readMorph(file);
    expect(morphPlans("female", target)[0].entry.file).toBe(file);
    expect(delta).toMatchObject({ id: "female_base", target, vertexCount });
    const base = piece.prims[0].positions;
    expect(base).toHaveLength(vertexCount * 3);
    expect(delta.deltas).toHaveLength(base.length);
    const deltas = Float32Array.from(delta.deltas);
    expect(deltas.every(Number.isFinite)).toBe(true);
    expect(deltas.some((d) => d !== 0)).toBe(true);

    const before = base.slice();
    const result = applyVertexDeltaMorph(base, deltas, 1);
    expect(result.some((p, i) => p !== before[i])).toBe(true);
    expect(result).toEqual(Float32Array.from(before, (p, i) => p + deltas[i]));
    expect(applyVertexDeltaMorph(base, deltas, 1)).toEqual(result);
    expect(base).toEqual(before);
  });

  it.each(["sample_short_hair", "sample_long_hair"])("binds %s as a hair-only attachment", (id) => {
    const file = `hair/${id}.glb`;
    expect(manifest.hairMeshes.find((entry) => entry.id === id)?.file).toBe(file);
    const hair = loadGlb(file, "part");
    const { j } = hair.glb;
    expect(j.meshes.map((mesh) => mesh.name)).toEqual([id]);
    expect(j.materials.map((material) => material.name)).toEqual([expect.stringMatching(/^unified_hair(?:\.\d+)?$/)]);
    expect(hair.prims).toHaveLength(1);
    expect(hair.prims[0].surface).toBe("part");

    const rig = assembleUnifiedRig({
      manifest,
      body,
      head,
      attachments: [{ src: hair, target: "head" }],
      bodyMorphs: loadMorphPlan(morphPlans("female", "body")),
      headMorphs: loadMorphPlan(morphPlans("female", "head")),
    });
    const base = head.prims[0].positions;
    const hairBase = hair.prims[0].positions;
    const binding = bindMeshToSurface(hairBase, base);
    expect(binding.indices).toHaveLength(hairBase.length / 3 * binding.neighbours);
    expect(binding.indices.every((index) => index < base.length / 3)).toBe(true);
    for (let i = 0; i < binding.weights.length; i += binding.neighbours) {
      const weights = binding.weights.subarray(i, i + binding.neighbours);
      expect(weights.reduce((sum, w) => sum + w, 0)).toBeCloseTo(1, 6);
    }
    expect(deformBoundMesh(hairBase, binding, new Float32Array(base.length))).toEqual(hairBase);
    const headDelta = Float32Array.from(rig.pieces[1][0].positions, (p, i) => p - base[i]);
    const deformed = deformBoundMesh(hairBase, binding, headDelta);
    expect(deformed.every(Number.isFinite)).toBe(true);
    expect(deformed.some((p, i) => p !== hairBase[i])).toBe(true);
    expect(rig.pieces[2][0].positions).toEqual(deformed);
  });

  it("picks dedicated male and female base skin textures cleanly", () => {
    const maleState = { skin: null, eyeColor: null, hairColor: "#4a2f1d", inkOver: false, unified: newUnifiedState("male") };
    const femaleState = { skin: null, eyeColor: null, hairColor: "#4a2f1d", inkOver: false, unified: newUnifiedState("female") };
    expect(planUnifiedLayers("body", "skin", maleState, manifest)[0]?.file).toBe("textures/base_body_skin.png");
    expect(planUnifiedLayers("head", "skin", maleState, manifest)[0]?.file).toBe("textures/base_head_skin.png");
    expect(planUnifiedLayers("body", "skin", femaleState, manifest)[0]?.file).toBe("textures/base_body_skin_female.png");
    expect(planUnifiedLayers("head", "skin", femaleState, manifest)[0]?.file).toBe("textures/base_head_skin_female.png");
  });

  it("ships no roster outfits or multi-attire switcher", () => {
    const catalog = readJson(new URL("data/creator2/parts-catalog.json", repo));
    expect(catalog.items.filter(({ kind }: { kind: string }) => kind === "roster-outfit")).toEqual([]);
    const editor = readFileSync(new URL("src/ui/HdCharacterCreator2.vue", repo), "utf8");
    expect(editor).not.toMatch(/\b[23]\s+ATTIRES\b/i);
  });
});
