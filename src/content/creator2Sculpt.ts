/**
 * Face and Body Sculpt of HD Character Creator 2: mesh pins and an editing
 * session over the unified sliders. Pure TypeScript; `Creator2Stage` draws the result and says
 * where the pins are, `src/ui/useCreator2Sculpt.ts` connects the two.
 */

import type { Vec3 } from "./creator2Rig";
import {
  clampSlider,
  isPairedSlider,
  setSliderSides,
  sliderSides,
  type SliderAsymmetry,
  type UnifiedSliderKey,
  type UnifiedSliders,
} from "./creator2Sliders";

export type SculptMode = "face" | "body";
export type SculptView = "front" | "three" | "profile";
/** The wrestler's own left (x > 0) or right. */
export type SculptSide = "left" | "right";

export interface SculptPin {
  id: string;
  region: string;
  on: "head" | "body";
  side: SculptSide | null;
  /** Place on the base mesh in glTF metres; the nearest skin vertex carries the pin. */
  at: Vec3;
}

export interface SculptPinSpot {
  x: number;
  y: number;
  visible: boolean;
}

export interface SculptSlider {
  key: UnifiedSliderKey;
  label: string;
}

export interface SculptRegion {
  id: string;
  label: string;
  /** Both sides can have their own shape. */
  split: boolean;
  /** What dragging a pin changes: sideways from the front, up and down, and sideways in profile. */
  drag: { across: SculptSlider; up: SculptSlider; depth: SculptSlider };
  /** The sliders shown first, then the finer ones. */
  main: readonly SculptSlider[];
  more: readonly SculptSlider[];
  pins: readonly SculptPin[];
}

type Pair = [UnifiedSliderKey, string];

/** `main` starts with the across, up and depth sliders unless `drag` names others. */
function region(
  id: string,
  label: string,
  kind: { split?: boolean; on?: "body"; centred?: boolean },
  at: Vec3,
  main: Pair[],
  more: Pair[] = [],
  drag: [number, number, number] = [0, 1, 2],
): SculptRegion {
  const named = (list: Pair[]) => list.map(([key, text]): SculptSlider => ({ key, label: text }));
  const sliders = named(main);
  const pin = (side: SculptSide | null): SculptPin => ({
    id: side ? `${id}-${side}` : id,
    region: id,
    on: kind.on ?? "head",
    side,
    at: side === "right" ? [-at[0], at[1], at[2]] : at,
  });
  return {
    id,
    label,
    split: kind.split ?? false,
    drag: { across: sliders[drag[0]], up: sliders[drag[1]], depth: sliders[drag[2]] },
    main: sliders,
    more: named(more),
    pins: kind.centred ? [pin(null)] : [pin("left"), pin("right")],
  };
}

const paired = { split: true };

