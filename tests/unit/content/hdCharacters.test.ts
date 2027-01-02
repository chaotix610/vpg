import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readGlbMeshes } from "@/content/glbReader";
import { BREAST_BONES, BREAST_PARENT } from "@/content/vpgFemaleRig";
import { VPG_RIG_TEMPLATE } from "@/content/vpgRigTemplate";

const DIR = "public/assets/characters/models/";
const MALES = [
  "chris-jericho.glb",
  "christian.glb",
  "edge.glb",
  "hhh.glb",
  "jbl.glb",
  "Jeff-hardy.glb",
  "matt-hardy.glb",
  "Undertaker.glb",
  "Undertaker-highpoly.glb",
  "jeff-hardy-highpoly.glb",
  "chris-jericho-highpoly.glb",
  "christian-highpoly.glb",
  "edge-highpoly.glb",
  "hhh-highpoly.glb",
  "jbl-highpoly.glb",
  "matt-hardy-highpoly.glb",
];
// `slack` widens the area, in metres, where vertices may follow the breast bones. Subdividing puts
// vertices inside the triangles around that area, and they carry the weights in between.
const FEMALES = [
  { file: "stephanie-mcmahon.glb", slack: 0 },
  { file: "stephanie-mcmahon-highpoly.glb", slack: 0.02 },
];

interface Node {
  name: string;
  children?: number[];
  rotation?: number[];
  translation?: number[];
}

interface GlbDoc {
  nodes: Node[];
  skins: { joints: number[] }[];
  materials?: { extensions?: Record<string, unknown>; emissiveFactor?: number[] }[];
  extensionsUsed?: string[];
}

function readJson(file: string): GlbDoc {
  const bytes = readFileSync(file);
  return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString("utf8")) as GlbDoc;
}

type Point = [number, number, number];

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

function checkCommon(file: string, expectedJoints: readonly string[]) {
  const doc = readJson(DIR + file);
  expect(doc.skins).toHaveLength(1);
  const joints = doc.skins[0].joints.map((j) => doc.nodes[j]);
  expect(joints.map((n) => n.name)).toEqual(expectedJoints);

  const parentOf = (name: string) =>
    doc.nodes.find((node) => node.children?.some((child) => doc.nodes[child].name === name))?.name;
  for (const bone of VPG_RIG_TEMPLATE) {
    const node = joints[bone.jointIndex];
    if (bone.parent) expect(parentOf(bone.name), `${file}:${bone.name}`).toBe(bone.parent);
    const dot = (node.rotation ?? [0, 0, 0, 1]).reduce((sum, v, i) => sum + v * bone.rotation[i], 0);
    expect(Math.abs(dot), `${file}:${bone.name}`).toBeGreaterThan(0.99999);
  }

  // Materials should be lit PBR without leftover unlit/emissive artifacts.
  expect(doc.extensionsUsed ?? []).not.toContain("KHR_materials_unlit");
  for (const mat of doc.materials ?? []) {
    expect(mat.extensions?.KHR_materials_unlit).toBeUndefined();
    expect(mat.emissiveFactor).toBeUndefined();
  }

  const heads = restHeads(doc.nodes);
  const meshes = [...readGlbMeshes(new Uint8Array(readFileSync(DIR + file))).values()];
  const ys = meshes.flatMap((m) => Array.from(m.positions).filter((_, i) => i % 3 === 1));
  const [low, high] = ys.reduce(([a, b], y) => [Math.min(a, y), Math.max(b, y)], [Infinity, -Infinity]);
  expect(Math.abs(low)).toBeLessThan(0.01);
  expect(high).toBeGreaterThan(1.7);
  expect(high).toBeLessThan(2.0);

  const template = new Map(VPG_RIG_TEMPLATE.map((b) => [b.name, b.worldHead]));
  expect(heads.get("thigh_l")![1]).toBeCloseTo(template.get("thigh_l")![1], 2);
  expect(heads.get("pelvis")![1]).toBeCloseTo(template.get("pelvis")![1], 3);

  // T-pose, facing +Z, left at +X, palms down.
  const [shoulder, elbow, wrist, knuckle] = ["upperarm_l", "lowerarm_l", "hand_l", "middle_01_l"].map((n) => heads.get(n)!);
  for (const joint of [elbow, wrist, knuckle]) expect(Math.abs(joint[1] - shoulder[1])).toBeLessThan(0.025);
  expect(shoulder[0]).toBeGreaterThan(0.1);
  expect(wrist[0]).toBeGreaterThan(elbow[0]);
  expect(heads.get("hand_r")![0]).toBeCloseTo(-wrist[0], 2);
  expect(Math.abs(heads.get("foot_l")![0] - heads.get("thigh_l")![0])).toBeLessThan(0.03);
  expect(heads.get("ball_l")![2] - heads.get("foot_l")![2]).toBeGreaterThan(0.1);
  expect(heads.get("index_01_l")![2]).toBeGreaterThan(heads.get("pinky_01_l")![2] + 0.03);

  // Normalized skin weights on every vertex.
  for (const mesh of meshes) {
    for (let v = 0; v < mesh.positions.length / 3; v += 1) {
      const sum = mesh.weights!.subarray(v * 4, v * 4 + 4).reduce((s, w) => s + w, 0);
      expect(Math.abs(sum - 1)).toBeLessThan(1e-4);
    }
  }

  return { doc, heads, meshes, parentOf };
}

describe("HD_Characters on VPG Rig 2.0", () => {
  it.each(MALES)("%s uses the standard 71-bone VPG Rig 2.0 at game scale", (file) => {
    checkCommon(file, VPG_RIG_TEMPLATE.map((b) => b.name));
  });

  it.each(FEMALES)("$file uses the 73-bone Female VPG Rig with breast weights", ({ file, slack }) => {
    const { heads, meshes, parentOf } = checkCommon(file, [
      ...VPG_RIG_TEMPLATE.map((b) => b.name),
      ...BREAST_BONES,
    ]);
    for (const name of BREAST_BONES) expect(parentOf(name)).toBe(BREAST_PARENT);

    const first = VPG_RIG_TEMPLATE.length;
    const strongest = [0, 0];
    const [, y0, z0] = heads.get(BREAST_BONES[0])!;
    for (const mesh of meshes) {
      for (let v = 0; v < mesh.positions.length / 3; v += 1) {
        const [x, y, z] = mesh.positions.subarray(v * 3, v * 3 + 3);
        const weights = mesh.weights!.subarray(v * 4, v * 4 + 4);
        weights.forEach((weight, c) => {
          const side = mesh.joints![v * 4 + c] - first;
          if (side < 0 || weight === 0) return;
          if (weight > 0.05) expect(side === 0 ? x : -x).toBeGreaterThan(-0.005 - slack);
          expect(z).toBeGreaterThan(z0 - 0.045 - slack);
          expect(Math.abs(y - y0)).toBeLessThan(0.155 + slack);
          strongest[side] = Math.max(strongest[side], weight);
        });
      }
    }
    expect(strongest[0]).toBeCloseTo(1, 4);
    expect(strongest[1]).toBeCloseTo(1, 4);
    expect(z0).toBeGreaterThan(0);
  });
});
