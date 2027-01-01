<!-- The menu rail of Face and Body Sculpt: regions, sides, sliders and the edits as a whole. -->
<template>
  <section class="sculpt-panel" :aria-label="`${sculpt.title} Sculpt`">
    <div ref="scroller" class="sculpt-panel__scroll">
      <div
        class="sculpt-regions"
        role="group"
        :aria-label="`${sculpt.title} region`"
        :class="{ 'sculpt-regions--active': at('region') }"
        :data-row-active="at('region')"
      >
        <button
          v-for="r in sculpt.regions"
          :key="r.id"
          type="button"
          class="sculpt-btn"
          :aria-pressed="r.id === sculpt.region.id"
          :data-region="r.id"
          @click="choose('region', () => sculpt.setRegion(r.id))"
        >
          {{ r.label }}
        </button>
      </div>

      <div
        v-if="sculpt.region.id === 'eyes'"
        class="sculpt-pair sculpt-pair--eye"
        role="group"
        aria-label="Eye pin controls"
        :class="{ 'sculpt-regions--active': at('opening') }"
        :data-row-active="at('opening')"
      >
        <button
          v-for="opening in [false, true]"
          :key="String(opening)"
          type="button"
          class="sculpt-btn"
          :aria-pressed="sculpt.opening === opening"
          @click="choose('opening', () => { if (sculpt.opening !== opening) sculpt.toggleOpening(); })"
        >
          {{ opening ? "LID OPENING" : "EYE POSITION" }}
        </button>
      </div>

      <div class="sculpt-sides">
        <button
          v-if="sculpt.region.split"
          type="button"
          class="sculpt-btn"
          :class="{ 'sculpt-btn--active': at('mirror') }"
          :aria-pressed="sculpt.mirror"
          :data-row-active="at('mirror')"
          data-sculpt="mirror"
          @click="choose('mirror', () => sculpt.setMirror(!sculpt.mirror))"
        >
          MIRROR {{ sculpt.mirror ? "ON" : "OFF" }}
        </button>
        <span v-else class="sculpt-note">BOTH SIDES MOVE TOGETHER</span>
        <div
          v-if="sculpt.oneSide"
          class="sculpt-pair"
          role="group"
          aria-label="Side to edit"
          :class="{ 'sculpt-regions--active': at('side') }"
          :data-row-active="at('side')"
        >
          <button
            v-for="s in SIDES"
            :key="s.id"
            type="button"
            class="sculpt-btn"
            :aria-pressed="sculpt.side === s.id"
            :data-side="s.id"
            @click="choose('side', () => sculpt.setSide(s.id))"
          >
            {{ s.label }}
          </button>
        </div>
      </div>

      <Creator2SliderRow
        v-for="s in sculpt.sliders"
        :key="s.key"
        :slider-key="s.key"
        :label="s.key === 'height' ? 'OVERALL HEIGHT' : `${sculpt.region.label} ${s.label}${sculpt.oneSide && !sculpt.paired(s.key) ? ' (BOTH)' : ''}`"
        :value="sculpt.value(s.key)"
        :active="at(s.key)"
        :data-row-active="at(s.key)"
        @mouseenter="hover(s.key)"
        @pointerdown="sculpt.cursor = s.key"
        @change="sculpt.slide(s.key, $event)"
        @commit="sculpt.slid(s.key)"
        @reset="sculpt.zero(s.key)"
      />
      <button
        v-if="sculpt.extraCount"
        type="button"
        class="sculpt-btn"
        :class="{ 'sculpt-btn--active': at('more') }"
        :aria-expanded="sculpt.more"
        :data-row-active="at('more')"
        data-sculpt="more"
        @click="choose('more', () => (sculpt.more = !sculpt.more))"
      >
        {{ sculpt.more ? "FEWER SLIDERS" : `${sculpt.extraCount} MORE SLIDERS` }}
      </button>
    </div>

    <div v-if="sculpt.confirming" class="sculpt-foot" role="alertdialog" :aria-label="`Unsaved ${sculpt.mode} changes`">
      <p class="sculpt-ask">KEEP THE CHANGES TO THIS {{ sculpt.title.toUpperCase() }}?</p>
      <div class="sculpt-foot__row">
        <ConfigMenuBar variant="category" :active="at('apply')" data-sculpt="apply" @click="sculpt.apply()">APPLY</ConfigMenuBar>
        <ConfigMenuBar variant="category" danger :active="at('cancel')" data-sculpt="cancel" @click="sculpt.cancel()">DISCARD</ConfigMenuBar>
      </div>
      <ConfigMenuBar variant="category" :active="at('keep')" data-sculpt="keep" @click="sculpt.back()">KEEP EDITING</ConfigMenuBar>
    </div>
    <div v-else class="sculpt-foot">
      <div class="sculpt-foot__row">
        <button
          v-for="t in tools"
          :key="t.id"
          type="button"
          class="sculpt-btn"
          :class="{ 'sculpt-btn--active': at(t.id) }"
          :aria-pressed="t.pressed"
          :disabled="t.disabled"
          :title="t.title"
          :data-sculpt="t.id"
          @click="choose(t.id, t.act)"
        >
          {{ t.label }}
        </button>
      </div>
      <div class="sculpt-foot__row">
        <ConfigMenuBar variant="category" :active="at('apply')" data-sculpt="apply" @mouseenter="hover('apply')" @click="sculpt.apply()">
          APPLY
        </ConfigMenuBar>
        <ConfigMenuBar variant="category" :active="at('cancel')" data-sculpt="cancel" @mouseenter="hover('cancel')" @click="sculpt.cancel()">
          CANCEL
        </ConfigMenuBar>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { SculptSide } from "@/content/creator2Sculpt";
