<!--
  Options → Image Library: the player's imported images, what uses each one,
  and the only place an image can be deleted. An image in use stays.
-->
<template>
  <ConfigScreenShell aria-label="Image Library" screen-class="library" :toast-message="status" :toast-error="failed">
    <ConfigBreadcrumbHeader top="OPTIONS" second="Image Library" back-label="BACK" :back-active="cursor === images.length + 1" @back="leave" />

    <main class="library__body">
      <div class="library__bar">
        <button ref="rows" type="button" class="library__import" :disabled="busy" @focus="cursor = 0" @click="picker?.click()">
          {{ busy ? "IMPORTING…" : "+ ADD IMAGE" }}
        </button>
        <span>{{ images.length }} OF {{ IMAGE_LIMITS.images }} IMAGES &middot; {{ formatBytes(total) }}</span>
        <input ref="picker" type="file" accept="image/png,image/jpeg" hidden @change="importFile" />
      </div>

      <p v-if="!images.length" class="library__empty">No imported images yet. Add a PNG or JPEG here, or from the Arena Editor.</p>
      <ul v-else class="library__grid">
        <li v-for="(image, index) in images" :key="image.id">
          <button ref="rows" type="button" class="card" :data-image-id="image.id" @focus="cursor = index + 1" @click="askAbout(image)">
            <span class="card__art"><img v-if="urls.get(image.id)" :src="urls.get(image.id)" alt="" /></span>
            <span class="card__name">{{ image.name }}</span>
            <span class="card__info">{{ describeImage(image) }}</span>
            <span class="card__use">{{ useText(image.id) }}</span>
          </button>
        </li>
      </ul>
    </main>

    <ChoiceDialog
      v-if="chosen"
      :title="chosen.name.toUpperCase()"
      :message="chosenUse.length ? `Used by ${chosenUse.join(', ')}. Remove it there before deleting it.` : 'Nothing uses this image. Deleting it cannot be undone.'"
      :options="options"
      :cursor="choiceCursor"
      @focus="choiceCursor = $event"
      @choose="choose"
      @cancel="closeDialog"
    />
    <ConfigControllerBar :hints="HINTS" />
  </ConfigScreenShell>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import { playMenuCue } from "@/audio/menuAudio";
import {
  isInteractivePointerTarget,
  pollGamepadBindings,
  virtualInputFor,
  virtualInputForBinding,
  type VirtualInput,
} from "@/input/VirtualController";
import { deleteImage, imageLibrary, imageUsage, importImageFile, loadImageLibrary, watchImageLibrary } from "@/save/imageStore";
import { IMAGE_LIMITS, describeImage, formatBytes, userImageRef, type LibraryImage } from "@/save/images";
import { acquireImageUrls, type ImageUrls } from "@/save/imageUrls";
import ChoiceDialog from "@/ui/ChoiceDialog.vue";
import type { ControllerHintItem } from "@/ui/controllerIcons";
import { ConfigBreadcrumbHeader, ConfigControllerBar, ConfigScreenShell } from "@/ui/configuration-menus";

const emit = defineEmits<{ back: [] }>();
const HINTS: readonly ControllerHintItem[] = [
  { icons: ["dPad"], label: "MOVE" },
  { icons: ["a"], label: "SELECT" },
  { icons: ["b"], label: "BACK" },
];

const images = imageLibrary;
const total = computed(() => images.value.reduce((sum, image) => sum + image.byteLength, 0));
const usage = shallowRef<Map<string, string[]> | null>(null);
const urls = shallowRef(new Map<string, string>());
const rows = useTemplateRef<HTMLButtonElement[] | HTMLButtonElement>("rows");
const picker = useTemplateRef<HTMLInputElement>("picker");
/** 0 is Add Image, then the images, then Back. */
const cursor = ref(0);
const status = ref("");
const failed = ref(false);
const busy = ref(false);
const chosen = shallowRef<LibraryImage | null>(null);
const choiceCursor = ref(0);
const chosenUse = computed(() => (chosen.value && usage.value?.get(chosen.value.id)) || []);
const options = computed(() => (chosenUse.value.length || !usage.value ? ["CLOSE"] : ["CANCEL", "DELETE IMAGE"]));

let lease: ImageUrls | null = null;
let gone = false;
const stops: (() => void)[] = [];

function say(text: string, bad = false): void {
  status.value = text;
  failed.value = bad;
}

function useText(id: string): string {
  if (!usage.value) return "";
  const users = usage.value.get(id);
  return users ? `Used by ${users.join(", ")}` : "Not used";
}

