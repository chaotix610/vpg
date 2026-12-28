<!--
  Test Room (Settings → Test Room): a walled room with two wrestlers from the
  character creators, one on the player's pad and one idle, for trying out
  gameplay. This screen chooses who is in the room; the rules are in
  `src/sim/testRoom.ts`. MainMenu loads it on demand, as it brings in Babylon.
-->
<template>
  <main class="test-room" aria-label="Test Room" :data-ready="ready">
    <canvas ref="canvas" class="test-room__canvas" />

    <template v-if="ready">
      <dl class="readout">
        <template v-for="line in readout" :key="line.id">
          <dt>{{ line.title }}</dt>
          <dd :data-fighter="line.id" :data-motion="line.motion" :data-x="line.x" :data-z="line.z">
            {{ line.motionLabel }} &middot; {{ line.x }}, {{ line.z }} &middot; {{ line.facing }}&deg;
          </dd>
        </template>
        <dt>Distance</dt>
        <dd>{{ distance }} m</dd>
      </dl>

      <ConfigMenuBar v-if="!menuOpen" variant="back" class="menu-button" @click="openMenu">Menu</ConfigMenuBar>

      <section v-else ref="menu" class="menu" aria-label="Test Room menu">
        <div
          v-for="(row, index) in rows"
          :key="row.id"
          class="row"
          :class="{ 'row--active': index === cursor, 'row--gap': row.gap }"
          @mouseenter="cursor = index"
        >
          <template v-if="row.options">
            <label class="row__label" :for="`test-room-${row.id}`">{{ row.label }}</label>
            <button type="button" tabindex="-1" :aria-label="`Previous: ${row.label}`" @click="step(row, -1)">&#9664;</button>
            <select :id="`test-room-${row.id}`" :value="row.value" @change="pick(row, $event)" @focus="cursor = index">
              <option v-for="option in row.options" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
            <button type="button" tabindex="-1" :aria-label="`Next: ${row.label}`" @click="step(row, 1)">&#9654;</button>
          </template>
          <button v-else type="button" class="row__action" @focus="cursor = index" @click="row.run?.()">{{ row.label }}</button>
        </div>
      </section>

      <p v-if="!menuOpen" class="keys">
        Move <kbd v-for="key in moveKeys" :key="key">{{ key }}</kbd> &middot; Run <kbd>{{ keyFor("cDown") }}</kbd>
        &middot; Menu <kbd>{{ keyFor("start") }}</kbd> &middot; Drag to look around, scroll to zoom
      </p>
      <ConfigControllerBar :hints="menuOpen ? MENU_HINTS : PLAY_HINTS" />
    </template>

    <p v-if="message" class="message" :class="{ 'message--error': failed }" role="status">{{ message }}</p>
    <ConfigMenuBar v-if="failed && !ready" variant="back" class="menu-button" @click="exit">Back</ConfigMenuBar>
  </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { playMenuCue } from "@/audio/menuAudio";
import { TestRoomGame } from "@/app/testRoomGame";
import type { WrestlerSummary } from "@/content/characterLook";
import { describeBinding, keysForControl, type PadControl } from "@/input/controls";
import { PadState } from "@/input/PadState";
import {
  bindingForPointer,
  eventCode,
  isMenuDown,
  isMenuUp,
  pollGamepadBindings,
  virtualInputForBinding,
} from "@/input/VirtualController";
import { loadFighterChoices, saveFighterChoices, type FighterChoice, type FighterChoices } from "@/save/testRoomStore";
import type { Motion } from "@/sim/movement/standing";
import { FIGHTER_IDS, type FighterId, type TestRoomState } from "@/sim/testRoom";
import { ConfigControllerBar, ConfigMenuBar } from "@/ui/configuration-menus";
import type { ControllerHintItem } from "@/ui/controllerIcons";

const emit = defineEmits<{ back: [] }>();

const PLAY_HINTS: readonly ControllerHintItem[] = [
  { icons: ["dPad"], label: "MOVE" },
  { icons: ["c"], label: "DOWN: RUN" },
  { icons: ["start"], label: "MENU" },
];
const MENU_HINTS: readonly ControllerHintItem[] = [
  { icons: ["dPad"], label: "CHOOSE / CHANGE" },
  { icons: ["a"], label: "SELECT" },
  { icons: ["b"], label: "CLOSE" },
];
const TITLES: Record<FighterId, string> = { player: "You", opponent: "Opponent" };
const MOTION_LABELS: Record<Motion, string> = {
  stand: "Standing",
  walkForward: "Walking forward",
  walkBackward: "Walking backward",
  walkLeft: "Walking left",
  walkRight: "Walking right",
  run: "Running",
};