export const SCULPT_REGIONS: readonly SculptRegion[] = [
  region("skull", "SKULL", {}, [0.0538, 1.7103, 0.04], [["headWidth", "WIDTH"], ["headHeight", "HEIGHT"], ["headDepth", "DEPTH"]]),
  region("forehead", "FOREHEAD", { centred: true }, [0, 1.6855, 0.0864], [
    ["foreheadWidth", "WIDTH"], ["foreheadHeight", "HEIGHT"], ["foreheadDepth", "DEPTH"], ["foreheadSize", "FULLNESS"],
  ]),
  region("eyes", "EYES", paired, [0.0318, 1.6428, 0.0801], [
    ["eyeXAxis", "SPACING"], ["eyeYAxis", "HEIGHT"], ["eyeDepth", "DEPTH"], ["eyeAngle", "TILT"],
  ], [["eyeSize", "SIZE"], ["eyeWidth", "OPENING WIDTH"], ["eyeHeight", "OPENING HEIGHT"]]),
  region("cheeks", "CHEEKS", paired, [0.0514, 1.6019, 0.0653], [
    ["cheeksXAxis", "WIDTH"], ["cheeksYAxis", "HEIGHT"], ["cheeksDepth", "DEPTH"], ["cheeksSize", "FULLNESS"],
  ]),
  region("nose", "NOSE", { centred: true }, [0, 1.6037, 0.1073], [
    ["noseWidth", "WIDTH"], ["noseHeight", "HEIGHT"], ["noseDepth", "PROJECTION"], ["noseAngle", "TILT"],
  ], [["noseSize", "SIZE"], ["noseLength", "LENGTH"], ["nostrilWidth", "NOSTRIL WIDTH"], ["nostrilHeight", "NOSTRIL HEIGHT"]]),
  region("mouth", "MOUTH", paired, [0.0207, 1.5699, 0.0805], [
    ["mouthWidth", "WIDTH"], ["mouthHeight", "HEIGHT"], ["mouthDepth", "DEPTH"], ["mouthAngle", "CORNERS"],
  ], [["mouthThickness", "THICKNESS"], ["mouthUpperLip", "UPPER LIP"], ["mouthLowerLip", "LOWER LIP"]]),
  region("jaw", "JAW", paired, [0.0438, 1.549, 0.0392], [
    ["jawWidth", "WIDTH"], ["jawHeight", "LENGTH"], ["jawDepth", "PROJECTION"], ["jawOutline", "SQUARENESS"],
  ], [["jawUpperLine", "UPPER LINE"], ["jawThickness", "THICKNESS"]]),
  region("ears", "EARS", paired, [0.084, 1.629, -0.024], [
    ["earsAngle1", "FLARE"], ["earsSize", "SIZE"], ["earsAngle2", "TILT"], ["earsAngle3", "LEAN"],
  ]),
  region("neck", "NECK", { on: "body" }, [0.0593, 1.4734, 0.0024], [["neckWidth", "WIDTH"], ["neckHeight", "HEIGHT"], ["neckDepth", "DEPTH"]]),
];

// A T-pose turns the arm and hand length axes sideways. Palm breadth runs
// front to back, while the vertical axis controls the thickness of the hand.
const limb = { on: "body", split: true } as const;
const torso = { on: "body" } as const;
export const BODY_SCULPT_REGIONS: readonly SculptRegion[] = [
  SCULPT_REGIONS.find((r) => r.id === "neck")!,
  region("shoulders", "SHOULDERS", limb, [.20816, 1.45617, -.01162], [
    ["shouldersWidth", "WIDTH"], ["shouldersHeight", "HEIGHT"], ["shouldersDepth", "DEPTH"],
  ]),
  region("chest", "CHEST", torso, [.0686, 1.3005, .1087], [
    ["chestWidth", "WIDTH"], ["chestHeight", "HEIGHT"], ["chestDepth", "DEPTH"],
  ]),
  region("arms", "ARMS", limb, [.376, 1.417, -.0131], [
    ["armsHeight", "LENGTH"], ["armsWidth", "GIRTH"], ["armsDepth", "DEPTH"],
  ]),
  region("abdomen", "ABDOMEN", torso, [.1158, 1.0984, .0661], [
    ["abdomenWidth", "WIDTH"], ["abdomenHeight", "HEIGHT"], ["abdomenDepth", "DEPTH"],
  ]),
  region("hands", "HANDS", limb, [.7837, 1.409, -.0162], [
    ["handsHeight", "LENGTH"], ["handsDepth", "THICKNESS"], ["handsWidth", "PALM WIDTH"],
  ]),
  region("waist", "WAIST", torso, [.1531, .9472, .0454], [
    ["waistWidth", "WIDTH"], ["height", "STATURE"], ["waistDepth", "DEPTH"],
  ]),
  region("legs", "LEGS", limb, [.1566, .6724, .0443], [
    ["legsWidth", "WIDTH"], ["legsHeight", "LENGTH"], ["legsDepth", "DEPTH"],
  ]),
  region("feet", "FEET", limb, [.1336, .0415, .073], [
    ["feetWidth", "WIDTH"], ["feetHeight", "HEIGHT"], ["feetDepth", "LENGTH"],
  ]),
];

