<template>
  <section class="part-assets" aria-label="Part assets">
    <div class="mode-tabs" role="group" aria-label="Asset type">
      <button type="button" :aria-pressed="mode === 'mesh'" @click="emit('mode', 'mesh')">Mesh</button>
      <button type="button" :aria-pressed="mode === 'texture'" @click="emit('mode', 'texture')">Textures</button>
    </div>
    <label v-if="targets.length">Asset slot
      <select v-model="key" :disabled="working" aria-label="Asset slot">
        <option v-for="entry in targets" :key="entry.key" :value="entry.key">
          {{ entry.label }}{{ entry.original ? " · " + entry.original : "" }}{{ overrides[entry.key] ? " · Custom" : "" }}
        </option>
      </select>
    </label>
    <p v-else>{{ mode === "mesh" ? "This part uses shared character geometry." : "This part has no texture slot." }}</p>

    <template v-if="target">
      <p v-if="originalPath" class="original">Base asset <code>{{ originalPath }}</code></p>
      <img v-if="mode === 'texture' && (path || originalPath)" class="thumbnail"
        :src="assetUrl(path || originalPath)" alt="Selected texture" />
      <form class="asset-form" @submit.prevent="apply">
        <label>{{ mode === "mesh" ? "Mesh GLB" : "Artwork PNG" }}
          <input :key="mode + key + ':art'" type="file" :accept="mode === 'mesh' ? '.glb' : '.png,image/png'" :disabled="working"
            @change="chooseFile($event, mode === 'mesh' ? 'glb' : 'png')" />
        </label>
        <label>Or use a creator asset path <input v-model="path" :disabled="working" placeholder="assets/characters/creator/…" /></label>
        <label v-if="mode === 'mesh'">GLB mesh node
          <select v-if="nodes.length" v-model="node" :disabled="working" aria-label="GLB mesh node">
            <option v-for="name in nodes" :key="name">{{ name }}</option>
          </select>
          <input v-else v-model="node" required :disabled="working" />
        </label>
        <label v-if="mode === 'mesh' && target.original" class="check-label">
          <input v-model="normalizedUvs" type="checkbox" :disabled="working" /> GLB uses normalized UVs
        </label>
        <template v-if="mode === 'texture' && channels.length">
          <fieldset>
            <legend>Recolour mask and palette</legend>
            <label v-if="target.original" class="check-label">
              <input v-model="inheritRecolour" type="checkbox" :disabled="working" /> Use the template's recolour mapping
            </label>
            <p v-if="inheritRecolour">Use artwork aligned to the base texture at its HD dimensions.</p>
            <template v-else>
            <p>Use a matching grayscale PNG. Black and transparent areas keep the artwork. Each other value maps to one palette shade.</p>
            <input :key="key + ':mask'" type="file" accept=".png,image/png" aria-label="Recolour mask PNG" :disabled="working"
              @change="chooseFile($event, 'png', true)" />
            <label>Or use a mask path <input v-model="mask" :disabled="working" placeholder="assets/characters/creator/…" /></label>
            <template v-if="mask">
              <label>Palette JSON <input :key="key + ':palette'" type="file" accept=".json,application/json" :disabled="working"
                @change="readPalette" /></label>
              <label>Palette entries <textarea v-model="palette" rows="6" spellcheck="false" :disabled="working"
                placeholder='{ "1": { "channel": "colour1", "shade": 8, "source": "#777777" } }' /></label>
              <p>Channels {{ channels.join(", ") }}. Shade values run from 0 to 15.</p>
              <button type="button" :disabled="working" @click="generatePalette">Generate entries from mask</button>
            </template>
            </template>
          </fieldset>
        </template>
        <label v-if="siblings.length > 1" class="check-label">
          <input v-model="applyToSiblings" type="checkbox" :disabled="working" /> Apply to {{ siblings.length }} slots using this base asset
        </label>
        <div class="actions">
          <button type="submit" :disabled="working || !path.trim()">{{ working ? "Checking…" : "Use " + (mode === "mesh" ? "mesh" : "texture") }}</button>
          <button v-if="overrides[key]" type="button" :disabled="working" @click="restore">Restore base</button>
        </div>
      </form>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { decodePngRgba, type CharacterManifest } from "@/content/characterLook";
import { checkCreatorPngHeader, checkPartMask, creatorMeshNodes } from "@/content/creatorAssetImport";
import type { PartAssets, PartShade } from "@/content/creatorPartAssets";
import type { PartTarget } from "@/content/creatorPartTargets";

