<!--
  Creator Parts 2 — Local catalog organizer & renamer for HD Character Creator 2.
  Mirrors `src/ui/CreatorParts.vue` so parts, meshes, textures, layers, and
  accessories can be renamed, hidden, grouped into custom
  folders, moved across the 17 Appearance categories, previewed in 3D, and saved
  straight back to `data/creator2/parts-catalog.json`.
-->
<template>
  <main class="creator-parts">
    <header class="creator-header">
      <button type="button" class="back" :disabled="saving" @click="back">&larr; Settings</button>
      <h1>Creator Parts 2</h1>
      <span class="save-status" role="status">{{ status }}</span>
      <button type="button" class="primary" :disabled="!dirty || saving" @click="save">
        {{ saving ? "Saving…" : "Save changes" }}
      </button>
    </header>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="!catalogData" class="loading">{{ error ? "Catalog unavailable." : "Loading Creator Parts 2 catalog…" }}</p>

    <div v-else class="workspace">
      <!-- Left Sidebar: exact 17 Appearance categories & folders -->
      <nav aria-label="Part categories" class="sidebar">
        <section v-for="category in ALL_APPEARANCE_CATEGORIES" :key="category.id">
          <button
            type="button"
            class="category"
            :aria-expanded="openCategories.has(category.id)"
            @click="toggleCategory(category.id)"
          >
            <span>{{ displayCategory(category.label) }}</span>
            <small class="cat-count">{{ countInCategory(category.id) }}</small>
          </button>
          <div v-if="openCategories.has(category.id)" class="folder-list">
            <button
              type="button"
              :aria-current="categoryId === category.id && filter === all ? 'true' : undefined"
              @click="selectFolder(category.id, all)"
            >
              All ({{ countInCategory(category.id) }})
            </button>
            <button
              v-for="folder in foldersFor(category.id)"
              :key="folder.id"
              type="button"
              :aria-current="categoryId === category.id && filter === folder.id ? 'true' : undefined"
              @click="selectFolder(category.id, folder.id)"
            >
              {{ folder.label }} ({{ countInFolder(category.id, folder.id) }})
            </button>
            <button
              v-if="hasUncategorized(category.id)"
              type="button"
              :aria-current="categoryId === category.id && filter === '' ? 'true' : undefined"
              @click="selectFolder(category.id, '')"
            >
              Uncategorized ({{ countInFolder(category.id, "") }})
            </button>
          </div>
        </section>
      </nav>

      <!-- Center Table: searchable, filterable, inline-renameable parts -->
      <section class="catalog" aria-label="Creator 2 part catalog">
        <div class="section-head">
          <div>
            <h2>{{ displayCategory(activeCategory?.label ?? "") }}</h2>
            <div class="view-label">
              {{ activeFolder?.label ?? (filter === all ? "All" : "Uncategorized") }} &middot; {{ rows.length }} parts
            </div>
          </div>
          <div class="actions">
            <button type="button" @click="editFolder('new')">New folder</button>
            <button v-if="activeFolder" type="button" @click="editFolder('rename')">Rename folder</button>
            <button v-if="activeFolder" type="button" @click="editFolder('delete')">Delete folder</button>
          </div>
        </div>

        <form v-if="folderEdit" class="inline-form" @submit.prevent="submitFolder">
          <template v-if="folderEdit !== 'delete'">
            <label>Folder name <input v-model="folderName" required maxlength="80" /></label>
            <button type="submit">{{ folderEdit === "new" ? "Create folder" : "Save name" }}</button>
          </template>
          <template v-else>
            <label>
              Move parts to
              <select v-model="destination" aria-label="Move parts to">
                <option value="">Uncategorized</option>
                <option v-for="folder in folders.filter((entry) => entry.id !== filter)" :key="folder.id" :value="folder.id">
                  {{ folder.label }}
                </option>
              </select>
            </label>
            <button type="submit">Delete {{ activeFolder?.label }}</button>
          </template>
          <button type="button" @click="folderEdit = null">Cancel</button>
        </form>

        <div class="toolbar">
          <label class="search">
            Search
            <input v-model="query" type="search" placeholder="ID, label, mesh, or texture" />
          </label>
          <label v-if="availableKinds.length > 1">
            Type
            <select v-model="kindFilter" aria-label="Filter by part kind">
              <option value="">All types</option>
              <option v-for="k in availableKinds" :key="k" :value="k">{{ KIND_LABELS[k] ?? k }}</option>
            </select>
          </label>
          <label>
            Kit
            <select v-model="kitFilter" aria-label="Filter by kit">
              <option value="">All kits</option>
              <option value="10">2010 Kit</option>
              <option value="09">2009 Kit</option>
              <option value="r">Roster</option>
              <option value="preset">Presets</option>
              <option value="u">Unified</option>
            </select>
          </label>
        </div>

        <div v-if="checked.size" class="bulk-bar">
          <strong>{{ checked.size }} selected:</strong>
          <label>
            Folder
            <select v-model="bulkFolder" aria-label="Bulk destination folder">
              <option value="">Uncategorized</option>
              <option v-for="folder in folders" :key="folder.id" :value="folder.id">{{ folder.label }}</option>
            </select>
          </label>
          <button type="button" @click="bulkMoveFolder">Move to folder</button>

          <label>
            Category
            <select v-model="bulkCategory" aria-label="Bulk destination category">
              <option v-for="cat in ALL_APPEARANCE_CATEGORIES" :key="cat.id" :value="cat.id">
                {{ displayCategory(cat.label) }}
              </option>
            </select>
          </label>
          <button type="button" @click="bulkMoveCategory">Move category</button>

          <button type="button" @click="bulkSetHidden(true)">Hide</button>
          <button type="button" @click="bulkSetHidden(false)">Unhide</button>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">
                  <input
                    type="checkbox"
                    aria-label="Select visible parts"
                    :disabled="!rows.length"
                    :checked="rows.length > 0 && rows.every((row) => checked.has(row.id))"
                    @change="toggleVisible"
                  />
                </th>
                <th scope="col">Preview</th>
                <th scope="col">ID</th>
                <th scope="col">Label</th>
                <th scope="col">Type</th>
                <th scope="col">Mesh</th>
                <th scope="col">Texture</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in rows"
                :key="row.id"
                :class="{ selected: selectedId === row.id, hiddenRow: row.hidden }"
              >
                <td>
                  <input
                    type="checkbox"
                    :aria-label="'Select ' + row.id"
                    :checked="checked.has(row.id)"
                    @change="toggleRow(row.id)"
                  />
                </td>
                <td>
                  <button type="button" class="thumb-btn" @click="selectRow(row)">
                    <img v-if="thumbOf(row.thumbKey)" :src="thumbOf(row.thumbKey)!" alt="" loading="lazy" />
                    <span v-else class="thumb-none">&mdash;</span>
                  </button>
                </td>
                <td>
                  <button type="button" class="id-link" @click="selectRow(row)">{{ row.id }}</button>
                  <small v-if="row.hidden" class="badge-hidden">Hidden</small>
                </td>
                <td>
                  <input
                    :aria-label="'Label for ' + row.id"
                    :value="row.label"
                    maxlength="120"
                    @change="renamePart(row, ($event.target as HTMLInputElement).value)"
                  />
                </td>
                <td><span class="kind-pill">{{ KIND_LABELS[row.kind] ?? row.kind }}</span></td>
                <td class="mono">{{ row.meshRef ?? "—" }}</td>
                <td class="mono">{{ row.textureRef ?? "—" }}</td>
              </tr>
              <tr v-if="!rows.length">
                <td colspan="7" class="empty">No parts match this view.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Right Detail Inspector & Live 3D Wrestler Preview -->
      <aside v-if="selected" class="detail" aria-label="Selected part">
        <div class="section-head">
          <div>
            <h2>{{ selected.label }}</h2>
            <code>{{ selected.id }}</code>
          </div>
          <button type="button" aria-label="Close part details" @click="selectedId = ''">&times;</button>
        </div>

        <div v-if="thumbOf(selected.thumbKey)" class="detail-thumb">
          <img :src="thumbOf(selected.thumbKey)!" alt="" />
        </div>

        <label>
          Display label
          <input
            :value="selected.label"
            maxlength="120"
            @change="renamePart(selected, ($event.target as HTMLInputElement).value)"
          />
        </label>

        <label>
          Category
          <select
            :value="selected.category"
            aria-label="Category"
            @change="setPartCategory(selected, ($event.target as HTMLSelectElement).value)"
          >
            <option v-for="cat in ALL_APPEARANCE_CATEGORIES" :key="cat.id" :value="cat.id">
              {{ displayCategory(cat.label) }}
            </option>
          </select>
        </label>

        <label>
          Folder
          <select
            :value="selected.subcategory ?? ''"
            aria-label="Folder"
            @change="setPartFolder(selected, ($event.target as HTMLSelectElement).value)"
          >
            <option value="">Uncategorized</option>
            <option v-for="folder in foldersFor(selected.category)" :key="folder.id" :value="folder.id">
              {{ folder.label }}
            </option>
          </select>
        </label>

        <label class="check-label">
          <input
            type="checkbox"
            :checked="selected.hidden === true"
            @change="setPartHidden(selected, ($event.target as HTMLInputElement).checked)"
          />
          Hidden in HD Character Creator 2
        </label>

        <dl class="refs">
          <dt>Type</dt>
          <dd>{{ KIND_LABELS[selected.kind] ?? selected.kind }}</dd>
          <dt>Kit</dt>
          <dd>{{ selected.kit === "10" ? "2010" : selected.kit === "09" ? "2009" : selected.kit === "r" ? "Roster" : selected.kit === "u" ? "Unified" : "Preset" }}</dd>
          <dt>Mesh ref</dt>
          <dd class="mono">{{ selected.meshRef ?? "None (texture / preset)" }}</dd>
          <dt>Texture ref</dt>
          <dd class="mono">{{ selected.textureRef ?? "None (mesh / preset)" }}</dd>
        </dl>

        <section class="preview">
          <div class="actions">
            <button type="button" class="primary" :disabled="previewing" @click="previewSelected">
              {{ previewing ? "Rendering…" : "Preview on wrestler" }}
            </button>
          </div>
          <canvas v-if="showPreview" ref="previewCanvas" class="preview-canvas" aria-label="3D part preview" />
          <p v-if="previewMessage" role="status" class="preview-msg">{{ previewMessage }}</p>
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
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from "vue";
import { ALL_APPEARANCE_CATEGORIES } from "@/content/characterMenus";
import {
  buildDefaultCreator2PartsCatalog,
  mergeCreator2PartsCatalog,
  type Creator2PartFolder,
  type Creator2PartItem,
  type Creator2PartsCatalogFile,
} from "@/content/creator2Catalog";
import { Creator2DataStore } from "@/content/creator2Data";
import { bodyMorphFromPreset, headMorphFromPreset } from "@/content/creator2Morph";
import { PAINTED_HAIR, newUnifiedState, type UnifiedManifest } from "@/content/creator2Unified";
import { CREATOR2_PARTS_ENDPOINT, type Creator2PartsSnapshot } from "@/content/creator2PartsEndpoint";
import {
  MASCOT_HEAD_FOR,
  customBody,
  customHead,
  layerMapOf,
  newState,
  type Creator2Catalog,
  type Creator2KitId,
  type Creator2MascotId,
  type Creator2State,
} from "@/content/creator2Types";
import { Creator2Stage } from "@/render/character/Creator2Stage";

