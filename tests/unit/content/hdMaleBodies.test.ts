import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HdModelIndex, SculptedBodyIndex } from "@/content/characterCatalog";
import {
  CharacterLookBook,
  composeHdSlots,
  decodeIndexedPng,
  decodePngRgba,
  filesForPlan,
  paletteBytes,
  pictureOf,
  type DecodedRgbaPng,
  type PicturePayload,
} from "@/content/characterLook";
import { readGlbMeshes, type GlbMeshData } from "@/content/glbReader";
import { computeVpgRigLayout, withBoneHeads } from "@/content/vpgRig";
import { VPG_RIG_TEMPLATE } from "@/content/vpgRigTemplate";
import { BodyShape } from "@/render/character/hdSculptedBody";
import { ROOT, catalog, loadWrestler, manifest, roster } from "./creatorFiles";

/**
 * The HD male body variants written by scripts/blender/build_hd_male_bodies.py
 * (Edge -> Skinny 1, HHH -> Medium 1, Chris Jericho -> Medium 2, Undertaker -> Thick 2)
 * and the baked HHH bare-skin textures on Medium 1 (build-02) written by
 * scripts/blender/build_hd_medium1_textures.py.
 */

const CREATOR = path.join(ROOT, "public/assets/characters/creator");
const read = (src: string) => readGlbMeshes(new Uint8Array(readFileSync(path.join(CREATOR, src))));
const json = <T>(src: string) => JSON.parse(readFileSync(path.join(CREATOR, src), "utf8")) as T;
const hd = json<HdModelIndex>("hd-models.json");
const index = json<SculptedBodyIndex>("sculpted/bodies.json");
const classicLayout = computeVpgRigLayout(manifest.skeleton.bones, manifest.skeleton.boneOrder);

const EXPECTED_VARIANTS = [
  { name: "hd-edge", set: 0, packs: [0], buildId: "build-00", classic: true },
  { name: "hd-hhh", set: 1, packs: [2], buildId: "build-02", classic: true },
  { name: "hd-chris-jericho", set: 1, packs: [3], buildId: "build-03", classic: true },
  { name: "hd-undertaker", set: 2, packs: [5], buildId: "build-05", classic: true },
  { name: "hd-christian", set: 0, packs: [], buildId: "build-hd-christian", classic: false },
  { name: "hd-jbl", set: 2, packs: [], buildId: "build-hd-jbl", classic: false },
  { name: "hd-jeff-hardy", set: 0, packs: [], buildId: "build-hd-jeff-hardy", classic: false },
  { name: "hd-matt-hardy", set: 0, packs: [], buildId: "build-hd-matt-hardy", classic: false },
] as const;

const variants = EXPECTED_VARIANTS.map((expected) => {
  const spec = index.variants?.[expected.name];
  if (!spec) throw new Error(`Missing variant ${expected.name} in sculpted/bodies.json`);
  const nodes = read(spec.src);
  const [from, to] = [nodes.get("from")!, nodes.get("to")!];
  return { ...expected, spec, from, to, shape: new BodyShape(from, to) };
});

const part = (model: number): GlbMeshData => {
  const entry = hd.models[String(model)];
  return read(entry.src).get(entry.node)!;
};

const bodySetSkin = (setIndex: number): GlbMeshData[] =>
  (manifest.tables.bodySets as unknown as Record<string, number[]>)[String(setIndex)]
    .filter((model) => model && hd.models[String(model)].mode !== "boot")
    .map(part);

const point = (p: ArrayLike<number>, v: number) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]] as const;
const far = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const nearest = (p: ArrayLike<number>, at: readonly number[]) => {
  let [best, closest] = [0, Infinity];
  for (let v = 0; v < p.length / 3; v += 1) {
    const d = far(point(p, v), at);
    if (d < closest) [best, closest] = [v, d];
  }
  return { v: best, distance: closest };
};
const facing = ({ indices }: Pick<GlbMeshData, "indices">, p: Float32Array, t: number) => {
  const [a, b, c] = [0, 1, 2].map((k) => point(p, indices[t + k]));
  const [u, v] = [b, c].map((q) => q.map((value, k) => value - a[k]));
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
};
const cornerNormals = (mesh: Pick<GlbMeshData, "indices">, p: Float32Array) => {
  const out = new Float32Array(p.length);
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const face = facing(mesh, p, t);
    for (let k = 0; k < 9; k += 1) out[mesh.indices[t + Math.floor(k / 3)] * 3 + (k % 3)] += face[k % 3];
  }
  return out;
};
const furthestMove = (before: Float32Array, after: Float32Array) => {
  let most = 0;
  for (let v = 0; v < before.length / 3; v += 1) most = Math.max(most, far(point(before, v), point(after, v)));
  return most;
};

