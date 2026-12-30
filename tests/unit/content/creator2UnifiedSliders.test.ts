import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APPEARANCE_LEFT_CATEGORIES, APPEARANCE_RIGHT_CATEGORIES } from "@/content/characterMenus";
import { unifiedPartItems } from "@/content/creator2Catalog";
import {
  UNIFIED_CATEGORIES,
  UNIFIED_LEFT_CATEGORIES,
  UNIFIED_RIGHT_CATEGORIES,
  menuLabel,
  menuSliders,
  resolveMenuPath,
} from "@/content/creator2Menu";
import { VPG2_INDEX, VPG2_TEMPLATE, type Vec3 } from "@/content/creator2Rig";
import {
  BODY_SLIDER_KEYS,
  FACE_SLIDER_KEYS,
  HEAD_SLIDER_KEYS,
  UNIFIED_SLIDER_KEYS,
  assembleUnifiedRig,
  defaultSliders,
  evaluateSliders,
  newUnifiedBase,
  newUnifiedState,
  normalizeSliders,
  normalizeUnifiedState,
  parseSliderManifest,
  parseUnifiedGlb,
  parseUnifiedManifest,
  parseUnifiedMorph,
  parseUnifiedQuery,
  readSliderBasis,
  switchUnifiedSex,
  type UnifiedMorphDelta,
  type UnifiedSliderBasis,
  type UnifiedSliderKey,
  type UnifiedSliders,
} from "@/content/creator2Unified";
import { composeUnifiedLayers, mixPixels, muscleNormalStrength, planUnifiedLayers } from "@/content/creator2UnifiedTexture";
import { newState } from "@/content/creator2Types";
import {
  allSliders,
  bodySliderFixture,
  expandedManifest,
  headSliderFixture,
  tube,
  unifiedFixture,
  writeGlb,
  writeSliderBasis,
} from "../../fixtures/unifiedGlb";

const fixture = unifiedFixture();
const body = parseUnifiedGlb(fixture.body);
const head = parseUnifiedGlb(fixture.head);
const { manifest } = fixture;
const full = expandedManifest(manifest);
const load = ({ json, bin }: { json: unknown; bin: Uint8Array }): UnifiedSliderBasis => readSliderBasis(parseSliderManifest(json), bin);
const sliderBasis = {
  body: load(bodySliderFixture(body.prims[0].positions)),
  head: load(headSliderFixture(head.prims[0].positions)),
};
const femaleMorph: UnifiedMorphDelta = {
  id: "female",
  target: "body",
  vertexCount: body.prims[0].positions.length / 3,
  female: true,
  deltas: Float32Array.from(body.prims[0].positions, (x, i) => (i % 3 === 1 ? 0 : x * -0.1)),
  breastHeads: { breast_l: [0.07, 1.27, 0.02], breast_r: [-0.07, 1.27, 0.02] },
};
type Extra = Partial<Parameters<typeof assembleUnifiedRig>[0]>;
const pose = (sliders: Partial<UnifiedSliders>, extra: Extra = {}) =>
  assembleUnifiedRig({ manifest, body, head, sliders, sliderBasis, ...extra });
const woman = { sex: "female" as const, bodyMorphs: [{ delta: femaleMorph, amount: 1 }] };
const heights = (p: Float32Array) => [...p].filter((_, i) => i % 3 === 1);

