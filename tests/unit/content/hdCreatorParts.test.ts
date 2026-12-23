import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HdModelIndex } from "@/content/characterCatalog";
import { CharacterLookBook } from "@/content/characterLook";
import { readGlbMeshes } from "@/content/glbReader";
import {
  DEFAULT_AKI_SOLE_Y,
  DEFAULT_AKI_TOE_Z,
  computeVpgRigLayout,
  transformModularMeshToVpg,
  withBoneHeads,
} from "@/content/vpgRig";
import { VPG_RIG_TEMPLATE } from "@/content/vpgRigTemplate";
import { CharacterComposer } from "@/render/character/CharacterComposer";
import { bootedLeg, heelScale } from "@/render/character/VpgCharacterRig";
import { sharedNormals } from "@/render/character/hdNormals";
import { skinSeamFactors } from "@/render/character/hdSkinSeams";
import { averageTileColour, flapVertices, looksLikeSkin, paintThroat, skinColour, type Rgb } from "@/render/character/hdThroat";
import { closeWaist } from "@/render/character/hdWaist";
import { meetRim } from "@/render/character/hdLimbRims";
import { ROOT, loadWrestler, manifest } from "./creatorFiles";

/** The HD Character Creator parts written by scripts/blender/build_hd_creator_parts.py. */

const CREATOR = path.join(ROOT, "public/assets/characters/creator");
const hdIndex = JSON.parse(readFileSync(path.join(CREATOR, "hd-models.json"), "utf8")) as HdModelIndex;
const glbCache = new Map<string, ReturnType<typeof readGlbMeshes>>();
const hdMeshes = (src: string) => {
  let meshes = glbCache.get(src);
  if (!meshes) {
    meshes = readGlbMeshes(new Uint8Array(readFileSync(path.join(CREATOR, src))));
    glbCache.set(src, meshes);
  }
  return meshes;
};
const hdPart = (model: number) => {
  const entry = hdIndex.models[String(model)];
  return hdMeshes(entry.src).get(entry.node)!;
};

function glbJson(src: string): {
  nodes: { name: string; mesh?: number; translation?: number[]; rotation?: number[]; extras?: Record<string, unknown> }[];
  skins: { joints: number[] }[];
} {
  const buf = readFileSync(path.join(CREATOR, src));
  return JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString("utf8"));
}

const classicLayout = computeVpgRigLayout(manifest.skeleton.bones, manifest.skeleton.boneOrder, {
  soleY: DEFAULT_AKI_SOLE_Y,
  toeZL: DEFAULT_AKI_TOE_Z,
  toeZR: DEFAULT_AKI_TOE_Z,
  headCenterAki: manifest.skeleton.headCenter,
});
const layout = withBoneHeads(classicLayout, hdIndex.rig.heads);

const bounds = (positions: Float32Array) => {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  positions.forEach((value, i) => {
    min[i % 3] = Math.min(min[i % 3], value);
    max[i % 3] = Math.max(max[i % 3], value);
  });
  return { min, max };
};
const dressedModels = (id: string) => {
  const look = new CharacterLookBook(manifest);
  const costume = look.normalise(structuredClone(loadWrestler(id).look.costumes[0]));
  return new Map(look.recipe(costume).dressed.map((entry) => [entry.slot, entry.model]));
};

