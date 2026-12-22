import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HdModelIndex } from "@/content/characterCatalog";
import { CharacterLookBook } from "@/content/characterLook";
import { readGlbMeshes } from "@/content/glbReader";
import { DEFAULT_AKI_SOLE_Y, DEFAULT_AKI_TOE_Z, computeVpgRigLayout } from "@/content/vpgRig";
import { VPG_RIG_TEMPLATE } from "@/content/vpgRigTemplate";
import { CharacterComposer } from "@/render/character/CharacterComposer";
import { averageTileColour, hdNeckTint } from "@/render/character/VpgCharacterRig";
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

const layout = computeVpgRigLayout(manifest.skeleton.bones, manifest.skeleton.boneOrder, {
  soleY: DEFAULT_AKI_SOLE_Y,
  toeZL: DEFAULT_AKI_TOE_Z,
  toeZR: DEFAULT_AKI_TOE_Z,
  headCenterAki: manifest.skeleton.headCenter,
});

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

  it("is built on the default VPG Rig 2.0 layout the runtime uses", () => {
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

describe("hdNeckTint", () => {
  it("colours the HD neck like the skin of the torso around it", async () => {
    const look = new CharacterLookBook(manifest);
    const composer = new CharacterComposer(manifest, async (src) => new Uint8Array(readFileSync(path.join(CREATOR, src))));
    const costume = look.normalise(structuredClone(loadWrestler("the-rock").look.costumes[0]));
    const recipe = look.recipe(costume);
    const { tiles } = await composer.compose(recipe.plan);
    const part = (slot: number) => {
      const model = recipe.dressed.find((entry) => entry.slot === slot)!.model;
      return { data: hdPart(model), tile: tiles[slot]!, wrap: manifest.pictures[String(tiles[slot]!.source)].wrap! };
    };
    const tint = hdNeckTint(part(4), [part(3), part(24)]);
    expect(tint).not.toBeNull();
    // The pale classic neck card darkens towards the Rock's skin, red staying strongest.
    expect(Math.max(...tint!)).toBeLessThan(0.9);
    expect(tint![0]).toBeGreaterThan(tint![2]);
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