import Creator2SliderRow from "@/ui/Creator2SliderRow.vue";
import type { Creator2Sculpt } from "@/ui/useCreator2Sculpt";
import { ConfigMenuBar } from "@/ui/configuration-menus";

const props = defineProps<{ sculpt: Creator2Sculpt; backFocused: boolean; ignoreHover: boolean }>();
const emit = defineEmits<{ focusRow: [] }>();

const SIDES: ReadonlyArray<{ id: SculptSide; label: string }> = [
  { id: "right", label: "THEIR RIGHT" },
  { id: "left", label: "THEIR LEFT" },
];

const scroller = ref<HTMLDivElement | null>(null);
const at = (row: string) => !props.backFocused && props.sculpt.cursor === row;

const tools = computed(() => {
  const s = props.sculpt;
  return [
    { id: "original", label: s.original ? "SHOW EDITS" : "ORIGINAL", pressed: s.original, disabled: false, title: "Compare with the original shape", act: s.toggleOriginal },
    { id: "undo", label: "UNDO", pressed: undefined, disabled: !s.canUndo, title: "Undo the last change (Ctrl+Z)", act: s.undo },
    { id: "reset", label: "RESET", pressed: undefined, disabled: !s.dirty, title: `Put back the ${s.region.label.toLowerCase()}`, act: () => s.reset(false) },
    { id: "resetAll", label: "RESET ALL", pressed: undefined, disabled: !s.dirty, title: `Put back the whole ${s.mode}`, act: () => s.reset(true) },
  ];
});

function hover(row: string): void {
  if (props.ignoreHover) return;
  props.sculpt.cursor = row;
  emit("focusRow");
}

function choose(row: string, act: () => void): void {
  props.sculpt.cursor = row;
  emit("focusRow");
  act();
}

watch(
  () => [props.sculpt.cursor, props.sculpt.region.id],
  () => void nextTick(() => scroller.value?.querySelector('[data-row-active="true"]')?.scrollIntoView({ block: "nearest" })),
);
</script>

<style scoped>
/* Lies over the frame of the booth, which would run through the sliders */
.sculpt-panel {
  background: #0d0a24;
  border: 2px solid var(--vpg-cfg-frame-border);
  padding: 0.45rem 0.3rem 0.5rem;
}

.sculpt-panel__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 0.6rem 0.3rem 0.35rem;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  scrollbar-color: var(--vpg-cfg-frame-border) rgba(15, 22, 46, 0.5);
}

.sculpt-regions {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 3px;
  flex: none;
}

.sculpt-regions--active {
  outline: 2px solid #cca8ff;
}

.sculpt-sides {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem;
  flex: none;
}

.sculpt-pair {
  display: flex;
  flex: 1;
  gap: 3px;
}

.sculpt-pair--eye {
  flex: none;
}

.sculpt-pair .sculpt-btn {
  flex: 1;
}

.sculpt-note {
  padding: 0.3rem 0.45rem;
  background: rgba(12, 8, 30, 0.84);
  color: #b4a2d6;
  font-family: var(--vpg-font-pixel);
  font-size: 0.72rem;
  letter-spacing: 0.06em;
}

.sculpt-btn {
  min-height: 1.75rem;
  padding: 0.2rem 0.45rem;
  border: 1px solid rgba(182, 210, 255, 0.45);
  background: rgba(34, 62, 120, 0.88);
  color: #e8f1ff;
  font-family: var(--vpg-font-pixel);
  font-size: 0.74rem;
  letter-spacing: 0.05em;
  white-space: nowrap;
  cursor: pointer;
  flex: none;
}

.sculpt-btn:hover:not(:disabled),
.sculpt-btn:focus-visible {
  outline: none;
  border-color: var(--vpg-cfg-accent-lime);
}

.sculpt-btn[aria-pressed="true"] {
  background: var(--vpg-cfg-accent-lime);
  color: var(--vpg-cfg-text-active);
}

.sculpt-btn--active {
  box-shadow: 0 0 0 2px #cca8ff;
}

.sculpt-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.sculpt-foot {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.4rem 0.35rem 0;
  border-top: 1px solid rgba(208, 172, 255, 0.35);
}

.sculpt-foot__row {
  display: flex;
  gap: 0.35rem;
}

.sculpt-foot__row > * {
  flex: 1 1 auto;
  width: auto;
}

.sculpt-ask {
  margin: 0;
  color: #c2ff7e;
  font-family: var(--vpg-font-pixel);
  font-size: 0.8rem;
  letter-spacing: 0.06em;
}
</style>