const props = defineProps<{
  manifest: CharacterManifest;
  mode: "mesh" | "texture";
  meshes: readonly PartTarget[];
  textures: readonly PartTarget[];
  assets?: PartAssets;
  channels: readonly PartShade["channel"][];
  assetUrl: (file: string) => string;
  stageUpload: (file: File, extension: "png" | "glb") => string;
}>();
const emit = defineEmits<{
  mode: [type: "mesh" | "texture"];
  target: [target?: PartTarget];
  apply: [assets: PartAssets];
  error: [message: string];
}>();

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const PART_PATH = /^assets\/characters\/creator\/(?:[\w.-]+\/)*[\w.-]+\.(glb|png)$/;
const key = ref("");
const path = ref("");
const mask = ref("");
const palette = ref("");
const node = ref("");
const nodes = ref<string[]>([]);
const working = ref(false);
const applyToSiblings = ref(false);
const normalizedUvs = ref(false);
const inheritRecolour = ref(false);
const targets = computed(() => props.mode === "mesh" ? props.meshes : props.textures);
const target = computed(() => targets.value.find((entry) => entry.key === key.value));
const siblings = computed(() => targets.value.filter((entry) => entry.original && entry.original === target.value?.original));
const overrides = computed(() => (props.mode === "mesh" ? props.assets?.meshes : props.assets?.textures) ?? {});
const originalPath = computed(() => {
  const id = target.value?.original;
  if (!id) return "";
  if (props.mode === "mesh") return props.manifest.models[id]?.src ?? "";
  const picture = props.manifest.pictures[id];
  return picture?.hd?.src ?? picture?.src ?? "";
});

watch(targets, (options) => {
  if (!options.some((entry) => entry.key === key.value)) key.value = options[0]?.key ?? "";
}, { immediate: true });

function loadTarget(): void {
  const mesh = props.assets?.meshes?.[key.value];
  const texture = props.assets?.textures?.[key.value];
  path.value = (props.mode === "mesh" ? mesh?.src : texture?.src) ?? "";
  node.value = mesh?.node ?? props.manifest.models[target.value?.original ?? 0]?.node ?? "";
  nodes.value = [];
  normalizedUvs.value = mesh?.normalizedUvs === true;
  inheritRecolour.value = texture?.inheritRecolour === true;
  mask.value = texture?.mask ?? "";
  palette.value = texture?.palette ? JSON.stringify(texture.palette, null, 2) : "";
  applyToSiblings.value = false;
  emit("target", target.value);
}

watch(key, loadTarget, { immediate: true });

function message(error: unknown): void {
  emit("error", error instanceof Error ? error.message : String(error));
}

function checkedPath(src: string, extension: "glb" | "png"): string {
  const file = src.trim();
  if (file.split("/").some((part) => part === "." || part === "..") || PART_PATH.exec(file)?.[1] !== extension) {
    throw new Error(`Choose a .${extension} inside assets/characters/creator/.`);
  }
  return file;
}

async function bytes(src: string, extension: "glb" | "png"): Promise<Uint8Array> {
  const response = await fetch(props.assetUrl(checkedPath(src, extension)));
  if (!response.ok) throw new Error(`Could not load ${src}.`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (data.length > MAX_FILE_BYTES) throw new Error("Assets must be 16 MiB or smaller.");
  return data;
}

async function readPng(src: string) {
  const data = await bytes(src, "png");
  checkCreatorPngHeader(data);
  return decodePngRgba(data);
}

async function chooseFile(event: Event, extension: "glb" | "png", isMask = false): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  working.value = true;
  try {
    if (file.size > MAX_FILE_BYTES) throw new Error("Assets must be 16 MiB or smaller.");
    const data = new Uint8Array(await file.arrayBuffer());
    if (extension === "glb") {
      nodes.value = creatorMeshNodes(data);
      node.value = nodes.value.includes(node.value) ? node.value : nodes.value[0];
    } else {
      checkCreatorPngHeader(data);
      await decodePngRgba(data);
    }
    const src = props.stageUpload(file, extension);
    if (isMask) mask.value = src;
    else path.value = src;
    emit("error", "");
  } catch (error) {
    message(error);
  } finally {
    input.value = "";
    working.value = false;
  }
}

async function readPalette(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    if (file.size > 32768) throw new Error("The palette JSON must be 32 KiB or smaller.");
    palette.value = JSON.stringify(JSON.parse(await file.text()), null, 2);
    emit("error", "");
  } catch (error) {
    message(error);
  } finally {
    input.value = "";
  }
}

function parsePalette(): Record<string, PartShade> {
  const parsed = JSON.parse(palette.value) as Record<string, PartShade> | null;
  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object" || !Object.keys(parsed).length) {
    throw new Error("The palette must map mask indices to channel, shade, and source entries.");
  }
  for (const [index, entry] of Object.entries(parsed)) {
    if (!/^[1-9]\d*$/.test(index) || +index > 255 || !entry || !props.channels.includes(entry.channel) ||
        !Number.isInteger(entry.shade) || entry.shade < 0 || entry.shade > 15 || !/^#[0-9a-f]{6}$/i.test(entry.source)) {
      throw new Error(`Palette entry ${index} needs a supported channel, a shade from 0–15, and a #RRGGBB source colour.`);
    }
  }
  return parsed;
}