describe("HD Character Creator parts", () => {
  it("has an HD part, with the same slot, for every classic model", () => {
    expect(hdIndex.kind).toBe("hd");
    const files = new Map<string, ReturnType<typeof glbJson>>();
    const file = (src: string) => {
      if (!files.has(src)) files.set(src, glbJson(src));
      return files.get(src)!;
    };
    for (const [id, model] of Object.entries(manifest.models)) {
      const entry = hdIndex.models[id];
      expect(entry, `model ${id}`).toBeDefined();
      const classic = file(model.src).nodes.find((n) => n.name === model.node && n.mesh !== undefined);
      const node = file(entry.src).nodes.find((n) => n.name === entry.node && n.mesh !== undefined);
      expect(node, `${entry.src} ${entry.node}`).toBeDefined();
      expect(node!.extras).toMatchObject({ slot: classic!.extras!.slot, partId: Number(id), uv: "texels" });
    }
  });

  it("is built on the HD rig layout the runtime uses, with the HD body's own joints", () => {
    expect(Object.keys(hdIndex.rig.heads).sort()).toEqual(VPG_RIG_TEMPLATE.map((bone) => bone.name).sort());
    expect(hdIndex.rig.soleY).toBe(layout.soleY);
    expect(hdIndex.rig.scale).toBeCloseTo(layout.scale, 9);
    const doc = glbJson("meshes-hd/bodies/set-00.glb");
    expect(doc.skins[0].joints).toHaveLength(VPG_RIG_TEMPLATE.length);
    for (const bone of layout.bones) {
      const node = doc.nodes[doc.skins[0].joints[bone.jointIndex]];
      expect(node.name).toBe(bone.name);
      for (let k = 0; k < 3; k += 1) expect(node.translation![k]).toBeCloseTo(bone.localTranslation[k], 5);
    }
  });

  it("reads skinned geometry with four influences and texel UVs", () => {
    const body = hdMeshes("meshes-hd/bodies/set-00.glb");
    const upper = body.get("upper_body")!;
    expect(upper.extras.slot).toBe(3);
    const count = upper.positions.length / 3;
    expect(count).toBeGreaterThan(200);
    expect(upper.normals).toHaveLength(count * 3);
    expect(upper.uvs).toHaveLength(count * 2);
    expect(upper.joints).toHaveLength(count * 4);
    expect(upper.weights).toHaveLength(count * 4);
    expect(Math.max(...upper.indices)).toBeLessThan(count);
    for (let v = 0; v < count; v += 1) {
      const sum = upper.weights![v * 4] + upper.weights![v * 4 + 1] + upper.weights![v * 4 + 2] + upper.weights![v * 4 + 3];
      expect(sum).toBeCloseTo(1, 2);
      for (let k = 0; k < 4; k += 1) expect(upper.joints![v * 4 + k]).toBeLessThan(VPG_RIG_TEMPLATE.length);
    }
  });

  it("ends every face at the chin of the face picture, also under a hat", () => {
    for (const { models } of [manifest, hdIndex]) {
      const faces = Object.entries(models).filter(([, entry]) => entry.node === "face");
      expect(faces.length).toBeGreaterThan(50);
      const misplaced = faces.flatMap(([model, entry]) => {
        const rows = hdMeshes(entry.src).get("face")!.uvs!.filter((_, i) => i % 2 === 1);
        const last = Math.max(...rows);
        return last > 61 && last < 64 ? [] : [`${model} (${entry.src}) ends at row ${last.toFixed(1)}`];
      });
      expect(misplaced).toEqual([]);
    }
  });

  it("gives the default wrestler five-fingered hands and five-toed bare feet", () => {
    const look = new CharacterLookBook(manifest);
    const costume = look.normalise(structuredClone(loadWrestler("default").look.costumes[0]));
    const dressed = new Map(look.recipe(costume).dressed.map((entry) => [entry.slot, entry.model]));

    // As in the classic parts, the thumb is part of the hand and the other four are the fingers.
    for (const [side, slots] of [["l", [9, 10]], ["r", [17, 18]]] as const) {
      const moved = new Set<string>();
      for (const slot of slots) {
        const part = hdPart(dressed.get(slot)!);
        for (let i = 0; i < part.joints!.length; i += 1) {
          if (part.weights![i] > 0.5) moved.add(VPG_RIG_TEMPLATE[part.joints![i]].name);
        }
      }
      for (const finger of ["thumb", "index", "middle", "ring", "pinky"]) {
        expect(moved, `${finger} on hand ${side}`).toContain(`${finger}_02_${side}`);
      }
    }

    // Bare feet keep the Quaternius foot (sculpted toes) as it is, standing on the floor.
    for (const footSlot of [8, 15]) {
      const model = dressed.get(footSlot)!;
      expect(hdIndex.models[String(model)].mode).toBe("keep");
      const foot = hdPart(model);
      let minY = Infinity;
      for (let v = 0; v < foot.positions.length / 3; v += 1) minY = Math.min(minY, foot.positions[v * 3 + 1]);
      expect(Math.abs(minY)).toBeLessThan(0.01);
      expect(foot.positions.length / 3).toBeGreaterThan(10 * manifest.models[String(model)].vertices);
    }
  });
});

/** A classic part where the classic rig puts it, in metres. */
function classicPart(model: number, bone: number) {
  const { src, node, influence } = manifest.models[String(model)];
  const { positions, normals, indices } = hdMeshes(src).get(node)!;
  const seams = manifest.skeleton.seams as unknown as Record<number, readonly [number, number] | undefined>;
  return {
    positions: transformModularMeshToVpg({ positions, normals: normals ?? [], partBone: bone, influence, seams, rig: classicLayout }).positions,
    indices,
  };
}

