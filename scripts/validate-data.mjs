import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const schemaRoot = path.join(root, "schemas");
const assetRoot = path.join(root, "public", "assets");
// The local editor validates a proposed catalog and its staged uploads before writing it.
const draft = process.argv.includes("--creator-draft") ? JSON.parse(readFileSync(0, "utf8")) : null;
const stagedAssets = new Set(draft?.uploads ?? []);
const partFoldersFile = "data/creator/part-folders.json";
const ajv = new Ajv2020({ allErrors: true });
const schemas = new Map();

function* jsonFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* jsonFiles(file);
    else if (entry.name.endsWith(".json")) yield file;
  }
}

// JSON Schemas are the validation source; TypeScript interfaces describe runtime APIs.
for (const file of jsonFiles(schemaRoot)) {
  const schema = JSON.parse(readFileSync(file, "utf8"));
  schemas.set(file, schema);
  ajv.addSchema(schema, file);
}

const customImageRoot = path.join(assetRoot, "textures", "custom");
const USER_IMAGE_REF = /^user-image:([a-f0-9]{64})$/;

function hasCustomImage(id) {
  return (
    existsSync(path.join(customImageRoot, `${id}.png`)) ||
    existsSync(path.join(customImageRoot, `${id}.jpg`)) ||
    stagedAssets.has(`assets/textures/custom/${id}.png`) ||
    stagedAssets.has(`assets/textures/custom/${id}.jpg`)
  );
}

function checkAssets(value, file, errors) {
  if (typeof value === "string" && value.startsWith("assets/")) {
    const asset = path.resolve(root, "public", value);
    if (!asset.startsWith(assetRoot + path.sep) || (!existsSync(asset) && !stagedAssets.has(value))) {
      errors.push(`${file}: missing runtime asset ${value}`);
    }
  } else if (typeof value === "string" && value.startsWith("user-image:")) {
    const match = USER_IMAGE_REF.exec(value);
    if (!match) {
      errors.push(`${file}: malformed user-image reference ${value}`);
    } else if (!hasCustomImage(match[1])) {
      errors.push(`${file}: missing custom image for ${value} (expected public/assets/textures/custom/${match[1]}.png or .jpg)`);
    }
  } else if (Array.isArray(value)) {
    value.forEach((child) => checkAssets(child, file, errors));
  } else if (value && typeof value === "object") {
    Object.values(value).forEach((child) => checkAssets(child, file, errors));
  }
}

const errors = [];
const domainFiles = new Map();
let count = 0;
for (const file of jsonFiles(path.join(root, "data"))) {
  const relative = path.relative(root, file).split(path.sep).join("/");
  try {
    const list = relative.match(/^data\/creator\/parts\/([a-z-]+)\.json$/)?.[1];
    const data = (list ? draft?.lists[list] : relative === partFoldersFile ? draft?.folders : undefined)
      ?? JSON.parse(readFileSync(file, "utf8"));
    const schemaFile = typeof data.$schema === "string" ? path.resolve(path.dirname(file), data.$schema) : "";
    if (!schemas.has(schemaFile)) {
      errors.push(`${relative}: $schema must reference a file in schemas/ relative to this JSON file`);
      continue;
    }
    const validate = ajv.getSchema(schemaFile);
    if (!validate(data)) errors.push(`${relative}: ${ajv.errorsText(validate.errors, { separator: "; " })}`);
    else domainFiles.set(relative, data);
    checkAssets(data, relative, errors);
    count++;
  } catch (error) {
    errors.push(`${relative}: ${error.message}`);
  }
}

// Schemas check shapes; these checks catch references to missing or wrong-kind parts.
const pieces = new Map();
const modelKinds = new Set();
for (const [file, piece] of domainFiles) {
  if (!file.startsWith("data/environments/arena-parts/")) continue;
  if (path.basename(file, ".json") !== piece.id) errors.push(`${file}: part id must match its filename`);
  if (pieces.has(piece.id)) errors.push(`${file}: duplicate part id ${piece.id}`);
  const modelKind = `${piece.kind}:${piece.glb}`;
  if (modelKinds.has(modelKind)) errors.push(`${file}: duplicate ${piece.kind} model makes old saved paths ambiguous`);
  modelKinds.add(modelKind);
  pieces.set(piece.id, piece);
}