const emit = defineEmits<{ back: [] }>();
const all = "*";

const KIND_LABELS: Record<string, string> = {
  "body-preset": "Body Preset",
  "head-preset": "Head Preset",
  "roster-body": "Roster Build",
  "roster-head": "Roster Head Shape",
  "roster-face": "Roster Face",
  "roster-hair": "Roster Hair",
  layer: "Texture Layer",
  "hair-mesh": "Hair Mesh",
  "jacket-mesh": "Jacket Mesh",
  "jacket-texture": "Jacket Texture",
  "pants-mesh": "Pants Mesh",
  "pants-texture": "Pants Texture",
  accessory: "Accessory Mesh",
  "mascot-head": "Mascot Head",
  "mascot-suit": "Mascot Suit",
  "unified-body-morph": "Unified Build",
  "unified-head-morph": "Unified Head Shape",
  "unified-body-skin": "Unified Body Skin",
  "unified-face": "Unified Face",
  "unified-facial-hair": "Unified Facial Hair",
  "unified-hairline": "Unified Hairline",
  "unified-tattoo": "Unified Tattoo",
  "unified-clothing-layer": "Unified Skin-Tight Clothing",
  "unified-clothing-mesh": "Unified 3D Garment",
  "unified-hair-mesh": "Unified Hair Mesh",
  "unified-front-hair": "Unified Front Hair",
  "unified-eye-type": "Unified Eyes",
  "unified-eyelashes": "Unified Eyelashes",
  "unified-eyebrows": "Unified Eyebrows",
  "unified-makeup": "Unified Makeup",
  "unified-facepaint": "Unified Face Paint",
  "unified-entrance-prop": "Unified Entrance Prop",
};