/** Triangles that face the other way than the surface around them. */
function foldedTriangles({ positions: p, indices }: { positions: Float32Array; indices: ArrayLike<number> }): number {
  const places = new Map<string, number[]>();
  const placeOf = Array.from({ length: p.length / 3 }, (_, v) => {
    const key = [0, 1, 2].map((k) => Math.round(p[v * 3 + k] * 1e5)).join();
    let sum = places.get(key);
    if (!sum) places.set(key, (sum = [0, 0, 0]));
    return sum;
  });
  const triangles = Array.from({ length: indices.length / 3 }, (_, t) => {
    const [a, b, c] = [0, 1, 2].map((k) => indices[t * 3 + k]);
    const [e, f] = [b, c].map((v) => [0, 1, 2].map((k) => p[v * 3 + k] - p[a * 3 + k]));
    const normal = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    for (const v of [a, b, c]) normal.forEach((value, k) => (placeOf[v][k] += value));
    return { corners: [a, b, c], normal };
  });
  return triangles.filter(({ corners, normal }) => {
    const around = [0, 1, 2].map((k) => corners.reduce((sum, v) => sum + placeOf[v][k], 0));
    const size = Math.hypot(...normal);
    const cosine = normal.reduce((sum, value, k) => sum + value * around[k], 0) / (size * Math.hypot(...around) || 1);
    return size > 2e-7 && cosine < -0.1;
  }).length;
}

/** Width and depth of the parts at a height, null where they have no surface. */
function sectionSize(parts: readonly { positions: Float32Array; indices: ArrayLike<number> }[], y: number) {
  const [min, max] = [[Infinity, Infinity], [-Infinity, -Infinity]];
  for (const { positions: p, indices } of parts) {
    for (let t = 0; t < indices.length; t += 1) {
      const a = indices[t] * 3;
      const b = indices[t % 3 === 2 ? t - 2 : t + 1] * 3;
      if (p[a + 1] < y === p[b + 1] < y) continue;
      const f = (y - p[a + 1]) / (p[b + 1] - p[a + 1]);
      [0, 2].forEach((axis, k) => {
        const value = p[a + axis] + (p[b + axis] - p[a + axis]) * f;
        min[k] = Math.min(min[k], value);
        max[k] = Math.max(max[k], value);
      });
    }
  }
  return min[0] > max[0] ? null : [max[0] - min[0], max[1] - min[1]];
}

