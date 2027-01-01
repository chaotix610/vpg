import { describe, expect, it } from "vitest";
import {
  BODY_SCULPT_KEYS,
  BODY_SCULPT_REGIONS,
  SCULPT_KEYS,
  SCULPT_REGIONS,
  SculptSession,
  dragGain,
  dragSliders,
  isHidden,
  sculptRegion,
  spaceBodyPins,
  type SculptShape,
} from "@/content/creator2Sculpt";
import {
  BODY_SLIDER_KEYS,
  UNIFIED_SLIDER_KEYS,
  defaultSliders,
  evaluateSliders,
  isPairedSlider,
  leftSideWeights,
  moveEyes,
  normalizeAsymmetry,
  sliderSides,
  type UnifiedSliderBasis,
} from "@/content/creator2Sliders";
import { newUnifiedState, normalizeUnifiedState } from "@/content/creator2Unified";

const shape = (): SculptShape => ({ sliders: defaultSliders(), asymmetry: {} });

describe("sides of a slider", () => {
  it("are equal in saves made before Face Sculpt", () => {
    const old: Record<string, unknown> = { ...newUnifiedState("female"), sliders: { jawWidth: 40 } };
    delete old.asymmetry;
    const u = normalizeUnifiedState(old)!;
    expect(u.asymmetry).toEqual({});
    expect(sliderSides(u.sliders, u.asymmetry, "jawWidth")).toEqual([40, 40]);
  });

  it("survive a save, without anything that is not theirs", () => {
    expect(normalizeAsymmetry({ jawWidth: 12.5, eyeSize: 0, noseWidth: 9, earsSize: "x", other: 4, eyeDepth: 400 })).toEqual({
      jawWidth: 12.5,
      eyeDepth: 100,
    });
    const u = newUnifiedState("male");
    const s = new SculptSession(u);
    s.set("cheeksXAxis", 51, "left", false);
    const again = normalizeUnifiedState(JSON.parse(JSON.stringify(u)))!;
    expect(sliderSides(again.sliders, again.asymmetry, "cheeksXAxis")).toEqual([51, 0]);
  });
});

describe("evaluating both sides", () => {
  // Left, middle and right vertex; each moves by (1, 2, 3) mm at +100 and (-4, 0, 0) mm at -100
  const positions = new Float32Array([0.05, 0, 0, 0, 0, 0, -0.05, 0, 0]);
  const eye = { left: [0.001, 0, 0], right: [-0.001, 0, 0], scale: [0.2, 0.2, 0], rotZ: 0.1 };
  const basis = {
    manifest: {
      vertexCount: 3,
      scale: 1e-5,
      sliders: { eyeSize: { posOffset: 0, negOffset: 18, eyePos: eye } },
    },
    data: Int16Array.from([...[1, 2, 3].flatMap(() => [100, 200, 300]), ...[1, 2, 3].flatMap(() => [-400, 0, 0])]),
  } as unknown as UnifiedSliderBasis;
  const weights = leftSideWeights(positions, 3);
  const run = (left: number, right: number) => {
    const to = shape();
    const s = new SculptSession(to);
    s.set("eyeSize", left, "left", false);
    s.set("eyeSize", right, "right", false);
    return evaluateSliders(basis, to.sliders, false, [], to.asymmetry, weights)!;
  };

  it("blends across the middle of the face only", () => {
    expect([...weights]).toEqual([1, 0.5, 0]);
  });

  it("moves each side by its own value, in its own direction", () => {
    const { deltas } = run(100, -50);
    [0.001, 0.002, 0.003].forEach((d, a) => expect(deltas[a]).toBeCloseTo(d, 6));
    expect(deltas[3]).toBeCloseTo(0.00025, 6);
    [-0.002, 0, 0].forEach((d, a) => expect(deltas[6 + a]).toBeCloseTo(d, 6));
  });

  it("gives the same result as an ordinary slider where the sides agree", () => {
    const both = run(60, 60);
    const plain = evaluateSliders(basis, { eyeSize: 60 }, false)!;
    expect([...both.deltas]).toEqual([...plain.deltas]);
    expect(both.eye).toEqual(plain.eye);
  });

  it("moves, scales and tilts only the eye of the changed side", () => {
    const out = run(100, 0);
    expect(out.eye.left[0]).toBeCloseTo(0.001, 6);
    expect(out.eye.right[0]).toBe(0);
    expect(out.eye.rightShape).toEqual({ scale: [0, 0, 0], rotZ: 0 });
    const eyes = new Float32Array([0.02, 0, 0, 0.04, 0, 0, -0.02, 0, 0, -0.04, 0, 0]);
    moveEyes(eyes, out.eye);
    expect(eyes[3] - eyes[0]).toBeGreaterThan(0.0235);
    expect(eyes[6]).toBeCloseTo(-0.02, 6);
    expect(eyes[9]).toBeCloseTo(-0.04, 6);
  });
});