const dataStore = new Creator2DataStore();
const kitsLoaded = ref(0);
const runtimeCatalog = shallowRef<Creator2Catalog | null>(null);
const unified = shallowRef<UnifiedManifest | null>(null);
const catalogData = ref<Creator2PartsCatalogFile | null>(null);
const revision = ref("");

const categoryId = ref("body");
const filter = ref(all);
const openCategories = reactive(new Set<string>(["body"]));
const query = ref("");
const kindFilter = ref("");
const kitFilter = ref("");
const checked = reactive(new Set<string>());
const bulkFolder = ref("");
const bulkCategory = ref("hats_caps");
const folderEdit = ref<"new" | "rename" | "delete" | null>(null);
const folderName = ref("");
const destination = ref("");
const selectedId = ref("");
const error = ref("");
const status = ref("");
const dirty = ref(false);
const saving = ref(false);
const leaveDialog = ref<HTMLDialogElement>();

const showPreview = ref(false);
const previewing = ref(false);
const previewMessage = ref("");
const previewCanvas = ref<HTMLCanvasElement | null>(null);
let previewStage: Creator2Stage | null = null;

const activeCategory = computed(() => ALL_APPEARANCE_CATEGORIES.find((c) => c.id === categoryId.value));
const foldersFor = (catId: string): Creator2PartFolder[] => catalogData.value?.folders[catId] ?? [];
const folders = computed(() => foldersFor(categoryId.value));
const activeFolder = computed(() => folders.value.find((f) => f.id === filter.value));