describe("HD body shape", () => {
  it("has the size of the original's torso, from hips to chest, in every build", () => {
    const look = new CharacterLookBook(manifest);
    const costume = look.normalise(structuredClone(loadWrestler("default").look.costumes[0]));
    const torso = look.recipe(costume).dressed.filter((entry) => [1, 22, 2, 23, 3, 24].includes(entry.slot));
    const files = [...new Set(Object.values(manifest.models).map((model) => model.src))].filter((src) => src.includes("/bodies/"));
    expect(files).toHaveLength(11);
    for (const src of files) {
      const models = torso.map(({ slot, model, bone }) => {
        const { node } = manifest.models[String(model)];
        const id = Object.keys(manifest.models).find((key) => manifest.models[key].src === src && manifest.models[key].node === node);
        expect(id, `${src} slot ${slot}`).toBeDefined();
        return { id: Number(id), bone };
      });
      const classic = models.map(({ id, bone }) => classicPart(id, bone));
      const hd = models.map(({ id }) => hdPart(id));
      const off = [0, 0];
      const heights = Array.from({ length: 16 }, (_, i) => 0.96 + i * 0.03);
      for (const y of heights) {
        const [was, is] = [sectionSize(classic, y), sectionSize(hd, y)];
        expect(was && is, `${src} at ${y}`).toBeTruthy();
        for (const k of [0, 1]) off[k] += Math.abs(is![k] - was![k]) / heights.length;
      }
      expect(off[0], `${src} width`).toBeLessThan(0.016);
      expect(off[1], `${src} depth`).toBeLessThan(0.01);
    }
  });

  it("shrinks a body in heels as the original does, so the hips stay where they are", () => {
    const boot = bounds(hdPart(dressedModels("tori").get(8)!).positions);
    expect(boot.min[1]).toBeLessThan(-0.02);
    const classicBoot = bounds(hdMeshes(manifest.models[String(dressedModels("tori").get(8)!)].src).get(manifest.models[String(dressedModels("tori").get(8)!)].node)!.positions);
    const heeled = computeVpgRigLayout(manifest.skeleton.bones, manifest.skeleton.boneOrder, {
      soleY: classicBoot.min[1],
      headCenterAki: manifest.skeleton.headCenter,
    });
    expect(heelScale(hdIndex.rig.heads.thigh_l[1], -boot.min[1])).toBeCloseTo(heeled.scale / classicLayout.scale, 2);
    expect(heelScale(1, 0)).toBe(1);
  });

  it("has fingers in proportion to the hand", () => {
    const at = (bone: string) => hdIndex.rig.heads[bone];
    const span = (a: string, b: string) => Math.hypot(...at(a).map((value, k) => value - at(b)[k]));
    for (const side of ["l", "r"]) {
      const palm = span(`hand_${side}`, `middle_01_${side}`);
      const finger = span(`middle_01_${side}`, `middle_04_leaf_${side}`);
      expect(finger).toBeGreaterThan(0.6 * palm);
      expect(finger).toBeLessThan(palm);
    }
  });

  it("meets every chin with a throat: women's faces have a smaller jaw and their own throat", () => {
    const [neck] = Object.values(hdIndex.models).filter((entry) => entry.femaleNode);
    const throats = { male: hdMeshes(neck.src).get(neck.node)!, female: hdMeshes(neck.src).get(neck.femaleNode!)! };
    /** Vertices of the throat that lie exactly on the face: the jaw both were fitted to. */
    const shared = (face: Float32Array, throat: Float32Array) => {
      let count = 0;
      for (let i = 0; i < throat.length; i += 3) {
        for (let j = 0; j < face.length; j += 3) {
          if (Math.hypot(face[j] - throat[i], face[j + 1] - throat[i + 1], face[j + 2] - throat[i + 2]) > 0.0002) continue;
          count += 1;
          break;
        }
      }
      return count;
    };
    const sexes = new Set<string>();
    for (const [id, model] of Object.entries(manifest.models)) {
      const entry = hdIndex.models[id];
      if (entry.mode !== "head" || hdPart(Number(id)).extras.slot !== 20) continue;
      const [sex, other] = entry.female ? (["female", "male"] as const) : (["male", "female"] as const);
      // Hat files bring their own face and do not name its sex.
      if (model.src.includes("/heads/")) expect(sex, model.src).toBe(model.src.includes("female") ? "female" : "male");
      const face = hdPart(Number(id)).positions;
      expect(shared(face, throats[sex].positions), `face ${id}`).toBeGreaterThan(0);
      expect(shared(face, throats[other].positions), `face ${id}`).toBe(0);
      sexes.add(sex);
    }
    expect([...sexes].sort()).toEqual(["female", "male"]);
  });

  it("puts booted feet on a flat sole that is longer and wider than the bare foot", () => {
    const bare = bounds(hdPart(dressedModels("default").get(8)!).positions);
    const model = dressedModels("the-rock").get(8)!;
    expect(hdIndex.models[String(model)].mode).toBe("boot");
    const { positions } = hdPart(model);
    const boot = bounds(positions);
    expect(boot.max[2] - boot.min[2]).toBeGreaterThan(bare.max[2] - bare.min[2]);
    expect(boot.max[0] - boot.min[0]).toBeGreaterThan(bare.max[0] - bare.min[0]);
    // The sole touches the floor from heel to toe.
    const onFloor: number[] = [];
    for (let i = 0; i < positions.length; i += 3) if (positions[i + 1] < boot.min[1] + 0.012) onFloor.push(positions[i + 2]);
    const length = boot.max[2] - boot.min[2];
    expect(Math.max(...onFloor) - Math.min(...onFloor)).toBeGreaterThan(0.85 * length);
  });

  it("widens a lower leg to its boot's collar and leaves the knee alone", () => {
    const shaft = hdIndex.rig.bootShaft;
    const [x, z] = shaft.centre;
    const leg = new Float32Array([x + 0.04, shaft.from, z, -x - 0.04, shaft.from, z, x + 0.05, shaft.to, z]);
    const out = bootedLeg(leg, shaft);
    expect(out[0]).toBeCloseTo(x + 0.04 * shaft.scale, 5);
    expect(out[3]).toBeCloseTo(-x - 0.04 * shaft.scale, 5);
    expect(out[6]).toBeCloseTo(x + 0.05, 5);
    // the hem of a robe hangs over the boot, further out than any shaft
    const hem = new Float32Array([x + 0.11, shaft.from, z, x, shaft.from, z - 0.12]);
    expect(bootedLeg(hem, shaft)).toEqual(hem);
  });

  it("has no triangle that spans a texture seam of the lower legs", () => {
    // Such a strip squeezes the whole picture into one row of triangles.
    const leg = hdPart(dressedModels("default").get(6)!);
    const height = bounds(leg.positions);
    const uv = bounds(new Float32Array(Array.from({ length: leg.uvs!.length / 2 }, (_, i) => [leg.uvs![i * 2], leg.uvs![i * 2 + 1], 0]).flat()));
    const texelsPerMetre = Math.max(uv.max[0] - uv.min[0], uv.max[1] - uv.min[1]) / (height.max[1] - height.min[1]);
    let worst = 0;
    for (let t = 0; t < leg.indices.length; t += 3) {
      for (let k = 0; k < 3; k += 1) {
        const [a, b] = [leg.indices[t + k], leg.indices[t + ((k + 1) % 3)]];
        const texels = Math.hypot(leg.uvs![a * 2] - leg.uvs![b * 2], leg.uvs![a * 2 + 1] - leg.uvs![b * 2 + 1]);
        const metres = Math.hypot(...[0, 1, 2].map((c) => leg.positions[a * 3 + c] - leg.positions[b * 3 + c]));
        if (metres > 0.004) worst = Math.max(worst, texels / metres / texelsPerMetre);
      }
    }
    expect(worst).toBeLessThan(6);
  });
});

