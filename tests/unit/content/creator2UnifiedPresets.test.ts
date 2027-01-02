import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasLegacyQuery, hasUnifiedQuery } from "@/app/viewerHash";
import { VPG2_INDEX, type Vec3 } from "@/content/creator2Rig";
import { newState } from "@/content/creator2Types";
import {
  PAINTED_HAIR,
  UNIFIED_SLIDER_KEYS,
  applyUnifiedQuery,
  assembleUnifiedRig,
  defaultSliders,
  findRosterEntry,
  newUnifiedBase,
  normalizeUnifiedState,
  parseSliderManifest,
  parseUnifiedGlb,
  parseUnifiedManifest,
  parseUnifiedQuery,
  parseUnifiedRosterPreset,
  readSliderBasis,
  recomputeUnifiedNormals,
  unifiedStateFromPreset,
  type UnifiedManifest,
  type UnifiedParsedPiece,
  type UnifiedSliders,
} from "@/content/creator2Unified";
import { Creator2UnifiedStore } from "@/content/creator2UnifiedStore";
import { composeUnifiedLayers, planUnifiedLayers } from "@/content/creator2UnifiedTexture";
import { expandedManifest, unifiedFixture, writeGlb } from "../../fixtures/unifiedGlb";

const base = expandedManifest(unifiedFixture().manifest);
const manifest: UnifiedManifest = {
  ...base,
  clothingMeshes: [
    ...base.clothingMeshes,
    { id: "taker_hat", label: "Hat", category: "hats_caps", file: "clothing/hat.glb", target: "head" },
    { id: "taker_coat", label: "Coat", category: "entrance_attire", file: "clothing/coat.glb", target: "body" },
  ],
  rosterPresets: [
    { id: "2010_Jeff", label: "Jeff Hardy", file: "roster_presets/2010_Jeff.json" },
    { id: "2010_Taker", label: "Undertaker", file: "roster_presets/2010_Taker.json" },
  ],
};
const taker = {
  version: 1,
  id: "2010_Taker",
  name: "Undertaker",
  sex: "male",
  skin: "#D99B72",
  eyeColor: "#4a8c50",
  hairColor: "#17130f",
  sliders: { height: 60, legsWidth: -20, jawWidth: 250 },
  face: "2010_Taker",
  hair: "sample_short_hair",
  frontHair: "bangs",
  hairline: "buzz",
  eyeType: "cat",
  eyebrows: "brows_natural",
  eyebrowsColor: "#1a1a1c",
  eyelashes: "long",
  makeup: "smoky",
  mouthColor: null,
  facialHair: "goatee",
  facialHairColor: "#17130f",
  facepaint: "warrior",
  facepaintColor: "#27843b",
  hat: "taker_hat",
  hatColor: "#1a1a1c",
  tattoos: ["sleeve"],
  layers: [{ id: "singlet_a", color: "#1a1a1c" }, { id: "gloves_a", color: null }],
  meshes: [{ id: "cargo", color: "#7d8287" }],
  entranceAttire: [{ id: "taker_coat", color: null }, { id: "robe_paint", color: null }],
  entranceProps: [{ id: "belt", color: null }],
};
const stateOf = (over: object = {}, m = manifest) => unifiedStateFromPreset(parseUnifiedRosterPreset({ ...taker, ...over }), m);