function countInCategory(catId: string): number {
  return catalogData.value?.items.filter((i) => i.category === catId).length ?? 0;
}

function countInFolder(catId: string, folderId: string): number {
  return catalogData.value?.items.filter((i) => i.category === catId && (i.subcategory ?? "") === folderId).length ?? 0;
}

function hasUncategorized(catId: string): boolean {
  return countInFolder(catId, "") > 0;
}

const categoryItems = computed(() =>
  (catalogData.value?.items ?? []).filter((item) => item.category === categoryId.value),
);

const availableKinds = computed(() => [...new Set(categoryItems.value.map((i) => i.kind))]);

const rows = computed(() => {
  const q = query.value.trim().toLowerCase();
  return categoryItems.value.filter((item) => {
    if (filter.value !== all && (item.subcategory ?? "") !== filter.value) return false;
    if (kindFilter.value && item.kind !== kindFilter.value) return false;
    if (kitFilter.value && item.kit !== kitFilter.value) return false;
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      (item.meshRef?.toLowerCase().includes(q) ?? false) ||
      (item.textureRef?.toLowerCase().includes(q) ?? false)
    );
  });
});

const selected = computed(() => catalogData.value?.items.find((i) => i.id === selectedId.value) ?? null);

function displayCategory(label: string): string {
  return label.toLowerCase().replace(/(^|[ /])([a-z])/g, (_, before: string, ch: string) => before + ch.toUpperCase());
}

function thumbOf(key: string | undefined): string | null {
  void kitsLoaded.value;
  if (!key) return null;
  const webp = dataStore.thumbDataUrl(key) ?? (key.endsWith("_mm_H") ? dataStore.thumbDataUrl(key.slice(0, -5)) : null);
  if (webp) return webp;
  const kit: Creator2KitId | null = key.startsWith("10_") ? "10" : key.startsWith("09_") ? "09" : null;
  if (kit) {
    const rest = key.slice(3);
    const direct = dataStore.textureDataUrl(kit, rest);
    if (direct) return direct;
    const map = dataStore.tex[kit];
    if (map) {
      const prefix = `${rest}_`;
      const hit = Object.keys(map).find((k) => k.startsWith(prefix));
      if (hit) return dataStore.textureDataUrl(kit, hit);
    }
  }
  return null;
}

function markDirty(): void {
  dirty.value = true;
  error.value = "";
  status.value = "Unsaved changes";
}

function toggleCategory(id: string): void {
  if (openCategories.has(id) && categoryId.value === id) openCategories.delete(id);
  else selectFolder(id, all);
}

function selectFolder(id: string, folder: string): void {
  if (categoryId.value !== id) {
    selectedId.value = "";
    kindFilter.value = "";
    query.value = "";
    bulkCategory.value = id;
  }
  openCategories.add(id);
  categoryId.value = id;
  filter.value = folder;
  checked.clear();
  folderEdit.value = null;
}

function selectRow(row: Creator2PartItem): void {
  selectedId.value = row.id;
  previewMessage.value = "";
}

