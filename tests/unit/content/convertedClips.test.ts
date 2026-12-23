import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VPG_RIG_TEMPLATE } from "@/content/vpgRigTemplate";

/** The clips that scripts/convert-autorig-to-vpg.py --clip made from the generic female's animations. */

const ANIMATIONS = "public/assets/animations/";
const CLIPS = [
  { file: "moves/taunts/standing/pole-spin.glb", name: "Pole Spin", seconds: 18.43, travel: 0, loops: true },
  { file: "shared/standing/stances/standing-female-01.glb", name: "Standing, female 1", seconds: 10.07, travel: 0, loops: true },
  { file: "moves/standing/strikes/snap-kick.glb", name: "Snap Kick", seconds: 5.23, travel: 2.62, loops: false },
];

function readClip(file: string) {
  const bytes = readFileSync(ANIMATIONS + file);
  const size = bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.subarray(20, 20 + size).toString("utf8")) as {
    nodes: { name: string; translation?: number[]; rotation?: number[] }[];
    skins: { joints: number[] }[];
    accessors: { bufferView: number; byteOffset?: number; count: number; type: "SCALAR" | "VEC3" | "VEC4" }[];
    bufferViews: { byteOffset?: number }[];
    animations: { name: string; channels: { sampler: number; target: { node: number; path: string } }[]; samplers: { input: number; output: number }[] }[];
  };
  const read = (index: number): number[][] => {
    const { bufferView, byteOffset = 0, count, type } = doc.accessors[index];
    const width = { SCALAR: 1, VEC3: 3, VEC4: 4 }[type];
    const start = 28 + size + (doc.bufferViews[bufferView].byteOffset ?? 0) + byteOffset;
    return Array.from({ length: count }, (_, i) => Array.from({ length: width }, (_, k) => bytes.readFloatLE(start + (i * width + k) * 4)));
  };
  const [clip] = doc.animations;
  const tracks = new Map(
    clip.channels.map(({ sampler, target }) => {
      const { input, output } = clip.samplers[sampler];
      return [`${doc.nodes[target.node].name} ${target.path}`, { times: read(input).flat(), values: read(output) }];
    }),
  );
  return { doc, clip, tracks };
}

const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, k) => value - b[k]));

describe.each(CLIPS)("$file", ({ file, name, seconds, travel, loops }) => {
  const { doc, clip, tracks } = readClip(file);

  it("is one clip that keys the 71 standard bones and no others", () => {
    expect(doc.animations).toHaveLength(1);
    expect(clip.name).toBe(name);
    expect(doc.skins[0].joints.map((joint) => doc.nodes[joint].name)).toEqual(VPG_RIG_TEMPLATE.map((bone) => bone.name));
    const wanted = VPG_RIG_TEMPLATE.flatMap((bone) => ["translation", "rotation", "scale"].map((path) => `${bone.name} ${path}`));
    expect([...tracks.keys()].sort()).toEqual(wanted.sort());
  });

  it("rests in the template's pose", () => {
    for (const bone of VPG_RIG_TEMPLATE) {
      const { rotation = [0, 0, 0, 1] } = doc.nodes.find((node) => node.name === bone.name)!;
      const same = Math.abs(rotation.reduce((sum, value, k) => sum + value * bone.rotation[k], 0));
      expect(same, bone.name).toBeGreaterThan(0.99999);
    }
  });

  it("has 30 frames a second, unit scale, and quaternions that never take the long way round", () => {
    for (const [track, { times, values }] of tracks) {
      expect(times[0]).toBe(0);
      expect(times.at(-1), track).toBeCloseTo(seconds, 1);
      if (times.length > 2) expect(times.length, track).toBe(Math.round(times.at(-1)! * 30) + 1);
      if (track.endsWith(" scale")) for (const value of values) expect(value).toEqual([1, 1, 1]);
      if (!track.endsWith(" rotation")) continue;
      values.forEach((q, i) => {
        expect(Math.hypot(...q)).toBeCloseTo(1, 4);
        if (i) expect(q.reduce((sum, value, k) => sum + value * values[i - 1][k], 0), `${track} ${i}`).toBeGreaterThan(0);
      });
    }
  });

  it("travels on the pelvis only, from above the origin", () => {
    const moving = [...tracks].filter(([track, { values }]) => track.endsWith(" translation") && gap(values[0], values.at(-1)!) + (values.length > 2 ? 1 : 0) > 1e-4);
    expect(moving.map(([track]) => track.split(" ")[0]).sort()).toEqual(["ik_hand_gun", "ik_hand_l", "pelvis", "socket_offhand"]);
    // The root's rest pose has Y pointing back along world Z, and Z up.
    const { values } = tracks.get("pelvis translation")!;
    const rest = doc.nodes.find((node) => node.name === "pelvis")!.translation!;
    expect(gap(values[0].slice(0, 2), rest.slice(0, 2))).toBeLessThan(1e-3);
    expect(gap(values.at(-1)!.slice(0, 2), values[0].slice(0, 2))).toBeCloseTo(travel, 1);
  });

  it.runIf(loops)("ends as it starts", () => {
    for (const [track, { values }] of tracks) expect(gap(values[0], values.at(-1)!), track).toBeLessThan(0.03);
  });
});