describe("parseUnifiedRosterPreset", () => {
  it("keeps every field, clamps sliders and drops the fitter's notes", () => {
    const preset = parseUnifiedRosterPreset({ ...taker, sourceGlb: "x.glb", fitErrorMm: { body: 3 } });
    expect(preset).toEqual({ ...taker, skin: "#d99b72", sliders: { ...taker.sliders, jawWidth: 100 } });
  });

  it("needs only the wrestler, the colours and the sliders", () => {
    const { id, name, sex, hairColor } = taker;
    expect(parseUnifiedRosterPreset({ id, name, sex, hairColor, sliders: {} })).toEqual({
      version: 1, id, name, sex, hairColor, skin: null, eyeColor: null, sliders: {},
    });
  });

  it.each([
    [{ id: "" }, /id is missing/],
    [{ name: 3 }, /2010_Taker: name/],
    [{ version: "x" }, /version/],
    [{ sex: "other" }, /sex/],
    [{ sliderProfile: "unknown" }, /unknown slider profile/],
    [{ hairColor: null }, /hairColor is missing/],
    [{ skin: "red" }, /skin is not a #rrggbb/],
    [{ facialHairColor: "#12" }, /facialHairColor/],
    [{ sliders: undefined }, /sliders are missing/],
    [{ sliders: { tail: 1 } }, /tail is not a slider/],
    [{ sliders: { height: "50" } }, /sliders\.height/],
    [{ face: 4 }, /face is not a part id/],
    [{ tattoos: "sleeve" }, /tattoos is not a list/],
    [{ tattoos: [1] }, /tattoos\[0\]/],
    [{ layers: {} }, /layers is not a list/],
    [{ meshes: ["cargo"] }, /meshes\[0\] is not an object/],
    [{ entranceProps: [{ color: null }] }, /entranceProps\[0\]\.id/],
    [{ layers: [{ id: "a", color: "blue" }] }, /layers\[0\]\.color/],
  ])("names what is wrong in %j", (over, error) => {
    expect(() => parseUnifiedRosterPreset({ ...taker, ...over })).toThrow(error);
  });

  it("refuses anything but an object", () => {
    for (const raw of [null, [], "x"]) expect(() => parseUnifiedRosterPreset(raw)).toThrow(/not an object/);
  });
});

describe("unifiedStateFromPreset", () => {
  it("fills in all 75 sliders, the colours and every part", () => {
    const { unified, ...look } = stateOf();
    expect(look).toEqual({ name: "Undertaker", skin: "#d99b72", eyeColor: "#4a8c50", hairColor: "#17130f" });
    expect(Object.keys(unified.sliders)).toEqual([...UNIFIED_SLIDER_KEYS]);
    expect(unified.sliders).toEqual({ ...defaultSliders(), height: 60, legsWidth: -20, jawWidth: 100 });
    for (const key of [
      "sex", "face", "hair", "frontHair", "hairline", "eyeType", "eyebrows", "eyebrowsColor", "eyelashes", "makeup", "facialHair",
      "facialHairColor", "facepaint", "facepaintColor", "hat", "hatColor", "tattoos", "layers", "meshes", "entranceAttire", "entranceProps",
    ] as const) expect(unified[key], key).toEqual(taker[key]);
    expect(unified.previewEntrance).toBe(false);
    expect(normalizeUnifiedState(JSON.parse(JSON.stringify(unified)))).toEqual(unified);
  });

  it("requires the slider basis requested by a fitted preset", () => {
    expect(() => stateOf({ sliderProfile: "refined" }, { ...manifest, refinedSliders: undefined }))
      .toThrow(/Missing refined slider basis/);
    expect(stateOf({ sliderProfile: "refined" }, { ...manifest, refinedSliders: { body: "body.json", head: "head.json" } })
      .unified.sliderProfile).toBe("refined");
    expect(() => stateOf({ sliderProfile: "highpoly" }, { ...manifest, highpolySliders: undefined }))
      .toThrow(/Missing highpoly slider basis/);
    expect(stateOf({ sliderProfile: "highpoly" }, { ...manifest, highpolySliders: { body: "body.json", head: "head.json" } })
      .unified.sliderProfile).toBe("highpoly");
  });

  it("leaves off parts that are not installed", () => {
    const gone = { id: "gone", color: null };
    const { unified } = stateOf({
      face: "gone", hair: "gone", frontHair: "gone", hairline: "gone", eyeType: "gone", eyebrows: "gone", eyelashes: "gone",
      makeup: "gone", facialHair: "gone", facepaint: "gone", hat: "gone", tattoos: ["gone", "sleeve", "sleeve"],
      layers: [gone, ...taker.layers, ...taker.layers], meshes: [gone], entranceAttire: [gone], entranceProps: [gone],
    });
    expect(unified).toMatchObject({
      face: "", hair: "", frontHair: "", hairline: "", eyeType: "", eyebrows: "", eyelashes: "", makeup: "", facialHair: "",
      facepaint: "", hat: "", tattoos: ["sleeve"], layers: taker.layers, meshes: [], entranceAttire: [], entranceProps: [],
    });
    // A manifest from before the optional lists
    expect(() => stateOf({}, unifiedFixture().manifest)).not.toThrow();
    expect(stateOf({}, unifiedFixture().manifest).unified.sliders.height).toBe(60);
  });

  it("shows a hairline without its 3D hair, unless the preset is bald", () => {
    expect(stateOf({ hair: undefined }).unified.hair).toBe(PAINTED_HAIR);
    expect(stateOf({ hair: "gone" }).unified.hair).toBe(PAINTED_HAIR);
    expect(stateOf({ hair: "" }).unified.hair).toBe("");
  });

  it("puts a hat listed as a garment where the HATS menu finds it, once", () => {
    const meshes = [{ id: "taker_hat", color: "#b01522" }, ...taker.meshes];
    expect(stateOf({ hat: undefined, meshes }).unified).toMatchObject({ hat: "taker_hat", hatColor: "#b01522", meshes: taker.meshes });
    expect(stateOf({ meshes }).unified).toMatchObject({ hat: "taker_hat", hatColor: "#1a1a1c", meshes: taker.meshes });
  });
});

describe("Creator2UnifiedStore.loadRosterPreset", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("follows the manifest's file name, once per wrestler", async () => {
    const files: Record<string, unknown> = {
      "/u/manifest.json": manifest,
      "/u/roster_presets/2010_Taker.json": taker,
      "/u/roster_presets/2010_Jeff.json": { ...taker, id: "2010_Edge" },
    };
    const get = vi.fn(async (url: string) => new Response(JSON.stringify(files[url]), { status: files[url] ? 200 : 404 }));
    vi.stubGlobal("fetch", get);
    const store = new Creator2UnifiedStore("/u/");
    expect((await store.loadRosterPreset("2010_Taker"))?.name).toBe("Undertaker");
    expect(await store.loadRosterPreset("2010_Taker")).toBe(await store.loadRosterPreset("2010_Taker"));
    expect(get).toHaveBeenCalledTimes(2);
    expect(await store.loadRosterPreset("2010_Cena")).toBeNull();
    await expect(store.loadRosterPreset("2010_Jeff")).rejects.toThrow(/is for 2010_Edge, not 2010_Jeff/);
  });
});