const canvas = ref<HTMLCanvasElement | null>(null);
const menu = ref<HTMLElement | null>(null);
const ready = ref(false);
const failed = ref(false);
const message = ref("Loading Test Room…");
const menuOpen = ref(false);
const cursor = ref(0);
const roster = ref<readonly WrestlerSummary[]>([]);
const facesPlayer = ref(true);
/** The game state as of the last readout. It changes 30 times a second, which is more than anyone can read. */
const shown = ref<TestRoomState | null>(null);
const choices = reactive<FighterChoices>({
  player: { wrestlerId: "", costume: 0, hd: true },
  opponent: { wrestlerId: "", costume: 0, hd: true },
});

const pad = new PadState();
let game: TestRoomGame | null = null;
let disposed = false;
let stopGamepad: (() => void) | null = null;
let readoutTimer = 0;

// ------------------------------------------------------------------ readout

const readout = computed(() =>
  FIGHTER_IDS.flatMap((id) => {
    const fighter = shown.value?.[id];
    if (!fighter) return [];
    return [{
      id,
      title: nameOf(choices[id].wrestlerId),
      motion: fighter.motion,
      motionLabel: MOTION_LABELS[fighter.motion],
      x: fighter.position.x.toFixed(2),
      z: fighter.position.z.toFixed(2),
      facing: Math.round(((fighter.facing * 180) / Math.PI + 360) % 360) % 360,
    }];
  }),
);

const distance = computed(() => {
  if (!shown.value) return "";
  const { player, opponent } = shown.value;
  return Math.hypot(player.position.x - opponent.position.x, player.position.z - opponent.position.z).toFixed(2);
});

function nameOf(wrestlerId: string): string {
  return roster.value.find((entry) => entry.id === wrestlerId)?.fullName ?? wrestlerId;
}

function keyFor(control: PadControl): string {
  const [binding] = keysForControl(control);
  return binding ? describeBinding(binding) : "unbound";
}

const moveKeys = [...new Set((["dpadUp", "dpadDown", "dpadLeft", "dpadRight"] as const).map(keyFor))];

// ------------------------------------------------------------------ menu

interface Row {
  id: string;
  label: string;
  gap?: boolean;
  options?: { value: string; label: string }[];
  value?: string;
  set?: (value: string) => void;
  run?: () => void;
}

const wrestlerOptions = computed(() =>
  roster.value.map((entry) => ({
    value: entry.id,
    label: `${entry.fullName}${entry.custom ? " (custom)" : entry.edited ? " (edited)" : ""}`,
  })),
);

function fighterRows(id: FighterId): Row[] {
  const choice = choices[id];
  const costumes = roster.value.find((entry) => entry.id === choice.wrestlerId)?.costumeCount ?? 1;
  return [
    {
      id: `${id}-wrestler`, label: TITLES[id], gap: id === "opponent",
      options: wrestlerOptions.value, value: choice.wrestlerId,
      set: (wrestlerId) => change(id, { wrestlerId, costume: 0 }),
    },
    {
      id: `${id}-costume`, label: "Costume",
      options: Array.from({ length: costumes }, (_, index) => ({ value: String(index), label: `Costume ${index + 1}` })),
      value: String(choice.costume),
      set: (costume) => change(id, { costume: Number(costume) }),
    },
    {
      id: `${id}-model`, label: "Model",
      options: [{ value: "hd", label: "HD Creator" }, { value: "classic", label: "Character Creator" }],
      value: choice.hd ? "hd" : "classic",
      set: (model) => change(id, { hd: model === "hd" }),
    },
  ];
}

const rows = computed<Row[]>(() => [
  ...fighterRows("player"),
  ...fighterRows("opponent"),
  {
    id: "faces-player", label: "Turns to you",
    options: [{ value: "on", label: "On" }, { value: "off", label: "Off" }],
    value: facesPlayer.value ? "on" : "off",
    set: (value) => {
      facesPlayer.value = value === "on";
      game?.setFacesOther("opponent", facesPlayer.value);
    },
  },
  { id: "reset", label: "Reset positions", gap: true, run: () => { game?.reset(); closeMenu(); } },
  { id: "close", label: "Back to the room", run: closeMenu },
  { id: "exit", label: "Exit to Settings", run: exit },
]);

