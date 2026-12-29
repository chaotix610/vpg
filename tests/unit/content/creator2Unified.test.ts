import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildDefaultCreator2PartsCatalog, deduplicateRoster, mergeCreator2PartsCatalog, unifiedPartItems } from "@/content/creator2Catalog";
import { defaultBodyMorph, defaultHeadMorph } from "@/content/creator2Morph";
import { VPG2_INDEX, VPG2_TEMPLATE, type Vec3 } from "@/content/creator2Rig";
import { newState, validateState, type Creator2Catalog } from "@/content/creator2Types";
import {
  PAINTED_HAIR,
  applyVertexDeltaMorph,
  assembleUnifiedRig,
  bindMeshToSurface,
  computeNeckCollarMaxGap,
  deformBoundMesh,
  newUnifiedState,
  normalizeUnifiedState,
  pairNeckCollar,
  parseUnifiedGlb,
  parseUnifiedManifest,
  parseUnifiedMorph,
  parseUnifiedQuery,
  planUnifiedMorphs,
  recomputeUnifiedNormals,
  weldSharedCollarNormals,
  type UnifiedAppliedMorph,
  type UnifiedMorphDelta,
} from "@/content/creator2Unified";
import { composeUnifiedLayers, dyeCloth, planUnifiedLayers } from "@/content/creator2UnifiedTexture";
import { tube, unifiedFixture, writeGlb } from "../../fixtures/unifiedGlb";

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), "utf8");

function loadCatalog(): Creator2Catalog {
  const sink: { catalog?: Creator2Catalog } = {};
  new Function("CC", read("public/assets/characters/creator2/catalog.js"))(sink);
  return sink.catalog!;
}

const { body: bodyGlb, head: headGlb, manifest } = unifiedFixture();
const body = parseUnifiedGlb(bodyGlb);
const head = parseUnifiedGlb(headGlb);
const bodyCount = body.prims[0].positions.length / 3;
const headCount = head.prims.reduce((n, p) => n + p.positions.length / 3, 0);
const headSkinCount = head.prims[0].positions.length / 3;

const flat = (prims: ReadonlyArray<{ positions: Float32Array }>) => Float32Array.from(prims.flatMap((p) => [...p.positions]));

/** A morph made from a displacement field over the base positions. */
function morph(
  target: "body" | "head",
  field: (x: number, y: number, z: number) => Vec3,
  more: Partial<UnifiedMorphDelta> = {},
): UnifiedMorphDelta {
  const at = target === "body" ? body.prims[0].positions : head.prims[0].positions;
  const deltas: number[] = [];
  for (let i = 0; i < at.length; i += 3) deltas.push(...field(at[i], at[i + 1], at[i + 2]));
  return { id: "test", target, vertexCount: at.length / 3, deltas, ...more };
}

const applied = (delta: UnifiedMorphDelta, amount = 1): UnifiedAppliedMorph => ({ delta, amount });
/** Broader, 12% taller and leaning a little: moves the neck ring unevenly. */
const giant = morph("body", (x, y, z) => [x * 0.3, y * 0.12, z * 0.2 + x * 0.05], {
  boneHeadDeltas: { neck_01: [0, 0.18, 0], Head: [0, 0.18, 0] },
});