describe("preset and roster addresses", () => {
  it("open Creator 2", () => {
    for (const q of ["?unified=male", "?preset=2010_Jeff", "?roster=2010_Jeff&legacy=1"]) expect(hasUnifiedQuery(q), q).toBe(true);
    for (const q of ["", "?unified=other", "?preset=", "?legacy=1"]) expect(hasUnifiedQuery(q), q).toBe(false);
    expect([hasLegacyQuery("?roster=x&legacy=1"), hasLegacyQuery("?roster=x&legacy=0"), hasLegacyQuery("?roster=x")]).toEqual([true, false, false]);
  });

  it("are read with their overrides", () => {
    expect(
      parseUnifiedQuery("?preset=2010_Jeff&hair=&facialHair=goatee&tattoos=&clothing=cargo,gloves_a&entrance=1&cam=face&sliders=height:-90"),
    ).toMatchObject({
      sex: null, preset: "2010_Jeff", legacy: false, hair: "", facialHair: "goatee", tattoos: [], clothing: ["cargo", "gloves_a"],
      entrance: true, cam: "face", sliders: { height: -90 },
    });
    expect(parseUnifiedQuery("?roster=2010_Jeff&legacy=1&view=clay&cam=body")).toMatchObject({
      sex: null, roster: "2010_Jeff", preset: undefined, legacy: true, view: "clay", cam: "body",
    });
    expect(parseUnifiedQuery("?preset=")).toBeNull();
    expect(parseUnifiedQuery("?legacy=1")).toBeNull();
  });

  const apply = (search: string, u = stateOf().unified) => {
    applyUnifiedQuery(u, parseUnifiedQuery(search)!, manifest);
    return u;
  };

  it("change only what they name on a preset", () => {
    expect(apply("?preset=2010_Taker")).toEqual(stateOf().unified);
    expect(apply("?preset=2010_Taker&hair=")).toEqual({ ...stateOf().unified, hair: "", hairline: "", frontHair: "" });
    expect(apply("?preset=2010_Taker&facialHair=&tattoos=&hat=")).toEqual({ ...stateOf().unified, facialHair: "", tattoos: [], hat: "" });
    expect(apply("?preset=2010_Taker&clothing=")).toMatchObject({ layers: [], meshes: [], entranceAttire: [], hat: "taker_hat" });
    expect(apply("?preset=2010_Taker&clothing=singlet_a,taker_coat,gone&entrance=1")).toMatchObject({
      layers: [{ id: "singlet_a", color: "#1a1a1c" }], meshes: [], entranceAttire: [{ id: "taker_coat", color: null }], previewEntrance: true,
    });
    expect(apply("?preset=2010_Taker&sliders=height:-90").sliders).toEqual({ ...stateOf().unified.sliders, height: -90 });
  });

  it("keep the default attire of a base, and show a hairline by itself", () => {
    const dressed = newUnifiedBase("male", manifest);
    expect(apply("?unified=male&clothing=", newUnifiedBase("male", manifest))).toEqual(dressed);
    expect(apply("?unified=male&hairline=buzz", newUnifiedBase("male", manifest))).toMatchObject({ hair: PAINTED_HAIR, hairline: "buzz" });
  });

  it("find a wrestler by id or name in any case", () => {
    const find = (wanted: string) => findRosterEntry(manifest.rosterPresets!, wanted, (p) => [p.label])?.id;
    for (const key of ["2010_Jeff", "2010_jeff", "jeff_hardy", "Jeff Hardy", "jeff-hardy", "jeff"]) expect(find(key), key).toBe("2010_Jeff");
    expect(find("undertaker")).toBe("2010_Taker");
    for (const key of ["", "hardy", "2009_Jeff", "__"]) expect(find(key), key).toBeUndefined();
  });
});

