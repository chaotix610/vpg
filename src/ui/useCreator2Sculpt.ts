/**
 * Connects the sculpt editing session (`src/content/creator2Sculpt.ts`) to the stage and to
 * the editor screen: which region, side and view are shown, dragging pins, and the rows of its
 * panel for the controller.
 */

import { computed, reactive, ref, shallowRef, type ShallowRef } from "vue";
import {
  SCULPT_KEYS,
  BODY_SCULPT_KEYS,
  BODY_SCULPT_REGIONS,
  SCULPT_REGIONS,
  SculptSession,
  dragGain,
  dragSliders,
  sculptRegion,
  type SculptMode,
  type SculptPin,
  type SculptPinSpot,
  type SculptShape,
  type SculptSide,
  type SculptView,
} from "@/content/creator2Sculpt";
import { isPairedSlider, type UnifiedSliderKey } from "@/content/creator2Sliders";
import type { Creator2Stage } from "@/render/character/Creator2Stage";

/** Pixels a pin has to be dragged before it moves anything. */
const DRAG_START = 2;
/** Steps or wheel turns closer together than this are undone as one. */
const BURST_MS = 500;

export const SCULPT_VIEWS: ReadonlyArray<{ id: SculptView; label: string }> = [
  { id: "front", label: "FRONT" },
  { id: "three", label: "3/4" },
  { id: "profile", label: "PROFILE" },
];

export interface PinSpot extends SculptPinSpot {
  pin: SculptPin;
}

/** A row of the panel, top to bottom, for the controller. */
export interface SculptRow {
  id: string;
  step?: (delta: -1 | 1, held: boolean) => void;
  act?: () => void;
}

interface Editor {
  stage: ShallowRef<Creator2Stage | null>;
  /** The wrestler's sliders, which are edited in place. */
  shape: () => SculptShape | null;
  /** Show the sliders on the stage in the next frame. */
  refit: () => void;
  /** A change of this slider is finished. */
  commit: (key: UnifiedSliderKey) => void;
  cue: (name: "select" | "toggle" | "confirm" | "back" | "deny") => void;
  /** Leave the screen, keeping the edits or not. */
  close: (applied: boolean) => void;
}

