<template>
  <main class="creator-parts">
    <header class="creator-header">
      <button type="button" class="back" :disabled="saving" @click="back">← Settings</button>
      <h1>Creator Parts</h1>
      <span class="save-status" role="status">{{ status }}</span>
      <button type="button" class="primary" :disabled="!dirty || saving" @click="save">
        {{ saving ? "Saving…" : "Save changes" }}
      </button>
    </header>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="!state || !manifest" class="loading">{{ error ? "Catalog unavailable." : "Loading creator catalog…" }}</p>

    <div v-else class="workspace">
      <nav aria-label="Part categories" class="sidebar">
        <section v-for="category in ALL_APPEARANCE_CATEGORIES" :key="category.id">
          <button type="button" class="category" :aria-expanded="openCategories.has(category.id)"
            @click="toggleCategory(category.id)">{{ displayCategory(category.label) }}</button>
          <div v-if="openCategories.has(category.id)" class="folder-list">
            <button type="button" :aria-current="categoryId === category.id && filter === all ? 'true' : undefined"
              @click="selectFolder(category.id, all)">All</button>
            <button v-for="folder in foldersFor(category.id)" :key="folder.id" type="button"
              :aria-current="categoryId === category.id && filter === folder.id ? 'true' : undefined"
              @click="selectFolder(category.id, folder.id)">{{ folder.label }}</button>
            <button v-if="hasUncategorized(category.id)" type="button"
              :aria-current="categoryId === category.id && filter === '' ? 'true' : undefined"
              @click="selectFolder(category.id, '')">Uncategorized</button>
          </div>
        </section>
      </nav>

      <section class="catalog" aria-label="Part catalog">
        <div class="section-head">
          <div>
            <h2>{{ displayCategory(activeCategory?.label ?? "") }}</h2>
            <div class="view-label">{{ activeFolder?.label ?? (filter === all ? "All" : "Uncategorized") }} · {{ rows.length }} parts</div>
          </div>
          <div class="actions">
            <button type="button" @click="editFolder('new')">New folder</button>
            <button v-if="activeFolder" type="button" @click="editFolder('rename')">Rename folder</button>
            <button v-if="activeFolder" type="button" @click="editFolder('delete')">Delete folder</button>
            <button type="button" class="primary" @click="openAdd">Add part</button>
          </div>
        </div>

        <form v-if="folderEdit" class="inline-form" @submit.prevent="submitFolder">
          <template v-if="folderEdit !== 'delete'">
            <label>Folder name <input v-model="folderName" required maxlength="80" /></label>
            <button type="submit">{{ folderEdit === "new" ? "Create folder" : "Save name" }}</button>
          </template>
          <template v-else>
            <label>Move parts to
              <select v-model="destination" aria-label="Move parts to">
                <option value="">Uncategorized</option>
                <option v-for="folder in folders.filter((entry) => entry.id !== filter)" :key="folder.id" :value="folder.id">{{ folder.label }}</option>
              </select>
            </label>
            <button type="submit">Delete {{ activeFolder?.label }}</button>
          </template>
          <button type="button" @click="folderEdit = null">Cancel</button>
        </form>

        <form v-if="adding" class="inline-form" @submit.prevent="addPart">
          <label>Part type
            <select v-model="newList" aria-label="New part type">
              <option v-for="source in sources" :key="source.id" :value="source.id">{{ source.label }}</option>
            </select>
          </label>
          <label>Compatible template
            <select v-model="newTemplate" aria-label="Compatible template" required>
              <option value="">Choose a template</option>
              <option v-for="item in templates" :key="item.id" :value="item.id">{{ item.label }}</option>
            </select>
          </label>
          <label>Part label <input v-model="newLabel" maxlength="120" required /></label>
          <button type="submit">Create part</button>
          <button type="button" @click="adding = false">Cancel</button>
        </form>

        <div class="toolbar">
          <label class="search">Search <input v-model="query" type="search" placeholder="Part ID or label" /></label>
          <label v-if="sources.length > 1">Part type
            <select v-model="typeFilter" aria-label="Filter by part type">
              <option value="">All types</option>
              <option v-for="source in sources" :key="source.id" :value="source.id">{{ source.label }}</option>
            </select>
          </label>
          <label v-if="checked.size">Move {{ checked.size }} selected
            <select v-model="bulkDestination" aria-label="Destination folder">
              <option value="">Uncategorized</option>
              <option v-for="folder in folders" :key="folder.id" :value="folder.id">{{ folder.label }}</option>
            </select>
          </label>
          <button v-if="checked.size" type="button" @click="moveSelected">Move parts</button>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr><th scope="col"><input type="checkbox" aria-label="Select visible parts" :disabled="!rows.length"
                :checked="rows.length > 0 && rows.every((row) => checked.has(row.key))" @change="toggleVisible" /></th>
                <th scope="col">ID</th><th scope="col">Label</th><th scope="col">Mesh</th><th scope="col">Textures</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="row.key" :class="{ selected: selectedKey === row.key }">
                <td><input type="checkbox" :aria-label="'Select ' + row.item.id" :checked="checked.has(row.key)" @change="toggleRow(row.key)" /></td>
                <td><button type="button" class="id-link" @click="openPart(row)">{{ row.item.id }}</button>
                  <small v-if="row.item.hidden">Hidden</small><small v-else-if="row.item.custom">Custom</small></td>
                <td><input :aria-label="'Label for ' + row.item.id" :value="row.item.label" maxlength="120"
                  @change="renamePart(row, $event)" /></td>
                <td><button type="button" class="asset-link" :aria-label="'Meshes for ' + row.item.id"
                  :title="assetRefs(row, 'meshes').join('\n')" @click="openPart(row, 'mesh')">{{ assetSummary(row, "meshes") }}</button></td>
                <td><button type="button" class="asset-link" :aria-label="'Textures for ' + row.item.id"
                  :title="assetRefs(row, 'textures').join('\n')" @click="openPart(row, 'texture')">{{ assetSummary(row, "textures") }}</button></td>
              </tr>
              <tr v-if="!rows.length"><td colspan="5" class="empty">No parts match this view.</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <aside v-if="selected" class="detail" aria-label="Selected part">
        <div class="section-head">
          <div><h2>{{ selected.item.label }}</h2><code>{{ selected.item.id }}</code></div>
          <button type="button" aria-label="Close part details" @click="selectedKey = ''">×</button>
        </div>
        <div class="actions">
          <button type="button" @click="clonePart">Clone part</button>
          <label class="check-label"><input type="checkbox" :checked="selected.item.hidden === true" @change="setHidden" /> Hidden in game</label>
        </div>
        <label>Folder
          <select :value="selected.item.subcategory ?? ''" aria-label="Folder" @change="setPartFolder">
            <option value="">Uncategorized</option>
            <option v-for="folder in folders" :key="folder.id" :value="folder.id">{{ folder.label }}</option>
          </select>
        </label>
        <CreatorPartAssetEditor
          :key="selected.key + ':' + assetMode"
          :manifest="manifest" :mode="assetMode" :asset-url="assetUrl"
          :meshes="selectedTargets.meshes" :textures="selectedTargets.textures"
          :assets="selected.item.assets" :channels="partChannels" :stage-upload="stageUpload"
          @mode="assetMode = $event" @target="target = $event" @apply="applyAssets" @error="error = $event"
        />
        <section class="preview">
          <div class="actions">
            <button type="button" :disabled="previewing" @click="preview">{{ previewing ? "Rendering…" : "Preview on wrestler" }}</button>
          </div>
          <div v-if="partChannels.length" class="swatches">
            <label v-for="channel in partChannels" :key="channel">{{ channelLabels[channel] }}
              <select v-model.number="previewColours[channel]" :aria-label="channelLabels[channel]" @change="previewIfOpen">
                <option v-for="option in swatches(channel)" :key="option.pack" :value="option.pack">{{ option.label }}</option>
              </select>
            </label>
          </div>
          <canvas v-if="showPreview" ref="canvas" aria-label="Assembled wrestler preview" />
          <p v-if="previewMessage" role="status">{{ previewMessage }}</p>
        </section>
      </aside>
    </div>

    <dialog ref="leaveDialog" @cancel.prevent="leaveDialog?.close()">
      <form method="dialog">
        <h2>Discard unsaved changes?</h2>
        <div class="actions">
          <button value="cancel">Keep editing</button>
          <button value="discard" @click="emit('back')">Discard changes</button>
        </div>
      </form>
    </dialog>
  </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { ALL_APPEARANCE_CATEGORIES } from "@/content/characterMenus";
