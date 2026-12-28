import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HdModelIndex, SculptedBodyIndex, SculptedHeadIndex } from "@/content/characterCatalog";
import { CharacterLookBook, type WrestlerCostume } from "@/content/characterLook";
import { compactWrestler, expandWrestler } from "@/content/creatorCatalog";
import { readGlbMeshes, type GlbMeshData } from "@/content/glbReader";
import { BREAST_BONES, BREAST_PARENT, BREAST_REST_ROTATION } from "@/content/vpgFemaleRig";
import { computeVpgRigLayout, rotateVecByQuat, withBoneHeads } from "@/content/vpgRig";
import { VPG_RIG_TEMPLATE } from "@/content/vpgRigTemplate";
import { BodyShape } from "@/render/character/hdSculptedBody";
import { ROOT, catalog, idOf, loadWrestler, manifest } from "./creatorFiles";

/** The additional women's bodies written by scripts/blender/build_sculpted_bodies.py, and how the HD creator uses them. */

const CREATOR = path.join(ROOT, "public/assets/characters/creator");
const read = (src: string) => readGlbMeshes(new Uint8Array(readFileSync(path.join(CREATOR, src))));
const json = <T>(src: string) => JSON.parse(readFileSync(path.join(CREATOR, src), "utf8")) as T;
const hd = json<HdModelIndex>("hd-models.json");
const heads = json<SculptedHeadIndex>("sculpted/heads.json");
const index = json<SculptedBodyIndex>("sculpted/bodies.json");
const classicLayout = computeVpgRigLayout(manifest.skeleton.bones, manifest.skeleton.boneOrder);

const bodies = Object.entries(index.bodies).map(([name, spec]) => {
  const nodes = read(spec.src);
  const [from, to] = [nodes.get("from")!, nodes.get("to")!];
  return { name, spec, from, to, shape: new BodyShape(from, to) };
});
const part = (model: number): GlbMeshData => {
  const entry = hd.models[String(model)];
  return read(entry.src).get(entry.femaleNode ?? entry.node)!;
};
/** The bare skin of the women's set that the bodies are made from, without its boots. */
const skin = (manifest.tables.bodySets as unknown as Record<string, number[]>)[String(index.set)]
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
/** The normal of a triangle, twice as long as the triangle is large. */
const facing = ({ indices }: Pick<GlbMeshData, "indices">, p: Float32Array, t: number) => {
  const [a, b, c] = [0, 1, 2].map((k) => point(p, indices[t + k]));
  const [u, v] = [b, c].map((q) => q.map((value, k) => value - a[k]));
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
};
/** The normals of the skin at its points, longer where the triangles are larger. */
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