describe("clothes over tattoos", () => {
  const paint = (over: object) => ({ ...newState(), unified: { ...stateOf().unified, ...over } });
  const px = (r: number, g: number, b: number, a = 255) => ({ w: 1, h: 1, data: Uint8ClampedArray.from([r, g, b, a]) });

  it("stack skin, tattoos, then clothing by category and in the order worn", () => {
    const stacked: UnifiedManifest = {
      ...manifest,
      clothingLayers: [
        { id: "sleeves", label: "", category: "elbow_pad", file: "sleeves.png" },
        { id: "knees", label: "", category: "knee_pad", file: "knees.png" },
        { id: "singlet", label: "", category: "ring_attire", file: "singlet.png" },
        { id: "tights", label: "", category: "ring_attire", file: "tights.png" },
        { id: "shirt", label: "", category: "upper_body", file: "shirt.png" },
      ],
    };
    const layers = ["sleeves", "knees", "tights", "singlet", "shirt"].map((id) => ({ id, color: null }));
    expect(planUnifiedLayers("body", "skin", paint({ layers }), stacked).map((l) => l.file)).toEqual([
      "textures/base_body_skin.png", "tattoos/sleeve.png", "tights.png", "singlet.png", "shirt.png", "knees.png", "sleeves.png",
    ]);
  });

  it("draw head and neck tattoos on the face skin and all others on the body", () => {
    const regions = ["neck", "arms", "head", "chest", "back", "legs", "full"];
    const inked: UnifiedManifest = {
      ...manifest,
      tattoos: regions.map((region) => ({ id: region, label: region, region, file: `tattoos/${region}.png` })),
    };
    const files = (part: "body" | "head", inkOver = false) =>
      planUnifiedLayers(part, "skin", { ...paint({ tattoos: regions, mouthColor: null }), inkOver }, inked).map((l) => l.file);
    const face = files("head");
    expect(face.slice(0, 3)).toEqual(["faces/2010_Taker.png", "tattoos/neck.png", "tattoos/head.png"]);
    expect(face.indexOf("facepaint/warrior.png")).toBeGreaterThan(2);
    expect(face.indexOf("facial_hair/goatee.png")).toBeGreaterThan(2);
    expect(files("head", true)).toEqual(face);
    const ink = ["arms", "chest", "back", "legs", "full"].map((r) => `tattoos/${r}.png`);
    const clothes = ["clothing/singlet_a.png", "clothing/gloves_a.png"];
    expect(files("body")).toEqual(["textures/base_body_skin.png", ...ink, ...clothes]);
    expect(files("body", true)).toEqual(["textures/base_body_skin.png", ...clothes, ...ink]);
  });

  it("cover a tattoo where the cloth is opaque and show it elsewhere", () => {
    const images: Record<string, ReturnType<typeof px>> = {
      "textures/base_body_skin.png": px(200, 150, 120),
      "tattoos/sleeve.png": px(0, 0, 255),
      "clothing/singlet_a.png": px(10, 10, 10),
      "clothing/gloves_a.png": px(0, 0, 0, 0),
    };
    const colour = (over: object) => {
      const plan = planUnifiedLayers("body", "skin", paint(over), manifest);
      return [...composeUnifiedLayers(plan.map((layer) => ({ image: images[layer.file], layer })), 1, 1).data.slice(0, 3)];
    };
    const worn = (id: string) => ({ layers: [{ id, color: null }] });
    expect(colour(worn("singlet_a"))).toEqual([10, 10, 10]);
    expect(colour(worn("gloves_a"))).toEqual([0, 0, 255]);
    expect(colour({ ...worn("gloves_a"), tattoos: [] })).toEqual([200, 150, 120]);
  });
});

