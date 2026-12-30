<!--
  One -100 to +100 slider as a menu row: a centred track with a tick at 0, the value and a
  reset button. The screen handles the D-Pad; dragging goes through the range input.
-->
<template>
  <div class="slider-row" :class="{ 'slider-row--active': active, 'slider-row--set': value !== 0 }">
    <label class="slider-row__label" :for="id">{{ label }}</label>
    <span class="slider-row__track" :style="{ '--from': `${Math.min(at, 50)}%`, '--to': `${Math.max(at, 50)}%` }">
      <input
        :id="id"
        type="range"
        min="-100"
        max="100"
        step="1"
        :value="value"
        :data-slider="sliderKey"
        @input="emit('change', Number(($event.target as HTMLInputElement).value))"
        @change="emit('commit')"
      />
    </span>
    <output class="slider-row__value" :for="id">{{ shown }}</output>
    <button
      type="button"
      class="slider-row__reset"
      :disabled="value === 0"
      :aria-label="`Reset ${label} to 0`"
      title="Reset to 0"
      @mousedown.prevent
      @click.stop="emit('reset')"
    >
      0
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{ sliderKey: string; label: string; value: number; active: boolean }>();
const emit = defineEmits<{ change: [value: number]; commit: []; reset: [] }>();

const id = computed(() => `c2-slider-${props.sliderKey}`);
const at = computed(() => (props.value + 100) / 2);
const shown = computed(() => {
  const v = Math.round(props.value);
  return v > 0 ? `+${v}` : String(v);
});
</script>

<style scoped>
.slider-row {
  display: grid;
  grid-template-columns: 8.4rem minmax(0, 1fr) 2.7rem 1.6rem;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.35rem;
  padding: 0.22rem 0.7rem;
  background: var(--vpg-cfg-bar-idle);
  color: var(--vpg-cfg-text);
  font-family: var(--vpg-font-pixel);
  font-size: 0.86rem;
  letter-spacing: 0.06em;
  text-shadow: 1px 1px 0 rgba(7, 14, 34, 0.85);
}

.slider-row--active {
  background: var(--vpg-cfg-bar-active);
  color: var(--vpg-cfg-text-active);
  text-shadow: none;
}

.slider-row__label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* The thumb is 12px wide, so its middle travels from 6px to 100% - 6px. */
.slider-row__track {
  position: relative;
  height: 1.4rem;
  display: flex;
  align-items: center;
}

.slider-row__track::before {
  content: "";
  position: absolute;
  inset: calc(50% - 3px) 6px;
  background: linear-gradient(
    to right,
    rgba(10, 16, 36, 0.8) var(--from),
    var(--vpg-cfg-accent-lime) var(--from) var(--to),
    rgba(10, 16, 36, 0.8) var(--to)
  );
}

.slider-row__track::after {
  content: "";
  position: absolute;
  left: calc(50% - 1px);
  top: 2px;
  bottom: 2px;
  width: 2px;
  background: currentColor;
  opacity: 0.75;
}

.slider-row__track input {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  margin: 0;
  background: transparent;
  appearance: none;
  cursor: ew-resize;
}

.slider-row__track input::-webkit-slider-thumb {
  appearance: none;
  width: 12px;
  height: 1.1rem;
  border: 2px solid #0b1430;
  background: #ffffff;
}

.slider-row__track input::-moz-range-thumb {
  box-sizing: border-box;
  width: 12px;
  height: 1.1rem;
  border: 2px solid #0b1430;
  border-radius: 0;
  background: #ffffff;
}

.slider-row__track input:focus-visible {
  outline: 2px solid var(--vpg-cfg-frame-border);
}

.slider-row__value {
  text-align: right;
}

.slider-row__reset {
  padding: 0.1rem 0;
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.74rem;
  cursor: pointer;
}

.slider-row__reset:disabled {
  opacity: 0.3;
  cursor: default;
}
</style>