import { creatorAssetUrl, loadCreatorManifest } from "@/content/characterCatalog";
import { CharacterLookBook, type CharacterManifest, type WrestlerCostume } from "@/content/characterLook";
import { CreatorCatalog, type CatalogItemFile, type ColoursFile, type CostumeLayoutFile } from "@/content/creatorCatalog";
import colours from "#data/creator/colours.json";
import layout from "#data/creator/costume-layout.json";
import { WEAPON_FIELD, WEAPON_LIST, type PartAssets, type PartFolder, type PartShade } from "@/content/creatorPartAssets";
import { channelsForPart, partSamples, targetsInSample, type PartTarget } from "@/content/creatorPartTargets";
import { CREATOR_PARTS_ENDPOINT, type CreatorPartsSnapshot } from "@/content/creatorPartsEndpoint";
import type { CharacterStage } from "@/render/character/CharacterStage";
import CreatorPartAssetEditor from "./CreatorPartAssetEditor.vue";

interface Source { id: string; fields: string[]; label: string }
interface PartRow { key: string; source: Source; item: CatalogItemFile }
const creatorCostumeLayout = layout as unknown as CostumeLayoutFile;
const creatorColours = colours as unknown as ColoursFile;
const emit = defineEmits<{ back: [] }>();
const all = "*";
const state = ref<CreatorPartsSnapshot>();
const manifest = shallowRef<CharacterManifest>();
const categoryId = ref("body");
const filter = ref(all);
const openCategories = reactive(new Set(["body"]));
const query = ref("");
const typeFilter = ref("");
const checked = reactive(new Set<string>());
const bulkDestination = ref("");
const folderEdit = ref<"new" | "rename" | "delete" | null>(null);
const folderName = ref("");
const destination = ref("");
const adding = ref(false);
const newList = ref("");
const newTemplate = ref("");
const newLabel = ref("");
const selectedKey = ref("");
const assetMode = ref<"mesh" | "texture">("texture");
const target = ref<PartTarget>();
const error = ref("");
const status = ref("");
const dirty = ref(false);
const saving = ref(false);
const leaveDialog = ref<HTMLDialogElement>();
const uploads = new Map<string, { file: File; url: string }>();