describe("HD faces", () => {
  it("have no triangle that is folded over, which would show as a dark mark", () => {
    const folded: string[] = [];
    let faces = 0;
    for (const [id, { node, src }] of Object.entries(hdIndex.models)) {
      if (node !== "face" || manifest.models[id].src.includes("/swaps/")) continue;
      faces += 1;
      const count = foldedTriangles(hdPart(Number(id)));
      if (count) folded.push(`${src}: ${count}`);
    }
    expect(faces).toBeGreaterThan(100);
    expect(folded.length, folded.join("; ")).toBeLessThan(2);
  });
});

describe("HD skirts, robes and coats", () => {
  const look = new CharacterLookBook(manifest);
  /** Hips, legs and hanging strips of the default man (or Trish Stratus) in an outfit. */
  const worn = (id: string, field: "ring_attire" | "entrance_attire", item: number) => {
    const costume = look.normalise(structuredClone(loadWrestler(id).look.costumes[0]));
    costume.fields[field] = { ...costume.fields[field], value: item };
    return look
      .recipe(look.normalise(costume), { entrance: field === "entrance_attire" })
      .dressed.filter(({ slot, model }) => model && ([1, 22, 7, 14, 6, 13].includes(slot) || slot >= 25))
      .filter(({ slot, model }) => slot < 25 || hdIndex.models[String(model)].mode === "attire");
  };

  it.each([
    ["a robe", "entrance_attire", 24, 0.03, [0.15, 0.3, 0.45, 0.6, 0.75]],
    ["a knee-length skirt", "entrance_attire", 25, 0.03, [0.65, 0.7, 0.75, 0.8]],
    ["a kilt", "ring_attire", 99, 0.03, [0.65, 0.7, 0.75, 0.8]],
    // open in front, where its edge lies against the leg
    ["a long coat", "entrance_attire", 23, 0.045, [0.3, 0.4, 0.5, 0.6, 0.7]],
  ] as const)("hang as wide as the original's: %s", (_, field, item, narrower, heights) => {
    for (const id of ["default", "trish-stratus"]) {
      const parts = worn(id, field, item);
      expect(parts.some(({ slot }) => slot >= 25), `${id} wears the strips between the legs`).toBe(true);
      const classic = parts.map(({ model, bone }) => classicPart(model, bone));
      const hd = parts.map(({ model }) => hdPart(model));
      for (const y of heights) {
        const [was, is] = [sectionSize(classic, y)!, sectionSize(hd, y)!];
        for (const k of [0, 1]) {
          expect(is[k] - was[k], `${id} at ${y} m, ${k ? "depth" : "width"}`).toBeGreaterThan(-narrower);
          expect(is[k] - was[k], `${id} at ${y} m, ${k ? "depth" : "width"}`).toBeLessThan(0.045);
        }
      }
    }
  });

  it("swing in one piece: the panels on the legs and the strips between them share the bones where they meet", () => {
    for (const item of [23, 24, 25]) {
      const places = new Map<string, { slot: number; pull: Map<number, number> }>();
      let shared = 0;
      for (const { slot, model } of worn("default", "entrance_attire", item)) {
        const { positions, joints, weights } = hdPart(model);
        for (let v = 0; v < positions.length / 3; v += 1) {
          if (positions[v * 3 + 1] > 0.8) continue;
          const key = [0, 1, 2].map((k) => Math.round(positions[v * 3 + k] * 1e4)).join();
          const pull = new Map<number, number>();
          for (let k = v * 4; k < v * 4 + 4; k += 1) if (weights![k]) pull.set(joints![k], weights![k]);
          const met = places.get(key);
          if (!met) places.set(key, { slot, pull });
          else if (met.slot !== slot && (slot >= 25 || met.slot >= 25)) {
            shared += 1;
            for (const [joint, weight] of pull) expect(Math.abs(weight - (met.pull.get(joint) ?? 0))).toBeLessThan(0.02);
          }
        }
      }
      expect(shared, `entrance attire ${item}`).toBeGreaterThan(20);
    }
  });

  it("let trousers fall over the boot as wide as the original's", () => {
    const legs = (item: number) => worn("default", "ring_attire", item).filter(({ slot }) => slot === 6);
    for (const item of [9, 73, 105]) {
      const classic = legs(item).map(({ model, bone }) => classicPart(model, bone));
      const hd = legs(item).map(({ model }) => hdPart(model));
      expect(bounds(hd[0].positions).min[1]).toBeLessThan(0.07);
      for (const y of [0.12, 0.2, 0.3]) {
        const [was, is] = [sectionSize(classic, y)!, sectionSize(hd, y)!];
        // The original's legs are square boxes; round ones are a little narrower.
        for (const k of [0, 1]) expect(Math.abs(is[k] - was[k]), `ring attire ${item} at ${y} m`).toBeLessThan(0.035);
      }
    }
  });
});