function renamePart(item: Creator2PartItem, value: string): void {
  const trimmed = value.trim();
  if (!trimmed) {
    error.value = "Part label cannot be empty.";
    return;
  }
  if (item.label === trimmed) return;
  item.label = trimmed;
  markDirty();
}

function setPartCategory(item: Creator2PartItem, nextCategory: string): void {
  if (item.category === nextCategory) return;
  item.category = nextCategory;
  item.subcategory = undefined;
  markDirty();
}

function setPartFolder(item: Creator2PartItem, nextFolder: string): void {
  item.subcategory = nextFolder || undefined;
  markDirty();
}

function setPartHidden(item: Creator2PartItem, hidden: boolean): void {
  item.hidden = hidden ? true : undefined;
  markDirty();
}

function toggleRow(id: string): void {
  if (checked.has(id)) checked.delete(id);
  else checked.add(id);
}

function toggleVisible(e: Event): void {
  const on = (e.target as HTMLInputElement).checked;
  for (const row of rows.value) {
    if (on) checked.add(row.id);
    else checked.delete(row.id);
  }
}

function bulkMoveFolder(): void {
  if (!catalogData.value) return;
  for (const item of catalogData.value.items) {
    if (checked.has(item.id)) item.subcategory = bulkFolder.value || undefined;
  }
  checked.clear();
  markDirty();
}

function bulkMoveCategory(): void {
  if (!catalogData.value || !bulkCategory.value) return;
  for (const item of catalogData.value.items) {
    if (checked.has(item.id)) {
      item.category = bulkCategory.value;
      item.subcategory = undefined;
    }
  }
  checked.clear();
  markDirty();
}

function bulkSetHidden(hidden: boolean): void {
  if (!catalogData.value) return;
  for (const item of catalogData.value.items) {
    if (checked.has(item.id)) item.hidden = hidden ? true : undefined;
  }
  checked.clear();
  markDirty();
}

function editFolder(action: NonNullable<typeof folderEdit.value>): void {
  folderName.value = action === "rename" ? activeFolder.value?.label ?? "" : "";
  destination.value = "";
  folderEdit.value = action;
}

function submitFolder(): void {
  if (!catalogData.value || !folderEdit.value) return;
  const action = folderEdit.value;
  const label = folderName.value.trim();
  const norm = label.toLowerCase();
  const renamedId = action === "rename" ? filter.value : null;
  const dup = folders.value.some((f) => f.id !== renamedId && f.label.toLowerCase() === norm);
  if (action !== "delete" && (!label || ["all", "uncategorized"].includes(norm) || dup)) {
    error.value = "Enter a unique folder name. All and Uncategorized are built-in views.";
    return;
  }
  const current = [...folders.value];
  if (action === "new") {
    const slug = norm.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "folder";
    const id = current.some((f) => f.id === slug) ? `${slug}-${Date.now().toString(36)}` : slug;
    current.push({ id, label });
    catalogData.value.folders[categoryId.value] = current;
    filter.value = id;
  } else if (action === "rename") {
    catalogData.value.folders[categoryId.value] = current.map((f) => (f.id === filter.value ? { ...f, label } : f));
  } else {
    const removed = filter.value;
    catalogData.value.folders[categoryId.value] = current.filter((f) => f.id !== removed);
    for (const item of catalogData.value.items) {
      if (item.category === categoryId.value && item.subcategory === removed) {
        item.subcategory = destination.value || undefined;
      }
    }
    filter.value = destination.value || all;
  }
  folderEdit.value = null;
  markDirty();
}