const categorySources = new Map(ALL_APPEARANCE_CATEGORIES.map((category) => {
  const list = new Map<string, string[]>();
  for (const part of creatorCostumeLayout.parts) {
    if (!part.list || !category.fields.includes(part.field)) continue;
    list.set(part.list, [...(list.get(part.list) ?? []), part.field]);
  }
  if (category.id === "weapons_props") list.set(WEAPON_LIST, [WEAPON_FIELD]);
  return [category.id, list] as const;
}));

const activeCategory = computed(() => ALL_APPEARANCE_CATEGORIES.find((category) => category.id === categoryId.value));
const sources = computed<Source[]>(() => [...(categorySources.get(categoryId.value) ?? [])].map(([id, fields]) =>
  ({ id, fields, label: state.value?.lists[id]?.label ?? id })));
const foldersFor = (id: string) => state.value?.folders.categories[id] ?? [];
const folders = computed(() => foldersFor(categoryId.value));
const activeFolder = computed(() => folders.value.find((folder) => folder.id === filter.value));
const templates = computed(() => state.value?.lists[newList.value]?.items.filter((item) => !item.custom) ?? []);

function hasUncategorized(id: string): boolean {
  return [...(categorySources.get(id)?.keys() ?? [])].some((source) =>
    state.value?.lists[source]?.items.some((item) => !item.subcategory));
}