describe("paintThroat", () => {
  it("gives the throat the skin colour of the parts around it", async () => {
    const look = new CharacterLookBook(manifest);
    const composer = new CharacterComposer(manifest, async (src) => new Uint8Array(readFileSync(path.join(CREATOR, src))));
    const costume = look.normalise(structuredClone(loadWrestler("the-rock").look.costumes[0]));
    const recipe = look.recipe(costume);
    const { tiles } = await composer.compose(recipe.plan);
    const part = (slot: number) => {
      const model = recipe.dressed.find((entry) => entry.slot === slot)!.model;
      return { data: hdPart(model), tile: tiles[slot]!, wrap: manifest.pictures[String(tiles[slot]!.source)].wrap! };
    };
    const throat = part(4);
    const skin = skinColour(throat.tile.colours);
    const painted = paintThroat(throat.data, throat.tile, [part(3), part(24), part(5), part(20)], skin);
    expect(painted.rgba).toHaveLength(painted.pixelWidth * painted.pixelHeight * 4);
    for (let i = 0; i < painted.rgba.length; i += 4) {
      expect(painted.rgba[i + 3]).toBe(255);
      if (!looksLikeSkin([painted.rgba[i], painted.rgba[i + 1], painted.rgba[i + 2]], skin)) {
        expect.fail(`texel ${i / 4} is not skin: ${painted.rgba.slice(i, i + 3)}`);
      }
    }
  });
});

describe("skinSeamFactors", () => {
  const skin: Rgb = [220, 160, 130];
  const square = (z: number, colour: Rgb) => ({
    data: { positions: new Float32Array([0, 0, 0, 0, 0, z, 0, 0, 4 * z]), uvs: new Float32Array([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]) },
    tile: { width: 1, height: 1, pixelWidth: 1, pixelHeight: 1, rgba: new Uint8ClampedArray([...colour, 255]) },
    wrap: ["clamp", "clamp"] as const,
  });

  it("darkens the lighter side to the common colour at the border and fades out", () => {
    const [light, dark] = skinSeamFactors([square(0.03, [220, 160, 130]), square(-0.03, [198, 144, 117])], skin);
    expect(light![0]).toBeCloseTo(0.9, 2);
    expect(light![3]).toBeGreaterThan(light![0]);
    expect(light![6]).toBe(1);
    expect(dark![0]).toBeCloseTo(1, 5);
  });

  it("leaves cloth alone", () => {
    expect(skinSeamFactors([square(0.03, skin), square(-0.03, [20, 20, 40])], skin)).toEqual([null, null]);
  });

  it("leaves a print alone that is as light as skin but has another hue", () => {
    const gold: Rgb = [170, 130, 75];
    expect(looksLikeSkin(gold, skin)).toBe(true);
    expect(skinSeamFactors([square(0.03, skin), square(-0.03, gold)], skin)).toEqual([null, null]);
  });
});

describe("sharedNormals", () => {
  /** Two squares that share the edge x = 0, the right one tilted up by 45 degrees. */
  const flat = { positions: new Float32Array([-1, 0, 0, 0, 0, 0, 0, 0, 1, -1, 0, 1]), indices: [0, 2, 1, 0, 3, 2] };
  const tilted = { positions: new Float32Array([0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1]), indices: [0, 2, 1, 0, 3, 2] };
  const at = (normals: Float32Array, v: number) => [...normals.subarray(v * 3, v * 3 + 3)];

  it.each([true, false])("gives the points two parts share one normal (broad: %s)", (broad) => {
    const [a, b] = sharedNormals([{ ...flat, broad }, { ...tilted, broad: false }]);
    expect(at(a, 1)).toEqual(at(b, 0));
    expect(at(a, 2)).toEqual(at(b, 3));
    expect(at(a, 1)[0]).toBeLessThan(-0.1);
    expect(at(a, 1)[1]).toBeGreaterThan(0.7);
    expect(at(a, 0)).toEqual([0, 1, 0]);
    for (const normals of [a, b]) for (let v = 0; v < 4; v += 1) expect(Math.hypot(...at(normals, v))).toBeCloseTo(1, 5);
  });

  it("does not mix the two sides of a thin sheet", () => {
    const back = { positions: flat.positions.map((value, i) => (i % 3 === 1 ? -0.004 : value)), indices: [0, 1, 2, 0, 2, 3] };
    const [front, behind] = sharedNormals([{ ...flat, broad: true }, { ...back, broad: true }]);
    expect(at(front, 0)[1]).toBeCloseTo(1, 5);
    expect(at(behind, 0)[1]).toBeCloseTo(-1, 5);
  });
});