function buildPreviewStateFor(item: Creator2PartItem): { state: Creator2State; faceCam: boolean } {
  const s = newState();
  let faceCam = ["head", "face", "hair", "facial_hair", "masks_etc", "hats_caps"].includes(item.category);

  if (item.kit === "u") {
    const id = item.optionId ?? "";
    const u = (s.unified = newUnifiedState(unified.value?.bodyMorphs.find((m) => m.id === id)?.female ? "female" : "male"));
    const worn = [{ id, color: null }];
    if (item.kind === "unified-body-morph") u.bodyMorph = id;
    else if (item.kind === "unified-head-morph") u.headMorph = id;
    else if (item.kind === "unified-body-skin") u.bodySkin = id;
    else if (item.kind === "unified-face") u.face = id;
    else if (item.kind === "unified-facial-hair") u.facialHair = id;
    else if (item.kind === "unified-hair-mesh") u.hair = id;
    else if (item.kind === "unified-tattoo") u.tattoos = [id];
    else if (item.kind === "unified-clothing-layer") u.layers = worn;
    else if (item.kind === "unified-clothing-mesh") u.meshes = worn;
    else if (item.kind === "unified-front-hair") u.frontHair = id;
    else if (item.kind === "unified-eye-type") u.eyeType = id;
    else if (item.kind === "unified-eyelashes") u.eyelashes = id;
    else if (item.kind === "unified-eyebrows") u.eyebrows = id;
    else if (item.kind === "unified-makeup") u.makeup = id;
    else if (item.kind === "unified-facepaint") u.facepaint = id;
    else if (item.kind === "unified-entrance-prop") {
      u.entranceProps = worn;
      u.previewEntrance = true;
    } else if (item.kind === "unified-hairline") {
      u.hairline = id;
      u.hair = PAINTED_HAIR;
    }
    return { state: s, faceCam };
  }

  switch (item.kind) {
    case "body-preset":
      s.bodyMorph = bodyMorphFromPreset(item.optionId ?? "athletic");
      faceCam = false;
      break;
    case "head-preset":
      s.headMorph = headMorphFromPreset(item.optionId ?? "default");
      faceCam = true;
      break;
    case "roster-body":
      s.bodyMorph.shapeSrc = item.optionId ?? null;
      s.bodyMorph.shapeAmount = 1;
      faceCam = false;
      break;
    case "roster-head":
      s.headMorph.shapeSrc = item.optionId ?? null;
      s.headMorph.shapeAmount = 1;
      faceCam = true;
      break;
    case "roster-face":
      s.head = { src: item.optionId ?? "2010_Cena", hair: "orig", special: "", layers: {} };
      faceCam = true;
      break;
    case "roster-hair":
      s.head.hair = `r:${item.optionId}`;
      faceCam = true;
      break;
    case "hair-mesh":
      s.head.hair = `${item.kit}:${item.optionId}`;
      faceCam = true;
      break;
    case "mascot-head":
      s.head.special = item.optionId ?? "";
      faceCam = true;
      break;
    case "mascot-suit":
      s.body = { ...customBody("10"), src: item.optionId ?? "mk1" };
      s.head.special = MASCOT_HEAD_FOR[(item.optionId as Creator2MascotId) ?? "mk1"] ?? "";
      faceCam = false;
      break;
    case "pants-mesh":
      s.body = customBody(item.kit as Creator2KitId);
      s.body.pants = item.optionId ?? "";
      s.body.ptex = runtimeCatalog.value?.kits[item.kit as Creator2KitId].pants[item.optionId ?? ""]?.[0] ?? "";
      faceCam = false;
      break;
    case "pants-texture":
      s.body = customBody(item.kit as Creator2KitId);
      s.body.pants = item.layerKey ?? "";
      s.body.ptex = item.optionId ?? "";
      faceCam = false;
      break;
    case "jacket-mesh":
      s.body = customBody(item.kit as Creator2KitId);
      s.body.jacket = item.optionId ?? "";
      s.body.jtex = runtimeCatalog.value?.kits[item.kit as Creator2KitId].jackets[item.optionId ?? ""]?.[0] ?? "";
      faceCam = false;
      break;
    case "jacket-texture":
      s.body = customBody(item.kit as Creator2KitId);
      s.body.jacket = item.layerKey ?? "";
      s.body.jtex = item.optionId ?? "";
      faceCam = false;
      break;
    case "accessory":
      s.acc = [{ kit: item.kit as Creator2KitId, id: item.optionId ?? "", color: null }];
      faceCam = true;
      break;
    case "layer": {
      const kit = item.kit as Creator2KitId;
      const key = item.layerKey ?? "";
      if (["face", "eye", "brow", "lip", "paint", "beard", "mask"].includes(key)) {
        s.head = customHead(kit);
        layerMapOf(s, key)[key] = { id: item.optionId ?? "", color: null };
        faceCam = true;
      } else {
        s.body = customBody(kit);
        layerMapOf(s, key)[key] = { id: item.optionId ?? "", color: null };
        faceCam = false;
      }
      break;
    }
  }
  return { state: s, faceCam };
}