const stagesFile = "data/environments/stages.json";
const stageList = domainFiles.get(stagesFile)?.stages ?? [];
const stages = new Map();
const pieceLists = { floor: "floors", barricade: "barricades", outer: "outers" };
for (const stage of stageList) {
  if (stages.has(stage.id)) errors.push(`${stagesFile}: duplicate stage id ${stage.id}`);
  stages.set(stage.id, stage);
  for (const [kind, list] of Object.entries(pieceLists)) {
    for (const id of stage[list]) {
      if (pieces.get(id)?.kind !== kind) errors.push(`${stagesFile}: stage ${stage.id} references unknown ${kind} part ${id}`);
    }
  }
}
for (const [file, arena] of domainFiles) {
  if (!file.startsWith("data/environments/arenas/")) continue;
  if (path.basename(file, ".json") !== arena.id) errors.push(`${file}: arena id must match its filename`);
  if (!arena.stage) continue;
  const stage = stages.get(arena.stage);
  if (!stage) {
    errors.push(`${file}: unknown stage ${arena.stage}`);
    continue;
  }
  for (const [kind, list] of Object.entries(pieceLists)) {
    const id = arena[kind];
    if (id === undefined) continue;
    if (pieces.get(id)?.kind !== kind) errors.push(`${file}: unknown ${kind} part ${id}`);
    else if (!stage[list].includes(id)) errors.push(`${file}: ${kind} part ${id} does not fit stage ${arena.stage}`);
  }
}

for (const [file, character] of domainFiles) {
  if (!file.startsWith("data/creator2/characters/")) continue;
  if (path.basename(file, ".json") !== character.id) errors.push(`${file}: creator2 character id must match its filename`);
}

// Character Creator: every list must cover the values the renderer draws, and wrestlers must
// only name items, colours and wrestlers that exist.
const creatorDir = path.join(assetRoot, "characters", "creator");
const creatorManifest = JSON.parse(readFileSync(path.join(creatorDir, "manifest.json"), "utf8"));
const creatorFiles = [
  creatorManifest.palettes,
  ...Object.values(creatorManifest.pictures).flatMap((entry) => (entry.hd?.src ? [entry.src, entry.hd.src] : [entry.src])),
  ...Object.values(creatorManifest.models).map((entry) => entry.src),
  ...Object.values(creatorManifest.meshes).flatMap((group) => Object.values(group)),
];
for (const file of new Set(creatorFiles)) {
  if (!existsSync(path.join(creatorDir, file))) errors.push(`characters/creator/manifest.json: missing runtime asset ${file}`);
}

// HD Character Editor: every classic model needs its HD part (scripts/blender/build_hd_creator_parts.py).
const hdIndexFile = path.join(creatorDir, "hd-models.json");
if (!existsSync(hdIndexFile)) {
  errors.push("characters/creator/hd-models.json is missing: run scripts/blender/build_hd_creator_parts.py");
} else {
  const hdIndex = JSON.parse(readFileSync(hdIndexFile, "utf8"));
  if (hdIndex.kind !== "hd") errors.push("characters/creator/hd-models.json: kind must be \"hd\"");
  for (const id of Object.keys(creatorManifest.models)) {
    if (!hdIndex.models?.[id]) errors.push(`characters/creator/hd-models.json: model ${id} has no HD part`);
  }
  for (const file of new Set(Object.values(hdIndex.models ?? {}).map((entry) => entry.src))) {
    if (!existsSync(path.join(creatorDir, file))) errors.push(`characters/creator/hd-models.json: missing HD part file ${file}`);
  }
}