describe("sculpted body files", () => {
  it("are what the catalog offers, for the set they are made from", () => {
    const items = catalog.byField
      .get("body_type")!
      .options.filter((option) => option.hd && manifest.tables.typeToSet[option.value] >= manifest.tables.femaleFromSet);
    expect(items.map((item) => item.hd).sort()).toEqual(Object.keys(index.bodies).sort());
    for (const item of items) expect(manifest.tables.typeToSet[item.value], item.id).toBe(index.set);
    for (const { spec } of bodies) expect(existsSync(path.join(CREATOR, spec.src))).toBe(true);
  });

  it.each(bodies)("$name has the joints of the female rig, and the HD head's own", ({ spec }) => {
    expect(Object.keys(spec.heads).sort()).toEqual([...VPG_RIG_TEMPLATE.map((bone) => bone.name), ...BREAST_BONES].sort());
    for (const bone of ["Head", "neck_01"]) expect(far(spec.heads[bone], hd.rig.heads[bone]), bone).toBeLessThan(1e-4);
    for (const [bone, [x, y, z]] of Object.entries(spec.heads)) {
      const twin = spec.heads[bone.endsWith("_l") ? `${bone.slice(0, -2)}_r` : bone];
      if (bone.endsWith("_l")) expect(far([x, y, z], [-twin[0], twin[1], twin[2]]), bone).toBeLessThan(3e-3);
    }
  });

  it.each(bodies)("$name puts the female rig's bones there", ({ spec }) => {
    const layout = withBoneHeads(classicLayout, spec.heads);
    expect(layout.bones.map((bone) => bone.name)).toEqual([...VPG_RIG_TEMPLATE.map((bone) => bone.name), ...BREAST_BONES]);
    expect(layout.inverseBindMatrices).toHaveLength(73 * 16);
    const chest = layout.byName.get(BREAST_PARENT)!;
    for (const name of BREAST_BONES) {
      const bone = layout.byName.get(name)!;
      expect(bone.parentIndex).toBe(chest.jointIndex);
      const out = rotateVecByQuat(bone.worldRotation, [0, 1, 0]);
      const expected = rotateVecByQuat(BREAST_REST_ROTATION, [0, 1, 0]);
      expect(far(out, expected), name).toBeLessThan(1e-5);
      const step = rotateVecByQuat(chest.worldRotation, bone.localTranslation);
      expect(far([0, 1, 2].map((k) => chest.worldHead[k] + step[k]), spec.heads[name]), name).toBeLessThan(1e-5);
      const m = layout.inverseBindMatrices.subarray(bone.jointIndex * 16);
      const [x, y, z] = spec.heads[name];
      expect(Math.hypot(...[0, 1, 2].map((r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r])), name).toBeLessThan(1e-5);
    }
  });

  it("leaves the standard rig at 71 bones", () => {
    expect(withBoneHeads(classicLayout, hd.rig.heads).bones).toHaveLength(71);
    expect(classicLayout.bones).toHaveLength(71);
  });

  it.each(bodies)("$name moves the skin, but not so that it folds over", ({ from, to }) => {
    expect(to.positions).toHaveLength(from.positions.length);
    // Triangles that face away from the skin around them.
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
    expect(folds(to.positions) - folds(from.positions)).toBeLessThan(5e-5); // half a square centimetre
    expect(furthestMove(from.positions, to.positions)).toBeLessThan(0.2);
  });
});

describe("bending parts onto a sculpted body", () => {
  it.each(bodies)("$name takes the skin of the women's build to its own", ({ from, to, shape }) => {
    for (const data of skin) {
      const bent = shape.bend(data);
      for (let v = 0; v < data.positions.length / 3; v += 7) {
        const { v: same, distance } = nearest(from.positions, point(data.positions, v));
        expect(distance).toBeLessThan(1e-3);
        expect(far(point(bent.positions, v), point(to.positions, same))).toBeLessThan(2.5e-3);
      }
    }
  });

  it.each(bodies)("$name keeps clothes as far off the skin as they were", ({ from, to, shape }) => {
    const bend = (positions: Float32Array) => shape.bend({ positions, normals: null, joints: null, weights: null }).positions;
    expect(furthestMove(bend(from.positions), to.positions)).toBeLessThan(1e-3);
    const normals = cornerNormals(from, from.positions);
    // A sheet 15 mm outside the skin.
    const cloth = from.positions.map((value, i) => {
      const v = i - (i % 3);
      return value + (0.015 * normals[i]) / Math.hypot(normals[v], normals[v + 1], normals[v + 2]);
    });
    const bent = bend(cloth);
    const gaps: number[] = [];
    for (let v = 0; v < cloth.length / 3; v += 11) gaps.push(nearest(to.positions, point(bent, v)).distance);
    gaps.sort((x, y) => x - y);
    expect(gaps[Math.floor(gaps.length / 2)]).toBeGreaterThan(0.013);
    expect(gaps[Math.floor(gaps.length / 2)]).toBeLessThan(0.018);
    // Under the arms and between the legs the other side is closer.
    expect(gaps[Math.floor(gaps.length * 0.05)]).toBeGreaterThan(0.005);
  });

  it.each(bodies)("$name lets a robe hang in front of the legs instead of dipping between them", ({ shape }) => {
    // A sheet of cloth in front of the thighs, one point per centimetre.
    const [columns, rows] = [25, 40];
    const positions = new Float32Array(columns * rows * 3);
    for (let r = 0; r < rows; r += 1) for (let c = 0; c < columns; c += 1) positions.set([(c - 12) / 100, 0.4 + r / 100, 0.16], (r * columns + c) * 3);
    const bent = shape.bend({ positions, normals: null, joints: null, weights: null }).positions;
    const z = (r: number, c: number) => bent[(r * columns + c) * 3 + 2];
    let crease = 0;
    for (let r = 0; r < rows; r += 1) for (let c = 2; c < columns - 2; c += 1) crease = Math.max(crease, Math.abs(z(r, c - 2) - 2 * z(r, c) + z(r, c + 2)));
    expect(crease).toBeLessThan(0.0025);
  });

  it.each(bodies)("$name leaves heads, and what is worn on them, where they are", ({ shape }) => {
    for (const [name, spec] of Object.entries(heads.heads)) {
      const { positions } = read(spec.src).get(spec.skin)!;
      const bent = shape.bend({ positions, normals: null, joints: null, weights: null }).positions;
      expect(furthestMove(positions, bent), name).toBeLessThan(3e-3);
      // Only the foot of the neck, right above the collar, gives way a little to the chest.
      const above = positions.map((value, i) => (positions[i - (i % 3) + 1] > 1.46 ? value : 0));
      expect(furthestMove(above, bent.map((value, i) => (positions[i - (i % 3) + 1] > 1.46 ? value : 0))), name).toBeLessThan(1.5e-3);
    }
  });

  it.each(bodies)("$name gives the breasts to the breast bones, and only them", ({ spec, shape }) => {
    let [left, right] = [0, 0];
    for (const data of skin) {
      const { positions, joints, weights } = shape.bend(data);
      for (let v = 0; v < positions.length / 3; v += 1) {
        let total = 0;
        for (let k = v * 4; k < v * 4 + 4; k += 1) {
          total += weights![k];
          if (joints![k] < 71 || !weights![k]) continue;
          const side = joints![k] - 71;
          if (side) right = Math.max(right, weights![k]);
          else left = Math.max(left, weights![k]);
          expect(far(point(positions, v), spec.heads[BREAST_BONES[side]])).toBeLessThan(0.2);
        }
        expect(Math.abs(total - 1)).toBeLessThan(1e-3);
      }
    }
    expect(left).toBeGreaterThan(0.6);
    expect(right).toBeGreaterThan(0.6);
  });
});