describe("unified vertex-delta morphs", () => {
  it("adds base + delta * amount and stacks", () => {
    const base = Float32Array.from([0, 1, 2, 3, 4, 5]);
    const once = applyVertexDeltaMorph(base, [1, 0, 0, 0, 2, 0], 0.5);
    expect([...once]).toEqual([0.5, 1, 2, 3, 5, 5]);
    expect([...applyVertexDeltaMorph(once, [0, 0, 4, 0, 0, 0], 0.25, once)]).toEqual([0.5, 1, 3, 3, 5, 5]);
    expect([...base]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(() => applyVertexDeltaMorph(base, [1, 2, 3], 1)).toThrow(/1 vertices/);
  });

  it("gives the same mesh every time and leaves the source untouched", () => {
    const before = [...body.prims[0].positions];
    const run = () => assembleUnifiedRig({ manifest, body, head, bodyMorphs: [applied(giant, 0.7)] });
    expect(flat(run().pieces[0])).toEqual(flat(run().pieces[0]));
    expect([...body.prims[0].positions]).toEqual(before);
  });

  it("rejects a morph made for another mesh", () => {
    const wrong = { ...giant, vertexCount: 3, deltas: new Array(9).fill(0) };
    expect(() => assembleUnifiedRig({ manifest, body, head, bodyMorphs: [applied(wrong)] })).toThrow(/3 vertices/);
    expect(() => parseUnifiedMorph({ id: "x", target: "head", vertexCount: 2, deltas: [0, 0, 0] })).toThrow(/6 finite/);
  });

  it("takes head morphs for the whole head or for its skin alone", () => {
    const skinOnly = morph("head", (_x, y) => [0, y > 1.55 ? 0.05 : 0, 0]);
    const extra = new Array(headCount - headSkinCount).fill([0, 0.05, 0]).flat();
    const whole = { ...skinOnly, vertexCount: headCount, deltas: [...Array.from(skinOnly.deltas), ...extra] };
    expect(skinOnly.vertexCount).toBe(headSkinCount);
    for (const delta of [skinOnly, whole]) {
      const rig = assembleUnifiedRig({ manifest, body, head, headMorphs: [applied(delta)] });
      const eyes = rig.pieces[1][1];
      expect(eyes.positions[1]).toBeCloseTo(head.prims[1].positions[1] + 0.05, 5);
    }
  });

  it("replaces the female base with a wrestler's build as that is blended in", () => {
    const plan = (over: object) =>
      planUnifiedMorphs({ ...newUnifiedState("female"), ...over }, manifest, "body").map((m) => [m.entry.id, m.amount]);
    expect(plan({})).toEqual([["female", 1]]);
    expect(plan({ bodyMorph: "2010_Eve" })).toEqual([["2010_Eve", 1]]);
    expect(plan({ bodyMorph: "2010_Eve", bodyAmount: 0.25 })).toEqual([["female", 0.75], ["2010_Eve", 0.25]]);
    expect(plan({ sex: "male" })).toEqual([]);
    expect(plan({ bodyMorph: "gone" })).toEqual([["female", 1]]);
    expect(planUnifiedMorphs(newUnifiedState("female"), manifest, "head")).toEqual([]);
  });
});

describe("unified neck collar", () => {
  const { bodyVertexIndices: B, headVertexIndices: H } = manifest.neckCollar;

  it("measures the gap in both directions", () => {
    const b = body.prims[0].positions;
    const h = head.prims[0].positions.slice();
    expect(computeNeckCollarMaxGap(b, B, h, H)).toBeLessThan(1e-6);
    h[H[3] * 3 + 1] += 0.004;
    expect(computeNeckCollarMaxGap(b, B, h, H)).toBeCloseTo(0.004, 5);
    expect(computeNeckCollarMaxGap(b, [], h, H)).toBe(Infinity);
  });

  it("pairs rings that UV seams split differently", () => {
    expect(B.length).toBe(17);
    expect(H.length).toBe(16);
    const pairs = pairNeckCollar(body.prims[0].positions, B, head.prims[0].positions, H);
    expect(pairs).toHaveLength(16);
    expect(pairs.every((p) => p.head.length === 1)).toBe(true);
    expect(pairs.flatMap((p) => p.body).sort((a, b) => a - b)).toEqual(B);
  });

  it("shares normals across the seam without moving vertices", () => {
    const bodyNormals = Float32Array.from([1, 0, 0, 0, 1, 0]);
    const headNormals = Float32Array.from([0, 1, 0]);
    weldSharedCollarNormals(bodyNormals, [0], headNormals, [0]);
    expect(bodyNormals[0]).toBeCloseTo(Math.SQRT1_2);
    expect([...bodyNormals.slice(0, 3)]).toEqual([...headNormals]);
    expect([...bodyNormals.slice(3)]).toEqual([0, 1, 0]);
    expect(() => weldSharedCollarNormals(bodyNormals, [0, 1], headNormals, [0])).toThrow(/pairs/);

    const rig = assembleUnifiedRig({ manifest, body, head });
    const [b] = rig.pieces[0];
    const [h] = rig.pieces[1];
    for (const p of pairNeckCollar(b.positions, B, h.positions, H)) {
      for (const v of p.body) {
        for (let k = 0; k < 3; k += 1) expect(b.normals[v * 3 + k]).toBeCloseTo(h.normals[p.head[0] * 3 + k], 6);
      }
    }
    expect([...b.positions]).toEqual([...body.prims[0].positions]);
  });

  it("stays closed under every kind of body and head morph", () => {
    const cases = {
      base: {},
      giant: { bodyMorphs: [applied(giant)] },
      dwarf: { bodyMorphs: [applied(giant, -2)] },
      // A head morph that wrongly moves the ring must not open the seam either
      "loose head": { headMorphs: [applied(morph("head", (x, _y, z) => [x * 0.4, 0.02, z]))] },
      sliders: {
        bodyMorphs: [applied(giant)],
        bodySliders: { ...defaultBodyMorph(), neck: 1, shoulders: 1, chest: 1 },
        headSliders: { ...defaultHeadMorph(), size: 1, jaw: -1 },
      },
      stature: { height: 0.8, bulk: 1.2 },
    };
    for (const [name, extra] of Object.entries(cases)) {
      const rig = assembleUnifiedRig({ manifest, body, head, ...extra });
      expect(rig.collarGap, name).toBeLessThan(1e-6);
      expect(computeNeckCollarMaxGap(rig.pieces[0][0].positions, B, rig.pieces[1][0].positions, H), name).toBeLessThan(1e-6);
    }
  });

  it("reports a seam that is open in the files instead of hiding it", () => {
    const apart = parseUnifiedGlb(headGlb);
    for (let i = 1; i < apart.prims[0].positions.length; i += 3) apart.prims[0].positions[i] += 0.003;
    const rig = assembleUnifiedRig({ manifest, body, head: apart, bodyMorphs: [applied(giant)] });
    expect(rig.baseCollarGap).toBeCloseTo(0.003, 5);
    expect(rig.collarGap).toBeCloseTo(0.003, 5);
  });

  it("carries the whole head along with a taller body", () => {
    const rig = assembleUnifiedRig({ manifest, body, head, bodyMorphs: [applied(giant)] });
    const eyes = rig.pieces[1][1].positions;
    expect(eyes[1]).toBeCloseTo(head.prims[1].positions[1] + 0.18, 4);
    expect(rig.bones[VPG2_INDEX.Head].head[1]).toBeCloseTo(VPG2_TEMPLATE[VPG2_INDEX.Head].head[1] + 0.18, 4);
  });
});

describe("unified head morphs and the body's neck", () => {
  const drop: Vec3 = [0, -0.02, 0];
  const bones = { neck_01: [0, -0.02, 0] as Vec3, Head: [0, -0.01, 0] as Vec3 };
  const smallBody = morph("body", (_x, y) => [0, y > 1.4 ? drop[1] : 0, 0], { boneHeadDeltas: bones });
  const jointY = (name: string) => VPG2_TEMPLATE[VPG2_INDEX[name]].head[1];

  it("does not move a head twice that was authored on its own body", () => {
    // Ring down with the body, crown up: as in the unified female base
    const inPlace = morph("head", (_x, y) => [0, y < 1.52 ? drop[1] : 0.01, 0], { boneHeadDeltas: bones });
    const rig = assembleUnifiedRig({ manifest, body, head, bodyMorphs: [applied(smallBody)], headMorphs: [applied(inPlace)] });
    const at = rig.pieces[1][0].positions;
    expect(at[at.length - 2]).toBeCloseTo(1.78 + 0.01, 5);
    expect(rig.collarGap).toBeLessThan(1e-6);
    expect(rig.bones[VPG2_INDEX.Head].head[1]).toBeCloseTo(jointY("Head") - 0.01, 5);
    expect(rig.bones[VPG2_INDEX.neck_01].head[1]).toBeCloseTo(jointY("neck_01") - 0.02, 5);
    // The same head on the base body is lifted back as a whole
    const other = assembleUnifiedRig({ manifest, body, head, headMorphs: [applied(inPlace)] });
    const up = other.pieces[1][0].positions;
    expect(up[up.length - 2]).toBeCloseTo(1.78 + 0.03, 5);
    expect(other.bones[VPG2_INDEX.Head].head[1]).toBeCloseTo(jointY("Head") + 0.01, 5);
  });

  it("moves a head whose ring is locked along with the body", () => {
    const locked = morph("head", (_x, y) => [0, y > 1.6 ? 0.01 : 0, 0]);
    const rig = assembleUnifiedRig({ manifest, body, head, bodyMorphs: [applied(smallBody)], headMorphs: [applied(locked)] });
    const at = rig.pieces[1][0].positions;
    expect(at[at.length - 2]).toBeCloseTo(1.78 + 0.01 - 0.02, 5);
  });
});

describe("unified garments", () => {
  it("binds to the nearest skin with weights that add up to 1", () => {
    const base = Float32Array.from([0, 0, 0, 1, 0, 0, 2, 0, 0, 9, 9, 9]);
    const garment = Float32Array.from([1, 0, 0, 1.5, 0, 0]);
    const binding = bindMeshToSurface(garment, base, 2);
    expect(binding.indices[0]).toBe(1);
    expect(binding.weights[0]).toBeCloseTo(1, 5);
    expect([...binding.indices.slice(2)].sort()).toEqual([1, 2]);
    expect(binding.weights[2] + binding.weights[3]).toBeCloseTo(1, 6);
    const moved = deformBoundMesh(garment, binding, [0, 0, 0, 0, 1, 0, 0, 3, 0, 0, 0, 0]);
    expect(moved[1]).toBeCloseTo(1, 5);
    expect(moved[4]).toBeCloseTo(2, 5);
  });

  it("moves trousers with the body, borrows its weights and culls no triangle", () => {
    const legs = tube([[0.1, 0.15], [0.5, 0.17], [0.9, 0.185]], 16);
    const pants = parseUnifiedGlb(writeGlb([{ name: "Cargo", positions: legs.positions, indices: legs.indices }]), "part");
    const rig = assembleUnifiedRig({
      manifest,
      body,
      head,
      attachments: [{ src: pants, target: "body" }],
      bodyMorphs: [applied(giant)],
    });
    const [cloth] = rig.pieces[2];
    const joints = new Set([...cloth.joints].filter((_, c) => cloth.weights[c] > 0));
    expect(joints).toContain(VPG2_INDEX.calf_l);
    expect(joints).not.toContain(VPG2_INDEX.Head);
    expect(rig.pieces[0][0].indices).toEqual(body.prims[0].indices);
    // The cloth is still outside the skin it was made for
    const radius = (p: Float32Array, v: number) => Math.hypot(p[v * 3], p[v * 3 + 2]);
    const skin = rig.pieces[0][0].positions;
    expect(radius(cloth.positions, 16)).toBeGreaterThan(radius(skin, 17));
    expect(cloth.positions[16 * 3 + 1]).toBeCloseTo(0.56, 2);
  });

  it("keeps hair on the head through head shapes and tall bodies, placing unskinned files by their node", () => {
    const cap = tube([[0.02, 0.105], [0.08, 0.04]], 16);
    const hair = parseUnifiedGlb(
      writeGlb([{ name: "Hair", positions: cap.positions, indices: cap.indices, translation: [0, 1.7, 0] }]),
      "part",
    );
    expect(hair.prims[0].positions[1]).toBeCloseTo(1.72, 5);
    const lift = morph("head", (_x, y) => [0, y > 1.6 ? 0.03 : 0, 0]);
    const rig = assembleUnifiedRig({
      manifest,
      body,
      head,
      attachments: [{ src: hair, target: "head" }],
      bodyMorphs: [applied(giant)],
      headMorphs: [applied(lift)],
    });
    expect(rig.pieces[2][0].positions[1]).toBeCloseTo(1.72 + 0.18 + 0.03, 3);
    expect(rig.pieces[2][0].joints[0]).toBe(VPG2_INDEX.Head);
  });
});

describe("unified rig", () => {
  const female = morph("body", (x, _y, z) => [x * -0.1, 0, z * -0.1], {
    female: true,
    breastHeads: { breast_l: [0.07, 1.27, 0.02], breast_r: [-0.07, 1.27, 0.02] },
  });
  const usesBreasts = (rig: ReturnType<typeof assembleUnifiedRig>) =>
    rig.pieces.flat().some((p) => p.joints.some((j, c) => j >= 71 && p.weights[c] > 0));

  it("has 71 bones for men and 73 for women", () => {
    const man = assembleUnifiedRig({ manifest, body, head });
    expect(man.bones.map((b) => b.name)).toEqual(VPG2_TEMPLATE.map((b) => b.name));
    expect(usesBreasts(man)).toBe(false);

    const woman = assembleUnifiedRig({ manifest, body, head, bodyMorphs: [applied(female)] });
    expect(woman.bones).toHaveLength(73);
    expect(woman.bones[71]).toMatchObject({ name: "breast_l", parent: VPG2_INDEX.spine_03, head: [0.07, 1.27, 0.02] });
    expect(woman.bones[72].name).toBe("breast_r");
    expect(usesBreasts(woman)).toBe(true);
    for (const p of woman.pieces.flat()) {
      for (let c = 0; c < p.weights.length; c += 4) {
        expect(p.weights[c] + p.weights[c + 1] + p.weights[c + 2] + p.weights[c + 3]).toBeCloseTo(1, 5);
      }
    }
    // Barely female, or no joints of its own
    expect(assembleUnifiedRig({ manifest, body, head, bodyMorphs: [applied(female, 0.3)] }).bones).toHaveLength(71);
    const plain = { ...female, breastHeads: undefined };
    expect(assembleUnifiedRig({ manifest, body, head, bodyMorphs: [applied(plain)] }).bones[71].head).toEqual([0.08, 1.25, 0.03]);
  });

  it("folds authored breast weights into the chest on the male rig", () => {
    const at = body.prims[0];
    const authored = parseUnifiedGlb(
      writeGlb(
        [{
          name: "UnifiedBody",
          positions: [...at.positions],
          indices: [...at.indices],
          bones: Array.from({ length: bodyCount }, (_, v) => (v % 3 ? "spine_03" : "breast_l")),
        }],
        { breasts: true },
      ),
    );
    expect(usesBreasts(assembleUnifiedRig({ manifest, body: authored, head }))).toBe(false);
    expect(usesBreasts(assembleUnifiedRig({ manifest, body: authored, head, bodyMorphs: [applied(female)] }))).toBe(true);
  });

  it("keeps vertex order and sorts skin before eyes and teeth", () => {
    expect(head.prims.map((p) => p.surface)).toEqual(["skin", "eyes", "teeth"]);
    expect(bodyCount).toBe(7 * 17);
    expect(body.joints.Head[1]).toBeCloseTo(1.5687, 4);
    const normals = recomputeUnifiedNormals(body.prims[0].positions, body.prims[0].indices);
    // Both copies of a UV seam vertex are shaded alike
    for (let k = 0; k < 3; k += 1) expect(normals[17 * 3 + k]).toBeCloseTo(normals[(17 + 16) * 3 + k], 5);
  });
});

describe("unified textures", () => {
  const state = {
    ...newState(),
    skin: "#40241a",
    eyeColor: "#2ea840",
    unified: {
      ...newUnifiedState(),
      hairline: "buzz",
      facialHair: "goatee",
      face: "2010_Taker",
      tattoos: ["sleeve"],
      layers: [{ id: "gloves_a", color: "#b01522" }, { id: "singlet_a", color: null }],
    },
  };
  const files = (s: typeof state, part: "body" | "head") => planUnifiedLayers(part, "skin", s, manifest).map((l) => l.file);

  it("orders tattoos under or over clothing", () => {
    const cloth = ["clothing/singlet_a.png", "clothing/gloves_a.png"];
    expect(files(state, "body")).toEqual(["textures/base_body_skin.png", "tattoos/sleeve.png", ...cloth]);
    expect(files({ ...state, inkOver: true }, "body")).toEqual(["textures/base_body_skin.png", ...cloth, "tattoos/sleeve.png"]);
  });

  it("never shows a hairline on a bald head", () => {
    expect(files(state, "head")).toEqual(["faces/2010_Taker.png", "facial_hair/goatee.png"]);
    for (const hair of ["sample_short_hair", PAINTED_HAIR]) {
      expect(files({ ...state, unified: { ...state.unified, hair } }, "head")).toContain("hairlines/buzz.png");
    }
  });

  it("keeps skin colour off eyes and teeth, and eye colour off everything else", () => {
    expect(planUnifiedLayers("head", "eyes", state, manifest)).toEqual([
      { file: "textures/base_eyes.png", tint: "iris", color: "#2ea840" },
    ]);
    expect(planUnifiedLayers("head", "teeth", state, manifest)).toEqual([
      { file: "textures/base_teeth.png", tint: "none", color: null },
    ]);
    const skin = [...planUnifiedLayers("head", "skin", state, manifest), ...planUnifiedLayers("body", "skin", state, manifest)];
    expect(skin.some((l) => l.color === "#2ea840")).toBe(false);
  });

  it("stacks transparent layers on an opaque skin", () => {
    const px = (...data: number[]) => ({ w: 2, h: 1, data: Uint8ClampedArray.from(data) });
    const layer = { file: "", tint: "none" as const, color: null };
    const out = composeUnifiedLayers(
      [
        { image: px(200, 100, 50, 255, 200, 100, 50, 0), layer },
        { image: px(0, 0, 0, 0, 0, 0, 0, 128), layer },
      ],
      2,
      1,
    );
    expect([...out.data.slice(0, 4)]).toEqual([200, 100, 50, 255]);
    expect(out.data[4]).toBeGreaterThan(95);
    expect(out.data[4]).toBeLessThan(105);
    expect(out.data[7]).toBe(255);
    expect(composeUnifiedLayers([]).data).toHaveLength(512 * 512 * 4);
  });

  it("dyes white cloth as well as coloured cloth", () => {
    const red = dyeCloth(Uint8ClampedArray.from([240, 240, 240, 255]), "#b01522");
    expect(red[0]).toBeGreaterThan(red[1] + 80);
  });
});

describe("unified manifest, state and catalog", () => {
  const catalog = loadCatalog();

  it("accepts the contract and names what is wrong otherwise", () => {
    expect(parseUnifiedManifest(JSON.parse(JSON.stringify(manifest)))).toEqual(manifest);
    const { tattoos: _tattoos, ...short } = manifest;
    expect(parseUnifiedManifest(short).tattoos).toEqual([]);
    expect(() => parseUnifiedManifest({ ...manifest, baseBody: "../../secret.glb" })).toThrow(/baseBody/);
    expect(() => parseUnifiedManifest({ ...manifest, baseHead: "https://example.com/a.glb" })).toThrow(/baseHead/);
    expect(() => parseUnifiedManifest({ ...manifest, neckCollar: {} })).toThrow(/neckCollar/);
    expect(() => parseUnifiedManifest({ ...manifest, faces: [manifest.faces[0], manifest.faces[0]] })).toThrow(/twice/);
  });

  it("saves and loads unified wrestlers, and leaves older saves alone", () => {
    const unified = { ...newUnifiedState("female"), hair: "sample_short_hair", layers: [{ id: "singlet_a", color: "#b01522" }] };
    const saved = JSON.parse(JSON.stringify({ ...newState(), unified }));
    expect(validateState(saved, catalog)!.unified).toEqual(unified);
    const { unified: _unified, ...old } = saved;
    expect(validateState(old, catalog)!.unified).toBeNull();
    expect(normalizeUnifiedState({ sex: "?", bodyAmount: 9, layers: [{ id: "a", color: "red" }, 3] })).toMatchObject({
      sex: "male",
      bodyAmount: 1,
      layers: [{ id: "a", color: null }],
    });
  });

  it("reads preview addresses", () => {
    expect(parseUnifiedQuery("?unified=female&hair=sample_short_hair&view=clay&cam=face&skin=86502F&clothing=a,b")).toMatchObject({
      sex: "female",
      hair: "sample_short_hair",
      view: "clay",
      cam: "face",
      skin: "#86502f",
      clothing: ["a", "b"],
    });
    expect(parseUnifiedQuery("?unified=other")).toBeNull();
    expect(parseUnifiedQuery("")).toBeNull();
  });

  it("lists unified parts for Creator Parts 2 and keeps their names while they are not installed", () => {
    const items = unifiedPartItems(manifest);
    expect(items.every((i) => i.kit === "u")).toBe(true);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    expect(items.find((i) => i.id === "u:clothing-mesh:cargo")).toMatchObject({
      category: "ring_attire",
      kind: "unified-clothing-mesh",
      meshRef: "unified/clothing/cargo.glb",
    });
    const kinds = new Set(items.map((i) => i.kind));
    const schema = JSON.parse(read("schemas/creator2-parts-catalog.schema.json"));
    const allowed = schema.properties.items.items.properties;
    expect(kinds.size).toBe(9);
    for (const kind of kinds) expect(allowed.kind.enum).toContain(kind);
    expect(allowed.kit.enum).toContain("u");

    const saved = buildDefaultCreator2PartsCatalog(catalog, manifest);
    saved.items.find((i) => i.id === "u:hair-mesh:sample_short_hair")!.label = "Crew Cut";
    const without = mergeCreator2PartsCatalog(buildDefaultCreator2PartsCatalog(catalog), saved);
    const again = mergeCreator2PartsCatalog(buildDefaultCreator2PartsCatalog(catalog, manifest), without);
    expect(again.items.filter((i) => i.label === "Crew Cut")).toHaveLength(1);
    expect(again.items).toHaveLength(saved.items.length);
  });

  it("has one roster entry per wrestler and no trace of attire switching", () => {
    const names = deduplicateRoster(catalog).map((w) => w.name.trim().toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    for (const w of deduplicateRoster(catalog)) {
      expect(w).not.toHaveProperty("attires");
      const years = catalog.roster.filter((r) => r.name.trim().toLowerCase() === w.key).map((r) => r.year);
      expect(w.primary.year).toBe(Math.max(...years));
    }
    for (const file of [
      "data/creator2/parts-catalog.json",
      "schemas/creator2-parts-catalog.schema.json",
      "src/content/creator2Catalog.ts",
      "src/ui/HdCharacterCreator2.vue",
      "src/ui/CreatorParts2.vue",
    ]) {
      expect(read(file), file).not.toMatch(/roster-outfit|roster-attires|\d ATTIRES|\.attires|stepWrestlerAttire/);
    }
  });
});
