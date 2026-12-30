import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VPG2_INDEX, VPG2_TEMPLATE } from "@/content/creator2Rig";
import {
  applyVertexDeltaMorph,
  assembleUnifiedRig,
  bindMeshToSurface,
  BODY_SLIDER_KEYS,
  computeNeckCollarMaxGap,
  deformBoundMesh,
  FACE_SLIDER_KEYS,
  HEAD_SLIDER_KEYS,
  newUnifiedBase,
  newUnifiedState,
  parseSliderManifest,
  parseUnifiedGlb,
  parseUnifiedManifest,
  parseUnifiedMorph,
  planUnifiedMorphs,
  readSliderBasis,
  skinVertexCount,
  UNIFIED_SLIDER_KEYS,
  type UnifiedSex,
  type UnifiedSliders,
} from "@/content/creator2Unified";
import { planUnifiedLayers } from "@/content/creator2UnifiedTexture";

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
const loadSliderBasis = (target: "body" | "head") => {
  const file = manifest.sliders?.[target];
  if (!file) throw new Error(`The shipped manifest is missing its ${target} slider basis`);
  const descriptor = parseSliderManifest(readJson(new URL(file, assets)));
  return readSliderBasis(descriptor, readFileSync(new URL(descriptor.binFile, assets)));
};
const sliderBasis = { body: loadSliderBasis("body"), head: loadSliderBasis("head") };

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

    const lists = [
      manifest.bodyMorphs, manifest.headMorphs, manifest.hairMeshes, manifest.clothingLayers,
      manifest.clothingMeshes, manifest.faces, manifest.facialHair, manifest.hairlines, manifest.tattoos,
      manifest.eyeTypes ?? [], manifest.eyebrows ?? [], manifest.eyelashes ?? [], manifest.makeup ?? [],
      manifest.facepaint ?? [], manifest.frontHairMeshes ?? [], manifest.entranceProps ?? [], manifest.rosterPresets ?? [],
    ];
    const files = [
      manifest.baseBody, manifest.baseHead, ...Object.values(manifest.textures),
      ...lists.flatMap((entries) => entries.map(({ file }) => file)),
    ];
    for (const file of files) {
      expect(statSync(new URL(file, assets)).isFile(), file).toBe(true);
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
    { target: "head", piece: head, vertexCount: 1573 },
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
