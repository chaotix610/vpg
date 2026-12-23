import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readGlbMeshes } from "@/content/glbReader";
import { BREAST_BONES, BREAST_BONE_LENGTH, BREAST_PARENT } from "@/content/vpgFemaleRig";
import { VPG_RIG_TEMPLATE } from "@/content/vpgRigTemplate";

const FEMALE = "public/assets/characters/models/quarternius/base-characters/superhero-female.glb";
const MALE = "public/assets/characters/models/quarternius/base-characters/superhero-male.glb";
const CLIP = "public/assets/animations/shared/standing/stances/standing-movement-style-0.glb";

interface Node {
  name: string;
  children?: number[];
  rotation?: number[];
  translation?: number[];
}

function readJson(file: string) {
  const bytes = readFileSync(file);
  return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString("utf8")) as {
    nodes: Node[];
    skins: { joints: number[] }[];
    animations?: { channels: { target: { node: number } }[] }[];
  };
}

describe("female VPG rig", () => {
  const doc = readJson(FEMALE);
  const joints = doc.skins[0].joints.map((joint) => doc.nodes[joint]);
  const parentOf = (name: string) => doc.nodes.find((node) => node.children?.some((child) => doc.nodes[child].name === name))?.name;

  it("is the standard 71 bones, unchanged, followed by the two breast bones", () => {
    expect(joints.map((node) => node.name)).toEqual([...VPG_RIG_TEMPLATE.map((bone) => bone.name), ...BREAST_BONES]);
    for (const bone of VPG_RIG_TEMPLATE) {
      const node = joints[bone.jointIndex];
      if (bone.parent) expect(parentOf(bone.name), bone.name).toBe(bone.parent);
      const dot = (node.rotation ?? [0, 0, 0, 1]).reduce((sum, value, i) => sum + value * bone.rotation[i], 0);
      expect(Math.abs(dot), bone.name).toBeGreaterThan(0.99999);
    }
    for (const name of BREAST_BONES) expect(parentOf(name)).toBe(BREAST_PARENT);
  });

  it("gives the breasts, and nothing else, to the breast bones", () => {
    const meshes = readGlbMeshes(new Uint8Array(readFileSync(FEMALE)));
    const first = VPG_RIG_TEMPLATE.length;
    const tips = [0, 0];
    for (const mesh of meshes.values()) {
      for (let v = 0; v < mesh.positions.length / 3; v += 1) {
        const weights = Array.from(mesh.weights!.subarray(v * 4, v * 4 + 4));
        expect(weights.reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(1, 4);
        const [x, y, z] = mesh.positions.subarray(v * 3, v * 3 + 3);
        weights.forEach((weight, c) => {
          const side = mesh.joints![v * 4 + c] - first;
          if (side < 0 || weight === 0) return;
          expect(mesh.name).toBe("superhero-female_body");
          // On its own side of the chest, in front, between the ribs and the collarbones.
          expect(side === 0 ? x : -x).toBeGreaterThan(0);
          expect(z).toBeGreaterThan(0);
          expect(y).toBeGreaterThan(1.2);
          expect(y).toBeLessThan(1.46);
          tips[side] = Math.max(tips[side], weight);
        });
      }
    }
    expect(tips[0]).toBeCloseTo(1, 4);
    expect(tips[1]).toBeCloseTo(1, 4);
    expect(BREAST_BONE_LENGTH).toBeLessThan(0.138); // the bone starts inside the chest
  });

  it("leaves the standard rig and its clips without breast bones", () => {
    expect(readJson(MALE).skins[0].joints).toHaveLength(71);
    const clip = readJson(CLIP);
    const keyed = new Set(clip.animations![0].channels.map((channel) => clip.nodes[channel.target.node].name));
    for (const name of BREAST_BONES) expect(keyed.has(name)).toBe(false);
  });
});