const categoryRows = computed<PartRow[]>(() => sources.value.flatMap((source) =>
  (state.value?.lists[source.id]?.items ?? []).map((item) => ({ key: source.id + "/" + item.id, source, item }))));
const rows = computed(() => {
  const text = query.value.trim().toLowerCase();
  return categoryRows.value.filter(({ source, item }) =>
    (filter.value === all || (item.subcategory ?? "") === filter.value) &&
    (!typeFilter.value || source.id === typeFilter.value) &&
    (!text || item.label.toLowerCase().includes(text) || item.id.includes(text)));
});
const selected = computed(() => categoryRows.value.find((row) => row.key === selectedKey.value));

function displayCategory(label: string): string {
  return label.toLowerCase().replace(/(^|[ /])([a-z])/g, (_, before: string, char: string) => before + char.toUpperCase());
}

function markDirty(): void {
  dirty.value = true;
  error.value = "";
  status.value = "Unsaved changes";
}

function setList(id: string, items: readonly CatalogItemFile[]): void {
  if (!state.value) return;
  state.value.lists[id] = { ...state.value.lists[id], items };
  markDirty();
}

function updatePart(row: PartRow, part: CatalogItemFile): void {
  const list = state.value?.lists[row.source.id];
  if (list) setList(row.source.id, list.items.map((item) => item.id === row.item.id ? part : item));
}

function movePart(item: CatalogItemFile, subcategory: string): CatalogItemFile {
  const moved = { ...item, subcategory: subcategory || undefined };
  return moved;
}

function toggleCategory(id: string): void {
  if (openCategories.has(id) && categoryId.value === id) {
    openCategories.delete(id);
  } else selectFolder(id, all);
}

function selectFolder(id: string, folder: string): void {
  if (categoryId.value !== id) {
    selectedKey.value = "";
    typeFilter.value = "";
    query.value = "";
  }
  openCategories.add(id);
  categoryId.value = id;
  filter.value = folder;
  checked.clear();
  folderEdit.value = null;
  adding.value = false;
}

function editFolder(action: NonNullable<typeof folderEdit.value>): void {
  folderName.value = action === "rename" ? activeFolder.value?.label ?? "" : "";
  destination.value = "";
  folderEdit.value = action;
}

function submitFolder(): void {
  if (!state.value || !folderEdit.value) return;
  const action = folderEdit.value;
  const label = folderName.value.trim();
  const normalized = label.toLowerCase();
  const renamedId = action === "rename" ? filter.value : null;
  const duplicate = folders.value.some((folder) => folder.id !== renamedId && folder.label.toLowerCase() === normalized);
  if (action !== "delete" && (!label || ["all", "uncategorized"].includes(normalized) || duplicate)) {
    error.value = "Enter a unique folder name. All and Uncategorized are built-in views.";
    return;
  }
  let next: readonly PartFolder[];
  const id = filter.value;
  if (action === "new") {
    const folder = { id: "folder-" + crypto.randomUUID(), label };
    next = [...folders.value, folder];
    filter.value = folder.id;
  } else if (action === "rename") {
    next = folders.value.map((folder) => folder.id === id ? { ...folder, label } : folder);
  } else {
    next = folders.value.filter((folder) => folder.id !== id);
    for (const { id: listId } of sources.value) {
      const items = state.value.lists[listId].items;
      if (items.some((item) => item.subcategory === id)) {
        setList(listId, items.map((item) => item.subcategory === id ? movePart(item, destination.value) : item));
      }
    }
    filter.value = all;
  }
  state.value.folders.categories = { ...state.value.folders.categories, [categoryId.value]: next };
  checked.clear();
  folderEdit.value = null;
  markDirty();
}

function toggleRow(key: string): void {
  if (checked.has(key)) checked.delete(key);
  else checked.add(key);
}

function toggleVisible(): void {
  const remove = rows.value.every((row) => checked.has(row.key));
  for (const { key } of rows.value) {
    if (remove) checked.delete(key);
    else checked.add(key);
  }
}

