<!--
  D-Pad-navigable lavender-bordered modal grid picker for styles, presets,
  and colour swatches inside Configuration Menus.
-->
<template>
  <dialog ref="dialog" class="picker-backdrop" :aria-label="title" @cancel.prevent="$emit('close')" @click.self="$emit('close')">
    <div class="picker-box">
      <div class="picker-box__head">
        <h3>{{ title }}</h3>
        <span>{{ items.length ? cursor + 1 : 0 }} / {{ items.length }}</span>
        <button type="button" class="picker-close" aria-label="Close picker" @click="$emit('close')">×</button>
      </div>

      <div v-if="tabs.length" class="picker-tabs" role="tablist" aria-label="Part subcategories">
        <button v-for="tab in tabs" :key="tab.id" type="button" role="tab"
          :aria-selected="tab.id === activeTab" aria-controls="appearance-picker-options"
          @keydown.left.stop.prevent="adjacentTab(-1)" @keydown.right.stop.prevent="adjacentTab(1)"
          @click="$emit('tab', tab.id)">{{ tab.label }}</button>
      </div>

      <div id="appearance-picker-options" :role="tabs.length ? 'tabpanel' : undefined"
        class="picker-grid" :class="{ 'picker-grid--swatches': isColour }">
        <button
          v-for="(item, idx) in items"
          :key="item.partId ?? item.value"
          type="button"
          class="picker-cell"
          :class="{
            'picker-cell--active': cursor === idx,
            'picker-cell--current': (item.partId ?? item.value) === currentValue,
          }"
          :aria-pressed="(item.partId ?? item.value) === currentValue"
          @mouseenter="$emit('hover', idx)"
          @focus="$emit('hover', idx)"
          @click="$emit('choose', idx)"
        >
          <span
            v-if="item.colour !== undefined"
            class="picker-cell__swatch"
            :class="{ 'picker-cell__swatch--default': !item.colour }"
            :style="{ backgroundColor: item.colour ?? 'transparent' }"
          />
          <span>{{ item.label }}</span>
        </button>
      </div>

      <p class="picker-box__hint">
        <template v-if="tabs.length > 1">L / R TABS ·</template>
        <img :src="icons.dPad.src" :alt="icons.dPad.alt" /> MOVE &middot;
        <img :src="icons.a.src" :alt="icons.a.alt" /> CHOOSE &middot;
        <img :src="icons.b.src" :alt="icons.b.alt" /> CANCEL
      </p>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { loadControllerIcons } from "@/ui/controllerIcons";
import type { PartFolder } from "@/content/creatorPartAssets";
import type { ConfigPickerItem } from "./types";

const props = defineProps<{
  title: string;
  items: readonly (ConfigPickerItem & { partId?: string })[];
  tabs: readonly PartFolder[];
  activeTab: string;
  cursor: number;
  currentValue: number | string;
  isColour?: boolean;
}>();

const emit = defineEmits<{
  hover: [index: number];
  choose: [index: number];
  close: [];
  tab: [id: string];
}>();

const icons = loadControllerIcons();
const dialog = ref<HTMLDialogElement | null>(null);
const restoreFocus = document.activeElement;
const scrollToCursor = () => dialog.value?.querySelector(".picker-cell--active")?.scrollIntoView({ block: "nearest" });
onMounted(() => {
  dialog.value?.showModal();
  dialog.value?.querySelector<HTMLButtonElement>(".picker-cell--active")?.focus({ preventScroll: true });
  scrollToCursor();
});
onBeforeUnmount(() => {
  dialog.value?.close();
  if (restoreFocus instanceof HTMLElement) restoreFocus.focus({ preventScroll: true });
});
watch(() => [props.cursor, props.activeTab], scrollToCursor, { flush: "post" });
function adjacentTab(delta: number): void {
  const at = props.tabs.findIndex((tab) => tab.id === props.activeTab);
  const index = (at + delta + props.tabs.length) % props.tabs.length;
  emit("tab", props.tabs[index].id);
  void nextTick(() => dialog.value?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus());
}
</script>

<style scoped>
.picker-backdrop {
  position: fixed;
  inset: 0;
  border: 0;
  padding: 0;
  background: transparent;
  max-width: 100vw;
}

.picker-backdrop::backdrop {
  background: rgba(6, 4, 18, 0.65);
}

.picker-box {
  width: min(36rem, calc(100vw - 2rem));
  padding: 1rem 1.1rem;
  background: var(--vpg-cfg-modal-bg);
  border: 4px solid var(--vpg-cfg-frame-border);
  box-shadow: 0 0 32px rgba(176, 118, 255, 0.45);
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  max-height: 86vh;
}

.picker-box__head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  color: var(--vpg-cfg-accent-lime);
  font-family: var(--vpg-font-pixel);
  letter-spacing: 0.1em;
}

.picker-box__head h3 {
  margin: 0;
  font-family: var(--vpg-font-display);
  font-size: 1.05rem;
}

.picker-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.35rem;
  overflow-y: auto;
  min-height: 0;
}

.picker-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.picker-tabs button, .picker-close {
  background: #24447b;
  color: var(--vpg-cfg-text);
  border: 1px solid #8f9cc7;
  padding: 0.3rem 0.55rem;
  font: inherit;
  cursor: pointer;
}

.picker-tabs button[aria-selected="true"] {
  background: var(--vpg-cfg-accent-lime);
  color: var(--vpg-cfg-text-active);
}

.picker-grid--swatches {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.picker-cell {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.42rem 0.55rem;
  border: 1px solid rgba(154, 184, 240, 0.32);
  background: rgba(33, 66, 130, 0.85);
  color: var(--vpg-cfg-text);
  font-family: var(--vpg-font-pixel);
  font-size: 0.86rem;
  font-weight: 400;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  -webkit-font-smoothing: none;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.picker-cell--current {
  border-color: var(--vpg-cfg-accent-lime);
}

.picker-cell--active {
  background: var(--vpg-cfg-frame-border);
  color: var(--vpg-cfg-text-active);
  border-color: #ffffff;
}

.picker-cell__swatch {
  width: 0.95rem;
  height: 0.95rem;
  border: 1px solid rgba(255, 255, 255, 0.7);
  flex: none;
}

.picker-cell__swatch--default {
  background-image: repeating-linear-gradient(135deg, transparent 0 3px, rgba(255, 255, 255, 0.35) 3px 5px);
}

.picker-box__hint {
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  font-family: var(--vpg-font-pixel);
  font-size: 0.82rem;
  color: #c2d4f6;
}

.picker-box__hint img {
  width: 1.05rem;
  height: 1.05rem;
}
</style>