// Sculpted heads and their hair (scripts/build-sculpted-heads.py).
const sculptedFile = "characters/creator/sculpted/heads.json";
const sculptedKeys = { heads: new Set(), hair: new Set(["bald"]), "facial-hair": new Set(), builds: new Set() };
if (!existsSync(path.join(assetRoot, sculptedFile))) {
  errors.push(`${sculptedFile} is missing: run scripts/build-sculpted-heads.py`);
} else {
  const sculpted = JSON.parse(readFileSync(path.join(assetRoot, sculptedFile), "utf8"));
  for (const key of Object.keys(sculpted.heads)) sculptedKeys.heads.add(key);
  for (const key of Object.keys(sculpted.hair)) sculptedKeys.hair.add(key);
  for (const key of Object.keys(sculpted.beards)) sculptedKeys["facial-hair"].add(key);
  const pieces = [...Object.values(sculpted.heads), ...Object.values(sculpted.hair), ...Object.values(sculpted.beards)];
  const files = pieces.flatMap(({ src, texture, mask }) => [src, texture, ...(mask ? [mask] : [])]);
  for (const file of files) if (!existsSync(path.join(creatorDir, file))) errors.push(`${sculptedFile}: missing file ${file}`);
  const originalHeads = Object.values(creatorManifest.tables.head.lists).flatMap((shapes) => Object.keys(shapes)).map((shape) => `original-${shape}`);
  for (const [key, { heads }] of [...Object.entries(sculpted.hair), ...Object.entries(sculpted.beards)]) {
    const missing = [...(sculpted.hair[key] ? sculptedKeys.heads : []), ...originalHeads].filter((head) => !heads.includes(head));
    if (missing.length) errors.push(`${sculptedFile}: ${key} does not fit ${missing.join(", ")}`);
  }
}

// Additional women's bodies (scripts/blender/build_sculpted_bodies.py).
const bodyFile = "characters/creator/sculpted/bodies.json";
const sculptedBodySet = new Map();
if (!existsSync(path.join(assetRoot, bodyFile))) {
  errors.push(`${bodyFile} is missing: run scripts/blender/build_sculpted_bodies.py`);
} else {
  const { set, bodies, variants } = JSON.parse(readFileSync(path.join(assetRoot, bodyFile), "utf8"));
  for (const [key, { src }] of Object.entries(bodies)) {
    sculptedKeys.builds.add(key);
    sculptedBodySet.set(key, set);
    if (!existsSync(path.join(creatorDir, src))) errors.push(`${bodyFile}: missing file ${src}`);
  }
  for (const [key, { src, set: variantSet }] of Object.entries(variants ?? {})) {
    sculptedKeys.builds.add(key);
    sculptedBodySet.set(key, variantSet);
    if (!existsSync(path.join(creatorDir, src))) errors.push(`${bodyFile}: missing file ${src}`);
  }
}

const lookFields = new Map(creatorManifest.fields.map((field) => [field.name, field]));
const layoutFile = "data/creator/costume-layout.json";
const layout = domainFiles.get(layoutFile)?.parts ?? [];
const partLists = new Map();
for (const [file, list] of domainFiles) {
  if (file.startsWith("data/creator/parts/")) partLists.set(path.basename(file, ".json"), { file, list });
}
const colourFile = "data/creator/colours.json";
const colours = domainFiles.get(colourFile);

const bound = new Map();
const layoutKeys = new Set();
for (const part of layout) {
  if (layoutKeys.has(part.key)) errors.push(`${layoutFile}: duplicate key ${part.key}`);
  layoutKeys.add(part.key);
  for (const name of [part.field, ...(part.colourFields ?? [])]) {
    if (!lookFields.has(name)) errors.push(`${layoutFile}: ${part.key} uses unknown field ${name}`);
    if (bound.has(name)) errors.push(`${layoutFile}: field ${name} is used by both ${bound.get(name)} and ${part.key}`);
    bound.set(name, part.key);
  }
  for (const name of part.colourFields ?? []) {
    const field = lookFields.get(name);
    if (field && field.kind !== "colour" && !field.swatch) errors.push(`${layoutFile}: ${name} is not a colour field`);
  }
  if (part.list && !partLists.has(part.list)) errors.push(`${layoutFile}: ${part.key} uses missing list data/creator/parts/${part.list}.json`);
}
for (const name of lookFields.keys()) {
  if (!bound.has(name)) errors.push(`${layoutFile}: no costume key sets field ${name}`);
}

