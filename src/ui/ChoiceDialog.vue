<template>
  <div class="choice-backdrop" role="alertdialog" aria-modal="true" :aria-label="title" @click.self="$emit('cancel')">
    <div class="choice-box">
      <h3>{{ title }}</h3>
      <p>{{ message }}</p>
      <button
        v-for="(option, idx) in options"
        :key="option"
        ref="buttons"
        type="button"
        :class="{ 'choice-btn--active': cursor === idx }"
        @mouseenter="$emit('focus', idx)"
        @focus="$emit('focus', idx)"
        @click="$emit('choose', idx)"
      >
        {{ option }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, useTemplateRef, watch } from "vue";

const props = defineProps<{ title: string; message: string; options: readonly string[]; cursor: number }>();
defineEmits<{ focus: [index: number]; choose: [index: number]; cancel: [] }>();

const buttons = useTemplateRef<HTMLButtonElement[]>("buttons");
const follow = () => buttons.value?.[props.cursor]?.focus();
onMounted(follow);
watch(() => props.cursor, follow);
</script>

<style scoped>
.choice-backdrop {
  position: fixed;
  inset: 0;
  z-index: 45;
  background: rgba(6, 4, 18, 0.68);
  display: grid;
  place-items: center;
  padding: 1rem;
}

.choice-box {
  width: min(30rem, 100%);
  max-height: 86vh;
  overflow-y: auto;
  padding: 1rem 1.1rem;
  background: var(--vpg-cfg-modal-bg);
  border: 4px solid var(--vpg-cfg-frame-border);
  display: grid;
  gap: 0.6rem;
}

.choice-box h3 {
  margin: 0;
  color: var(--vpg-cfg-accent-lime);
  font-family: var(--vpg-font-display);
  font-size: 1.05rem;
}

.choice-box p {
  margin: 0;
  color: var(--vpg-cfg-text);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.choice-box button {
  padding: 0.55rem 0.8rem;
  background: #24447b;
  color: var(--vpg-cfg-text);
  border: 2px solid #8f9cc7;
  font: inherit;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}

.choice-box .choice-btn--active {
  border-color: var(--vpg-cfg-accent-lime);
  background: #35609f;
}
</style>