describe("the 75 sliders", () => {
  it("are 28 for the body, 7 for the head and 40 for the face, all 0 by default", () => {
    expect([BODY_SLIDER_KEYS.length, HEAD_SLIDER_KEYS.length, FACE_SLIDER_KEYS.length]).toEqual([28, 7, 40]);
    expect(new Set(UNIFIED_SLIDER_KEYS).size).toBe(75);
    expect(Object.keys(defaultSliders())).toEqual([...UNIFIED_SLIDER_KEYS]);
    expect(Object.values(defaultSliders()).every((v) => v === 0)).toBe(true);
    expect(newUnifiedState("male").sliders).toEqual(newUnifiedState("female").sliders);
  });

  it("are clamped, completed and stripped of anything else when loaded", () => {
    for (const key of UNIFIED_SLIDER_KEYS) {
      expect(normalizeSliders({ [key]: 250 })[key]).toBe(100);
      expect(normalizeSliders({ [key]: -250 })[key]).toBe(-100);
      expect(normalizeSliders({ [key]: 12 })).toEqual({ ...defaultSliders(), [key]: 12 });
    }
    expect(normalizeSliders({ height: "tall", jawWidth: Number.NaN, other: 5 })).toEqual(defaultSliders());
    expect(normalizeUnifiedState({ sex: "male" })!.sliders).toEqual(defaultSliders());
  });

  it("each have exactly one place in the 17-category menu", () => {
    expect(UNIFIED_CATEGORIES.map((c) => c.label)).toEqual([
      "BODY", "HEAD", "HAIR", "FACE", "FACIAL HAIR", "MASKS / FACEPAINT", "HATS / CAPS", "LOWER BODY ATTIRE", "UPPER BODY ATTIRE",
      "TATTOO", "GLOVES", "WRIST BAND", "ELBOW PAD", "KNEE PAD", "FEET", "ENTRANCE ATTIRE", "ENTRANCE PROPS",
    ]);
    expect(UNIFIED_CATEGORIES.flatMap(menuSliders).sort()).toEqual([...UNIFIED_SLIDER_KEYS].sort());
    const chest = resolveMenuPath("body", ["shape", "chest"]);
    expect(chest.map((m) => menuLabel(m, "male"))).toEqual(["BODY", "SHAPE", "CHEST"]);
    expect(menuLabel(chest[2], "female")).toBe("BREASTS");
    expect(menuSliders(resolveMenuPath("face", ["eyes", "eye-shape"])[2])).toHaveLength(7);
    // The same ids in columns of the same shape, which the D-Pad rules and Creator Parts 2 rely on
    const shape = (list: ReadonlyArray<{ gapBefore?: boolean }>) => list.map((c) => Boolean(c.gapBefore));
    expect(shape(UNIFIED_LEFT_CATEGORIES)).toEqual(shape(APPEARANCE_LEFT_CATEGORIES));
    expect(shape(UNIFIED_RIGHT_CATEGORIES)).toEqual(shape(APPEARANCE_RIGHT_CATEGORIES));
    expect(UNIFIED_CATEGORIES.map((c) => c.id).sort()).toEqual(
      [...APPEARANCE_LEFT_CATEGORIES, ...APPEARANCE_RIGHT_CATEGORIES].map((c) => c.id).sort(),
    );
  });
});

describe("slider basis files", () => {
  const points = [0, 0, 0, 1, 1, 1];
  const constant = (n: number) => (): Vec3 => [n, 0, 0];
  const made = writeSliderBasis("body", points, {
    waistWidth: { pos: constant(0.01) },
    armsWidth: { pos: constant(0.01), neg: constant(-0.03), bonePos: { hand_l: [0.1, 0, 0] }, boneNeg: { hand_l: [-0.3, 0, 0] } },
    chestWidth: { pos: constant(0.01), neg: constant(-0.02), femalePos: constant(0.05), femaleNeg: constant(-0.07) },
    chestDepth: { pos: constant(0.01), neg: constant(-0.02), femalePos: constant(0.05) },
  });
  const basis = load(made);
  const x = (key: UnifiedSliderKey, v: number, female = false) => evaluateSliders(basis, { [key]: v }, female)?.deltas[3];

  it("read little-endian Int16 deltas from any place in a buffer", () => {
    const padded = new Uint8Array(made.bin.length + 1);
    padded.set(made.bin, 1);
    expect(readSliderBasis(parseSliderManifest(made.json), padded.subarray(1)).data).toEqual(basis.data);
    expect(basis.data[0]).toBe(200);
  });

  it("use the side a slider is on, and the +100 side reversed where there is no other", () => {
    expect(x("waistWidth", 100)).toBeCloseTo(0.01, 6);
    expect(x("waistWidth", 50)).toBeCloseTo(0.005, 6);
    expect(x("waistWidth", -100)).toBeCloseTo(-0.01, 6);
    expect(x("armsWidth", -100)).toBeCloseTo(-0.03, 6);
    expect(evaluateSliders(basis, { armsWidth: 50 }, false)!.bones.hand_l[0]).toBeCloseTo(0.05, 6);
    expect(evaluateSliders(basis, { armsWidth: -50 }, false)!.bones.hand_l[0]).toBeCloseTo(-0.15, 6);
    expect(evaluateSliders(basis, { waistWidth: 100, armsWidth: 100 }, false)!.deltas[3]).toBeCloseTo(0.02, 6);
    expect(evaluateSliders(basis, defaultSliders(), false)).toBeNull();
  });

  it("use female sides on women only, and never fall back to half a male channel", () => {
    expect(x("chestWidth", 100)).toBeCloseTo(0.01, 6);
    expect(x("chestWidth", 100, true)).toBeCloseTo(0.05, 6);
    expect(x("chestWidth", -100, true)).toBeCloseTo(-0.07, 6);
    expect(x("chestDepth", -100)).toBeCloseTo(-0.02, 6);
    expect(x("chestDepth", -100, true)).toBeCloseTo(-0.05, 6);
    expect(x("waistWidth", 100, true)).toBeCloseTo(0.01, 6);
  });

  it("name what is wrong with a broken file", () => {
    const { json, bin } = made;
    const change = (over: object) => () => parseSliderManifest({ ...json, ...over });
    expect(change({ target: "arm" })).toThrow(/target/);
    expect(change({ scale: 0 })).toThrow(/scale/);
    expect(change({ binFile: "../x.bin" })).toThrow(/binFile/);
    expect(change({ sliders: { tail: { posOffset: 0 } } })).toThrow(/tail/);
    expect(change({ sliders: { height: { posOffset: 3 } } })).toThrow(/height.posOffset/);
    expect(change({ sliders: { height: { posOffset: 0, bonePos: { tail: [0, 0, 0] } } } })).toThrow(/tail/);
    expect(change({ sliders: { eyeSize: { posOffset: 0, eyePos: { left: [0, 0, 0] } } } })).toThrow(/eyePos/);
    expect(() => readSliderBasis(parseSliderManifest(json), bin.subarray(0, 20))).toThrow(/ends at byte/);
    const other = load(writeSliderBasis("body", points, { height: { pos: constant(0) } }));
    expect(() => pose({ height: 1 }, { sliderBasis: { body: other } })).toThrow(/2 vertices/);
  });
});

