import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import { afterAll, describe, expect, it } from "vitest";
import { BREAST_BONE_LENGTH, BREAST_REST_ROTATION } from "@/content/vpgFemaleRig";
import { BREAST_SPRING, BreastPhysics } from "@/render/character/breastPhysics";

const engine = new NullEngine();
const scene = new Scene(engine);
afterAll(() => engine.dispose());

const REST = new Vector3(0.09, 0.02, 0.07);

/** An upright chest with both breast bones, in world axes. */
function makeRig(bones = ["breast_l", "breast_r"]) {
  const chest = new TransformNode("spine_03", scene);
  chest.position.set(0, 1.3, 0);
  chest.rotationQuaternion = Quaternion.Identity();
  const nodes = new Map([["spine_03", chest]]);
  for (const name of bones) {
    const node = new TransformNode(name, scene);
    node.parent = chest;
    node.position.copyFrom(REST).multiplyInPlace(new Vector3(name === "breast_l" ? 1 : -1, 1, 1));
    node.rotationQuaternion = Quaternion.FromArray([...BREAST_REST_ROTATION]);
    nodes.set(name, node);
  }
  const physics = BreastPhysics.forRig({ nodes, rest: new Map() });
  /** How far the left breast's most forward point is from its rest place, in the chest's axes. */
  const moved = () => {
    const node = nodes.get("breast_l")!;
    return new Vector3(0, BREAST_BONE_LENGTH, 0)
      .applyRotationQuaternion(node.rotationQuaternion!)
      .add(node.position)
      .subtract(REST)
      .subtract(new Vector3(0, 0, BREAST_BONE_LENGTH));
  };
  return { chest, nodes, physics, moved };
}

/** Lifts the chest by 30 cm in 0.2 s, holds it, and returns the vertical movement at each 1/30 s. */
function lift(fps: number, seconds = 0.6) {
  const { chest, physics, moved } = makeRig();
  const track: number[] = [];
  physics!.update(0);
  physics!.update(1 / fps); // a still frame, so the lift starts from a known speed
  for (let frame = 1; frame <= seconds * fps; frame += 1) {
    const t = Math.min(frame / fps / 0.2, 1);
    chest.position.y = 1.3 + 0.3 * t * t * (3 - 2 * t);
    physics!.update(1 / fps);
    if (frame % (fps / 30) === 0) track.push(moved().y);
  }
  return track;
}

describe("BreastPhysics", () => {
  it("is only for rigs that have both breast bones", () => {
    expect(makeRig([]).physics).toBeNull();
    expect(makeRig(["breast_l"]).physics).toBeNull();
    expect(makeRig().physics).not.toBeNull();
  });

  it("keeps the modelled shape while the chest is upright and still", () => {
    const { physics, moved } = makeRig();
    for (let i = 0; i < 60; i += 1) physics!.update(1 / 60);
    expect(moved().length()).toBeLessThan(1e-6);
  });

  it("lags behind the chest, swings past and comes to rest", () => {
    const track = lift(60, 3);
    expect(Math.min(...track.slice(0, 6))).toBeLessThan(-0.01);
    expect(Math.max(...track)).toBeGreaterThan(0.01);
    expect(Math.abs(track.at(-1)!)).toBeLessThan(0.0005);
  });

  it("moves the same at any frame rate", () => {
    const [slow, usual, fast] = [lift(30), lift(60), lift(120)];
    usual.forEach((value, i) => {
      expect(Math.abs(value - slow[i])).toBeLessThan(0.004);
      expect(Math.abs(value - fast[i])).toBeLessThan(0.004);
    });
  });

  it("never moves further than its limit, however hard the hit", () => {
    const { chest, physics, moved } = makeRig();
    let furthest = 0;
    for (let i = 0; i < 240; i += 1) {
      chest.position.y = 1.3 + (i % 8 < 4 ? 0.25 : 0);
      physics!.update(1 / 60);
      furthest = Math.max(furthest, moved().length());
    }
    expect(furthest).toBeGreaterThan(0.02);
    expect(furthest).toBeLessThanOrEqual(BREAST_SPRING.limit + 1e-6);
  });

  it("sinks towards the ground when the character lies down", () => {
    const onBack = makeRig();
    onBack.chest.rotationQuaternion = Quaternion.RotationAxis(Vector3.Right(), -Math.PI / 2);
    onBack.physics!.update(0);
    expect(onBack.moved().z).toBeLessThan(-0.002); // into the chest
    expect(onBack.moved().y).toBeGreaterThan(0.002); // no longer hanging towards the feet
    const face = makeRig();
    face.chest.rotationQuaternion = Quaternion.RotationAxis(Vector3.Right(), Math.PI / 2);
    face.physics!.update(0);
    expect(face.moved().z).toBeGreaterThan(0.002);
  });

  it("holds still while paused and ignores being put somewhere else", () => {
    const { chest, physics, moved } = makeRig();
    physics!.update(0);
    for (let i = 1; i <= 5; i += 1) {
      chest.position.y = 1.3 + i * 0.03;
      physics!.update(1 / 60);
    }
    const held = moved();
    for (let i = 0; i < 10; i += 1) physics!.update(0);
    expect(moved().subtract(held).length()).toBeLessThan(1e-9);

    const looped = makeRig();
    for (let i = 0; i < 3; i += 1) looped.physics!.update(1 / 60);
    looped.chest.position.z = 2;
    looped.physics!.update(1 / 60);
    looped.physics!.update(1 / 60);
    expect(looped.moved().length()).toBeLessThan(1e-6);
  });

  it("can be turned off, which restores the rest pose", () => {
    const { chest, nodes, physics } = makeRig();
    physics!.strength = 0;
    physics!.update(0);
    chest.position.y = 1.6;
    physics!.update(1 / 60);
    expect(nodes.get("breast_l")!.position.subtract(REST).length()).toBeLessThan(1e-9);
    expect(Math.abs(Quaternion.Dot(nodes.get("breast_l")!.rotationQuaternion!, Quaternion.FromArray([...BREAST_REST_ROTATION])))).toBeCloseTo(1, 9);
  });
});