async function previewSelected(): Promise<void> {
  if (!selected.value || !runtimeCatalog.value) return;
  previewing.value = true;
  previewMessage.value = "Assembling 3D preview…";
  showPreview.value = true;
  await nextTick();
  try {
    if (!previewStage && previewCanvas.value) {
      previewStage = new Creator2Stage(previewCanvas.value, dataStore);
    }
    if (!previewStage) return;
    const { state: previewState, faceCam } = buildPreviewStateFor(selected.value);
    await previewStage.build(previewState);
    previewStage.camMode = faceCam ? "face" : "body";
    previewStage.frame();
    previewMessage.value = previewStage.warnings[0] ?? "";
  } catch (err) {
    previewMessage.value = err instanceof Error ? err.message : String(err);
  } finally {
    previewing.value = false;
  }
}

async function save(): Promise<void> {
  if (!catalogData.value || saving.value) return;
  saving.value = true;
  error.value = "";
  status.value = "Saving…";
  try {
    const res = await fetch(CREATOR2_PARTS_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revision: revision.value,
        catalog: JSON.parse(JSON.stringify(catalogData.value)),
      }),
    });
    const body = (await res.json()) as Creator2PartsSnapshot & { error?: string };
    if (!res.ok) throw new Error(body.error ?? `Save failed (${res.status})`);
    revision.value = body.revision;
    catalogData.value = body.catalog;
    dirty.value = false;
    status.value = "Saved to data/creator2/parts-catalog.json";
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
    status.value = "Save failed";
  } finally {
    saving.value = false;
  }
}

function back(): void {
  if (dirty.value) leaveDialog.value?.showModal();
  else emit("back");
}

onMounted(async () => {
  try {
    const [cat, snapRes] = await Promise.all([
      dataStore.init(),
      fetch(CREATOR2_PARTS_ENDPOINT, { cache: "no-store" }),
    ]);
    runtimeCatalog.value = cat;
    unified.value = await dataStore.unified.manifest();
    kitsLoaded.value += 1;
    void dataStore.loadKit("09").then(() => {
      kitsLoaded.value += 1;
    });
    if (!snapRes.ok) {
      const body = (await snapRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `Could not load Creator Parts 2 (${snapRes.status})`);
    }
    const snap = (await snapRes.json()) as Creator2PartsSnapshot;
    revision.value = snap.revision;
    catalogData.value = mergeCreator2PartsCatalog(buildDefaultCreator2PartsCatalog(cat, unified.value), snap.catalog);
    status.value = `Loaded ${catalogData.value.items.length} parts`;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
});

onBeforeUnmount(() => {
  previewStage?.dispose();
  previewStage = null;
});
</script>

<style scoped>
.creator-parts {
  position: fixed;
  inset: 0;
  z-index: 20;
  background: #10141f;
  color: #edf2ff;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  display: flex;
  flex-direction: column;
}

.creator-header {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.75rem 1.1rem;
  background: #161d2e;
  border-bottom: 1px solid #2b3752;
}

.creator-header h1 {
  margin: 0;
  font-size: 1.15rem;
}

.save-status {
  margin-left: auto;
  font-size: 0.88rem;
  color: #a9bbd9;
}

.error {
  margin: 0;
  padding: 0.65rem 1.1rem;
  background: #441822;
  color: #ffd5dc;
  border-bottom: 1px solid #8c2b3e;
}

.loading {
  padding: 2rem;
  color: #a9bbd9;
}

.workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 15.5rem 1fr auto;
}

.sidebar {
  overflow-y: auto;
  background: #141a29;
  border-right: 1px solid #28334d;
  padding: 0.6rem;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.category {
  width: 100%;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.45rem 0.6rem;
  background: transparent;
  color: #d9e4ff;
  border: 0;
  border-radius: 4px;
  text-align: left;
  font-weight: 600;
  cursor: pointer;
}

.category:hover {
  background: #1e2840;
}

.cat-count {
  color: #7d92bc;
  font-weight: 400;
}

.folder-list {
  display: flex;
  flex-direction: column;
  padding-left: 0.75rem;
  gap: 0.12rem;
  margin-bottom: 0.25rem;
}

.folder-list button {
  padding: 0.34rem 0.55rem;
  background: transparent;
  color: #b4c4e4;
  border: 0;
  border-radius: 4px;
  text-align: left;
  font-size: 0.88rem;
  cursor: pointer;
}

.folder-list button[aria-current="true"] {
  background: #274178;
  color: #ffffff;
  font-weight: 600;
}

.catalog {
  min-width: 0;
  display: flex;
  flex-direction: column;
  padding: 0.9rem 1.1rem;
  gap: 0.75rem;
}

.section-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.75rem;
}

.section-head h2 {
  margin: 0;
  font-size: 1.1rem;
}