const frameOf = (field, pack) => {
  if (field.kind === "build") {
    return creatorManifest.tables.typeToSet[pack] >= creatorManifest.tables.femaleFromSet ? "female" : "male";
  }
  if (!field.female) return undefined;
  if (pack >= field.female.first && pack <= field.female.last) return "female";
  return pack >= field.first && pack <= field.last ? "male" : undefined;
};

const listItems = new Map();
const categoriesByField = new Map();
const menuCategories = domainFiles.get("data/creator/menus.json")?.appearance;
const creatorCategories = [...(menuCategories?.left ?? []), ...(menuCategories?.right ?? [])];
const folderIds = new Map();
for (const [category, folders] of Object.entries(domainFiles.get(partFoldersFile)?.categories ?? {})) {
  if (!creatorCategories.some((entry) => entry.id === category)) errors.push(`${partFoldersFile}: unknown category ${category}`);
  const ids = new Set();
  const names = new Set();
  for (const folder of folders) {
    const name = folder.label.trim().toLowerCase();
    if (ids.has(folder.id) || names.has(name) || ["all", "uncategorized"].includes(name)) {
      errors.push(`${partFoldersFile}: duplicate or reserved folder "${folder.label}" in ${category}`);
    }
    ids.add(folder.id);
    names.add(name);
  }
  folderIds.set(category, ids);
}
for (const category of creatorCategories) {
  for (const { field } of category.fields) categoriesByField.set(field, category.id);
}
for (const [id, { file, list }] of partLists) {
  const uses = id === "weapons"
    ? [{ name: "specific_weapon", first: 0, last: 63, noneAtZero: true }]
    : layout.filter((part) => part.list === id).map((part) => lookFields.get(part.field)).filter(Boolean);
  if (!uses.length) {
    errors.push(`${file}: no key in ${layoutFile} uses this list`);
    continue;
  }
  const field = uses[0];
  const category = id === "weapons" ? "weapons_props" : categoriesByField.get(field.name);
  if (uses.some((other) => other.first !== field.first || other.last !== field.last || other.noneAtZero !== field.noneAtZero)) {
    errors.push(`${file}: the fields using this list have different ranges`);
  }
  if (Boolean(list.none) !== Boolean(field.noneAtZero)) {
    errors.push(`${file}: "none" must be ${field.noneAtZero ? "true" : "left out"} for ${field.name}`);
  }
  const first = field.noneAtZero ? 1 : 0;
  const last = Math.max(field.last, field.female?.last ?? 0);
  const ids = new Map();
  const packs = new Set();
  for (const item of list.items) {
    if (ids.has(item.id)) errors.push(`${file}: duplicate id ${item.id}`);
    if (!item.custom && packs.has(item.pack)) errors.push(`${file}: built-in pack ${item.pack} is listed twice`);
    if (item.pack < first || item.pack > last) errors.push(`${file}: ${item.id} pack ${item.pack} is outside ${first}–${last}`);
    if (item.frame !== frameOf(field, item.pack)) {
      const want = frameOf(field, item.pack);
      errors.push(`${file}: ${item.id} must ${want ? `have "frame": "${want}"` : "leave out frame"}`);
    }
    if (item.hd && (!item.custom || !sculptedKeys[id]?.has(item.hd))) {
      errors.push(`${file}: ${item.id} needs "custom": true and a key of ${id === "builds" ? bodyFile : sculptedFile} as "hd" (${item.hd})`);
    }
    if (id === "builds" && item.hd && sculptedBodySet.has(item.hd) && creatorManifest.tables.typeToSet[item.pack] !== sculptedBodySet.get(item.hd)) {
      errors.push(`${file}: ${item.id} needs a pack of body set ${sculptedBodySet.get(item.hd)}, which ${item.hd} in ${bodyFile} is made for`);
    }
    if (item.subcategory && !folderIds.get(category)?.has(item.subcategory)) {
      errors.push(`${file}: ${item.id} uses unknown folder ${item.subcategory}`);
    }
    for (const [key, asset] of Object.entries(item.assets?.meshes ?? {})) {
      const [slot, model] = key.split(":").map(Number);
      if (id === "weapons" ? key !== "17:0" : slot < 1 || slot >= creatorManifest.slots.count || !creatorManifest.models[model]) {
        errors.push(`${file}: ${item.id} has unknown mesh target ${key} (${asset.src})`);
      }
    }
    for (const key of Object.keys(item.assets?.textures ?? {})) {
      const [slot, picture] = key.split(":").map(Number);
      if (id === "weapons" ? key !== "17:0" : slot < 1 || slot >= creatorManifest.slots.count || !creatorManifest.pictures[picture]) {
        errors.push(`${file}: ${item.id} has unknown texture target ${key}`);
      }
    }
    ids.set(item.id, item);
    if (!item.custom) packs.add(item.pack);
  }
  for (let pack = first; pack <= last; pack += 1) {
    if (!packs.has(pack)) errors.push(`${file}: pack ${pack} is missing (hide items instead of deleting them)`);
  }
  listItems.set(id, ids);
}

