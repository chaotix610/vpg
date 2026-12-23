import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readGlbMeshes } from "@/content/glbReader";
import { BREAST_BONES, BREAST_PARENT } from "@/content/vpgFemaleRig";
import { VPG_RIG_TEMPLATE } from "@/content/vpgRigTemplate";

const MODELS = "public/assets/characters/models/";
const FEMALES = [
  "quarternius/base-characters/superhero-female.glb",
  "generic/base-characters/vpg-female-01.glb",
  "generic/base-characters/vpg-female-02.glb",
];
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

type Point = [number, number, number];

/** Rest position of every node, from the scene root down. */
function restHeads(nodes: Node[]): Map<string, Point> {
  const heads = new Map<string, Point>();
  const turn = ([x, y, z, w]: number[], [a, b, c]: number[]): Point => {
    const [tx, ty, tz] = [2 * (y * c - z * b), 2 * (z * a - x * c), 2 * (x * b - y * a)];
    return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
  };
  const visit = (index: number, origin: Point, chain: number[][]) => {
    const node = nodes[index];
    const at = chain.reduceRight<number[]>((v, rotation) => turn(rotation, v), node.translation ?? [0, 0, 0]);
    const head: Point = [origin[0] + at[0], origin[1] + at[1], origin[2] + at[2]];
    heads.set(node.name, head);
    for (const child of node.children ?? []) visit(child, head, [...chain, node.rotation ?? [0, 0, 0, 1]]);
  };
  const children = new Set(nodes.flatMap((node) => node.children ?? []));
  nodes.forEach((_, index) => !children.has(index) && visit(index, [0, 0, 0], []));
  return heads;
}

describe.each(FEMALES)("female VPG rig: %s", (file) => {
  const doc = readJson(MODELS + file);
  const joints = doc.skins[0].joints.map((joint) => doc.nodes[joint]);
  const parentOf = (name: string) => doc.nodes.find((node) => node.children?.some((child) => doc.nodes[child].name === name))?.name;
  const heads = restHeads(doc.nodes);
  const meshes = [...readGlbMeshes(new Uint8Array(readFileSync(MODELS + file))).values()];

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

  it("stands on the floor in metres, with the hips where the clips expect them", () => {
    const heights = meshes.flatMap((mesh) => Array.from(mesh.positions).filter((_, i) => i % 3 === 1));
    const [low, high] = heights.reduce(([a, b], y) => [Math.min(a, y), Math.max(b, y)], [Infinity, -Infinity]);
    expect(Math.abs(low)).toBeLessThan(0.01);
    expect(high).toBeGreaterThan(1.6);
    expect(high).toBeLessThan(1.8);
    const template = new Map(VPG_RIG_TEMPLATE.map((bone) => [bone.name, bone.worldHead]));
    expect(heads.get("thigh_l")![1]).toBeCloseTo(template.get("thigh_l")![1], 2);
    expect(heads.get("pelvis")![1]).toBeCloseTo(template.get("pelvis")![1], 3);
  });

  it("rests in the T-pose, facing +Z with her left at +X", () => {
    const [shoulder, elbow, wrist, knuckle] = ["upperarm_l", "lowerarm_l", "hand_l", "middle_01_l"].map((name) => heads.get(name)!);
    for (const joint of [elbow, wrist, knuckle]) expect(Math.abs(joint[1] - shoulder[1])).toBeLessThan(0.025);
    expect(shoulder[0]).toBeGreaterThan(0.1);
    expect(wrist[0]).toBeGreaterThan(elbow[0]);
    expect(heads.get("hand_r")![0]).toBeCloseTo(-wrist[0], 2);
    expect(Math.abs(heads.get("foot_l")![0] - heads.get("thigh_l")![0])).toBeLessThan(0.03);
    expect(heads.get("ball_l")![2] - heads.get("foot_l")![2]).toBeGreaterThan(0.1);
    // Palms down: the thumb and index finger are in front of the little finger.
    expect(heads.get("index_01_l")![2]).toBeGreaterThan(heads.get("pinky_01_l")![2] + 0.03);
  });

  it("gives the breasts, and nothing else, to the breast bones", () => {
    const first = VPG_RIG_TEMPLATE.length;
    const strongest = [0, 0];
    const [, y0, z0] = heads.get(BREAST_BONES[0])!;
    for (const mesh of meshes) {
      for (let v = 0; v < mesh.positions.length / 3; v += 1) {
        const weights = Array.from(mesh.weights!.subarray(v * 4, v * 4 + 4));
        if (Math.abs(weights.reduce((sum, weight) => sum + weight, 0) - 1) > 1e-4) throw new Error(`${mesh.name} vertex ${v} does not add up`);
        const [x, y, z] = mesh.positions.subarray(v * 3, v * 3 + 3);
        weights.forEach((weight, c) => {
          const side = mesh.joints![v * 4 + c] - first;
          if (side < 0 || weight === 0) return;
          // Around the bone, in front, and next to nothing across the middle of the chest.
          if (weight > 0.05) expect(side === 0 ? x : -x).toBeGreaterThan(-0.005);
          expect(z).toBeGreaterThan(z0 - 0.045);
          expect(Math.abs(y - y0)).toBeLessThan(0.155);
          strongest[side] = Math.max(strongest[side], weight);
        });
      }
    }
    expect(strongest[0]).toBeCloseTo(1, 4);
    expect(strongest[1]).toBeCloseTo(1, 4);
    expect(z0).toBeGreaterThan(0); // in front of the spine
  });
});

describe("standard VPG rig", () => {
  it("has no breast bones, and neither do the clips", () => {
    expect(readJson(MALE).skins[0].joints).toHaveLength(71);
    const clip = readJson(CLIP);
    const keyed = new Set(clip.animations![0].channels.map((channel) => clip.nodes[channel.target.node].name));
    for (const name of BREAST_BONES) expect(keyed.has(name)).toBe(false);
  });
});