describe("garments on the shipped bases at a small wrestler's size", () => {
  const assets = new URL("../../../public/assets/characters/creator2/unified/", import.meta.url);
  const file = (name: string) => Uint8Array.from(readFileSync(new URL(name, assets)));
  const json = (name: string) => JSON.parse(readFileSync(new URL(name, assets), "utf8"));
  const shipped = parseUnifiedManifest(json("manifest.json"));
  const body = parseUnifiedGlb(file(shipped.baseBody));
  const head = parseUnifiedGlb(file(shipped.baseHead));
  const basis = (name: string) => {
    const m = parseSliderManifest(json(name));
    return readSliderBasis(m, file(m.binFile));
  };
  const sliderBasis = { body: basis(shipped.sliders!.body!), head: basis(shipped.sliders!.head!) };

  interface Shell {
    src: UnifiedParsedPiece;
    /** The skin vertex under each vertex. */
    under: number[];
  }
  /** A garment made of the skin itself, `off` metres further out, with an optional flat brim. */
  const shell = (piece: UnifiedParsedPiece, keep: (x: number, y: number) => boolean, off: number, brimAt?: number): Shell => {
    const { positions: p, indices } = piece.prims[0];
    const n = recomputeUnifiedNormals(p, indices);
    const under: number[] = [];
    const of = new Map<number, number>();
    const tris: number[] = [];
    for (let t = 0; t < indices.length; t += 3) {
      const corners = [...indices.subarray(t, t + 3)];
      if (!corners.every((v) => keep(p[v * 3], p[v * 3 + 1]))) continue;
      for (const v of corners) {
        if (!of.has(v)) of.set(v, under.push(v) - 1);
        tris.push(of.get(v)!);
      }
    }
    const positions = under.flatMap((v) => [0, 1, 2].map((k) => p[v * 3 + k] + n[v * 3 + k] * off));
    if (brimAt) {
      const first = positions.length / 3;
      for (let i = 0; i < 24; i += 1) {
        const a = (i / 24) * Math.PI * 2;
        for (const r of [0.11, 0.18]) positions.push(Math.sin(a) * r, brimAt, Math.cos(a) * r);
        const [q, next] = [first + i * 2, first + ((i + 1) % 24) * 2];
        tris.push(q, q + 1, next, next, q + 1, next + 1);
      }
    }
    return { src: parseUnifiedGlb(writeGlb([{ name: "Garment", positions, indices: tris }]), "part"), under };
  };
  const wear = (garment: Shell, target: "body" | "head", sliders: Partial<UnifiedSliders>) => {
    const rig = assembleUnifiedRig({
      manifest: shipped, body, head, sliderBasis, sliders, attachments: [{ src: garment.src, target }],
    });
    return { rig, cloth: rig.pieces[2][0], skin: rig.pieces[target === "body" ? 0 : 1][0] };
  };
  /** Least and greatest distance (mm) of the cloth from the skin it was made on, along the skin's normal. */
  const clearance = (garment: Shell, { cloth, skin }: ReturnType<typeof wear>) => {
    const n = recomputeUnifiedNormals(skin.positions, skin.indices);
    const all = garment.under.map((v, i) =>
      1000 * [0, 1, 2].reduce((sum, k) => sum + (cloth.positions[i * 3 + k] - skin.positions[v * 3 + k]) * n[v * 3 + k], 0));
    return [Math.min(...all), Math.max(...all)];
  };
  /** The most any edge of at least 4 mm grew. */
  const stretch = (garment: Shell, { cloth }: ReturnType<typeof wear>) => {
    const { positions: rest, indices } = garment.src.prims[0];
    const length = (p: Float32Array, a: number, b: number) =>
      Math.hypot(...([0, 1, 2].map((k) => p[a * 3 + k] - p[b * 3 + k]) as Vec3));
    let most = 0;
    for (let i = 0; i < indices.length; i += 1) {
      const [a, b] = [indices[i], indices[i % 3 === 2 ? i - 2 : i + 1]];
      const before = length(rest, a, b);
      if (before > 0.004) most = Math.max(most, length(cloth.positions, a, b) / before);
    }
    return most;
  };
  const small = { height: -90, legsHeight: -80 };

  it("keep a hat with a brim seated on the head", () => {
    const hat = shell(head, (_x, y) => y > 1.68, 0.006, 1.68);
    const rest = wear(hat, "head", {});
    for (const sliders of [
      small,
      { ...small, neckHeight: -100 },
      { height: 100, legsHeight: 100, neckHeight: 100 },
    ]) {
      const worn = wear(hat, "head", sliders);
      const crown = (w: typeof worn) => w.skin.positions.reduce((top, y, i) => (i % 3 === 1 ? Math.max(top, y) : top), 0);
      const drop = crown(worn) - crown(rest);
      expect(Math.abs(drop)).toBeGreaterThan(0.2);
      // The head only moves, so the hat has to move exactly as far
      for (let i = 1; i < worn.cloth.positions.length; i += 3) {
        expect(worn.cloth.positions[i] - rest.cloth.positions[i]).toBeCloseTo(drop, 4);
      }
      // The sliders place the joint themselves, a little off the mean of the skull
      const joint = worn.rig.bones[VPG2_INDEX.Head].head[1] - rest.rig.bones[VPG2_INDEX.Head].head[1];
      expect(Math.abs(joint - drop)).toBeLessThan(0.02);
    }
    for (const v of [-100, 100]) {
      const worn = wear(hat, "head", { ...small, headHeight: v, headWidth: v, headDepth: v, foreheadHeight: v, foreheadWidth: v, foreheadSize: v });
      const [near, far] = clearance(hat, worn);
      // keepClear() enforces 3 mm along the bound triangle's face normal, which projects slightly
      // below 3 mm (3 * cos θ) onto the smooth vertex normal at curved crown/forehead vertices.
      expect(near).toBeGreaterThan(2.5);
      expect(far).toBeLessThan(12);
      expect(stretch(hat, worn)).toBeLessThan(2);
    }
  });

  it.each([
    ["trousers", (x: number, y: number) => y < 1 && y > 0.08 && Math.abs(x) < 0.35],
    ["boots", (_x: number, y: number) => y < 0.35],
    ["gloves", (x: number) => Math.abs(x) > 0.6],
  ] as const)("keep %s outside the skin and in one piece", (_name, keep) => {
    for (const off of [0.005, 0.015]) {
      const garment = shell(body, keep, off);
      for (const sliders of [
        small,
        { ...small, armsHeight: -100, feetDepth: 100 },
        { ...small, legsWidth: -100, legsDepth: -100, armsWidth: -100, armsDepth: -100 },
        { height: 100, legsHeight: 100, legsWidth: 100, armsHeight: 100, feetDepth: 100 },
      ]) {
        const worn = wear(garment, "body", sliders);
        const what = `${off} ${JSON.stringify(sliders)}`;
        expect(clearance(garment, worn)[0], what).toBeGreaterThan(1.5);
        expect(stretch(garment, worn), what).toBeLessThan(2.4);
        expect(worn.cloth.positions.every(Number.isFinite), what).toBe(true);
      }
    }
  });
});