function moveSelected(): void {
  if (!state.value) return;
  for (const source of sources.value) {
    const items = state.value.lists[source.id].items;
    if (items.some((item) => checked.has(source.id + "/" + item.id))) {
      setList(source.id, items.map((item) => checked.has(source.id + "/" + item.id) ? movePart(item, bulkDestination.value) : item));
    }
  }
  checked.clear();
}

function renamePart(row: PartRow, event: Event): void {
  const input = event.target as HTMLInputElement;
  const label = input.value.trim();
  if (!label) {
    input.value = row.item.label;
    return;
  }
  if (label !== row.item.label) updatePart(row, { ...row.item, label });
}

function setHidden(event: Event): void {
  if (selected.value) updatePart(selected.value, { ...selected.value.item, hidden: (event.target as HTMLInputElement).checked || undefined });
}

function setPartFolder(event: Event): void {
  if (selected.value) updatePart(selected.value, movePart(selected.value.item, (event.target as HTMLSelectElement).value));
}

function openAdd(): void {
  newList.value = typeFilter.value || sources.value[0]?.id || "";
  newTemplate.value = "";
  newLabel.value = "";
  adding.value = true;
}

watch(newList, () => { newTemplate.value = ""; });

function addPart(): void {
  const template = templates.value.find((item) => item.id === newTemplate.value);
  const label = newLabel.value.trim();
  if (!template || !label) return;
  const subcategory = filter.value === all ? template.subcategory : filter.value || undefined;
  insertPart(newList.value, { id: "", label, pack: template.pack, frame: template.frame, subcategory, custom: true });
  adding.value = false;
}

function clonePart(): void {
  if (selected.value) {
    const { item, source } = selected.value;
    insertPart(source.id, { ...item, label: (item.label.slice(0, 114) + " Copy"), custom: true, hidden: undefined });
  }
}

function insertPart(list: string, item: CatalogItemFile): void {
  if (!state.value) return;
  const id = "custom-" + crypto.randomUUID();
  setList(list, [...state.value.lists[list].items, { ...item, id }]);
  selectedKey.value = list + "/" + id;
  assetMode.value = "texture";
}

function openPart(row: PartRow, mode: "mesh" | "texture" = "texture"): void {
  selectedKey.value = row.key;
  assetMode.value = mode;
}

function applyAssets(assets: PartAssets): void {
  if (!selected.value) return;
  updatePart(selected.value, {
    ...selected.value.item,
    assets: Object.keys(assets.meshes ?? {}).length || Object.keys(assets.textures ?? {}).length ? assets : undefined,
  });
  previewIfOpen();
}

const inventoryCache = new Map<string, ReturnType<typeof targetsInSample>>();
function inventory(row: PartRow): ReturnType<typeof targetsInSample> {
  const key = row.source.id + ":" + row.item.pack;
  const seen = inventoryCache.get(key);
  if (seen) return seen;
  const info = { meshes: [] as PartTarget[], textures: [] as PartTarget[] };
  if (!manifest.value || row.source.id === WEAPON_LIST) return info;
  for (const sample of partSamples(manifest.value, row.source.fields, row.item, false)) {
    const options = targetsInSample(manifest.value, sample);
    info.meshes.push(...options.meshes);
    info.textures.push(...options.textures);
  }
  inventoryCache.set(key, info);
  return info;
}

function assetRefs(row: PartRow, type: "meshes" | "textures"): string[] {
  const m = manifest.value;
  if (!m) return [];
  const overrides = row.item.assets?.[type] ?? {};
  const refs = new Set(Object.values(overrides).map((asset) => asset.src));
  for (const { key, original } of inventory(row)[type]) {
    if (overrides[key]) continue;
    const picture = m.pictures[original];
    const src = type === "meshes" ? m.models[original]?.src : picture?.hd?.src ?? picture?.src;
    if (src) refs.add(src);
  }
  return [...refs];
}