const palettes = new Map();
for (const palette of ["skin", "hair", "costume"]) {
  const entries = colours?.[palette] ?? [];
  const ids = new Set();
  const packs = new Set();
  for (const entry of entries) {
    if (ids.has(entry.id)) errors.push(`${colourFile}: duplicate ${palette} colour ${entry.id}`);
    if (packs.has(entry.pack)) errors.push(`${colourFile}: ${palette} pack ${entry.pack} is listed twice`);
    ids.add(entry.id);
    packs.add(entry.pack);
  }
  const count = creatorManifest.swatches[palette].length;
  for (let pack = 0; pack < count; pack += 1) {
    if (!packs.has(pack)) errors.push(`${colourFile}: ${palette} pack ${pack} is missing`);
  }
  for (const pack of packs) if (pack >= count) errors.push(`${colourFile}: ${palette} pack ${pack} is outside 0–${count - 1}`);
  palettes.set(palette, ids);
}

const menusFile = "data/creator/menus.json";
const menus = domainFiles.get(menusFile);
if (!existsSync(path.join(root, menusFile))) errors.push(`${menusFile}: missing`);
else if (menus) {
  const categoryIds = new Set();
  const menuFields = new Map();
  for (const category of [...menus.appearance.left, ...menus.appearance.right]) {
    if (categoryIds.has(category.id)) errors.push(`${menusFile}: duplicate category ${category.id}`);
    categoryIds.add(category.id);
    for (const { field } of category.fields) {
      if (!lookFields.has(field)) errors.push(`${menusFile}: ${category.id} uses unknown field ${field}`);
      if (menuFields.has(field)) errors.push(`${menusFile}: field ${field} is in both ${menuFields.get(field)} and ${category.id}`);
      menuFields.set(field, category.id);
    }
  }
  for (const name of lookFields.keys()) {
    if (!menuFields.has(name)) errors.push(`${menusFile}: field ${name} is in no category`);
  }
  for (const id of ["body", "weapons_props"]) {
    if (!categoryIds.has(id)) errors.push(`${menusFile}: category ${id} is missing (the editor adds rows to it)`);
  }
}

