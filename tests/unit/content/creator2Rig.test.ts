import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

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
  customBody,
  customHead,
  newState,
  planPieces,
  randomizeState,
  recipeForSlot,
  slugifyName,
  validateState,
  type Creator2Catalog,
} from "@/content/creator2Types";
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

  it("is wired into the Settings menu", () => {
    const settings = pageByKey("settings");
    expect(settings).toBeDefined();
    const entry = settings!.menuItems.find((item) => item.target === "settings.hd_character_creator_2");
    expect(entry).toBeDefined();
    expect(entry!.displayName).toBe("HD Character Creator 2");
  });
});