.view-label {
  font-size: 0.85rem;
  color: #93a7ce;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

button {
  padding: 0.4rem 0.75rem;
  border: 1px solid #3c4d73;
  background: #1f2b47;
  color: #edf2ff;
  border-radius: 4px;
  font: inherit;
  font-size: 0.88rem;
  cursor: pointer;
}

button:hover:not(:disabled) {
  background: #2b3c64;
}

button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

button.primary {
  background: #2f69d8;
  border-color: #5b8ff2;
  color: #ffffff;
  font-weight: 600;
}

button.primary:hover:not(:disabled) {
  background: #3d79ec;
}

.inline-form,
.toolbar,
.bulk-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.65rem;
  padding: 0.55rem 0.7rem;
  background: #171f33;
  border: 1px solid #2b3752;
  border-radius: 6px;
}

.bulk-bar {
  border-color: #466bb8;
  background: #1a2747;
}

label {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.86rem;
  color: #c5d4f1;
}

.search {
  flex: 1;
  min-width: 14rem;
}

.search input {
  flex: 1;
}

input[type="text"],
input[type="search"],
input:not([type]),
select {
  padding: 0.34rem 0.55rem;
  border: 1px solid #3c4d73;
  background: #0f1524;
  color: #edf2ff;
  border-radius: 4px;
  font: inherit;
  font-size: 0.86rem;
}

.table-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border: 1px solid #28334d;
  border-radius: 6px;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.86rem;
}

thead th {
  position: sticky;
  top: 0;
  background: #182136;
  text-align: left;
  padding: 0.5rem 0.6rem;
  border-bottom: 1px solid #2e3b59;
  color: #a7badf;
  z-index: 1;
}

tbody td {
  padding: 0.38rem 0.6rem;
  border-bottom: 1px solid #1e2840;
  vertical-align: middle;
}

tbody tr.selected {
  background: #1e2f54;
}

tbody tr.hiddenRow {
  opacity: 0.55;
}

tbody td input:not([type="checkbox"]) {
  width: 100%;
  min-width: 11rem;
}

.thumb-btn {
  padding: 0.12rem;
  width: 2.6rem;
  height: 2.6rem;
  display: grid;
  place-items: center;
  background: #0d1220;
}

.thumb-btn img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
}

.thumb-none {
  color: #63749a;
}

.id-link {
  border: 0;
  background: transparent;
  color: #82b4ff;
  padding: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8rem;
  text-align: left;
}

.id-link:hover {
  text-decoration: underline;
  background: transparent;
}

.badge-hidden {
  display: inline-block;
  margin-left: 0.4rem;
  padding: 0.05rem 0.35rem;
  background: #4c232d;
  color: #ffbec8;
  border-radius: 3px;
  font-size: 0.72rem;
}

.kind-pill {
  display: inline-block;
  padding: 0.14rem 0.45rem;
  background: #202d4c;
  border: 1px solid #384c7a;
  border-radius: 999px;
  font-size: 0.76rem;
  white-space: nowrap;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.78rem;
  color: #9cb2dc;
}

.empty {
  text-align: center;
  padding: 2rem;
  color: #8c9ec4;
}

.detail {
  width: 22rem;
  overflow-y: auto;
  background: #141a29;
  border-left: 1px solid #28334d;
  padding: 0.9rem;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.detail label {
  flex-direction: column;
  align-items: stretch;
}

.detail label.check-label {
  flex-direction: row;
  align-items: center;
}

.detail-thumb {
  width: 100%;
  height: 8rem;
  display: grid;
  place-items: center;
  background: #0d1220;
  border: 1px solid #28334d;
  border-radius: 6px;
}

.detail-thumb img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
}

.refs {
  margin: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.35rem 0.65rem;
  font-size: 0.82rem;
  padding: 0.6rem;
  background: #0f1524;
  border-radius: 6px;
}

.refs dt {
  color: #8b9fc7;
}

.refs dd {
  margin: 0;
  word-break: break-all;
}

.preview {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.preview-canvas {
  width: 100%;
  height: 18rem;
  border: 1px solid #354770;
  border-radius: 6px;
  background: #180c2e;
}

.preview-msg {
  margin: 0;
  font-size: 0.82rem;
  color: #a7badf;
}

dialog {
  background: #182136;
  color: #edf2ff;
  border: 1px solid #445987;
  border-radius: 8px;
  padding: 1.2rem;
}

dialog::backdrop {
  background: rgba(5, 8, 16, 0.7);
}
</style>
