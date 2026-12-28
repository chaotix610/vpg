import { describe, expect, it } from "vitest";
import { FixedStep } from "@/core/fixedStep";

describe("FixedStep", () => {
  it.each([24, 30, 60, 144])("runs 30 updates a second at %i frames per second", (fps) => {
    let updates = 0;
    const clock = new FixedStep(30, () => (updates += 1));
    for (let i = 0; i < fps * 10; i += 1) clock.advance(1 / fps);
    expect(Math.abs(updates - 300)).toBeLessThanOrEqual(1);
  });

  it("reports how far it is into the next update", () => {
    const clock = new FixedStep(30, () => {});
    expect(clock.advance(1 / 60)).toBeCloseTo(0.5);
    expect(clock.advance(1 / 60)).toBeCloseTo(0);
  });

  it("drops the time of a long stall", () => {
    let updates = 0;
    new FixedStep(30, () => (updates += 1)).advance(60);
    expect(updates).toBe(5);
  });
});