describe("sliders on the assembled wrestler", () => {
  const collarSliders = ["height", "neckHeight", "neckWidth", "neckDepth", "abdomenHeight", "legsHeight"] as const;

  it("change nothing at 0 or without a basis", () => {
    const plain = assembleUnifiedRig({ manifest, body, head });
    for (const rig of [pose(defaultSliders()), pose(allSliders(100), { sliderBasis: undefined })]) {
      expect(rig.pieces[0][0].positions).toEqual(plain.pieces[0][0].positions);
      expect(rig.pieces[1][0].positions).toEqual(plain.pieces[1][0].positions);
      expect(rig.bones).toEqual(plain.bones);
    }
  });

  it.each(collarSliders.flatMap((k) => [-100, -37, 100].map((v) => [k, v] as const)))("keep the neck closed: %s %i", (key, v) => {
    for (const extra of [{}, woman]) {
      const rig = pose({ [key]: v }, extra);
      expect((rig.collarGap * 1000).toFixed(4)).toBe("0.0000");
      expect(Math.abs(rig.ground)).toBeLessThan(1e-6);
      expect(rig.pieces.flat().every((p) => p.positions.every(Number.isFinite) && p.normals.every(Number.isFinite))).toBe(true);
    }
  });

  it.each([-100, 100])("keep the neck closed and the feet down with every slider at %i", (v) => {
    const rig = pose(allSliders(v), woman);
    expect((rig.collarGap * 1000).toFixed(4)).toBe("0.0000");
    expect(Math.abs(rig.ground)).toBeLessThan(1e-6);
  });

  it("carry the head, its joints and the eyes with the neck", () => {
    const rig = pose({ height: 100 });
    expect(rig.pieces[1][1].positions[1]).toBeCloseTo(head.prims[1].positions[1] + 0.22, 4);
    expect(rig.bones[VPG2_INDEX.Head].head[1]).toBeCloseTo(VPG2_TEMPLATE[VPG2_INDEX.Head].head[1] + 0.22, 4);
    // This slider names no joints, so the head follows the ring
    const neck = pose({ neckHeight: 100 });
    expect(neck.bones[VPG2_INDEX.Head].head[1]).toBeCloseTo(VPG2_TEMPLATE[VPG2_INDEX.Head].head[1] + 0.04, 4);
    expect(neck.bones[VPG2_INDEX.hand_l].head).toEqual(pose({}).bones[VPG2_INDEX.hand_l].head);
  });

  it("raise the whole wrestler, but not the root, when the legs grow downwards", () => {
    const rig = pose({ legsHeight: 100 });
    expect(Math.min(...heights(rig.pieces[0][0].positions))).toBeCloseTo(0, 6);
    expect(rig.bones[VPG2_INDEX.pelvis].head[1]).toBeCloseTo(VPG2_TEMPLATE[VPG2_INDEX.pelvis].head[1] + 0.12, 4);
    expect(rig.bones[0].head).toEqual([0, 0, 0]);
    expect(rig.pieces[1][1].positions[1]).toBeCloseTo(head.prims[1].positions[1] + 0.12, 4);
  });

  it("take a given head shift, with the ring still closed", () => {
    const shifted = structuredClone(sliderBasis.body);
    shifted.manifest.sliders.neckHeight.headShiftPos = [0, 0.05, 0];
    const rig = pose({ neckHeight: 100 }, { sliderBasis: { body: shifted } });
    expect(rig.pieces[1][1].positions[1]).toBeCloseTo(head.prims[1].positions[1] + 0.05, 5);
    expect((rig.collarGap * 1000).toFixed(4)).toBe("0.0000");
  });

  it("move the breast joints on women and leave the chest weights alone", () => {
    const at = pose({}, woman);
    const rig = pose({ chestDepth: 100 }, woman);
    expect(rig.bones[71].head[2]).toBeCloseTo(at.bones[71].head[2] + 0.05, 5);
    expect(rig.pieces[0][0].weights).toEqual(at.pieces[0][0].weights);
    expect(pose({ chestDepth: 100 }).bones).toHaveLength(71);
  });

  it("scale, move and tilt the eyes about their own centres", () => {
    const base = head.prims[1].positions;
    const eyes = (sliders: Partial<UnifiedSliders>) => pose(sliders).pieces[1][1].positions;
    const xs = (p: Float32Array) => [p[0], p[3]];
    // The fixture's eyes are the two edges of one quad: right at x = -0.03, left at 0.03
    expect(eyes({ eyeXAxis: 100 })[3]).toBeCloseTo(base[3] + 0.01, 5);
    expect(eyes({ eyeXAxis: 100 })[0]).toBeCloseTo(base[0] - 0.01, 5);
    expect(eyes({ eyeXAxis: -100 })[3]).toBeCloseTo(base[3] - 0.01, 5);
    expect(eyes({ eyeYAxis: 50 })[1]).toBeCloseTo(base[1] + 0.005, 5);
    const tall = (p: Float32Array) => p[7] - p[4];
    expect(tall(eyes({ eyeSize: 100 }))).toBeCloseTo(tall(base) * 1.4, 5);
    expect(tall(eyes({ eyeSize: -100 }))).toBeCloseTo(tall(base) * 0.7, 5);
    const tilted = eyes({ eyeAngle: 100 });
    // Mirrored: the tops of both eyes lean the opposite way
    expect(tilted[6] - tilted[3]).toBeCloseTo(-Math.sin(0.2) * 0.01, 5);
    expect(tilted[9] - tilted[0]).toBeCloseTo(Math.sin(0.2) * 0.01, 5);
    expect(xs(eyes({ mouthHeight: 100 }))).toEqual(xs(base));
  });

  it("move the teeth with the mouth and the jaw", () => {
    const base = head.prims[2].positions;
    const y = (sliders: Partial<UnifiedSliders>) => pose(sliders).pieces[1][2].positions[1] - base[1];
    expect(y({ mouthHeight: 100 })).toBeCloseTo(0.008, 5);
    expect(y({ mouthHeight: -100 })).toBeCloseTo(-0.008, 5);
    expect(y({ jawHeight: -100 })).toBeCloseTo(-0.012, 5);
    expect(y({ jawHeight: -50, mouthHeight: 100 })).toBeCloseTo(0.002, 5);
  });

  it("keep clothes and hair outside the skin at both ends", () => {
    const shirt = tube([[0.7, 0.155], [0.95, 0.165], [1.1, 0.145]], 16);
    const cloth = parseUnifiedGlb(writeGlb([{ name: "Shirt", positions: shirt.positions, indices: shirt.indices }]), "part");
    const cap = tube([[1.62, 0.095], [1.7, 0.105]], 16, { turn: 5 });
    const hair = parseUnifiedGlb(writeGlb([{ name: "Hair", positions: cap.positions, indices: cap.indices }]), "part");
    for (const v of [-100, 100]) {
      const rig = pose({ waistWidth: v, height: v, headHeight: v }, {
        attachments: [{ src: cloth, target: "body" }, { src: hair, target: "head" }],
      });
      // Cloth and skin are tubes with the same columns: compare radii at the cloth's height
      for (const [piece, part, columns] of [[2, 0, 17], [3, 1, 16]]) {
        const skin = rig.pieces[part][0].positions;
        const p = rig.pieces[piece][0].positions;
        const radius = (q: Float32Array, k: number) => Math.hypot(q[k * 3], q[k * 3 + 2]);
        for (let k = 0; k < p.length / 3; k += 1) {
          const y = p[k * 3 + 1];
          let low = k % 16;
          while (skin[(low + columns) * 3 + 1] < y) low += columns;
          const [y0, y1] = [skin[low * 3 + 1], skin[(low + columns) * 3 + 1]];
          const t = (y - y0) / (y1 - y0);
          expect(radius(p, k)).toBeGreaterThan(radius(skin, low) * (1 - t) + radius(skin, low + columns) * t);
        }
      }
      expect(rig.pieces[3][0].positions[1]).toBeGreaterThan(1.6 + (v > 0 ? 0.2 : -0.4));
    }
  });

  it("put props on their bone, wherever the sliders moved it", () => {
    const stick = parseUnifiedGlb(writeGlb([{ name: "Bat", positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }]), "part");
    for (const sliders of [{}, { height: 100 }, { height: -100 }]) {
      const rig = pose(sliders, {
        props: [{ src: stick, bone: "head", offset: [0, 0.1, 0], rotation: [0, 0, Math.PI / 2], scale: 0.5 }],
      });
      const [prop] = rig.pieces[2];
      const [x, y, z] = rig.bones[VPG2_INDEX.Head].head;
      expect([...prop.positions.slice(0, 3)]).toEqual([x, y + 0.1, z].map(Math.fround));
      expect(prop.positions[3]).toBeCloseTo(x, 5);
      expect(prop.positions[4]).toBeCloseTo(y + 0.6, 5);
      expect(prop.joints[0]).toBe(VPG2_INDEX.Head);
      expect(prop.weights[0]).toBe(1);
    }
  });
});