describe("HD male body shape variants", () => {
  it("maps all 8 HD_Characters male builds to their sculpted variant files", () => {
    expect(Object.keys(index.variants ?? {}).sort()).toEqual(EXPECTED_VARIANTS.map((v) => v.name).sort());
    for (const v of variants) {
      expect(v.spec.set).toBe(v.set);
      expect(v.spec.packs).toEqual(v.packs);
      expect(existsSync(path.join(CREATOR, v.spec.src))).toBe(true);
      const item = catalog.byField.get("body_type")!.byId.get(v.buildId)!;
      if (v.classic) expect(v.spec.packs).toContain(item.value);
      else expect(item.hd).toBe(v.name);
      expect(manifest.tables.typeToSet[item.value]).toBe(v.set);
    }
  });

  it("keeps the 4 built-in male builds available in both Classic and HD lookbooks, and dedicated sculpted builds in HD only", () => {
    const hdBook = new CharacterLookBook(manifest, catalog, { hd: true });
    const classicBook = new CharacterLookBook(manifest, catalog);
    const costume = hdBook.normalise(structuredClone(loadWrestler("triple-h").look.costumes[0]));
    const field = hdBook.field("body_type")!;
    const hdIds = hdBook.options(costume, field).map((o) => o.partId);
    const classicIds = classicBook.options(costume, field).map((o) => o.partId);
    for (const { buildId, classic } of EXPECTED_VARIANTS) {
      expect(hdIds).toContain(buildId);
      if (classic) expect(classicIds).toContain(buildId);
      else expect(classicIds).not.toContain(buildId);
    }
  });

  it.each(variants)("$name stays on the 71-bone VPG Rig 2.0 with fixed head and symmetric limbs", ({ spec }) => {
    const names = Object.keys(spec.heads).sort();
    expect(names).toEqual(VPG_RIG_TEMPLATE.map((b) => b.name).sort());
    expect(withBoneHeads(classicLayout, spec.heads).bones).toHaveLength(71);
    for (const bone of ["Head", "neck_01"]) {
      expect(far(spec.heads[bone], hd.rig.heads[bone]), bone).toBeLessThan(1e-4);
    }
    for (const [bone, [x, y, z]] of Object.entries(spec.heads)) {
      if (!bone.endsWith("_l")) continue;
      const twin = spec.heads[`${bone.slice(0, -2)}_r`];
      expect(far([x, y, z], [-twin[0], twin[1], twin[2]]), bone).toBeLessThan(3e-3);
    }
  });

  it.each(variants)("$name deforms smoothly without folded triangles", ({ from, to }) => {
    expect(to.positions).toHaveLength(from.positions.length);
    const folds = (p: Float32Array) => {
      const around = cornerNormals(from, p);
      let area = 0;
      for (let t = 0; t < from.indices.length; t += 3) {
        const face = facing(from, p, t);
        const away = [0, 1, 2].every((k) => {
          const n = from.indices[t + k] * 3;
          return face[0] * around[n] + face[1] * around[n + 1] + face[2] * around[n + 2] < 0;
        });
        if (away) area += Math.hypot(...face) / 2;
      }
      return area;
    };
    expect(folds(to.positions) - folds(from.positions)).toBeLessThan(5e-5);
    expect(furthestMove(from.positions, to.positions)).toBeLessThan(0.2);
  });

  it.each(variants)("$name bends its base HD body set skin onto the target shape", ({ set, from, to, shape }) => {
    for (const data of bodySetSkin(set)) {
      const bent = shape.bend(data);
      for (let v = 0; v < data.positions.length / 3; v += 11) {
        const { v: same, distance } = nearest(from.positions, point(data.positions, v));
        expect(distance).toBeLessThan(1.5e-3);
        expect(far(point(bent.positions, v), point(to.positions, same))).toBeLessThan(3e-3);
      }
    }
  });
});