describe("sculpt regions", () => {
  it("use sliders that exist, each in one region, with sides only where the sliders have them", () => {
    expect(new Set(SCULPT_KEYS).size).toBe(SCULPT_KEYS.length);
    for (const r of SCULPT_REGIONS) {
      for (const { key } of [...r.main, ...r.more]) {
        expect(UNIFIED_SLIDER_KEYS).toContain(key);
        expect(isPairedSlider(key), key).toBe(r.split);
      }
    }
  });

  it("maps each geometry control to one body gesture in the rest pose", () => {
    expect([...BODY_SCULPT_KEYS].sort()).toEqual(BODY_SLIDER_KEYS.filter((k) => k !== "muscleDefinition").sort());
    for (const r of BODY_SCULPT_REGIONS) {
      expect(r.pins.every((p) => p.on === "body")).toBe(true);
      expect(r.main.map((s) => s.key)).toEqual([r.drag.across.key, r.drag.up.key, r.drag.depth.key]);
      expect(r.main.some((s) => isPairedSlider(s.key))).toBe(r.split);
    }
    expect(dragSliders(sculptRegion("arms"), 0).across.key).toBe("armsHeight");
    expect(dragSliders(sculptRegion("hands"), 1).across.key).toBe("handsWidth");
    expect(dragSliders(sculptRegion("waist"), 0).up.key).toBe("height");
    expect(isPairedSlider("legsHeight")).toBe(false);
  });

  it("separates foreshortened handles without moving their anchors", () => {
    const points = [10, 12, 12, 90].map((y) => ({ x: 4, y, visible: true }));
    const placed = spaceBodyPins(points);
    expect(placed.map((p) => p.anchorY)).toEqual([10, 12, 12, 90]);
    expect(placed[3].y).toBe(90);
    for (const [i, a] of placed.entries()) for (const b of placed.slice(i + 1)) {
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(26);
    }
  });

  it("drag the width from the front and the depth from the side", () => {
    const nose = sculptRegion("nose");
    expect(dragSliders(nose, 0).across.key).toBe("noseWidth");
    expect(dragSliders(nose, 0.6).across.key).toBe("noseWidth");
    expect(dragSliders(nose, 1).across.key).toBe("noseDepth");
    expect(dragSliders(nose, 1).up.key).toBe("noseHeight");
  });

  it("follow the pointer, finely with Shift", () => {
    expect(dragGain(100, 1, false)).toBe(1);
    expect(dragGain(-50, 1, false)).toBe(-2);
    expect(dragGain(0, -1, false)).toBe(-2.5);
    expect(dragGain(-50, 1, true)).toBeCloseTo(-0.4);
  });
});

describe("sculpt session", () => {
  it("moves both sides alike with mirror on, keeping their difference", () => {
    const to = shape();
    const s = new SculptSession(to);
    s.begin("a");
    s.set("jawWidth", 30, "left", false);
    s.end();
    s.begin("b");
    s.set("jawWidth", 45, "left", true);
    s.set("jawWidth", 50, "left", true);
    s.end();
    expect([s.value("jawWidth", "left"), s.value("jawWidth", "right"), s.value("jawWidth")]).toEqual([50, 20, 35]);
  });

  it("undoes a whole gesture at a time", () => {
    const s = new SculptSession(shape());
    for (const [tag, v] of [["a", 10], ["a", 20], ["b", 30]] as const) {
      s.begin(tag);
      s.set("noseWidth", v, "left", true);
    }
    s.undo();
    expect(s.value("noseWidth")).toBe(20);
    s.undo();
    expect(s.value("noseWidth")).toBe(0);
    expect([s.canUndo, s.dirty, s.undo()]).toEqual([false, false, false]);
  });

  it("does not record gestures that change nothing", () => {
    const s = new SculptSession(shape());
    s.begin("a");
    s.set("noseWidth", 0, "left", true);
    s.end();
    expect(s.canUndo).toBe(false);
  });

  it("resets to the face it began with, and can undo that", () => {
    const to = shape();
    to.sliders.jawWidth = 25;
    to.asymmetry.jawWidth = 5;
    const s = new SculptSession(to);
    s.begin("a");
    s.set("jawWidth", 90, "right", true);
    s.set("noseWidth", 70, "left", true);
    s.end();
    s.reset(["jawWidth"]);
    expect([s.value("jawWidth", "left"), s.value("jawWidth", "right"), s.value("noseWidth")]).toEqual([30, 20, 70]);
    s.undo();
    expect(s.value("jawWidth", "right")).toBe(90);
    s.reset();
    expect(s.dirty).toBe(false);
  });

  it("resets body edits to the starting shape without disturbing the face or muscle texture", () => {
    const to = shape();
    to.sliders.height = 14.25;
    to.asymmetry.legsWidth = 15;
    to.sliders.muscleDefinition = 50;
    to.sliders.jawWidth = 20;
    const s = new SculptSession(to);
    s.begin("drag");
    s.set("legsWidth", 40, "right", false);
    s.set("height", 35, "left", true);
    s.end();
    s.reset(BODY_SCULPT_KEYS);
    expect(to).toEqual(s.start);
    s.undo();
    expect(s.value("legsWidth", "right")).toBe(40);
    expect(s.value("legsWidth", "left")).toBe(15);
    expect(to.sliders).toMatchObject({ height: 35, muscleDefinition: 50, jawWidth: 20 });
  });

  it("cancels to exactly what there was", () => {
    const to = shape();
    to.sliders.chestWidth = 12;
    const before = structuredClone(to);
    const s = new SculptSession(to);
    s.begin("a");
    s.set("earsSize", 80, "right", false);
    s.cancel();
    expect(to).toEqual(before);
    expect(s.canUndo).toBe(false);
  });
});

describe("hidden pins", () => {
  const wall = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
  it("are those with the mesh between them and the camera", () => {
    expect(isHidden(wall, [0, 1, 2], [0, 0, 5], [0, 0, -1], 0.01)).toBe(true);
    expect(isHidden(wall, [0, 1, 2], [0, 0, 5], [0, 0, 0], 0.01)).toBe(false);
    expect(isHidden(wall, [0, 1, 2], [0, 0, 5], [0, 0, -0.005], 0.01)).toBe(false);
    expect(isHidden(wall, [0, 1, 2], [3, 0, 5], [3, 0, -1], 0.01)).toBe(false);
  });
});