describe("unified texture stacks", () => {
  const state = (over: object) => ({ ...newState(), skin: "#86502f", hairColor: "#17130f", unified: { ...newUnifiedState(), ...over } });
  const plan = (over: object, part: "body" | "head" = "head", surface: "skin" | "eyes" = "skin") =>
    planUnifiedLayers(part, surface, state(over), full);

  it("stack the head from lips to facial hair", () => {
    const layers = plan({
      face: "2010_Taker", mouthColor: "#b01522", makeup: "smoky", makeupColor: "#b01522", eyebrows: "brows_natural",
      eyelashes: "long", eyelashesColor: "#1a1a1c", facepaint: "warrior", facepaintColor: "#27843b", frontHair: "buzz",
      facialHair: "goatee", facialHairColor: "#ececec",
    });
    expect(layers.map((l) => [l.file, l.tint, l.color])).toEqual([
      ["faces/2010_Taker.png", "skin", "#86502f"],
      ["textures/lip_mask.png", "lips", "#b01522"],
      ["makeup/smoky.png", "dye", null],
      ["brows/natural.png", "hair", "#17130f"],
      ["lashes/long.png", "hair", "#1a1a1c"],
      ["facepaint/warrior.png", "dye", "#27843b"],
      ["hairlines/buzz.png", "hair", "#17130f"],
      ["facial_hair/goatee.png", "hair", "#ececec"],
    ]);
    expect(plan({ eyebrows: "brows_natural", eyebrowsColor: "#b98a45" }).at(-1)!.color).toBe("#b98a45");
    expect(plan({ facialHair: "goatee" }).at(-1)!.color).toBe("#17130f");
    expect(plan({ mouthColor: null })).toHaveLength(1);
    expect(planUnifiedLayers("head", "skin", state({ mouthColor: "#b01522" }), manifest)).toHaveLength(1);
  });

  it("choose the eye picture", () => {
    expect(plan({ eyeType: "cat" }, "head", "eyes")[0].file).toBe("eyes/cat.png");
    expect(plan({ eyeType: "gone" }, "head", "eyes")[0].file).toBe("textures/base_eyes.png");
  });

  it("blend soft or ripped muscles in before the skin colour", () => {
    const mix = (v: number, over: object = {}) => plan({ sliders: { ...defaultSliders(), muscleDefinition: v }, ...over }, "body")[0].mix;
    expect(mix(0)).toBeUndefined();
    expect(mix(-100)).toEqual({ file: "textures/soft.png", amount: 1 });
    expect(mix(50)).toEqual({ file: "textures/ripped.png", amount: 0.5 });
    expect(mix(100, { sex: "female" })).toEqual({ file: "textures/female_ripped.png", amount: 1 });

    const px = (n: number) => ({ w: 1, h: 1, data: Uint8ClampedArray.from([n, n, n, 255]) });
    expect(mixPixels(px(100), px(200), 0.25).data[0]).toBe(125);
    const at = (amount: number, color: string | null) =>
      composeUnifiedLayers([{ image: px(100), mix: px(200), layer: { file: "", tint: "skin", color, mix: { file: "", amount } } }], 1, 1).data[0];
    expect([at(0, null), at(0.5, null), at(1, null)]).toEqual([100, 150, 200]);
    // #62.... is half of the reference red, so tinting comes after
    expect(at(1, "#62371f")).toBe(100);
  });

  it("scale the normal map from soft over its own strength to ripped", () => {
    expect([-100, -50, 0, 50, 100].map((v) => +muscleNormalStrength(v, 0.18).toFixed(3))).toEqual([0.05, 0.115, 0.18, 0.315, 0.45]);
  });

  it("colour the lips and nothing else", () => {
    const face = { w: 2, h: 1, data: Uint8ClampedArray.from([180, 120, 100, 255, 180, 120, 100, 255]) };
    const run = (mask: number[]) =>
      composeUnifiedLayers(
        [
          { image: face, layer: { file: "", tint: "none", color: null } },
          { image: { w: 2, h: 1, data: Uint8ClampedArray.from(mask) }, layer: { file: "", tint: "lips", color: "#b01522" } },
        ],
        2,
        1,
      ).data;
    for (const mask of [[255, 255, 255, 255, 0, 0, 0, 255], [255, 255, 255, 255, 255, 255, 255, 0]]) {
      const out = run(mask);
      expect([...out.slice(0, 3)]).toEqual([0xb0, 0x15, 0x22]);
      expect([...out.slice(4, 8)]).toEqual([180, 120, 100, 255]);
    }
  });

  it("show painted entrance attire only in the entrance preview", () => {
    const worn = { entranceAttire: [{ id: "robe_paint", color: null }], layers: [{ id: "gloves_a", color: null }] };
    expect(plan(worn, "body").map((l) => l.file)).not.toContain("clothing/robe.png");
    expect(plan({ ...worn, previewEntrance: true }, "body").at(-1)!.file).toBe("clothing/robe.png");
  });
});