/** Every slider Face Sculpt can change. */
export const SCULPT_KEYS: readonly UnifiedSliderKey[] = SCULPT_REGIONS.flatMap((r) => [...r.main, ...r.more].map((s) => s.key));

export const BODY_SCULPT_KEYS = BODY_SCULPT_REGIONS.flatMap((r) => r.main.map((s) => s.key));

export function sculptRegion(id: string): SculptRegion {
  return SCULPT_REGIONS.find((r) => r.id === id) ?? BODY_SCULPT_REGIONS.find((r) => r.id === id) ?? SCULPT_REGIONS[0];
}

/** Separate overlapping handles in screen space. Keep their actual mesh
 * anchors for the short leader lines, particularly along a foreshortened arm. */
export function spaceBodyPins<T extends SculptPinSpot>(points: readonly T[]) {
  const placed = points.map((p) => ({ ...p, anchorX: p.x, anchorY: p.y }));
  const gap = 27;
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (let i = 0; i < placed.length; i++) {
      const a = placed[i];
      for (let j = i + 1; j < placed.length; j++) {
        const b = placed[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d >= gap - .1) continue;
        const shift = (gap - d) / 2;
        const x = d ? dx * shift / d : shift;
        const y = d ? dy * shift / d : 0;
        a.x -= x;
        a.y -= y;
        b.x += x;
        b.y += y;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return placed;
}

/** The vertex closest to a point. */
export function nearestVertex(positions: Float32Array, at: Readonly<Vec3>): number {
  let best = 0;
  let least = Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const d = (positions[i] - at[0]) ** 2 + (positions[i + 1] - at[1]) ** 2 + (positions[i + 2] - at[2]) ** 2;
    if (d < least) [least, best] = [d, i / 3];
  }
  return best;
}

/** Whether the mesh stands between two points, leaving out the last `slack` before `to`. */
export function isHidden(
  positions: Float32Array,
  indices: ArrayLike<number>,
  from: Readonly<Vec3>,
  to: Readonly<Vec3>,
  slack: number,
): boolean {
  const [dx, dy, dz] = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const end = 1 - slack / Math.hypot(dx, dy, dz);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const [ax, ay, az] = [positions[a], positions[a + 1], positions[a + 2]];
    const [ux, uy, uz] = [positions[b] - ax, positions[b + 1] - ay, positions[b + 2] - az];
    const [vx, vy, vz] = [positions[c] - ax, positions[c + 1] - ay, positions[c + 2] - az];
    const [px, py, pz] = [dy * vz - dz * vy, dz * vx - dx * vz, dx * vy - dy * vx];
    const det = ux * px + uy * py + uz * pz;
    if (Math.abs(det) < 1e-12) continue;
    const [sx, sy, sz] = [from[0] - ax, from[1] - ay, from[2] - az];
    const u = (sx * px + sy * py + sz * pz) / det;
    if (u < 0 || u > 1) continue;
    const [qx, qy, qz] = [sy * uz - sz * uy, sz * ux - sx * uz, sx * uy - sy * ux];
    const v = (dx * qx + dy * qy + dz * qz) / det;
    if (v < 0 || u + v > 1) continue;
    const t = (vx * qx + vy * qy + vz * qz) / det;
    if (t > 0 && t < end) return true;
  }
  return false;
}

/** From the front a sideways drag changes the width, from the side the depth. */
export function dragSliders(r: SculptRegion, turn: number, opening = false): { across: SculptSlider; up: SculptSlider } {
  const lids = opening && r.id === "eyes";
  const across = lids ? r.more.find((s) => s.key === "eyeWidth")! : r.drag.across;
  const up = lids ? r.more.find((s) => s.key === "eyeHeight")! : r.drag.up;
  return { across: turn > 0.85 ? r.drag.depth : across, up };
}

const FINE = 0.2;

/**
 * Slider steps per pixel of pointer movement, so that the pin keeps up with the pointer where the
 * slider moves it far enough. `pull` is the pixel movement of the pin at +100 along the same axis;
 * without any, `fallback` gives the direction.
 */