function pick(row: Row, event: Event): void {
  const select = event.target as HTMLSelectElement;
  row.set?.(select.value);
  playMenuCue("select");
}

function step(row: Row, delta: number): void {
  if (!row.options?.length) return;
  const at = row.options.findIndex((option) => option.value === row.value);
  row.set?.(row.options[(at + delta + row.options.length) % row.options.length].value);
  playMenuCue("move");
}

function moveCursor(delta: number): void {
  cursor.value = (cursor.value + delta + rows.value.length) % rows.value.length;
  playMenuCue("move");
  void focusRow();
}

async function focusRow(): Promise<void> {
  await nextTick();
  menu.value?.querySelectorAll<HTMLElement>(".row")[cursor.value]
    ?.querySelector<HTMLElement>("select, .row__action")?.focus();
}

function openMenu(): void {
  // The wrestler stops when the menu takes over the pad.
  pad.clear();
  menuOpen.value = true;
  cursor.value = 0;
  playMenuCue("select");
  void focusRow();
}

function closeMenu(): void {
  menuOpen.value = false;
  playMenuCue("back");
}

function exit(): void {
  playMenuCue("back");
  emit("back");
}

// ------------------------------------------------------------------ wrestlers

function change(id: FighterId, values: Partial<FighterChoice>): void {
  Object.assign(choices[id], values);
  saveFighterChoices(choices);
  void dress(id);
}