const rosterFile = "data/roster/roster.json";
const rosterIndex = domainFiles.get(rosterFile);
const wrestlers = new Map();
for (const [file, wrestler] of domainFiles) {
  if (file.startsWith("data/roster/wrestlers/")) wrestlers.set(path.basename(file, ".json"), { file, wrestler });
}
// Existence checks use every file present, so one file failing its schema does not cascade.
const wrestlerDir = path.join(root, "data", "roster", "wrestlers");
const wrestlerIds = new Set(
  existsSync(wrestlerDir) ? readdirSync(wrestlerDir).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)) : [],
);
if (rosterIndex) {
  if (!wrestlerIds.has(rosterIndex.template)) errors.push(`${rosterFile}: template ${rosterIndex.template} has no wrestler file`);
  for (const id of rosterIndex.wrestlers) {
    if (!wrestlerIds.has(id)) errors.push(`${rosterFile}: ${id} has no wrestler file`);
  }
  for (const id of wrestlerIds) {
    if (!rosterIndex.wrestlers.includes(id) && id !== rosterIndex.template) {
      errors.push(`data/roster/wrestlers/${id}.json: not listed in ${rosterFile}`);
    }
  }
}

const required = layout.filter((part) => !part.list || !partLists.get(part.list)?.list.none).map((part) => part.key);
const moveIds = new Set((domainFiles.get("data/combat/MOVES.json")?.moves ?? []).map((move) => move.move_id));
for (const [id, { file, wrestler }] of wrestlers) {
  if (wrestler.attributes.weaponPart) {
    const item = listItems.get("weapons")?.get(wrestler.attributes.weaponPart);
    if (!item?.custom || item.pack !== wrestler.attributes.weapon) {
      errors.push(`${file}: invalid favorite weapon part ${wrestler.attributes.weaponPart}`);
    }
  }
  for (const [slot, move] of Object.entries(wrestler.moves ?? {})) {
    if (!moveIds.has(move)) errors.push(`${file}: slot ${slot} move ${move} is not in data/combat/MOVES.json`);
  }
  for (const other of [wrestler.partner, ...(wrestler.rivals ?? [])]) {
    if (other === undefined) continue;
    if (other === id) errors.push(`${file}: a wrestler cannot be their own partner or rival`);
    else if (!wrestlerIds.has(other)) errors.push(`${file}: partner or rival ${other} is not a roster wrestler id`);
  }
  wrestler.costumes.forEach((costume, index) => {
    const at = `${file}: costume ${index + 1}`;
    for (const key of required) if (!(key in costume)) errors.push(`${at}: ${key} is required`);
    const buildPart = layout.find((part) => part.field === "body_type");
    const build = buildPart && listItems.get(buildPart.list)?.get(costume[buildPart.key]);
    for (const [key, value] of Object.entries(costume)) {
      const part = layout.find((entry) => entry.key === key);
      if (!part) {
        errors.push(`${at}: unknown key ${key}`);
        continue;
      }
      const itemId = typeof value === "string" ? value : value.item;
      const chosen = typeof value === "string" ? [] : value.colours;
      if (!part.list) {
        if (!palettes.get(part.colourList)?.has(itemId)) errors.push(`${at}: ${key} ${itemId} is not a ${part.colourList} colour`);
        continue;
      }
      const item = listItems.get(part.list)?.get(itemId);
      if (!item) {
        errors.push(`${at}: ${key} ${itemId} is not in data/creator/parts/${part.list}.json`);
        continue;
      }
      if (item.frame && build && part.field !== "body_type" && item.frame !== build.frame) {
        errors.push(`${at}: ${key} ${itemId} is for ${item.frame} builds but ${build.id} is ${build.frame}`);
      }
      if (chosen.length > (part.colourFields?.length ?? 0)) {
        errors.push(`${at}: ${key} takes ${part.colourFields?.length ?? 0} colour(s)`);
      }
      for (const colour of chosen) {
        if (!palettes.get(part.colourList)?.has(colour)) errors.push(`${at}: ${key} colour ${colour} is not a ${part.colourList} colour`);
      }
    }
  });
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `Validated ${count} domain JSON files, their asset references, arena part compatibility and the Character Creator catalog and roster.`,
  );
}
