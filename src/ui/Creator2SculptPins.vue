<!-- The pins of Face and Body Sculpt over the 3D stage. `Creator2Stage` says where they are on the model. -->
<template>
  <div v-if="sculpt.pinsShown && !sculpt.original" class="sculpt-pins" :style="box">
    <svg v-if="leaders.length" class="sculpt-links" width="100%" height="100%" aria-hidden="true">
      <g v-for="s in leaders" :key="s.pin.id">
        <line :x1="s.anchorX" :y1="s.anchorY" :x2="s.x" :y2="s.y" />
        <circle :cx="s.anchorX" :cy="s.anchorY" r="2" />
      </g>
    </svg>
    <button
      v-for="{ pin, x, y, anchorX } in visible"
      :key="pin.id"
      type="button"
      tabindex="-1"
      class="sculpt-pin"
      :class="{
        'sculpt-pin--region': pin.region === sculpt.region.id,
        'sculpt-pin--chosen': isChosen(pin),
        'sculpt-pin--dragging': sculpt.dragging === pin.id,
      }"
      :style="{ transform: `translate(${x}px, ${y}px)` }"
      :data-pin="pin.id"
      :data-anchor-x="anchorX"
      :aria-label="pinLabel(pin)"
      :title="pinLabel(pin)"
      @pointerdown.prevent="press($event, pin)"
      @pointermove="sculpt.dragPin($event.clientX, $event.clientY, $event.shiftKey)"
      @pointerup="sculpt.dropPin()"
      @pointercancel="sculpt.dropPin()"
      @lostpointercapture="sculpt.dropPin()"
      @wheel.prevent.stop="sculpt.pushPin(pin, $event.deltaY || $event.deltaX, $event.shiftKey)"
      @contextmenu.prevent
    >
      <span class="sculpt-pin__dot" aria-hidden="true" />
      <span class="sculpt-pin__tag" aria-hidden="true">{{ regionLabel(pin) }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { sculptRegion, spaceBodyPins, type SculptPin } from "@/content/creator2Sculpt";
import type { Creator2Sculpt } from "@/ui/useCreator2Sculpt";

const props = defineProps<{ sculpt: Creator2Sculpt; canvas: HTMLCanvasElement | null }>();

const visible = computed(() => {
  const points = props.sculpt.spots.filter((s) => s.visible || s.pin.id === props.sculpt.dragging);
  if (props.sculpt.mode === "body") return spaceBodyPins(points);
  return points.map((s) => {
    // A filled handle on the iris hides the very opening being edited.
    // Place the grip over the brow and stop its guide above the upper lid.
    const lift = props.sculpt.opening && s.pin.region === "eyes" ? 26 : 0;
    return { ...s, y: s.y - lift, anchorX: s.x, anchorY: s.y - lift * .4 };
  });
});
const leaders = computed(() => visible.value.filter((s) => Math.hypot(s.anchorX - s.x, s.anchorY - s.y) > 8));
/** The canvas does not fill the booth. Read again whenever the pins move, as they do when it is resized. */
const box = computed(() => {
  void props.sculpt.spots;
  const c = props.canvas;
  return c ? { left: `${c.offsetLeft}px`, top: `${c.offsetTop}px`, width: `${c.clientWidth}px`, height: `${c.clientHeight}px` } : {};
});

const regionLabel = (pin: SculptPin) => sculptRegion(pin.region).label;
const pinLabel = (pin: SculptPin) => `${regionLabel(pin)}${pin.side ? `, their ${pin.side}` : ""}`;

/** With mirror on, both pins of the region move. */
function isChosen(pin: SculptPin): boolean {
  const { region, oneSide, side } = props.sculpt;
  return pin.region === region.id && (!oneSide || pin.side === side);
}

function press(event: PointerEvent, pin: SculptPin): void {
  if (event.button !== 0) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  props.sculpt.pressPin(pin, event.clientX, event.clientY);
}
</script>

<style scoped>
.sculpt-pins {
  position: absolute;
  overflow: hidden;
  pointer-events: none;
  z-index: 2;
}

.sculpt-links {
  stroke: white;
  stroke-width: 1.5px;
  fill: #402c80;
  filter: drop-shadow(0 1px 2px #07051d);
}

.sculpt-pin {
  position: absolute;
  left: -15px;
  top: -15px;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  background: transparent;
  display: grid;
  place-items: center;
  cursor: grab;
  pointer-events: auto;
  touch-action: none;
}

.sculpt-pin--chosen {
  z-index: 1;
}

.sculpt-pin--dragging {
  cursor: grabbing;
}

.sculpt-pin__dot {
  width: 12px;
  height: 12px;
  border: 2px solid #ffffff;
  border-radius: 50%;
  background: rgba(64, 44, 128, 0.85);
  box-shadow: 0 0 0 1px rgba(8, 4, 24, 0.85), 0 1px 5px rgba(6, 4, 22, 0.9);
  transition: width 80ms ease, height 80ms ease;
}

.sculpt-pin:hover .sculpt-pin__dot,
.sculpt-pin--region .sculpt-pin__dot {
  background: #cca8ff;
}

.sculpt-pin.sculpt-pin--chosen .sculpt-pin__dot {
  width: 17px;
  height: 17px;
  background: var(--vpg-cfg-accent-lime);
  box-shadow: 0 0 0 1px rgba(8, 4, 24, 0.85), 0 0 12px rgba(182, 255, 116, 0.8);
}

.sculpt-pin__tag {
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  padding: 0.1rem 0.36rem;
  background: rgba(12, 8, 30, 0.88);
  border: 1px solid rgba(208, 172, 255, 0.45);
  color: #e6d4ff;
  font-family: var(--vpg-font-pixel);
  font-size: 0.68rem;
  letter-spacing: 0.06em;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
}

.sculpt-pin:hover .sculpt-pin__tag {
  opacity: 1;
}

.sculpt-pin.sculpt-pin--dragging .sculpt-pin__tag {
  opacity: 0;
}
</style>