async function dress(id: FighterId): Promise<void> {
  if (!game) return;
  const name = nameOf(choices[id].wrestlerId);
  try {
    const problems = await game.choose(id, { ...choices[id] });
    if (disposed || !problems) return;
    failed.value = false;
    message.value = "";
    if (problems.length) console.warn(`[vpg] ${name} in the Test Room: ${problems.join("; ")}`);
  } catch (error) {
    if (disposed) return;
    failed.value = true;
    message.value = `Could not load ${name}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** The newest created wrestler is most likely the one to be tested. */
function defaultChoices(): FighterChoices {
  const has = (id: string) => roster.value.some((entry) => entry.id === id);
  const first = roster.value[0]?.id ?? "";
  const created = roster.value.filter((entry) => entry.custom).at(-1)?.id;
  return {
    player: { wrestlerId: created ?? (has("the-rock") ? "the-rock" : first), costume: 0, hd: true },
    opponent: { wrestlerId: has("steve-austin") ? "steve-austin" : first, costume: 0, hd: true },
  };
}

// ------------------------------------------------------------------ input

/** Returns whether the input was used, so the browser should not act on it too. */
function press(binding: string, repeat = false): boolean {
  const input = virtualInputForBinding(binding);
  if (!input || !ready.value) return false;
  if (!menuOpen.value) {
    if (input === "start") {
      if (!repeat) openMenu();
    } else {
      pad.press(binding);
    }
    return true;
  }
  const row = rows.value[cursor.value];
  if (isMenuUp(input)) moveCursor(-1);
  else if (isMenuDown(input)) moveCursor(1);
  else if (input === "left" || input === "stickLeft") step(row, -1);
  else if (input === "right" || input === "stickRight") step(row, 1);
  else if (repeat) return true;
  else if (input === "a") row.run?.();
  else if (input === "b" || input === "start") closeMenu();
  return true;
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (press(eventCode(event), event.repeat)) event.preventDefault();
}

function onKeyUp(event: KeyboardEvent): void {
  pad.release(eventCode(event));
}

function onPointerDown(event: PointerEvent): void {
  const binding = bindingForPointer(event);
  if (binding && event.target === canvas.value) press(binding);
}

function onPointerUp(event: PointerEvent): void {
  const binding = bindingForPointer(event);
  if (binding) pad.release(binding);
}

function onBlur(): void {
  pad.clear();
}

onMounted(async () => {
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("blur", onBlur);
  stopGamepad = pollGamepadBindings((binding) => press(binding), { onRelease: (binding) => pad.release(binding) });

  try {
    const created = await TestRoomGame.create(canvas.value!, pad);
    if (disposed) return created.dispose();
    game = created;
    roster.value = created.roster;
    Object.assign(choices, loadFighterChoices(defaultChoices(), (id) => created.roster.some((entry) => entry.id === id)));
    await Promise.all(FIGHTER_IDS.map(dress));
    if (disposed) return;
    shown.value = created.state;
    readoutTimer = window.setInterval(() => (shown.value = created.state), 100);
    ready.value = true;
  } catch (error) {
    if (disposed) return;
    failed.value = true;
    message.value = `Could not open the Test Room: ${error instanceof Error ? error.message : String(error)}`;
  }
});

onBeforeUnmount(() => {
  disposed = true;
  window.removeEventListener("keydown", onKeyDown);
  window.removeEventListener("keyup", onKeyUp);
  window.removeEventListener("pointerdown", onPointerDown);
  window.removeEventListener("pointerup", onPointerUp);
  window.removeEventListener("blur", onBlur);
  stopGamepad?.();
  window.clearInterval(readoutTimer);
  game?.dispose();
  game = null;
});
</script>

<style scoped>
.test-room {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: #0b0e14;
  color: var(--vpg-cfg-text);
  font-family: var(--vpg-font-pixel);
  letter-spacing: 0.05em;
}

.test-room__canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  outline: none;
  touch-action: none;
}

.readout {
  position: absolute;
  top: 0.85rem;
  left: 0.95rem;
  display: grid;
  grid-template-columns: auto auto;
  gap: 0.18rem 0.65rem;
  margin: 0;
  padding: 0.5rem 0.75rem;
  background: var(--vpg-cfg-panel-bg);
  border-left: 3px solid var(--vpg-cfg-accent-lime);
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
  text-transform: uppercase;
  pointer-events: none;
}

.readout dt {
  color: var(--vpg-cfg-accent-lime);
}

.readout dd {
  margin: 0;
}

.menu-button {
  position: absolute;
  top: 0.85rem;
  right: 0;
  margin-top: 0;
}

.menu {
  position: absolute;
  top: 0.85rem;
  right: 0.95rem;
  width: min(25rem, calc(100vw - 1.9rem));
  max-height: calc(100% - 4rem);
  overflow-y: auto;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 0.28rem;
  padding: 0.75rem;
  background: var(--vpg-cfg-panel-bg);
  border: 3px solid var(--vpg-cfg-frame-border);
}

.row {
  display: grid;
  grid-template-columns: 7.2rem 1.9rem minmax(0, 1fr) 1.9rem;
  align-items: center;
  min-height: 2.2rem;
  flex-shrink: 0;
  background: var(--vpg-cfg-bar-idle);
  font-size: 0.86rem;
  text-transform: uppercase;
}

.row--gap {
  margin-top: 0.7rem;
}

.row--active {
  background: var(--vpg-cfg-bar-active);
  color: var(--vpg-cfg-text-active);
}

.row__label {
  padding-left: 0.7rem;
}

.row button,
.row select {
  height: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: inherit;
  font: inherit;
  letter-spacing: inherit;
  text-transform: inherit;
  cursor: pointer;
}

.row select {
  text-align: center;
  text-overflow: ellipsis;
}

.row option {
  background: var(--vpg-cfg-modal-bg);
  color: var(--vpg-cfg-text);
}

.row .row__action {
  grid-column: 1 / -1;
}

.keys {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 2.6rem;
  margin: 0;
  font-size: 0.8rem;
  text-align: center;
  text-transform: uppercase;
  text-shadow: 1px 1px 0 rgba(5, 8, 18, 0.92);
  pointer-events: none;
}

kbd {
  margin: 0 0.08rem;
  padding: 0.08rem 0.34rem;
  border: 1px solid rgba(204, 168, 255, 0.55);
  background: rgba(16, 22, 52, 0.88);
  font: inherit;
}

.message {
  position: absolute;
  top: 45%;
  left: 50%;
  transform: translateX(-50%);
  margin: 0;
  padding: 0.55rem 1.15rem;
  background: var(--vpg-cfg-modal-bg);
  border: 3px solid var(--vpg-cfg-frame-border);
  color: var(--vpg-cfg-accent-lime);
  text-transform: uppercase;
}

.message--error {
  border-color: var(--vpg-cfg-accent-danger);
  color: #ffb4be;
}
</style>