describe("flapVertices", () => {
  it("keeps the throat's hidden flap out of the shading of the jaw it hangs on", () => {
    const flap = { positions: new Float32Array([0, 0, 0, 0, -1, 0, 0, -1, 1, 0, 0, 1]), indices: [0, 1, 2, 0, 2, 3] };
    const skin = { positions: new Float32Array([-1, 0, 0, 0, 0, 0, 0, 0, 1, -1, 0, 1]), indices: [0, 2, 1, 0, 3, 2], broad: false };
    const hidden = flapVertices([4, 6, 4, 7, 5, 7, 5, 6]);
    expect([...hidden]).toEqual([0, 1, 1, 0]);
    const [mixed, apart] = [undefined, hidden].map((flag) => sharedNormals([skin, { ...flap, broad: true, hidden: flag }]));
    expect(Math.abs(mixed[0][3])).toBeGreaterThan(0.3);
    expect([...apart[0].subarray(3, 6)]).toEqual([0, 1, 0]);
    // The flap's own points need a normal too: without one the shadow shader makes invalid positions of them.
    for (let v = 0; v < 4; v += 1) expect(Math.hypot(...apart[1].subarray(v * 3, v * 3 + 3))).toBeCloseTo(1, 5);
  });

  it("finds the flap of both throats", () => {
    for (const node of ["neck", "neck_female"]) {
      const { uvs } = hdMeshes("meshes-hd/heads/neck.glb").get(node)!;
      const flap = flapVertices(uvs!).reduce((sum, value) => sum + value, 0);
      expect(flap).toBeGreaterThan(30);
      expect(flap).toBeLessThan(uvs!.length / 4);
    }
  });
});

describe("closeWaist", () => {
  const ring = (radius: number, y: number) => {
    const positions = new Float32Array(96 * 3);
    for (let k = 0; k < 96; k += 1) positions.set([Math.sin((k / 48) * Math.PI) * radius, y, Math.cos((k / 48) * Math.PI) * radius], k * 3);
    return positions;
  };
  const radius = (positions: Float32Array) => Math.hypot(positions[0], positions[2]);

  it("moves the narrower cloth out to the wider one", () => {
    const top = { positions: ring(0.17, 1), bare: false };
    const bottom = { positions: ring(0.15, 1), bare: false };
    closeWaist([top], [bottom], [], 1);
    expect(radius(top.positions)).toBeCloseTo(0.17, 3);
    expect(radius(bottom.positions)).toBeCloseTo(0.17, 3);
  });

  it("closes cloth on bare skin, which stays where it is, without touching the shared geometry", () => {
    const shared = ring(0.17, 1);
    const top = { positions: ring(0.15, 1), bare: true };
    const bottom = { positions: shared, bare: false };
    closeWaist([top], [bottom], [], 1);
    expect(radius(top.positions)).toBeCloseTo(0.15, 3);
    expect(radius(bottom.positions)).toBeCloseTo(0.15, 3);
    expect(radius(shared)).toBeCloseTo(0.17, 3);
  });

  describe("with the tail of a shirt", () => {
    /** A band from `from` up to `to`, hanging at the back between the two angles (in units of pi). */
    const tail = (distance: number, from: number, to: number, start = 0, end = 2) => {
      const steps = 96;
      const positions: number[] = [];
      const indices: number[] = [];
      for (let k = 0; k <= steps; k += 1) {
        const angle = (start + ((end - start) * k) / steps) * Math.PI;
        for (const y of [from, to]) positions.push(Math.sin(angle) * distance, y, Math.cos(angle) * distance);
        if (k < steps) indices.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 1, k * 2 + 3, k * 2 + 2);
      }
      return { positions: new Float32Array(positions), indices };
    };
    const shirt = () => ({ positions: new Float32Array([...ring(0.16, 1), ...ring(0.18, 1.02), ...ring(0.2, 1.2)]), bare: false });
    const radii = (positions: Float32Array, y: number) =>
      Array.from({ length: positions.length / 3 }, (_, i) => i * 3)
        .filter((i) => Math.abs(positions[i + 1] - y) < 1e-4)
        .map((i) => ({ r: Math.hypot(positions[i], positions[i + 2]), front: positions[i + 2] > 0 }));

    it("runs the shirt into the tail and leaves the trousers under it alone", () => {
      const [top, bottom, worn] = [shirt(), { positions: ring(0.14, 1), bare: true }, tail(0.2, 0.8, 1.02)];
      closeWaist([top], [bottom], [worn], 1);
      for (const y of [1, 1.02]) for (const { r } of radii(top.positions, y)) expect(Math.abs(r - 0.2)).toBeLessThan(0.005);
      for (const { r } of radii(top.positions, 1.2)) expect(r).toBeCloseTo(0.2, 5);
      expect(radius(bottom.positions)).toBeCloseTo(0.14, 5);
    });

    it("closes an open jacket on the trousers at the front only", () => {
      const [top, bottom, worn] = [shirt(), { positions: ring(0.14, 1), bare: true }, tail(0.2, 0.8, 1.02, 0.6, 1.4)];
      closeWaist([top], [bottom], [worn], 1);
      const [front, back] = [top.positions[2], -top.positions[48 * 3 + 2]];
      expect(front).toBeCloseTo(0.14, 3);
      expect(Math.abs(back - 0.2)).toBeLessThan(0.005);
    });

    it("lifts a tail that starts below the shirt's edge", () => {
      const worn = tail(0.2, 0.8, 0.97);
      closeWaist([shirt()], [{ positions: ring(0.14, 1), bare: true }], [worn], 1);
      const heights = [...worn.positions].filter((_, i) => i % 3 === 1);
      expect(Math.max(...heights)).toBeGreaterThan(1);
      expect(Math.min(...heights)).toBeCloseTo(0.8, 5);
    });

    it("ignores extras that do not hang from the waist", () => {
      const [top, cape] = [shirt(), tail(0.3, 0.5, 1.4)];
      const before = cape.positions;
      closeWaist([top], [{ positions: ring(0.14, 1), bare: true }], [cape], 1);
      expect(cape.positions).toBe(before);
      expect(radius(top.positions)).toBeCloseTo(0.14, 3);
    });
  });
});