function assetSummary(row: PartRow, type: "meshes" | "textures"): string {
  const refs = assetRefs(row, type);
  if (!refs.length) return type === "meshes" ? "Shared / none" : "None";
  const lead = refs[0].startsWith("assets/") ? "Custom asset" : refs[0].split("/").at(-1);
  return refs.length > 1 ? `${lead} +${refs.length - 1}` : lead ?? "";
}

const selectedSamples = computed(() => manifest.value && selected.value
  ? partSamples(manifest.value, selected.value.source.fields, selected.value.item, true) : []);
const selectedTargets = computed(() => {
  const meshes = new Map<string, PartTarget>();
  const textures = new Map<string, PartTarget>();
  if (manifest.value) {
    for (const sample of selectedSamples.value) {
      const assets = targetsInSample(manifest.value, sample);
      for (const entry of assets.meshes) meshes.set(entry.key, entry);
      for (const entry of assets.textures) textures.set(entry.key, entry);
    }
  }
  return { meshes: [...meshes.values()], textures: [...textures.values()] };
});

const partChannels = computed(() => {
  const field = selected.value?.source.fields[0] ?? "";
  const layout = creatorCostumeLayout.parts.find((part) => part.field === field);
  return channelsForPart(field, layout?.colourFields ?? []);
});

const channelLabels = { colour1: "Costume colour 1", colour2: "Costume colour 2", hair: "Hair colour", skin: "Skin colour" };
const previewColours = reactive({ colour1: 0, colour2: 0, hair: 0, skin: 0 });
const swatches = (channel: PartShade["channel"]) => creatorColours[channel === "hair" || channel === "skin" ? channel : "costume"];
const canvas = ref<HTMLCanvasElement>();
const showPreview = ref(false);
const previewing = ref(false);
const previewMessage = ref("");
let stage: CharacterStage | null = null;
let previewTicket = 0;
let active = true;

function cleanPreview(): void {
  previewTicket += 1;
  stage?.dispose();
  stage = null;
  showPreview.value = false;
  previewing.value = false;
  previewMessage.value = "";
}

watch([selectedKey, assetMode], cleanPreview);

function previewIfOpen(): void {
  if (showPreview.value) void preview();
}

function assetUrl(src: string): string {
  return uploads.get(src)?.url ?? creatorAssetUrl(src);
}

function stageUpload(file: File, extension: "png" | "glb"): string {
  const src = `assets/characters/creator/custom/${crypto.randomUUID()}.${extension}`;
  uploads.set(src, { file, url: URL.createObjectURL(file) });
  return src;
}

function previewAssets(assets: PartAssets | undefined): PartAssets | undefined {
  if (!assets) return;
  const draft = (src: string) => uploads.get(src)?.url ?? src;
  return {
    meshes: Object.fromEntries(Object.entries(assets.meshes ?? {}).map(([key, value]) => [key, { ...value, src: draft(value.src) }])),
    textures: Object.fromEntries(Object.entries(assets.textures ?? {}).map(([key, value]) => [key, {
      ...value, src: draft(value.src), mask: value.mask ? draft(value.mask) : undefined,
    }])),
  };
}