describe("Medium 1 (build-02) baked HHH body textures", () => {
  const paletteMap = new Map(
    Object.entries(
      (JSON.parse(readFileSync(path.join(CREATOR, "palettes.json"), "utf8")) as { palettes: Record<string, string> })
        .palettes,
    ).map(([id, hex]) => [Number(id), paletteBytes(hex)]),
  );
  const pictureCache = new Map<number, PicturePayload>();
  const partCache = new Map<string, DecodedRgbaPng>();

  async function loadPicture(id: number): Promise<PicturePayload> {
    let hit = pictureCache.get(id);
    if (!hit) {
      const entry = manifest.pictures[String(id)];
      hit = pictureOf(entry, await decodeIndexedPng(new Uint8Array(readFileSync(path.join(CREATOR, entry.src)))));
      pictureCache.set(id, hit);
    }
    return hit;
  }

  async function loadPart(src: string): Promise<DecodedRgbaPng> {
    let hit = partCache.get(src);
    if (!hit) {
      hit = await decodePngRgba(new Uint8Array(readFileSync(path.join(ROOT, "public", src))));
      partCache.set(src, hit);
    }
    return hit;
  }

  const meanLuma = (rgba: Uint8ClampedArray) => {
    let sum = 0;
    const n = rgba.length / 4;
    for (let i = 0; i < rgba.length; i += 4) {
      sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    }
    return sum / n;
  };

  it("overrides Medium 1 bare torso, arm, and thigh slots and recolours smoothly across skin tones", async () => {
    const book = new CharacterLookBook(manifest, catalog, { hd: true });
    const build02 = catalog.byField.get("body_type")!.byId.get("build-02")!;
    const texEntries = build02.assets?.textures ?? {};
    expect(Object.keys(texEntries).sort()).toEqual([
      "12:10578",
      "14:10584",
      "19:10578",
      "23:10574",
      "24:10572",
      "2:10568",
      "3:10566",
      "7:10584",
    ]);

    for (const entry of Object.values(texEntries)) {
      await loadPart(entry.src);
      await loadPart(entry.mask!);
    }

    // Use a bare template male costume set to Medium 1 (build-02) across skins 0, 3, and 7.
    const composedBySkin: Record<number, Record<number, Uint8ClampedArray>> = {};
    for (const skin of [0, 3, 7]) {
      const costume = book.normalise(structuredClone(loadWrestler(roster.template).look.costumes[0]));
      costume.fields.skin_color = { ...costume.fields.skin_color, value: skin };
      book.setValue(costume, "body_type", build02.value, build02.id);
      const { plan } = book.recipe(costume);
      for (const id of filesForPlan(manifest, plan).pictures) await loadPicture(id);

      const tiles = composeHdSlots(
        manifest,
        plan,
        {
          picture: (id) => pictureCache.get(id) ?? { width: 0, height: 0, eightBit: true, payload: new Uint8Array(0) },
          palette: (id) => paletteMap.get(id) ?? new Uint8Array(0),
          tryPalette: (id) => paletteMap.get(id),
        },
        {
          hdPicture: () => undefined,
          partTexture: (src) => partCache.get(src),
        },
      );
      composedBySkin[skin] = {};
      for (const slot of [3, 24, 2, 23, 12, 19, 7, 14]) {
        expect(tiles[slot]?.rgba, `slot ${slot} skin ${skin}`).toBeDefined();
        composedBySkin[skin][slot] = tiles[slot].rgba!;
      }
    }

    for (const slot of [3, 24, 2, 23, 12, 19, 7, 14]) {
      const y0 = meanLuma(composedBySkin[0][slot]);
      const y3 = meanLuma(composedBySkin[3][slot]);
      const y7 = meanLuma(composedBySkin[7][slot]);
      expect(y0, `slot ${slot} pale`).toBeGreaterThan(145);
      expect(y0, `slot ${slot} pale > tan`).toBeGreaterThan(y3 + 10);
      expect(y3, `slot ${slot} tan > dark`).toBeGreaterThan(y7 + 45);
      expect(y7, `slot ${slot} dark`).toBeLessThan(95);
    }

    // Build-00 (Skinny 1) shares skinSet 0 with build-02, so ensure it does not inherit Medium 1's texture overrides.
    expect(catalog.byField.get("body_type")!.byId.get("build-00")!.assets?.textures).toBeUndefined();
  });
});
