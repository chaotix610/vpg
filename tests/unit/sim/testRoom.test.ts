import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FIGHTER_CLIPS } from "@/content/fighterClips";
import type { PadControl } from "@/input/controls";
import { UPDATES_PER_SECOND, walkSpeed, type PadInput } from "@/sim/movement/standing";
import {
  BODY_RADIUS, IDLE_PAD, ROOM_HALF_SIZE, createTestRoom, stepTestRoom, type FighterState, type TestRoomState,
} from "@/sim/testRoom";

const pad = (held: PadControl[], pressed: PadControl[] = []): PadInput => ({ held: new Set(held), pressed: new Set(pressed) });

function play(room: TestRoomState, player: PadInput, updates: number, opponent = IDLE_PAD): TestRoomState {
  for (let i = 0; i < updates; i += 1) room = stepTestRoom(room, { player, opponent });
  return room;
}

function withPlayer(values: Partial<FighterState>, opponent: Partial<FighterState> = {}): TestRoomState {
  const room = createTestRoom();
  return { player: { ...room.player, ...values }, opponent: { ...room.opponent, ...opponent } };
}

const gap = ({ player, opponent }: TestRoomState) =>
  Math.hypot(player.position.x - opponent.position.x, player.position.z - opponent.position.z);

describe("Test Room", () => {
  it("leaves both wrestlers standing while nobody presses anything", () => {
    expect(play(createTestRoom(), IDLE_PAD, 90)).toEqual(createTestRoom());
  });

  it.each([
    ["dpadUp", 0, 1], ["dpadDown", 0, -1], ["dpadRight", 1, 0], ["dpadLeft", -1, 0],
  ] as const)("%s walks in a fixed world direction", (control, x, z) => {
    const start = withPlayer({ position: { x: -4, z: -4 }, facing: 2 }, { position: { x: 6, z: 6 } });
    const { position } = play(start, pad([control]), 10).player;
    expect(Math.sign(Math.round((position.x + 4) * 1e6))).toBe(x);
    expect(Math.sign(Math.round((position.z + 4) * 1e6))).toBe(z);
  });

  it("walks diagonally no faster than straight", () => {
    const start = withPlayer({ position: { x: -5, z: -5 } });
    const { position } = play(start, pad(["dpadUp", "dpadRight"]), 1).player;
    expect(Math.hypot(position.x + 5, position.z + 5)).toBeCloseTo(walkSpeed(2));
  });

  it("walks backwards from the opponent, slower, while still facing them", () => {
    const { player } = play(createTestRoom(), pad(["dpadDown"]), 1);
    expect(player.motion).toBe("walkBackward");
    expect(player.facing).toBeCloseTo(0);
    expect(-1.5 - player.position.z).toBeLessThan(walkSpeed(2));
  });

  it("steps sideways to the side that is pressed", () => {
    expect(play(createTestRoom(), pad(["dpadRight"]), 1).player.motion).toBe("walkRight");
    expect(play(createTestRoom(), pad(["dpadLeft"]), 1).player.motion).toBe("walkLeft");
  });

  it("follows the speed rating", () => {
    const run = (speed: number) => play(withPlayer({ speed }), pad(["dpadUp"]), 5).player.position.z;
    expect(run(3)).toBeGreaterThan(run(1));
  });

  it("keeps running after the button is let go, at twice the walking speed, until a fresh press", () => {
    const start = withPlayer({ position: { x: -8, z: -5 } }, { position: { x: 0, z: 5 } });
    let room = play(start, pad(["cDown", "dpadRight"], ["cDown"]), 1);
    const from = room.player.position.x;
    room = play(room, IDLE_PAD, 10);
    expect(room.player.motion).toBe("run");
    expect(room.player.position.x - from).toBeCloseTo(walkSpeed(2) * 20);
    room = play(room, pad([], ["cDown"]), 1);
    expect(room.player.motion).toBe("stand");
  });

  it("runs at the opponent without a direction, and stops on contact", () => {
    const first = play(createTestRoom(), pad(["cDown"], ["cDown"]), 1);
    const room = play(first, IDLE_PAD, UPDATES_PER_SECOND * 2);
    expect(room.player.motion).toBe("stand");
    expect(gap(room)).toBeGreaterThanOrEqual(BODY_RADIUS * 2 - 1e-3);
    expect(gap(room)).toBeLessThan(1);
  });

  it("stops at the walls", () => {
    const room = play(createTestRoom(), pad(["dpadLeft", "dpadDown"]), 600);
    const limit = ROOM_HALF_SIZE - BODY_RADIUS;
    expect(room.player.position).toEqual({ x: -limit, z: -limit });
  });

  it("never lets the wrestlers overlap, even against a wall", () => {
    const room = play(createTestRoom(), pad(["dpadUp"]), 900);
    expect(room.opponent.position.z).toBeCloseTo(ROOM_HALF_SIZE - BODY_RADIUS);
    expect(gap(room)).toBeGreaterThan(BODY_RADIUS * 2 - 0.01);
  });

  it("turns the opponent to the player only when told to", () => {
    const beside = { position: { x: 5, z: 1.5 } };
    expect(play(withPlayer(beside), IDLE_PAD, 10).opponent.facing).toBeCloseTo(Math.PI / 2);
    expect(play(withPlayer(beside, { facesOther: false }), IDLE_PAD, 10).opponent.facing).toBeCloseTo(Math.PI);
  });

  it("moves the opponent when their pad is used", () => {
    expect(play(createTestRoom(), IDLE_PAD, 5, pad(["dpadRight"])).opponent.position.x).toBeGreaterThan(0);
  });
});

it("has an animation file for every motion", () => {
  for (const { path } of Object.values(FIGHTER_CLIPS)) {
    expect(existsSync(`public/assets/animations/${path}`), path).toBe(true);
  }
});