async function preview(): Promise<void> {
  const row = selected.value;
  const m = manifest.value;
  if (!row || !m || !state.value) return;
  const ticket = ++previewTicket;
  previewing.value = true;
  previewMessage.value = "";
  showPreview.value = true;
  await nextTick();
  try {
    const { CharacterStage } = await import("@/render/character/CharacterStage");
    if (!canvas.value || ticket !== previewTicket) return;
    stage ??= new CharacterStage(canvas.value, m);
    const lists = { ...state.value.lists };
    lists[row.source.id] = { ...lists[row.source.id], items: lists[row.source.id].items.map((item) =>
      item.id === row.item.id ? { ...item, assets: previewAssets(item.assets) } : item) };
    const catalog = new CreatorCatalog(creatorCostumeLayout, lists, creatorColours, state.value.folders.categories);
    const look = new CharacterLookBook(m, catalog);
    const picked = target.value;
    const sample = picked ? selectedSamples.value.find((entry) =>
      targetsInSample(m, entry)[assetMode.value === "mesh" ? "meshes" : "textures"].some((option) => option.key === picked.key)) : undefined;
    const context = sample ?? selectedSamples.value[0];
    const costume: WrestlerCostume = look.normalise({ fields: {} });
    for (const [field, value] of Object.entries(context?.record ?? {})) look.setValue(costume, field, value);
    const field = context?.field ?? row.source.fields[0];
    if (field !== WEAPON_FIELD) look.setValue(costume, field, row.item.pack, row.item.id);
    const binding = creatorCostumeLayout.parts.find((part) => part.field === field);
    for (const [index, name] of (binding?.colourFields ?? []).entries()) {
      look.setValue(costume, name, index ? previewColours.colour2 : binding?.colourList === "hair" ? previewColours.hair : previewColours.colour1);
    }
    look.setValue(costume, "skin_color", previewColours.skin);
    look.setValue(costume, "hair_color", previewColours.hair);
    const weapon = field === WEAPON_FIELD ? {
      specificWeapon: row.item.pack, weaponPart: row.item.id,
    } : undefined;
    const summary = await stage.build(look.recipe(costume, { entrance: field === "entrance_attire", weapon }), 1);
    if (ticket !== previewTicket) return;
    stage.view(activeCategory.value?.camera ?? "front");
    previewMessage.value = summary?.problems.join(" · ") ?? "";
  } catch (failure) {
    if (ticket === previewTicket) previewMessage.value = failure instanceof Error ? failure.message : String(failure);
  } finally {
    if (ticket === previewTicket) previewing.value = false;
  }
}

async function save(): Promise<void> {
  if (saving.value || !state.value) return;
  const payload = JSON.parse(JSON.stringify(state.value)) as CreatorPartsSnapshot;
  saving.value = true;
  status.value = "";
  error.value = "";
  try {
    const used = new Set<string>();
    for (const list of Object.values(payload.lists)) {
      for (const item of list.items) {
        for (const { src } of Object.values(item.assets?.meshes ?? {})) used.add(src);
        for (const { src, mask } of Object.values(item.assets?.textures ?? {})) {
          used.add(src);
          if (mask) used.add(mask);
        }
      }
    }
    const encoded = await Promise.all([...uploads].filter(([src]) => used.has(src)).map(async ([src, { file }]) => {
      const reader = new FileReader();
      const base64 = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      return [src, base64];
    }));
    const response = await fetch(CREATOR_PARTS_ENDPOINT, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, uploads: Object.fromEntries(encoded) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    if (!active) return;
    if (JSON.stringify(state.value) === JSON.stringify(payload)) {
      state.value = result;
      dirty.value = false;
      status.value = "Catalog saved";
      for (const { url } of uploads.values()) URL.revokeObjectURL(url);
      uploads.clear();
    } else {
      state.value.revision = result.revision;
      for (const [src] of encoded) {
        const upload = uploads.get(src);
        if (upload) URL.revokeObjectURL(upload.url);
        uploads.delete(src);
      }
      status.value = "Catalog saved. Newer edits are unsaved.";
    }
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure);
    status.value = "Unsaved changes";
  } finally {
    saving.value = false;
  }
}

function back(): void {
  if (dirty.value) leaveDialog.value?.showModal();
  else emit("back");
}
function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (dirty.value) event.preventDefault();
}

onMounted(async () => {
  window.addEventListener("beforeunload", onBeforeUnload);
  try {
    const [response, m] = await Promise.all([fetch(CREATOR_PARTS_ENDPOINT), loadCreatorManifest()]);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    state.value = result;
    manifest.value = m;
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure);
  }
});
onBeforeUnmount(() => {
  active = false;
  window.removeEventListener("beforeunload", onBeforeUnload);
  cleanPreview();
  for (const { url } of uploads.values()) URL.revokeObjectURL(url);
});
</script>