describe("the expanded manifest, state and address", () => {
  it("keep every new field, and check them", () => {
    expect(parseUnifiedManifest(JSON.parse(JSON.stringify(full)))).toEqual(full);
    expect(parseUnifiedManifest(manifest)).not.toHaveProperty("eyebrows");
    const prop = full.entranceProps![0];
    const props = (over: object) => () => parseUnifiedManifest({ ...full, entranceProps: [{ ...prop, ...over }] });
    expect(props({ bone: "tail" })).toThrow(/unknown bone/);
    expect(props({ offset: [1, 2] })).toThrow(/offset/);
    expect(props({ scale: 0 })).toThrow(/scale/);
    expect(props({ bone: "head" })).not.toThrow();
    expect(() => parseUnifiedManifest({ ...full, sliders: { body: "../x.json" } })).toThrow(/sliders.body/);
    expect(() => parseUnifiedManifest({ ...full, textures: { ...full.textures, lipMask: 3 } })).toThrow(/lipMask/);
    const kinds = unifiedPartItems(full).map((i) => i.kind);
    const schema = JSON.parse(readFileSync("schemas/creator2-parts-catalog.schema.json", "utf8"));
    for (const kind of kinds) expect(schema.properties.items.items.properties.kind.enum).toContain(kind);
    expect(new Set(kinds).size).toBe(16);
  });

  it("round-trip a dressed wrestler and complete an older one", () => {
    const u = {
      ...newUnifiedState("female"),
      sliders: { ...defaultSliders(), height: -95, eyeAngle: 12.5 },
      eyebrows: "brows_natural",
      eyebrowsColor: "#17130f",
      hat: "cap",
      entranceAttire: [{ id: "robe", color: "#b01522" }],
      entranceProps: [{ id: "belt", color: null }],
      previewEntrance: true,
    };
    expect(normalizeUnifiedState(JSON.parse(JSON.stringify(u)))).toEqual(u);
    const { sex, hair } = u;
    expect(normalizeUnifiedState({ sex, hair })).toEqual(newUnifiedState("female"));
    expect(normalizeUnifiedState({ entranceAttire: ["robe"], hatColor: "red", previewEntrance: 1 })).toMatchObject({
      entranceAttire: [{ id: "robe", color: null }],
      hatColor: null,
      previewEntrance: false,
    });
  });

  it("dress the bases, and swap the default attire with the sex", () => {
    const u = newUnifiedBase("male", full);
    expect([u.layers[0].id, u.eyebrows]).toEqual(["trunks_black_classic", "brows_natural"]);
    switchUnifiedSex(u, full);
    expect([u.sex, u.layers[0].id]).toEqual(["female", "female_base_attire"]);
    expect(newUnifiedBase("female", manifest)).toEqual(newUnifiedState("female"));
  });

  it("read sliders and the entrance preview from the address", () => {
    expect(parseUnifiedQuery("?unified=male&sliders=height:50,chestWidth:-400,tail:3,jawWidth:x&entrance=1&props=belt")).toMatchObject({
      sliders: { height: 50, chestWidth: -100, jawWidth: 0 },
      entrance: true,
      props: ["belt"],
    });
    const plain = parseUnifiedQuery("?unified=male")!;
    expect([plain.sliders, plain.entrance, plain.eyebrows]).toEqual([{}, false, undefined]);
    expect(parseUnifiedQuery("?unified=male&eyebrows=")!.eyebrows).toBe("");
  });
});