export function dragGain(pull: number, fallback: 1 | -1, fine: boolean): number {
  const size = Math.abs(pull);
  const sign = size > 0.5 ? Math.sign(pull) : fallback;
  return sign * Math.min(2.5, Math.max(0.7, 100 / Math.max(size, 1))) * (fine ? FINE : 1);
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export interface SculptShape {
  sliders: UnifiedSliders;
  asymmetry: SliderAsymmetry;
}

const copyOf = (s: SculptShape): SculptShape => ({ sliders: { ...s.sliders }, asymmetry: { ...s.asymmetry } });

export function sameShape(a: SculptShape, b: SculptShape): boolean {
  return (Object.keys(a.sliders) as UnifiedSliderKey[]).every((key) => {
    const [x, y] = [sliderSides(a.sliders, a.asymmetry, key), sliderSides(b.sliders, b.asymmetry, key)];
    return x[0] === y[0] && x[1] === y[1];
  });
}

const HISTORY = 80;

/** Edits `target` in place, and can take every step of it back. */
export class SculptSession {
  /** The shape as it was when the session began. */
  readonly start: SculptShape;
  private history: SculptShape[] = [];
  private gesture: { tag: string; from: SculptShape } | null = null;

  constructor(readonly target: SculptShape) {
    this.start = copyOf(target);
  }

  get canUndo(): boolean {
    return this.history.length > 0;
  }

  get dirty(): boolean {
    return !sameShape(this.start, this.target);
  }

  /** Everything up to `end`, or up to a `begin` with another tag, is one step for `undo`. */
  begin(tag: string): void {
    if (this.gesture?.tag === tag) return;
    this.end();
    this.gesture = { tag, from: copyOf(this.target) };
  }

  end(): void {
    const from = this.gesture?.from;
    this.gesture = null;
    if (!from || sameShape(from, this.target)) return;
    this.history.push(from);
    if (this.history.length > HISTORY) this.history.shift();
  }

  /** Value of a slider; the middle where the sides differ and none is named. */
  value(key: UnifiedSliderKey, side: SculptSide | null = null): number {
    const [left, right] = sliderSides(this.target.sliders, this.target.asymmetry, key);
    return side === "left" ? left : side === "right" ? right : (left + right) / 2;
  }

  /**
   * Set a slider within the current gesture. Mirrored, the other side moves as far, so sides that
   * already differ keep doing so.
   */
  set(key: UnifiedSliderKey, value: number, side: SculptSide, mirror: boolean): void {
    const to = clampSlider(Math.round(value));
    if (!isPairedSlider(key)) {
      this.target.sliders[key] = to;
      return;
    }
    const mine = side === "left" ? 0 : 1;
    const next = sliderSides(this.target.sliders, this.target.asymmetry, key);
    next[mine] = to;
    if (mirror) {
      const from = this.gesture?.from ?? this.target;
      const before = sliderSides(from.sliders, from.asymmetry, key);
      next[1 - mine] = clampSlider(before[1 - mine] + to - before[mine]);
    }
    setSliderSides(this.target, key, next[0], next[1]);
  }

  /** Give the named sliders, or all of them, the values they started with. */
  reset(keys: readonly UnifiedSliderKey[] = SCULPT_KEYS): void {
    this.begin("reset");
    for (const key of keys) {
      const [left, right] = sliderSides(this.start.sliders, this.start.asymmetry, key);
      if (isPairedSlider(key)) setSliderSides(this.target, key, left, right);
      else this.target.sliders[key] = this.start.sliders[key];
    }
    this.end();
  }

  undo(): boolean {
    this.end();
    const last = this.history.pop();
    if (last) this.show(last);
    return Boolean(last);
  }

  /** Drop all edits. */
  cancel(): void {
    this.gesture = null;
    this.history = [];
    this.show(this.start);
  }

  private show(shape: SculptShape): void {
    Object.assign(this.target, copyOf(shape));
  }
}