async function generatePalette(): Promise<void> {
  working.value = true;
  try {
    const [art, stencil] = await Promise.all([readPng(path.value), readPng(mask.value)]);
    if (art.width !== stencil.width || art.height !== stencil.height) throw new Error("The texture and mask must have the same dimensions.");
    const entries: Record<string, PartShade> = {};
    for (let i = 0; i < stencil.rgba.length; i += 4) {
      const index = stencil.rgba[i];
      if (!index || !stencil.rgba[i + 3] || entries[index]) continue;
      const rgb = [...art.rgba.subarray(i, i + 3)];
      const source = "#" + rgb.map((value) => value.toString(16).padStart(2, "0")).join("");
      entries[index] = { channel: props.channels[0], shade: Math.round((rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722) / 17), source };
    }
    checkPartMask(art, stencil, entries);
    palette.value = JSON.stringify(entries, null, 2);
    emit("error", "");
  } catch (error) {
    message(error);
  } finally {
    working.value = false;
  }
}

async function apply(): Promise<void> {
  if (!key.value || working.value) return;
  working.value = true;
  const keys = applyToSiblings.value && siblings.value.length ? siblings.value.map((entry) => entry.key) : [key.value];
  try {
    if (props.mode === "mesh") {
      const src = checkedPath(path.value, "glb");
      const names = creatorMeshNodes(await bytes(src, "glb"));
      if (!names.includes(node.value)) throw new Error("Choose a mesh node from this GLB.");
      const meshes = { ...props.assets?.meshes };
      for (const targetKey of keys) meshes[targetKey] = { src, node: node.value, ...(normalizedUvs.value && { normalizedUvs: true }) };
      emit("apply", { ...props.assets, meshes });
    } else {
      const src = checkedPath(path.value, "png");
      const art = await readPng(src);
      const maskSrc = !inheritRecolour.value && mask.value.trim() ? checkedPath(mask.value, "png") : undefined;
      const shades = maskSrc ? parsePalette() : undefined;
      if (maskSrc && shades) checkPartMask(art, await readPng(maskSrc), shades);
      if (inheritRecolour.value) {
        const picture = props.manifest.pictures[target.value?.original ?? 0];
        const scale = props.manifest.hd?.scale ?? 4;
        if (!picture || art.width !== picture.width * scale || art.height !== picture.height * scale) {
          throw new Error(`Template recolour mapping needs a ${(picture?.width ?? 0) * scale} × ${(picture?.height ?? 0) * scale} PNG.`);
        }
      }
      const textures = { ...props.assets?.textures };
      for (const targetKey of keys) textures[targetKey] = {
        src, ...(maskSrc && { mask: maskSrc, palette: shades }), ...(inheritRecolour.value && { inheritRecolour: true }),
      };
      emit("apply", { ...props.assets, textures });
    }
    emit("error", "");
  } catch (error) {
    message(error);
  } finally {
    working.value = false;
  }
}

function restore(): void {
  if (props.mode === "mesh") {
    const meshes = { ...props.assets?.meshes };
    delete meshes[key.value];
    emit("apply", { ...props.assets, meshes });
  } else {
    const textures = { ...props.assets?.textures };
    delete textures[key.value];
    emit("apply", { ...props.assets, textures });
  }
  path.value = "";
  mask.value = "";
  palette.value = "";
  node.value = props.manifest.models[target.value?.original ?? 0]?.node ?? "";
  nodes.value = [];
  inheritRecolour.value = false;
  normalizedUvs.value = false;
}
</script>

<style scoped>
.part-assets, .asset-form, fieldset { display: grid; gap: 0.55rem; }
.part-assets { padding-top: 0.75rem; border-top: 1px solid var(--outline); }
.mode-tabs, .actions, .check-label { display: flex; gap: 0.5rem; align-items: center; }
.mode-tabs button[aria-pressed="true"] { color: var(--accent); border-color: var(--accent); }
label { display: grid; gap: 0.28rem; }
p { margin: 0; color: var(--muted); }
code { display: block; overflow-wrap: anywhere; font-size: 0.82em; }
fieldset { min-width: 0; margin: 0; padding: 0.55rem; border: 1px solid var(--outline); border-radius: 4px; }
fieldset p { font-size: 0.86em; }
button, input, select, textarea {
  padding: 0.32rem 0.52rem;
  min-width: 0;
  background: #111a26;
  color: inherit;
  font: inherit;
  border: 1px solid var(--outline);
  border-radius: 5px;
}
textarea { font-family: ui-monospace, monospace; }
button { cursor: pointer; }
button:hover:enabled { background: #25364a; }
button:disabled { opacity: 0.52; cursor: default; }
.thumbnail { width: 72px; height: 72px; object-fit: contain; image-rendering: pixelated; background: #0b111b; border: 1px solid var(--outline); }
</style>