describe("sliders on the shipped base meshes", () => {
  const assets = new URL("../../../public/assets/characters/creator2/unified/", import.meta.url);
  const file = (name: string) => Uint8Array.from(readFileSync(new URL(name, assets)));
  const text = (name: string) => JSON.parse(readFileSync(new URL(name, assets), "utf8"));
  const shipped = parseUnifiedManifest(text("manifest.json"));
  const realBody = parseUnifiedGlb(file(shipped.baseBody));
  const realHead = parseUnifiedGlb(file(shipped.baseHead));
  const installed = (path: string | undefined) => path && load({ json: text(path), bin: file(text(path).binFile) });
  // The installed basis once there is one; until then, synthetic sliders on the real meshes
  const real = {
    body: installed(shipped.sliders?.body) || load(bodySliderFixture(realBody.prims[0].positions)),
    head: installed(shipped.sliders?.head) || load(headSliderFixture(realHead.prims[0].positions)),
  };
  const female = ["body", "head"].map((t) => ({ delta: parseUnifiedMorph(text(`morphs/${t}/female_base.json`)), amount: 1 }));

  it.each(["male", "female"] as const)("close the neck and ground the feet at both ends on the %s base", (sex) => {
    const hair = parseUnifiedGlb(file("hair/sample_long_hair.glb"), "part");
    const keys = [...new Set([...Object.keys(real.body.manifest.sliders), ...Object.keys(real.head.manifest.sliders)])];
    for (const sliders of [...keys.flatMap((k) => [{ [k]: -100 }, { [k]: 100 }]), allSliders(-100), allSliders(100)]) {
      const rig = assembleUnifiedRig({
        manifest: shipped,
        body: realBody,
        head: realHead,
        attachments: [{ src: hair, target: "head" }],
        ...(sex === "female" ? { bodyMorphs: [female[0]], headMorphs: [female[1]] } : {}),
        sex,
        sliders,
        sliderBasis: real,
      });
      const what = JSON.stringify(sliders).slice(0, 60);
      expect((rig.collarGap * 1000).toFixed(4), what).toBe("0.0000");
      expect(Math.abs(rig.ground), what).toBeLessThan(1e-6);
      expect(rig.pieces.flat().every((p) => p.positions.every(Number.isFinite)), what).toBe(true);
    }
  }, 60_000);

  it("lists only slider files that are there", () => {
    for (const path of Object.values(shipped.sliders ?? {})) expect(existsSync(new URL(path, assets)), path).toBe(true);
  });
});
