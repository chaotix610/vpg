import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildDefaultCreator2PartsCatalog,
  deduplicateRoster,
} from "@/content/creator2Catalog";
import { tintEyePixels, tintSkinPixels } from "@/content/creator2Data";
import {
  BODY_PRESETS,
  HEAD_PRESETS,
  bodyMorphFromPreset,
  extractBodyProfile,
  headMorphFromPreset,
} from "@/content/creator2Morph";
import {
  VPG2_INDEX,
  VPG2_TEMPLATE,
  assembleRig,
  parsePieceGlb,
  type Vec3,
  type Vpg2AssembledRig,
} from "@/content/creator2Rig";
import {
  NECK_DEFAULT,
  classifyRosterHeadPart,
  customBody,
  customHead,
  newState,
  parseHairSpec,
  planPieces,
  randomizeState,
  recipeForSlot,
  rosterMaterialIsHair,
  slugifyName,
  validateState,
  type Creator2Catalog,
} from "@/content/creator2Types";
import { planAttireTransfer } from "@/content/creator2AttireMap";
import {
  classifyRosterBodyMaterial,
  computeFabricTriangleMask,
  maskSkinPixelsToAlpha,
} from "@/content/creator2UnifiedMesh";
import { pageByKey } from "@/content/mainMenu";

const CREATOR2_DIR = path.resolve(process.cwd(), "public/assets/characters/creator2");

