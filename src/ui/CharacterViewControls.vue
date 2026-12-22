<!--
  Show/hide and drawing-style controls for the character preview canvas: the
  VPG Rig 2.0 armature, the mesh, and how the mesh is drawn.
-->
<template>
  <!-- A mouse press must not take the keyboard focus away from the menus. -->
  <div class="view-controls" role="group" aria-label="Preview view" data-view-controls @mousedown.prevent>
    <button
      v-for="toggle in toggles"
      :key="toggle.key"
      type="button"
      class="view-btn"
      :aria-pressed="toggle.on"
      :title="`${toggle.on ? 'Hide' : 'Show'} the ${toggle.key}`"
      :data-view-toggle="toggle.key"
      @click="toggle.flip"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M1 8c2-3.4 4.4-5 7-5s5 1.6 7 5c-2 3.4-4.4 5-7 5S3 11.4 1 8Z" />
        <circle cx="8" cy="8" r="2.1" />
        <path v-if="!toggle.on" d="M2.5 14 13.5 2" />
      </svg>
      {{ toggle.key }}
    </button>

    <div class="view-modes" role="group" aria-label="Mesh view">
      <button
        v-for="mode in MESH_VIEWS"
        :key="mode.id"
        type="button"
        class="view-btn"
        :aria-pressed="meshView === mode.id"
        :disabled="!mesh"
        :title="mesh ? mode.title : 'Show the mesh to change its view'"
        :data-mesh-view="mode.id"
        @click="meshView = mode.id"
      >
        {{ mode.label }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { MeshView } from "@/render/character/VpgCharacterRig";
import { MESH_VIEWS } from "./meshViews";

const armature = defineModel<boolean>("armature", { required: true });
const mesh = defineModel<boolean>("mesh", { required: true });
const meshView = defineModel<MeshView>("meshView", { required: true });

const toggles = computed(() => [
  { key: "armature", on: armature.value, flip: () => (armature.value = !armature.value) },
  { key: "mesh", on: mesh.value, flip: () => (mesh.value = !mesh.value) },
]);
</script>

<style scoped>
.view-controls {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.35rem;
}

.view-modes {
  display: flex;
}

.view-modes .view-btn + .view-btn {
  margin-left: -1px;
}

.view-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.32rem;
  padding: 0.26rem 0.52rem;
  border: 1px solid rgba(208, 172, 255, 0.45);
  background: rgba(12, 8, 30, 0.84);
  color: #cbb8ea;
  font-family: var(--vpg-font-pixel);
  font-size: 0.76rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  white-space: nowrap;
  cursor: pointer;
}

.view-btn svg {
  width: 0.95rem;
  height: 0.95rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
}

.view-btn[aria-pressed="true"] {
  position: relative;
  border-color: rgba(182, 255, 116, 0.75);
  background: rgba(38, 58, 34, 0.92);
  color: #c2ff7e;
}

.view-btn:hover:not(:disabled) {
  color: #ffffff;
  border-color: #ffffff;
  position: relative;
}

.view-btn:focus-visible {
  outline: 2px solid #ffffff;
  outline-offset: 1px;
  position: relative;
}

.view-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
</style>
