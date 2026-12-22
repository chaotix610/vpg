import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HdModelIndex } from "@/content/characterCatalog";
import { CharacterLookBook } from "@/content/characterLook";
import { readGlbMeshes } from "@/content/glbReader";
import { DEFAULT_AKI_SOLE_Y, DEFAULT_AKI_TOE_Z, computeVpgRigLayout, withBoneHeads } from "@/content/vpgRig";
import { VPG_RIG_TEMPLATE } from "@/content/vpgRigTemplate";
import { CharacterComposer } from "@/render/character/CharacterComposer";
import { bootedLeg } from "@/render/character/VpgCharacterRig";
import { skinSeamFactors } from "@/render/character/hdSkinSeams";
import { averageTileColour, looksLikeSkin, paintThroat, skinColour, type Rgb } from "@/render/character/hdThroat";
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

  it("is built on the HD rig layout the runtime uses: the Quaternius body's own joints", () => {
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

describe("HD body shape", () => {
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

  it("closes shorts made for a man's leg on a woman's knee and leaves the hip alone", () => {
    const { thigh, calf } = legs("ho");
    const own = hdMeshes("meshes-hd/bodies/set-08.glb").get("left_upper_leg")!.positions;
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
