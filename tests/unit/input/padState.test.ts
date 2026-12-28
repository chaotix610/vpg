import { describe, expect, it } from "vitest";
import { PadState } from "@/input/PadState";

describe("PadState", () => {
  it("reports a press once and the hold until release", () => {
    const pad = new PadState();
    pad.press("ArrowUp");
    pad.press("ArrowUp"); // key repeat
    const first = pad.sample();
    expect([...first.pressed]).toEqual(["dpadUp"]);
    pad.press("ArrowUp");
    const second = pad.sample();
    expect([...second.held]).toEqual(["dpadUp"]);
    expect(second.pressed.size).toBe(0);
    pad.release("ArrowUp");
    expect(pad.sample().held.size).toBe(0);
  });

  it("keeps a tap that ended before the update", () => {
    const pad = new PadState();
    pad.press("KeyK");
    pad.release("KeyK");
    const snapshot = pad.sample();
    expect([...snapshot.pressed]).toEqual(["cDown"]);
    expect(snapshot.held.size).toBe(0);
  });

  it("ignores unbound keys and lets go of everything on clear", () => {
    const pad = new PadState();
    expect(pad.press("F13")).toBeNull();
    pad.press("ArrowLeft");
    pad.clear();
    expect(pad.sample()).toEqual({ held: new Set(), pressed: new Set() });
  });
});