describe("meetRim", () => {
  const knee = hdIndex.rig.heads.calf_l;
  const legs = (id: string) => {
    const dressed = dressedModels(id);
    return { thigh: hdPart(dressed.get(7)!), calf: hdPart(dressed.get(6)!) };
  };
  /** Largest distance from a vertex of the calf's top edge to the thigh; the edge is where a matching thigh touches. */
  const kneeGap = (thigh: Float32Array, calf: Float32Array, edge: readonly number[]) =>
    Math.max(...edge.map((i) => {
      let nearest = Infinity;
      for (let j = 0; j < thigh.length; j += 3) {
        nearest = Math.min(nearest, Math.hypot(calf[i] - thigh[j], calf[i + 1] - thigh[j + 1], calf[i + 2] - thigh[j + 2]));
      }
      return nearest;
    }));

  it("closes a skirt's legs, made for a woman, on a man's knee and leaves the hip alone", () => {
    const { thigh } = legs("ho");
    const { calf } = legs("default");
    const own = legs("default").thigh.positions;
    const edge: number[] = [];
    for (let i = 0; i < calf.positions.length; i += 3) {
      for (let j = 0; j < own.length; j += 3) {
        if (Math.hypot(...[0, 1, 2].map((k) => calf.positions[i + k] - own[j + k])) < 0.0002) {
          edge.push(i);
          break;
        }
      }
    }
    expect(edge.length).toBeGreaterThan(20);
    expect(kneeGap(thigh.positions, calf.positions, edge)).toBeGreaterThan(0.01);
    const met = meetRim(thigh, calf, knee, 0.13, 0.2);
    expect(kneeGap(met, calf.positions, edge)).toBeLessThan(0.001);
    for (let i = 0; i < met.length; i += 3) {
      if (thigh.positions[i + 1] > 0.75) expect(met[i]).toBe(thigh.positions[i]);
    }
  });

  it("returns the thigh's own geometry when both parts are the same build", () => {
    const { thigh, calf } = legs("default");
    expect(meetRim(thigh, calf, knee, 0.13, 0.2)).toBe(thigh.positions);
  });
});

describe("averageTileColour", () => {
  const tile = {
    width: 2,
    height: 1,
    pixelWidth: 2,
    pixelHeight: 1,
    rgba: new Uint8ClampedArray([200, 100, 50, 255, 0, 0, 0, 0]),
  };

  it("averages opaque texels at texel-unit UVs", () => {
    expect(averageTileColour(tile, [[0.5, 0.5], [-1.5, 0.5]], ["repeat", "repeat"])).toEqual([200, 100, 50]);
  });

  it("follows the wrap modes and ignores transparent texels", () => {
    // u = 2.5 mirrors back onto texel 1 (transparent) but repeats onto texel 0.
    expect(averageTileColour(tile, [[2.5, 0.5]], ["mirror", "repeat"])).toBeNull();
    expect(averageTileColour(tile, [[3.5, 0.5]], ["mirror", "repeat"])).toEqual([200, 100, 50]);
    expect(averageTileColour(tile, [[2.5, 0.5]], ["repeat", "repeat"])).toEqual([200, 100, 50]);
  });
});