export function useCreator2Sculpt(editor: Editor) {
  const session = shallowRef<SculptSession | null>(null);
  /** Counts changes of the session, which is not reactive itself. */
  const revision = ref(0);
  const mode = ref<SculptMode>("face");
  const title = computed(() => mode.value === "face" ? "Face" : "Body");
  const regions = computed(() => mode.value === "face" ? SCULPT_REGIONS : BODY_SCULPT_REGIONS);
  const pins = computed(() => regions.value.flatMap((r) => r.pins));
  const regionId = ref("nose");
  const side = ref<SculptSide>("left");
  const mirror = ref(true);
  const view = ref<SculptView | null>("front");
  const turn = ref(0);
  const pinsShown = ref(true);
  const gearHidden = ref(false);
  const original = ref(false);
  const more = ref(false);
  const opening = ref(false);
  const confirming = ref(false);
  const cursor = ref("region");
  const spots = shallowRef<PinSpot[]>([]);
  const dragging = ref<string | null>(null);

  const isOpen = computed(() => session.value !== null);
  const region = computed(() => sculptRegion(regionId.value));
  const sliders = computed(() => {
    const { main, more: extra } = region.value;
    const primary = opening.value ? extra : main;
    const secondary = opening.value ? main : extra;
    return more.value ? [...primary, ...secondary] : primary;
  });
  const extraCount = computed(() => opening.value ? region.value.main.length : region.value.more.length);
  const drag = computed(() => dragSliders(region.value, turn.value, opening.value));
  const oneSide = computed(() => region.value.split && !mirror.value);
  const canUndo = computed(() => revision.value >= 0 && Boolean(session.value?.canUndo));
  const dirty = computed(() => revision.value >= 0 && Boolean(session.value?.dirty));

  // ---------------------------------------------------------------- the session

  function open(kind: SculptMode): boolean {
    const shape = editor.shape();
    if (!shape || !editor.stage.value?.startSculpt(kind, onDraw)) return false;
    session.value = new SculptSession(shape);
    mode.value = kind;
    regionId.value = kind === "face" ? "nose" : "shoulders";
    side.value = "left";
    mirror.value = pinsShown.value = true;
    gearHidden.value = original.value = more.value = opening.value = confirming.value = false;
    cursor.value = "region";
    // The stage turns to the front by itself
    return true;
  }

  function close(applied: boolean): void {
    if (!session.value) return;
    finish();
    if (!applied) session.value.cancel();
    session.value = null;
    grip = null;
    dragging.value = null;
    spots.value = [];
    editor.stage.value?.stopSculpt();
    editor.refit();
    editor.cue(applied ? "confirm" : "back");
    editor.close(applied);
  }

  const apply = () => close(true);
  const cancel = () => close(false);

  /** BACK: asks first if there is anything to lose. */
  function back(): void {
    finish();
    if (confirming.value) {
      confirming.value = false;
      cursor.value = "region";
    } else if (dirty.value) {
      confirming.value = true;
      cursor.value = "apply";
    } else {
      cancel();
      return;
    }
    editor.cue("back");
  }

  /** The shape to draw: the edited one, or the original while that is compared. */
  const shown = (): SculptShape | null => (original.value ? session.value?.start ?? null : null);

  function changed(): void {
    revision.value += 1;
    original.value = false;
    editor.refit();
  }

  // ---------------------------------------------------------------- changing sliders

  let burst = 0;

  function begin(tag: string): void {
    window.clearTimeout(burst);
    session.value?.begin(tag);
  }

  function finish(): void {
    window.clearTimeout(burst);
    session.value?.end();
    revision.value += 1;
  }

  function finishSoon(): void {
    window.clearTimeout(burst);
    burst = window.setTimeout(finish, BURST_MS);
  }

  function value(key: UnifiedSliderKey): number {
    void revision.value;
    return session.value?.value(key, oneSide.value ? side.value : null) ?? 0;
  }

  /** Change a slider on the chosen side, and as much on the other one when mirrored. */
  function put(key: UnifiedSliderKey, to: number): void {
    const s = session.value;
    if (!s) return;
    const now = value(key);
    const from = s.value(key, side.value);
    s.set(key, oneSide.value ? to : from + to - now, side.value, mirror.value);
    changed();
  }

  function slide(key: UnifiedSliderKey, to: number): void {
    begin(`slide ${key}`);
    put(key, to);
  }

  function slid(key: UnifiedSliderKey): void {
    finish();
    editor.commit(key);
  }

  function step(key: UnifiedSliderKey, delta: number): void {
    const before = value(key);
    begin(`step ${key} ${side.value}`);
    put(key, before + delta);
    finishSoon();
    editor.commit(key);
    if (value(key) !== before) editor.cue("select");
  }

  /** One slider to 0, on both sides unless one of them is being edited. */
  function zero(key: UnifiedSliderKey): void {
    const s = session.value;
    if (!s) return;
    finish();
    begin("zero");
    for (const at of oneSide.value ? [side.value] : (["left", "right"] as const)) s.set(key, 0, at, false);
    changed();
    slid(key);
    editor.cue("toggle");
  }

  function undo(): void {
    if (!session.value) return;
    finish();
    editor.cue(session.value.undo() ? "back" : "deny");
    changed();
    editor.commit("neckHeight");
  }

  function reset(all: boolean): void {
    finish();
    const keys = mode.value === "face" ? SCULPT_KEYS : BODY_SCULPT_KEYS;
    session.value?.reset(all ? keys : [...region.value.main, ...region.value.more].map((s) => s.key));
    changed();
    editor.commit("neckHeight");
    editor.cue("toggle");
  }

  // ---------------------------------------------------------------- what is shown

  function setView(to: SculptView): void {
    editor.stage.value?.setSculptView(to, side.value);
    editor.cue("toggle");
  }

  function cycleView(): void {
    const at = SCULPT_VIEWS.findIndex((v) => v.id === view.value);
    setView(SCULPT_VIEWS[(at + 1) % SCULPT_VIEWS.length].id);
  }

  function setSide(to: SculptSide): void {
    side.value = to;
    // From the side, only the near half of the model can be seen
    if (view.value && view.value !== "front") editor.stage.value?.setSculptView(view.value, to);
    editor.cue("toggle");
  }

  function setMirror(on: boolean): void {
    if (!region.value.split) return;
    finish();
    mirror.value = on;
    editor.cue("toggle");
  }

  function setRegion(id: string): void {
    finish();
    if (id !== regionId.value) more.value = opening.value = false;
    regionId.value = id;
  }

  function toggleOpening(): void {
    if (regionId.value !== "eyes") return;
    finish();
    opening.value = !opening.value;
    more.value = false;
    editor.cue("toggle");
  }

  function stepRegion(delta: -1 | 1): void {
    const n = regions.value.length;
    const at = regions.value.findIndex((r) => r.id === regionId.value);
    setRegion(regions.value[(at + delta + n) % n].id);
    editor.cue("select");
  }

  function toggleOriginal(): void {
    finish();
    original.value = !original.value;
    editor.refit();
    editor.cue("toggle");
  }

  function toggleGear(): void {
    gearHidden.value = !gearHidden.value;
    editor.stage.value?.setSculptGear(gearHidden.value);
    editor.cue("toggle");
  }

  function togglePins(): void {
    pinsShown.value = !pinsShown.value;
    editor.cue("toggle");
  }

  // ---------------------------------------------------------------- pins

  function onDraw(): void {
    const stage = editor.stage.value;
    if (!stage || !session.value) return;
    view.value = stage.sculptView;
    turn.value = stage.sculptTurn;
    const next = stage.projectPins(pins.value);
    if (next) spots.value = next.map((s, i) => ({ ...s, pin: pins.value[i] }));
  }

  interface Grip {
    key: UnifiedSliderKey;
    /** Pixels the pin moves along the pointer's axis at +100. */
    pull: number;
    fallback: 1 | -1;
    /** Exact value, which the slider rounds. */
    at: number;
  }
  let grip: { pin: SculptPin; x: number; y: number; moving: boolean; across: Grip; up: Grip } | null = null;

  function choosePin(pin: SculptPin): void {
    setRegion(pin.region);
    if (pin.side) side.value = pin.side;
    cursor.value = "region";
  }

  function pressPin(pin: SculptPin, x: number, y: number): void {
    const stage = editor.stage.value;
    if (!stage || !session.value || grip || confirming.value) return;
    choosePin(pin);
    const { across, up } = drag.value;
    const canvasSide = spots.value.find((s) => s.pin === pin);
    const middle = spots.value.reduce((sum, s) => sum + s.x, 0) / Math.max(1, spots.value.length);
    const hold = (key: UnifiedSliderKey, axis: "x" | "y", fallback: 1 | -1): Grip => ({
      key,
      pull: stage.sculptPull(pin, key)[axis],
      fallback,
      at: value(key),
    });
    dragging.value = pin.id;
    grip = {
      pin,
      x,
      y,
      moving: false,
      across: hold(across.key, "x", !pin.side || !canvasSide || canvasSide.x >= middle ? 1 : -1),
      up: hold(up.key, "y", -1),
    };
  }

  function dragPin(x: number, y: number, fine: boolean): void {
    if (!grip) return;
    const [dx, dy] = [x - grip.x, y - grip.y];
    if (!grip.moving) {
      if (Math.hypot(dx, dy) < DRAG_START) return;
      grip.moving = true;
      begin("drag");
    }
    [grip.x, grip.y] = [x, y];
    for (const [g, by] of [[grip.across, dx], [grip.up, dy]] as const) {
      if (!by) continue;
      g.at = Math.min(100, Math.max(-100, g.at + by * dragGain(g.pull, g.fallback, fine)));
      put(g.key, Math.round(g.at));
    }
  }

  function dropPin(): void {
    if (!grip) return;
    const { moving, across, up } = grip;
    grip = null;
    dragging.value = null;
    if (!moving) return;
    finish();
    editor.commit(across.key);
    editor.commit(up.key);
  }

  /** The wheel over a pin pushes it in and pulls it out, whatever the view. */
  function pushPin(pin: SculptPin, delta: number, fine: boolean): void {
    if (grip || !delta || confirming.value) return;
    if (pin.region !== regionId.value || (oneSide.value && pin.side !== side.value)) choosePin(pin);
    const { key } = region.value.drag.depth;
    begin(`wheel ${pin.id}`);
    put(key, value(key) - Math.sign(delta) * (fine ? 1 : 4));
    finishSoon();
  }

  // ---------------------------------------------------------------- rows for the controller

  const rows = computed<SculptRow[]>(() => {
    const done: SculptRow[] = [
      { id: "apply", act: apply },
      { id: "cancel", act: cancel },
    ];
    if (confirming.value) return [...done, { id: "keep", act: back }];
    const flip = () => setSide(side.value === "left" ? "right" : "left");
    const toggleMirror = () => setMirror(!mirror.value);
    return [
      { id: "region", step: stepRegion },
      ...(region.value.id === "eyes" ? [{ id: "opening", act: toggleOpening, step: toggleOpening }] : []),
      ...(region.value.split ? [{ id: "mirror", step: toggleMirror, act: toggleMirror }] : []),
      ...(oneSide.value ? [{ id: "side", step: flip, act: flip }] : []),
      ...sliders.value.map(({ key }): SculptRow => ({
        id: key,
        step: (delta, held) => step(key, delta * (held ? 4 : 1)),
        act: () => zero(key),
      })),
      ...(region.value.more.length ? [{ id: "more", act: () => void (more.value = !more.value) }] : []),
      { id: "original", act: toggleOriginal },
      { id: "undo", act: undo },
      { id: "reset", act: () => reset(false) },
      { id: "resetAll", act: () => reset(true) },
      ...done,
    ];
  });

  function moveCursor(delta: -1 | 1): void {
    const n = rows.value.length;
    const at = rows.value.findIndex((r) => r.id === cursor.value);
    cursor.value = rows.value[at < 0 ? 0 : (at + delta + n) % n].id;
  }

  const currentRow = () => rows.value.find((r) => r.id === cursor.value);

  function dispose(): void {
    window.clearTimeout(burst);
    grip = null;
    session.value = null;
  }

  return reactive({
    isOpen, mode, title, regions, region, side, mirror, view, turn, pinsShown, gearHidden, original, more, confirming, cursor, spots, dragging,
    sliders, drag, oneSide, canUndo, dirty, opening, extraCount, toggleOpening,
    open, apply, cancel, back, shown, dispose,
    value, slide, slid, zero, undo, reset,
    setView, cycleView, setSide, setMirror, setRegion, stepRegion, toggleOriginal, toggleGear, togglePins,
    pressPin, dragPin, dropPin, pushPin,
    rows, moveCursor, currentRow,
    paired: isPairedSlider,
  });
}

export type Creator2Sculpt = ReturnType<typeof useCreator2Sculpt>;