<style scoped>
.creator-parts {
  --panel: #151e2c;
  --outline: #344359;
  --muted: #abb9cb;
  --accent: #d2ee9d;
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #0e1520;
  color: #edf2f9;
  font: 14px/1.5 system-ui, sans-serif;
}
.creator-header, .section-head, .toolbar, .actions, .inline-form, .swatches {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.6rem;
}
.creator-header {
  flex: none;
  padding: 0.9rem 1.2rem;
  background: var(--panel);
  border-bottom: 1px solid var(--outline);
}
h1, h2 { margin: 0; line-height: 1.25; }
h1 { font-size: 1.4rem; }
h2 { font-size: 1.15rem; }
.save-status { margin-left: auto; color: var(--muted); }
.workspace { display: flex; flex: 1; min-height: 0; }
.sidebar, .detail { flex: none; overflow: auto; background: var(--panel); }
.sidebar { width: 11.7rem; padding: 0.65rem; border-right: 1px solid var(--outline); }
.sidebar button {
  width: 100%;
  display: block;
  text-align: left;
  background: transparent;
  border-color: transparent;
}
.sidebar .category { font-weight: 650; }
.folder-list { margin-left: 0.55rem; padding-left: 0.35rem; border-left: 1px solid var(--outline); }
.folder-list button { color: var(--muted); }
.folder-list button[aria-current] { background: #263746; color: var(--accent); }
.catalog { display: flex; flex-direction: column; flex: 1; min-width: 0; padding: 1rem; gap: 0.8rem; }
.section-head { justify-content: space-between; }
.view-label, small { color: var(--muted); }
.toolbar { align-items: end; }
label { display: grid; gap: 0.25rem; }
.search { flex: 1 1 10rem; }
button, input, select, :deep(textarea) {
  color: inherit;
  font: inherit;
  background: #111a26;
  border: 1px solid var(--outline);
  border-radius: 5px;
  padding: 0.32rem 0.52rem;
  min-width: 0;
}
button { cursor: pointer; }
button:hover:enabled { background: #25364a; }
button.primary { background: var(--accent); color: #1b2711; border-color: var(--accent); font-weight: 700; }
button.primary:hover:enabled { background: #e8f7c7; }
button:disabled { cursor: default; opacity: 0.52; }
button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid #b6d4ff; outline-offset: 2px; }
.inline-form { padding: 0.65rem; background: var(--panel); align-items: end; }
.table-wrap { overflow: auto; border: 1px solid var(--outline); border-radius: 5px; }
table { border-collapse: collapse; width: 100%; }
th, td { padding: 0.48rem; text-align: left; border-bottom: 1px solid var(--outline); }
th { position: sticky; top: 0; background: #202c3e; z-index: 1; }
td > input:not([type=checkbox]) { width: 100%; min-width: 6rem; }
td small { display: block; margin-left: 0.3rem; }
.selected { background: #1c3043; }
.id-link, .asset-link { padding: 0.2rem; border: 0; background: transparent; text-align: left; }
.id-link { color: #c1dcff; font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
.asset-link { color: var(--muted); }
.detail { width: min(25rem, 34vw); border-left: 1px solid var(--outline); padding: 1rem; }
.detail > * + * { margin-top: 0.85rem; }
.detail code { color: var(--muted); overflow-wrap: anywhere; }
.check-label { display: flex; align-items: center; }
.preview canvas { display: block; width: 100%; height: 260px; background: #0b111b; border: 1px solid var(--outline); touch-action: none; }
.swatches, .preview canvas { margin-top: 0.6rem; }
.loading, .empty, .error { margin: 0; padding: 0.75rem 1rem; }
.error { color: #ffc4b9; background: #3b1c20; white-space: pre-wrap; max-height: 24vh; overflow: auto; }
dialog { background: var(--panel); color: inherit; border: 1px solid var(--outline); border-radius: 8px; padding: 1rem; }
dialog::backdrop { background: #080b12b0; }
dialog .actions { margin-top: 1rem; }
@media (max-width: 760px) {
  .sidebar { width: 8rem; }
  .catalog { padding: 0.55rem; }
  .detail { position: absolute; right: 0; bottom: 0; width: min(25rem, 90vw); max-height: 78%; z-index: 3; box-shadow: 0 0 40px #0008; }
}
</style>
