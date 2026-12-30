<!--
  Retro console -100 to +100 slider row styled after the VPG Parameters page
  (ConfigParamSlider): a ConfigMenuBar header (cobalt-blue -> luminous lavender
  when active) paired with a crisp white horizontal rail, a subtle center 0 tick,
  and a white rounded capsule knob displaying the live value in VPG pixel font.
-->
<template>
  <div
    class="cfg-param-slider"
    :class="{ 'cfg-param-slider--active': active, 'cfg-param-slider--set': value !== 0 }"
  >
    <div class="cfg-param-slider__head">
      <ConfigMenuBar
        variant="category"
        :active="active"
        class="cfg-param-slider__bar"
        @click="emit('reset')"
      >
        <span class="cfg-param-slider__label">{{ label }}</span>
        <span
          v-if="value !== 0"
          class="cfg-param-slider__reset-pill"
          title="Click header to reset to 0"
        >
          RESET 0
        </span>
      </ConfigMenuBar>
    </div>

    <div class="cfg-param-slider__track-wrap">
      <div class="cfg-param-slider__rail">
        <div class="cfg-param-slider__line" />
        <span class="cfg-param-slider__zero-tick" aria-hidden="true" />
        <span
          class="cfg-param-slider__knob"
          :style="{ left: `${knobPercent}%` }"
          aria-hidden="true"
        >
          {{ shown }}
        </span>
        <input
          :id="id"
          type="range"
          class="cfg-param-slider__input"
          :aria-label="label"
          min="-100"
          max="100"
          step="1"
          :value="value"
          :data-slider="sliderKey"
          @input="onRangeInput"
          @change="emit('commit')"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import ConfigMenuBar from "@/ui/configuration-menus/ConfigMenuBar.vue";

const props = defineProps<{ sliderKey: string; label: string; value: number; active: boolean }>();
const emit = defineEmits<{ change: [value: number]; commit: []; reset: [] }>();

const id = computed(() => `c2-slider-${props.sliderKey}`);
const knobPercent = computed(() => {
  const clamped = Math.min(100, Math.max(-100, props.value));
  const frac = (clamped + 100) / 200;
  // Inset 12%..88% so the white line remains visible past the capsule at -100 and +100 (matching ConfigParamSlider).
  return 12 + frac * 76;
});
const shown = computed(() => {
  const v = Math.round(props.value);
  return v > 0 ? `+${v}` : String(v);
});

function onRangeInput(event: Event): void {
  const next = Number((event.target as HTMLInputElement).value);
  if (Number.isFinite(next) && next !== props.value) {
    emit("change", next);
  }
}
</script>

<style scoped>
.cfg-param-slider {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.35rem;
  pointer-events: auto;
}

.cfg-param-slider__head {
  display: flex;
  align-items: stretch;
}

.cfg-param-slider__bar {
  width: 100%;
  min-height: clamp(2.05rem, 4.2vh, 2.55rem);
  justify-content: space-between;
  padding-inline: 0.85rem;
}

.cfg-param-slider__label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cfg-param-slider__reset-pill {
  flex: none;
  margin-left: 0.5rem;
  padding: 0.08rem 0.36rem;
  border: 1px solid currentColor;
  font-size: 0.66rem;
  letter-spacing: 0.08em;
  opacity: 0.78;
}

.cfg-param-slider__track-wrap {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 2.15rem;
  padding: 0 7%;
  cursor: pointer;
}

.cfg-param-slider__rail {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
}

.cfg-param-slider__line {
  width: 100%;
  height: 4px;
  border-radius: 2px;
  background: #ffffff;
  box-shadow: 0 1px 6px rgba(6, 4, 22, 0.85);
}

.cfg-param-slider__zero-tick {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 2px;
  height: 12px;
  transform: translate(-50%, -50%);
  background: rgba(255, 255, 255, 0.7);
  box-shadow: 0 1px 4px rgba(6, 4, 22, 0.8);
  pointer-events: none;
}

.cfg-param-slider__knob {
  position: absolute;
  top: 50%;
  transform: translate(-50%, -50%);
  min-width: 2.4rem;
  height: 1.98rem;
  padding: 0 0.42rem;
  border-radius: 999px;
  background: #ffffff;
  color: #0e071a;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--vpg-font-pixel);
  font-size: 0.94rem;
  font-weight: 400;
  line-height: 1;
  -webkit-font-smoothing: none;
  box-shadow: 0 2px 8px rgba(6, 4, 22, 0.8);
  transition: transform 80ms ease, background 80ms ease, box-shadow 80ms ease;
  pointer-events: none;
}

.cfg-param-slider--active .cfg-param-slider__line {
  background: #f0e4ff;
  box-shadow: 0 0 10px rgba(204, 168, 255, 0.75);
}

.cfg-param-slider--active .cfg-param-slider__knob {
  background: #ffffff;
  transform: translate(-50%, -50%) scale(1.08);
  box-shadow: 0 0 0 2px #cca8ff, 0 0 14px rgba(204, 168, 255, 0.85);
}

.cfg-param-slider__input {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 12%;
  width: 76%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: ew-resize;
}

.cfg-param-slider__input:focus-visible ~ .cfg-param-slider__knob {
  outline: 2px solid var(--vpg-cfg-frame-border);
}
</style>