function decodeBase64(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

function loadCatalog(): Creator2Catalog {
  const sink: { catalog?: Creator2Catalog } = {};
  const src = readFileSync(path.join(CREATOR2_DIR, "catalog.js"), "utf8");
  new Function("CC", src)(sink);
  if (!sink.catalog) throw new Error("Failed to evaluate catalog.js");
  return sink.catalog;
}

function loadAsset(relativeJsPath: string): Uint8Array {
  let payload: Uint8Array | null = null;
  const sink = {
    asset(_id: string, b64: string) {
      payload = decodeBase64(b64);
    },
  };
  const src = readFileSync(path.join(CREATOR2_DIR, relativeJsPath), "utf8");
  new Function("CC", src)(sink);
  if (!payload) throw new Error(`No asset registered by ${relativeJsPath}`);
  return payload;
}

function expectValidRig(rig: Vpg2AssembledRig, expectedBoneCount: number): void {
  expect(rig.bones).toHaveLength(expectedBoneCount);
  expect(rig.scale).toBeGreaterThan(0.5);
  expect(rig.scale).toBeLessThan(2.5);
  expect(rig.pieces.length).toBeGreaterThanOrEqual(2);

  for (let i = 0; i < VPG2_TEMPLATE.length; i += 1) {
    expect(rig.bones[i].name).toBe(VPG2_TEMPLATE[i].name);
    const expectedParent = VPG2_TEMPLATE[i].parent ? VPG2_INDEX[VPG2_TEMPLATE[i].parent!] : -1;
    expect(rig.bones[i].parent).toBe(expectedParent);
    expect(Number.isFinite(rig.bones[i].head[0])).toBe(true);
    expect(Number.isFinite(rig.bones[i].head[1])).toBe(true);
    expect(Number.isFinite(rig.bones[i].head[2])).toBe(true);
  }

  for (const piecePrims of rig.pieces) {
    expect(piecePrims.length).toBeGreaterThan(0);
    for (const prim of piecePrims) {
      expect(prim.positions.length).toBeGreaterThan(0);
      expect(prim.normals.length).toBe(prim.positions.length);
      const verts = prim.positions.length / 3;
      for (let v = 0; v < verts; v += Math.max(1, Math.floor(verts / 40))) {
        const wSum =
          prim.weights[v * 4] +
          prim.weights[v * 4 + 1] +
          prim.weights[v * 4 + 2] +
          prim.weights[v * 4 + 3];
        expect(wSum).toBeCloseTo(1, 3);
        for (let c = 0; c < 4; c += 1) {
          expect(prim.joints[v * 4 + c]).toBeGreaterThanOrEqual(0);
          expect(prim.joints[v * 4 + c]).toBeLessThan(expectedBoneCount);
        }
      }
    }
  }
}

describe("HD Character Creator 2", () => {
  const catalog = loadCatalog();
  const ZERO: Vec3 = [0, 0, 0];

  it("loads the moved catalog with 2009 and 2010 kits and roster", () => {
    expect(catalog.roster.length).toBeGreaterThan(50);
    expect(Object.keys(catalog.kits["09"].skin)).not.toContain("mx");
    expect(Object.keys(catalog.kits["10"].skin)).toContain("mx");
  });

  it("assembles a male roster wrestler onto the 71-bone VPG Rig 2.0", () => {
    const body = parsePieceGlb(loadAsset("r/2010_Cena_B.js"));
    const head = parsePieceGlb(loadAsset("r/2010_Cena_H.js"));
    const rig = assembleRig(
      [
        { role: "body", src: body, offset: ZERO },
        { role: "head", src: head, offset: ZERO },
      ],
      { female: false },
    );
    expectValidRig(rig, 71);
  });

  it("assembles a female roster wrestler onto the 73-bone VPG Rig 2.0 with breast bones", () => {
    const body = parsePieceGlb(loadAsset("r/2010_Eve_B.js"));
    const head = parsePieceGlb(loadAsset("r/2010_Eve_H.js"));
    const rig = assembleRig(
      [
        { role: "body", src: body, offset: ZERO },
        { role: "head", src: head, offset: ZERO },
      ],
      { female: true },
    );
    expectValidRig(rig, 73);
    expect(rig.bones[71].name).toBe("breast_l");
    expect(rig.bones[71].parent).toBe(VPG2_INDEX.spine_03);
    expect(rig.bones[72].name).toBe("breast_r");
    expect(rig.bones[72].parent).toBe(VPG2_INDEX.spine_03);
  });

  it("assembles a custom kit wrestler onto the 71-bone VPG Rig 2.0", () => {
    const body = parsePieceGlb(loadAsset("m/10_mm_B.js"));
    const head = parsePieceGlb(loadAsset("m/10_mm_H.js"));
    const rig = assembleRig(
      [
        { role: "body", src: body, offset: ZERO },
        { role: "head", src: head, offset: ZERO },
      ],
      { female: false },
    );
    expectValidRig(rig, 71);
  });

  it("clamps unsupported 2009 kit sizes and plans valid pieces and recipes", () => {
    const raw = {
      ...newState(),
      body: { ...customBody("09"), size: "mx" as const },
      head: customHead("09"),
    };
    const clamped = validateState(raw, catalog);
    expect(clamped).not.toBeNull();
    expect(clamped!.body.size).toBe("mm");

    const kitPieces = planPieces(clamped!, catalog);
    expect(kitPieces.some((p) => p.id === "09_mm_B")).toBe(true);
    expect(kitPieces.some((p) => p.id === "09_mm_H")).toBe(true);

    const bodyRecipe = recipeForSlot(
      clamped!,
      catalog,
      () => true,
      "09",
      "b:body",
      "a0_body",
      { role: "body" },
    );
    expect(bodyRecipe.length).toBeGreaterThan(0);
    expect(bodyRecipe[0][2]).toBe("skin");

    const cena = catalog.roster.find((r) => r.id === "2010_Cena");
    expect(cena).toBeDefined();
    const cenaState = {
      ...newState(),
      name: cena!.name,
      body: { src: cena!.id, layers: {} },
      head: { src: cena!.id, layers: {} },
    };
    const rosterPieces = planPieces(cenaState, catalog);
    expect(rosterPieces.map((p) => p.id)).toEqual(["2010_Cena_B", "2010_Cena_H"]);
    expect(NECK_DEFAULT[1]).toBeGreaterThan(10);
  });

  it("randomizes into a valid kit state and formats slugs", () => {
    const random = randomizeState(catalog);
    expect(random.body.src).toBe("10");
    expect(random.head.src).toBe("10");
    expect(planPieces(random, catalog).length).toBeGreaterThanOrEqual(2);
    expect(slugifyName("Triple H!")).toBe("Triple_H_");
    expect(slugifyName("   ")).toBe("wrestler");
  });

  it("splits both hands into 5 individually skinned fingers on every body mesh", () => {
    const head = parsePieceGlb(loadAsset("m/10_mm_H.js"));
    const requiredBones = [
      "thumb_01_l", "index_01_l", "index_02_l", "index_03_l",
      "middle_01_l", "middle_02_l", "middle_03_l",
      "ring_01_l", "ring_02_l", "ring_03_l",
      "pinky_01_l", "pinky_02_l", "pinky_03_l",
      "thumb_01_r", "index_01_r", "index_02_r", "index_03_r",
      "middle_01_r", "middle_02_r", "middle_03_r",
      "ring_01_r", "ring_02_r", "ring_03_r",
      "pinky_01_r", "pinky_02_r", "pinky_03_r",
    ];
    const dirs = ["r", "m"] as const;
    const failures: string[] = [];
    let checked = 0;

    for (const dir of dirs) {
      const files = readdirSync(path.join(CREATOR2_DIR, dir))
        .filter((f) => f.endsWith("_B.js"))
        .sort();
      for (const file of files) {
        checked += 1;
        const body = parsePieceGlb(loadAsset(`${dir}/${file}`));
        const rig = assembleRig([
          { role: "body", src: body, offset: ZERO },
          { role: "head", src: head, offset: ZERO },
        ]);
        const counts = new Map<number, number>();
        for (const prim of rig.pieces[0]) {
          const nv = prim.positions.length / 3;
          for (let i = 0; i < prim.indices.length; i += 1) {
            if (prim.indices[i] >= nv) {
              failures.push(`${dir}/${file}: index OOB`);
              break;
            }
          }
          for (let v = 0; v < nv; v += 1) {
            const ws =
              prim.weights[v * 4] +
              prim.weights[v * 4 + 1] +
              prim.weights[v * 4 + 2] +
              prim.weights[v * 4 + 3];
            if (Math.abs(ws - 1) > 0.01) {
              failures.push(`${dir}/${file}: bad weight sum ${ws}`);
              break;
            }
            for (let c = 0; c < 4; c += 1) {
              if (prim.weights[v * 4 + c] > 0.1) {
                counts.set(prim.joints[v * 4 + c], (counts.get(prim.joints[v * 4 + c]) ?? 0) + 1);
              }
            }
          }
        }
        const missing = requiredBones.filter((bn) => (counts.get(VPG2_INDEX[bn]) ?? 0) === 0);
        if (missing.length) failures.push(`${dir}/${file}: missing ${missing.join(",")}`);
        // Guard against leftover unclipped mittens on multi-primitive hands: middle_01 must stay balanced with index_01
        for (const s of ["l", "r"] as const) {
          const midCount = counts.get(VPG2_INDEX[`middle_01_${s}`]) ?? 0;
          const idxCount = counts.get(VPG2_INDEX[`index_01_${s}`]) ?? 0;
          if (midCount > idxCount * 1.5 + 8) {
            failures.push(`${dir}/${file}: leftover unclipped ${s} mitten (middle_01=${midCount}, index_01=${idxCount})`);
          }
        }
      }
    }

    expect(checked).toBeGreaterThan(200);
    expect(failures).toEqual([]);
  });

  it("morphs body types and roster silhouettes cleanly while keeping 5-finger hands", () => {
    const body = parsePieceGlb(loadAsset("m/10_mm_B.js"));
    const head = parsePieceGlb(loadAsset("m/10_mm_H.js"));
    const bigShowProfile = extractBodyProfile(parsePieceGlb(loadAsset("r/2010_Bigshow_B.js")));

    const baseRig = assembleRig([
      { role: "body", src: body, offset: ZERO },
      { role: "head", src: head, offset: ZERO },
    ]);
    const heavyRig = assembleRig(
      [
        { role: "body", src: body, offset: ZERO },
        { role: "head", src: head, offset: ZERO },
      ],
      { bodyMorph: { ...bodyMorphFromPreset("heavy"), shapeSrc: "2010_Bigshow", shapeAmount: 1 }, targetBodyProfile: bigShowProfile },
    );
    const femaleRig = assembleRig(
      [
        { role: "body", src: body, offset: ZERO },
        { role: "head", src: head, offset: ZERO },
      ],
      { female: true, bodyMorph: bodyMorphFromPreset("female_curvy") },
    );

    expectValidRig(heavyRig, 71);
    expectValidRig(femaleRig, 73);
    expect(BODY_PRESETS.length).toBeGreaterThanOrEqual(8);

    // Verify Super Heavy + Big Show morph expands torso bounding box noticeably vs neutral
    const torsoMaxX = (rig: Vpg2AssembledRig) => {
      let mx = 0;
      for (const p of rig.pieces[0]) {
        for (let i = 0; i < p.positions.length / 3; i += 1) {
          const y = p.positions[i * 3 + 1];
          if (y > 1.0 && y < 1.35) mx = Math.max(mx, Math.abs(p.positions[i * 3]));
        }
      }
      return mx;
    };
    expect(torsoMaxX(heavyRig)).toBeGreaterThan(torsoMaxX(baseRig) + 0.02);

    // Verify every shared body-head collar vertex stays welded (< 0.5 mm gap) under Super Heavy + Big Show
    const collarMaxGap = (refRig: Vpg2AssembledRig, morphedRig: Vpg2AssembledRig) => {
      const bodyPts: Array<{ pi: number; vi: number; x: number; y: number; z: number }> = [];
      refRig.pieces[0].forEach((p, pi) => {
        for (let vi = 0; vi < p.positions.length / 3; vi += 1) {
          bodyPts.push({ pi, vi, x: p.positions[vi * 3], y: p.positions[vi * 3 + 1], z: p.positions[vi * 3 + 2] });
        }
      });
      let maxGap = 0;
      let matchedPairs = 0;
      refRig.pieces[1].forEach((hp, hpi) => {
        for (let hvi = 0; hvi < hp.positions.length / 3; hvi += 1) {
          const hx = hp.positions[hvi * 3], hy = hp.positions[hvi * 3 + 1], hz = hp.positions[hvi * 3 + 2];
          for (const bp of bodyPts) {
            if (Math.hypot(hx - bp.x, hy - bp.y, hz - bp.z) < 0.002) {
              matchedPairs += 1;
              const mb = morphedRig.pieces[0][bp.pi].positions;
              const mh = morphedRig.pieces[1][hpi].positions;
              const gap = Math.hypot(
                mh[hvi * 3] - mb[bp.vi * 3],
                mh[hvi * 3 + 1] - mb[bp.vi * 3 + 1],
                mh[hvi * 3 + 2] - mb[bp.vi * 3 + 2],
              );
              maxGap = Math.max(maxGap, gap);
            }
          }
        }
      });
      expect(matchedPairs).toBeGreaterThan(8);
      return maxGap;
    };
    expect(collarMaxGap(baseRig, heavyRig)).toBeLessThan(0.0025);
    expect(collarMaxGap(baseRig, femaleRig)).toBeLessThan(0.0025);
  });

  it("morphs head shapes and conforms attached hair while keeping the neck collar welded", () => {
    const body = parsePieceGlb(loadAsset("m/10_mm_B.js"));
    const head = parsePieceGlb(loadAsset("m/10_mm_H.js"));
    const hair09 = parsePieceGlb(loadAsset("m/09_h001.js"));
    const headJoint = head.joints.Head;

    const baseRig = assembleRig([
      { role: "body", src: body, offset: ZERO },
      { role: "head", src: head, offset: ZERO },
      { role: "hair", src: hair09, offset: headJoint },
    ]);
    const giantHeadRig = assembleRig(
      [
        { role: "body", src: body, offset: ZERO },
        { role: "head", src: head, offset: ZERO },
        { role: "hair", src: hair09, offset: headJoint },
      ],
      { headMorph: headMorphFromPreset("giant") },
    );

    expectValidRig(giantHeadRig, 71);
    expect(HEAD_PRESETS.length).toBeGreaterThanOrEqual(8);

    // Head cranium/jaw should widen noticeably while neck collar stays welded
    const neckY = baseRig.bones[VPG2_INDEX.neck_01].head[1];
    let maxCollarDelta = 0;
    let maxFaceDelta = 0;
    const baseHead = baseRig.pieces[1];
    const morphedHead = giantHeadRig.pieces[1];
    for (let pi = 0; pi < baseHead.length; pi += 1) {
      const bp = baseHead[pi].positions;
      const mp = morphedHead[pi].positions;
      for (let i = 0; i < bp.length; i += 3) {
        const d = Math.hypot(mp[i] - bp[i], mp[i + 1] - bp[i + 1], mp[i + 2] - bp[i + 2]);
        if (bp[i + 1] <= neckY + 0.004) maxCollarDelta = Math.max(maxCollarDelta, d);
        else maxFaceDelta = Math.max(maxFaceDelta, d);
      }
    }
    expect(maxCollarDelta).toBeLessThan(0.001);
    expect(maxFaceDelta).toBeGreaterThan(0.015);
  });

  it("plans cross-kit hairstyles, roster hair extraction, and roster hair stripping on any head", () => {
    const cena = catalog.roster.find((r) => r.id === "2010_Cena")!;
    // Roster wrestler wearing 2010 custom hair
    const with10Hair = planPieces(
      {
        ...newState(),
        body: { src: cena.id, layers: {} },
        head: { src: cena.id, hair: "10:a05", special: "", layers: {} },
      },
      catalog,
    );
    expect(with10Hair[1].stripRosterHair).toBe(true);
    expect(with10Hair[2]).toMatchObject({ role: "hair", attach: true, kit: "10", hairOnly: "10", id: "10_a05_mm_H" });

    // Roster wrestler wearing another roster wrestler's hair (Triple H)
    const withRosterHair = planPieces(
      {
        ...newState(),
        body: { src: cena.id, layers: {} },
        head: { src: cena.id, hair: "r:2010_HHH", special: "", layers: {} },
      },
      catalog,
    );
    expect(withRosterHair[2]).toMatchObject({ role: "hair", attach: true, hairOnly: "r", id: "2010_HHH_H" });

    // Custom 2010 head wearing 2009 hair mesh
    const with09Hair = planPieces(
      {
        ...newState(),
        head: { ...customHead("10"), hair: "09:h001" },
      },
      catalog,
    );
    expect(with09Hair.some((p) => p.role === "hair" && p.id === "09_h001")).toBe(true);

    // Hair material classifier protects teeth (Ha), eyes, face, scalp, and identifies hair
    expect(rosterMaterialIsHair("hair", undefined)).toBe(true);
    expect(rosterMaterialIsHair("_Ahair1", "BLEND")).toBe(true);
    expect(rosterMaterialIsHair("Ha", undefined)).toBe(false);
    expect(rosterMaterialIsHair("Face", undefined)).toBe(false);
    expect(rosterMaterialIsHair("Eye", undefined)).toBe(false);
    expect(parseHairSpec("a05", "10")).toEqual({ kind: "kit", kit: "10", id: "a05" });
  });

  it("deduplicates roster characters to newest version while preserving all historical outfits", () => {
    const dedup = deduplicateRoster(catalog);
    expect(dedup.length).toBe(62);
    const taker = dedup.find((w) => w.name === "Undertaker");
    expect(taker).toBeDefined();
    expect(taker!.primary.id).toBe("2010_Taker");
    expect(taker!.attires.map((a) => a.id)).toEqual(["2010_Taker", "2009_Taker", "2008_Taker"]);

    const parts = buildDefaultCreator2PartsCatalog(catalog);
    const takerOutfits = parts.items.filter((i) => i.kind === "roster-outfit" && i.wrestlerName === "Undertaker");
    expect(takerOutfits.map((i) => i.optionId)).toEqual(["2010_Taker", "2009_Taker", "2008_Taker"]);
    // Separated clothing meshes & textures
    expect(parts.items.some((i) => i.kind === "pants-mesh" && i.category === "ring_attire")).toBe(true);
    expect(parts.items.some((i) => i.kind === "pants-texture" && i.category === "ring_attire")).toBe(true);
    expect(parts.items.some((i) => i.kind === "jacket-mesh" && i.category === "entrance_attire")).toBe(true);
    expect(parts.items.some((i) => i.kind === "jacket-texture" && i.category === "entrance_attire")).toBe(true);
  });

  it("protects eye whites and irises from skin tinting and tints eye irises independently", () => {
    // 4 RGBA pixels: warm skin, white sclera, blue iris, black pupil
    const px = new Uint8ClampedArray([
      200, 140, 115, 255, // skin
      245, 244, 242, 255, // sclera white
      65, 130, 210, 255, // blue iris
      15, 15, 15, 255, // black pupil
    ]);
    const skinTinted = tintSkinPixels(px, "#40241a", true);
    // Skin darkens strongly
    expect(skinTinted[0]).toBeLessThan(90);
    // Sclera white stays bright white (protected!)
    expect(skinTinted[4]).toBeGreaterThan(235);
    expect(skinTinted[5]).toBeGreaterThan(235);
    expect(skinTinted[6]).toBeGreaterThan(235);
    // Blue iris stays blue (protected!)
    expect(skinTinted[10]).toBeGreaterThan(190);

    // Eye color tinting recolors iris to green while preserving sclera white and black pupil
    const eyeTinted = tintEyePixels(px, "#2ea840");
    // Sclera stays bright white
    expect(eyeTinted[4]).toBeGreaterThan(230);
    expect(eyeTinted[6]).toBeGreaterThan(225);
    // Iris shifts to green (G > R and G > B)
    expect(eyeTinted[9]).toBeGreaterThan(eyeTinted[8] + 20);
    expect(eyeTinted[9]).toBeGreaterThan(eyeTinted[10] + 20);
    // Pupil stays dark
    expect(eyeTinted[12]).toBeLessThan(30);

    // Geometric classifier catches generic Material* eye primitive on Christian 2010
    const christianHead = parsePieceGlb(loadAsset("r/2010_Christian_H.js"));
    const mats = christianHead.glb.j.materials;
    const kinds = christianHead.prims.map((pr) =>
      classifyRosterHeadPart(mats[pr.material]?.name, mats[pr.material]?.alphaMode, pr.positions),
    );
    expect(kinds).toContain("eye");
    expect(kinds).toContain("tooth");
    expect(kinds).toContain("skin");
  });

  it("welds mismatched neck collars, closes bald skull holes, and extracts clothing-only attires", () => {
    // 1. Mismatched head + body (2010 Undertaker head on bare 2010 custom body) + bald scalp closure
    const baseBody = parsePieceGlb(loadAsset("m/10_mm_B.js"));
    const takerHeadFull = parsePieceGlb(loadAsset("r/2010_Taker_H.js"));
    const takerMats = takerHeadFull.glb.j.materials;
    const strippedPrims = takerHeadFull.prims.filter(
      (pr) => !rosterMaterialIsHair(takerMats[pr.material]?.name, takerMats[pr.material]?.alphaMode),
    );
    const strippedVertsBefore = strippedPrims.reduce((s, p) => s + p.positions.length / 3, 0);

    const rig = assembleRig([
      { role: "body", src: baseBody, offset: ZERO },
      { role: "head", src: { ...takerHeadFull, prims: strippedPrims }, offset: ZERO, stripRosterHair: true },
    ]);
    expectValidRig(rig, 71);
    // Procedural bald scalp cap closed Undertaker's stripped skull opening (added cap vertices)
    const vertsAfter = rig.pieces[1].reduce((s, p) => s + p.positions.length / 3, 0);
    expect(vertsAfter).toBeGreaterThan(strippedVertsBefore);

    // 2. Clothing-only roster material classifier drops all skin and keeps clothing/gear
    expect(classifyRosterBodyMaterial("Arm")).toBe("skin");
    expect(classifyRosterBodyMaterial("Body")).toBe("skin");
    expect(classifyRosterBodyMaterial("Hand")).toBe("skin");
    expect(classifyRosterBodyMaterial("Momo")).toBe("skin");
    expect(classifyRosterBodyMaterial("Hands_MT")).toBe("skin");
    expect(classifyRosterBodyMaterial("Jeans1")).toBe("clothing");
    expect(classifyRosterBodyMaterial("Pants")).toBe("clothing");
    expect(classifyRosterBodyMaterial("Boot")).toBe("clothing");
    expect(classifyRosterBodyMaterial("Knee")).toBe("clothing");
    expect(classifyRosterBodyMaterial("Hiji")).toBe("clothing");
    expect(classifyRosterBodyMaterial("Torso_MT")).toBe("masked-clothing");

    // 3. Skin chroma mask strips bare skin pixels while keeping black singlet & blue denim jorts
    const sample = new Uint8ClampedArray([
      205, 145, 118, 255, // bare skin -> alpha 0
      24, 24, 28, 255, // black singlet -> kept
      72, 115, 168, 255, // blue denim jorts -> kept
      240, 240, 240, 255, // white wrist tape -> kept
    ]);
    const masked = maskSkinPixelsToAlpha(sample);
    expect(masked.data[3]).toBe(0);
    expect(masked.data[7]).toBe(255);
    expect(masked.data[11]).toBe(255);
    expect(masked.data[15]).toBe(255);
    expect(masked.coverage).toBeCloseTo(0.75, 2);

    // 4. Planning an older duplicate attire (`2008_Taker`) dresses unified bare body + clothing-only overlay
    const planned = planPieces(
      {
        ...newState(),
        body: { src: "2010_Taker", layers: {} },
        head: { src: "2010_Taker", hair: "orig", special: "", layers: {} },
        attire: "2008_Taker",
      },
      catalog,
    );
    expect(planned[0]).toMatchObject({ role: "body", id: "10_mm_B", kit: "10" });
    expect(planned[1]).toMatchObject({ role: "clothing", id: "2008_Taker_B", attireOnly: true });

    // 5. Clothing overlay conforms cleanly onto morphed body inside assembleRig
    const cena09 = parsePieceGlb(loadAsset("r/2009_Cena_B.js"));
    const cenaMats = cena09.glb.j.materials;
    const cenaClothingPrims = cena09.prims.filter(
      (pr) => classifyRosterBodyMaterial(cenaMats[pr.material]?.name) !== "skin",
    );
    expect(cenaClothingPrims.length).toBeGreaterThan(0);
    const dressedRig = assembleRig(
      [
        { role: "body", src: baseBody, offset: ZERO },
        { role: "clothing", src: { ...cena09, prims: cenaClothingPrims }, offset: ZERO },
        { role: "head", src: takerHeadFull, offset: ZERO },
      ],
      { bodyMorph: bodyMorphFromPreset("super_heavy") },
    );
    expectValidRig(dressedRig, 71);
  });

  it("transfers compatible 2009->2010 clothing textures directly, culls covered body tris, and separates face/facial-hair/hairline textures", () => {
    // 1. Direct 2009 -> 2010 clothing texture transfer onto native 2010 mesh (ZERO extra geometry!)
    const taker10 = parsePieceGlb(loadAsset("r/2010_Taker_B.js"));
    const taker09 = parsePieceGlb(loadAsset("r/2009_Taker_B.js"));
    const taker08 = parsePieceGlb(loadAsset("r/2008_Taker_B.js"));
    const hhh09 = parsePieceGlb(loadAsset("r/2009_HHH_B.js"));

    const transfer09 = planAttireTransfer(taker10, taker09, true);
    expect(transfer09.mode).toBe("texture-transfer");
    if (transfer09.mode === "texture-transfer") {
      expect(transfer09.materialMap.get("tanktop")).toBe("tanktop");
      expect(transfer09.materialMap.get("tights")).toBe("tights");
      expect(transfer09.materialMap.get("tights_2")).toBe("tights_2");
      expect(transfer09.materialMap.get("boot_c")).toBe("boot_c");
      // Skin materials are NEVER mapped!
      expect(transfer09.materialMap.has("arm_L")).toBe(false);
      expect(transfer09.materialMap.has("arm_R")).toBe(false);
    }

    // SvR 2008 and cross-character attires fall back cleanly to conformed mesh-overlay
    expect(planAttireTransfer(taker10, taker08, true).mode).toBe("mesh-overlay");
    expect(planAttireTransfer(taker10, hhh09, false).mode).toBe("mesh-overlay");

    // 2. Covered bare-body triangle culling reduces interior body tris behind opaque clothing
    const baseBody = parsePieceGlb(loadAsset("m/10_mm_B.js"));
    const baseHead = parsePieceGlb(loadAsset("m/10_mm_H.js"));
    const taker09Mats = taker09.glb.j.materials;
    const taker09Cloth = taker09.prims.filter((pr) => classifyRosterBodyMaterial(taker09Mats[pr.material]?.name) === "clothing");
    const undressed = assembleRig([
      { role: "body", src: baseBody, offset: ZERO },
      { role: "head", src: baseHead, offset: ZERO },
    ]);
    const bareTrisBefore = undressed.pieces[0].reduce((s, p) => s + p.indices.length / 3, 0);
    const dressed = assembleRig([
      { role: "body", src: baseBody, offset: ZERO },
      { role: "clothing", src: { ...taker09, prims: taker09Cloth }, offset: ZERO },
      { role: "head", src: baseHead, offset: ZERO },
    ]);
    expectValidRig(dressed, 71);
    const bareTrisAfter = dressed.pieces[0].reduce((s, p) => s + p.indices.length / 3, 0);
    expect(bareTrisAfter).toBeLessThan(bareTrisBefore - 50);

    // Alpha-aware fabric triangle mask correctly distinguishes solid fabric vs skin-masked tris
    const maskRgba = new Uint8ClampedArray(16 * 16 * 4);
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        maskRgba[(y * 16 + x) * 4 + 3] = 255; // top half solid fabric, bottom half transparent skin
      }
    }
    const fMask = computeFabricTriangleMask(
      {
        uvs: new Float32Array([0.1, 0.1, 0.5, 0.1, 0.3, 0.3, 0.1, 0.7, 0.5, 0.7, 0.3, 0.9]),
        indices: new Uint16Array([0, 1, 2, 3, 4, 5]),
      },
      maskRgba,
      16,
      16,
    );
    expect(Array.from(fMask)).toEqual([1, 0]);

    // 3. All 62 clean hairless faces + manifest exist on disk and plan onto universal closed bald head (`10_mm_H`)
    const manifest = JSON.parse(
      readFileSync(path.join(CREATOR2_DIR, "faces/manifest.json"), "utf8"),
    ) as { faces: Record<string, { face: string; facialHair: string | null; hairline: string | null }> };
    expect(Object.keys(manifest.faces).length).toBe(62);
    expect(manifest.faces["2010_Taker"]?.facialHair).toBe("facial_hair/2010_Taker.png");
    expect(manifest.faces["2010_Eve"]?.facialHair).toBeNull();

    const takerUniversalState = {
      ...newState(),
      body: { src: "2010_Taker", layers: {} },
      head: {
        src: "2010_Taker",
        hair: "",
        special: "",
        layers: { beard: { id: "rfh:2010_Taker", color: null } },
      },
      attire: "2009_Taker",
    };
    const planned = planPieces(takerUniversalState, catalog, {
      directAttireTransfer: true,
      useUniversalHead: true,
      hasRosterHairline: (id) => Boolean(manifest.faces[id]?.hairline),
    });
    expect(planned[0]).toMatchObject({ role: "body", id: "2010_Taker_B", attireTextureSrc: "2009_Taker" });
    expect(planned[1]).toMatchObject({ role: "head", id: "10_mm_H", kit: "10", rosterFace: "2010_Taker" });
    // Bald -> hairline MUST be undefined!
    expect(planned[1].rosterHairline).toBeUndefined();

    const faceRecipe = recipeForSlot(
      takerUniversalState,
      catalog,
      () => true,
      "10",
      "h:face1",
      "h01_01_face1",
      planned[1],
    );
    expect(faceRecipe[0]).toEqual(["url:faces/2010_Taker.png", null, "skin"]);
    expect(faceRecipe.some((l) => l[0] === "url:facial_hair/2010_Taker.png")).toBe(true);
    expect(faceRecipe.some((l) => l[0].startsWith("url:hairlines/"))).toBe(false);
  });

  it("is wired into the Settings menu along with Creator Parts 2", () => {
    const settings = pageByKey("settings");
    expect(settings).toBeDefined();
    const entry = settings!.menuItems.find((item) => item.target === "settings.hd_character_creator_2");
    expect(entry).toBeDefined();
    expect(entry!.displayName).toBe("HD Character Creator 2");
    const parts2 = settings!.menuItems.find((item) => item.target === "settings.creator_parts_2");
    expect(parts2).toBeDefined();
    expect(parts2!.displayName).toBe("Creator Parts 2");
  });
});