async function refresh(): Promise<void> {
  const list = images.value;
  const next = await acquireImageUrls(list.map((image) => userImageRef(image.id)));
  const uses = await imageUsage().catch(() => null);
  if (gone || list !== images.value) return next.release();
  lease?.release();
  lease = next;
  urls.value = new Map(list.map((image) => [image.id, next.resolve(userImageRef(image.id)) ?? ""]));
  usage.value = uses;
}
watch(images, () => void refresh());

async function importFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || busy.value) return;
  busy.value = true;
  try {
    const { image, duplicate } = await importImageFile(file);
    say(duplicate ? `“${image.name}” is already in the library.` : `Imported “${image.name}”.`);
    playMenuCue("confirm");
  } catch (error) {
    say(error instanceof Error ? error.message : String(error), true);
    playMenuCue("deny");
  } finally {
    busy.value = false;
  }
}

function askAbout(image: LibraryImage): void {
  choiceCursor.value = 0;
  chosen.value = image;
  playMenuCue("toggle");
}

function closeDialog(): void {
  chosen.value = null;
  playMenuCue("back");
  void nextTick(focusRow);
}

async function choose(index: number): Promise<void> {
  const image = chosen.value;
  const remove = options.value[index] === "DELETE IMAGE";
  closeDialog();
  if (!image || !remove) return;
  try {
    await deleteImage(image.id);
    say(`Deleted “${image.name}”.`);
  } catch (error) {
    say(error instanceof Error ? error.message : String(error), true);
    playMenuCue("deny");
    void refresh();
  }
  cursor.value = Math.min(cursor.value, images.value.length);
  void nextTick(focusRow);
}

function leave(): void {
  playMenuCue("back");
  emit("back");
}

function buttons(): HTMLButtonElement[] {
  return [rows.value ?? []].flat();
}

function focusRow(): void {
  const row = buttons()[cursor.value];
  if (row) row.focus();
  else (document.activeElement as HTMLElement | null)?.blur();
}

function onInput(input: VirtualInput): void {
  const step = { up: -1, left: -1, down: 1, right: 1 }[input as string] ?? 0;
  if (chosen.value) {
    const n = options.value.length;
    if (step) choiceCursor.value = (choiceCursor.value + step + n) % n;
    else if (input === "a") void choose(choiceCursor.value);
    else if (input === "b") closeDialog();
    return;
  }
  if (input === "b") return leave();
  const count = images.value.length + 2;
  if (step) {
    cursor.value = (cursor.value + step + count) % count;
    playMenuCue("move");
    focusRow();
  } else if (input === "a") {
    if (cursor.value === count - 1) leave();
    else buttons()[cursor.value]?.click();
  }
}

function onKeyDown(event: KeyboardEvent): void {
  const input = virtualInputFor(event);
  if (!input) return;
  event.preventDefault();
  onInput(input);
}

function onPointerDown(event: PointerEvent): void {
  if (isInteractivePointerTarget(event)) return;
  const input = virtualInputFor(event);
  if (!input) return;
  event.preventDefault();
  onInput(input);
}

onMounted(async () => {
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("pointerdown", onPointerDown);
  stops.push(
    pollGamepadBindings((binding) => {
      const input = virtualInputForBinding(binding);
      if (input) onInput(input);
    }),
    watchImageLibrary(),
  );
  await loadImageLibrary();
  await nextTick();
  focusRow();
});

onBeforeUnmount(() => {
  gone = true;
  window.removeEventListener("keydown", onKeyDown);
  window.removeEventListener("pointerdown", onPointerDown);
  stops.forEach((stop) => stop());
  lease?.release();
});
</script>

<style scoped>
.library__body {
  position: absolute;
  inset: 8.5rem 2rem 3.5rem;
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 1rem;
  color: var(--vpg-cfg-text);
}

.library__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 1rem;
}

.library__import,
.card {
  background: #24447b;
  color: inherit;
  border: 2px solid #8f9cc7;
  font: inherit;
  cursor: pointer;
}

.library__import {
  padding: 0.6rem 1rem;
}

.library__import:focus,
.card:focus {
  outline: none;
  border-color: var(--vpg-cfg-accent-lime);
  background: #35609f;
}

.library__empty {
  margin: 0;
}

.library__grid {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
  align-content: start;
  gap: 0.8rem;
}

.card {
  width: 100%;
  height: 100%;
  padding: 0.6rem;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  text-align: left;
  overflow-wrap: anywhere;
}

.card__art {
  height: 7.5rem;
  display: grid;
  place-items: center;
  background: repeating-conic-gradient(#39405a 0 25%, #2b3148 0 50%) 0 0 / 1rem 1rem;
}

.card__art img {
  max-width: 100%;
  max-height: 7.5rem;
}

.card__info {
  opacity: 0.8;
}

.card__use {
  color: var(--vpg-cfg-accent-lime);
}
</style>