describe("the HD creator's look book", () => {
  const book = new CharacterLookBook(manifest, catalog, { hd: true });
  const classic = new CharacterLookBook(manifest, catalog);
  const costume = (id = "lita") => book.normalise(structuredClone(loadWrestler(id).look.costumes[0]));
  const ids = (from: CharacterLookBook, c: WrestlerCostume) => from.options(c, from.field("body_type")!).map((option) => option.partId);
  const choose = (c: WrestlerCostume, id: string) => book.setValue(c, "body_type", catalog.byField.get("body_type")!.byId.get(id)!.value, id);

  it("offers the bodies in the HD creator only", () => {
    expect(ids(book, costume())).toEqual(expect.arrayContaining(["build-13", "build-superhero-female", "build-vpg-female-01", "build-vpg-female-02"]));
    expect(ids(classic, costume())).not.toContain("build-superhero-female");
  });

  it("dresses a body in the parts of its women's build, with any hair and head", () => {
    const c = costume();
    choose(c, "build-13");
    const plain = book.recipe(c);
    expect(plain.hd).toBeUndefined();
    choose(c, "build-vpg-female-02");
    const recipe = book.recipe(c);
    expect(recipe.hd?.body).toBe("vpg-female-02");
    expect(recipe.dressed).toEqual(plain.dressed);
    const head = catalog.byField.get("head_shape")!.byId.get("head-superhero")!;
    book.setValue(c, "head_shape", head.value, head.id);
    expect(book.recipe(c).hd).toMatchObject({ body: "vpg-female-02", head: "superhero-female" });
    expect(classic.recipe(c).hd).toBeUndefined();
  });

  it("survives a wrestler file", () => {
    const wrestler = structuredClone(loadWrestler("lita"));
    choose(wrestler.look.costumes[0], "build-superhero-female");
    const file = compactWrestler(wrestler, catalog, (entry) => book.record(entry), idOf);
    expect(file.costumes[0]).toMatchObject({ build: "build-superhero-female" });
    const back = expandWrestler(wrestler.id, file, catalog);
    expect(book.part(back.look.costumes[0], "body_type")?.id).toBe("build-superhero-female");
  });
});
