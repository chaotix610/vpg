// One-off conversion of the extracted Character Creator roster into editable data files.
//
// Reads:  public/assets/characters/creator/manifest.json   (engine data, unchanged)
//         local/roster/extracted/roster.json + wrestlers/   (the original extracted files)
//         data/combat/MOVES.json, MOVE-SLOTS.json           (to name each extracted move by id)
// Writes: data/creator/costume-layout.json, colours.json, parts/*.json
//         data/roster/roster.json, data/roster/wrestlers/*.json
//         local/roster/unmatched-moves.json                 (moves it could not name, to fill in)
//
// `node scripts/convert-creator-roster.mjs` writes everything. Running it again overwrites the
// written files, including any labels or order edited since, so it is not part of the build.
//
// `node scripts/convert-creator-roster.mjs --moves` only adds moves that can now be named (a
// "choose" filled in local/roster/unmatched-moves.json, or a move added to MOVES.json) to slots
// that are still empty in data/roster/wrestlers/, and rewrites the unmatched list. Nothing else changes.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const movesOnly = process.argv.includes("--moves");
const read = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const manifest = read("public/assets/characters/creator/manifest.json");
const source = "local/roster/extracted";
const fields = new Map(manifest.fields.map((field) => [field.name, field]));

// Which costume key sets which manifest field, and which list or colours it draws from.
const LAYOUT = [
  { key: "build", field: "body_type", list: "builds" },
  { key: "skin", field: "skin_color", colourList: "skin" },
  { key: "head", field: "head_shape", list: "heads" },
  { key: "face", field: "face_number", list: "faces" },
  { key: "hair", field: "hair_type", list: "hair", colourFields: ["hair_color"], colourList: "hair" },
  { key: "frontHair", field: "front_hair", list: "front-hair" },
  { key: "facialHair", field: "facial_hair", list: "facial-hair" },
  { key: "mask", field: "masks_etc", list: "masks" },
  { key: "hat", field: "hats_caps", list: "hats", colourFields: ["hats_caps_color"] },
  { key: "ringAttire", field: "ring_attire", list: "ring-attire", colourFields: ["ring_attire_color_1", "ring_attire_color_2"] },
  { key: "upperAttire", field: "upper_attire", list: "upper-attire", colourFields: ["upper_attire_color_1", "upper_attire_color_2"] },
  { key: "tattoo", field: "tattoo", list: "tattoos" },
  { key: "gloves", field: "gloves", list: "gloves", colourFields: ["gloves_color"] },
  { key: "wristbands", field: "wristband", list: "wristbands", colourFields: ["wristband_color"] },
  { key: "leftElbowPad", field: "left_elbow_pad", list: "elbow-pads", colourFields: ["left_elbow_pad_color"] },
  { key: "rightElbowPad", field: "right_elbow_pad", list: "elbow-pads", colourFields: ["right_elbow_pad_color"] },
  { key: "leftKneePad", field: "left_knee_pad", list: "knee-pads", colourFields: ["left_knee_pad_color"] },
  { key: "rightKneePad", field: "right_knee_pad", list: "knee-pads", colourFields: ["right_knee_pad_color"] },
  { key: "boots", field: "boots", list: "boots", colourFields: ["boots_color_1", "boots_color_2"] },
  { key: "entranceAttire", field: "entrance_attire", list: "entrance-attire", colourFields: ["entrance_attire_color_1", "entrance_attire_color_2"] },
].map((part) => (part.colourFields && !part.colourList ? { ...part, colourList: "costume" } : part));

// Item labels start as the text the editor showed before ("Style 37"); rename them freely.
const LISTS = {
  builds: { label: "Builds", prefix: "build", itemLabel: (pack) => `Build ${pack}` },
  heads: { label: "Head shapes", prefix: "head" },
  faces: { label: "Faces", prefix: "face" },
  hair: { label: "Hair styles", prefix: "hair" },
  "front-hair": { label: "Front hair", prefix: "front-hair" },
  "facial-hair": { label: "Facial hair", prefix: "facial-hair" },
  masks: { label: "Masks", prefix: "mask" },
  hats: { label: "Hats", prefix: "hat" },
  "ring-attire": { label: "Ring attire", prefix: "ring" },
  "upper-attire": { label: "Upper attire", prefix: "upper" },
  tattoos: { label: "Tattoos", prefix: "tattoo" },
  gloves: { label: "Gloves", prefix: "gloves" },
  wristbands: { label: "Wristbands", prefix: "wristband" },
  "elbow-pads": { label: "Elbow pads", prefix: "elbow-pad" },
  "knee-pads": { label: "Knee pads", prefix: "knee-pad" },
  boots: { label: "Boots", prefix: "boots" },
  "entrance-attire": { label: "Entrance attire", prefix: "entrance" },
};

// Named after the editor's swatches. Pack 0 of the costume colours keeps the texture's own colours.
const COLOURS = {
  skin: ["pale", "fair", "light", "medium", "tan", "bronze", "brown", "dark"],
  hair: ["grey", "ash-blond", "golden-blond", "auburn", "brown", "black", "blue", "red"],
  costume: [
    "drawn", "black", "white", "red", "blue", "green", "orange", "red-orange",
    "purple", "magenta", "gold", "dark-grey", "blue-white", "salmon", "light-blue", "jade",
    "sand", "coral", "lavender", "pink", "mustard", "off-black", "cream", "maroon",
    "navy", "dark-green", "brown", "dark-red", "plum", "wine", "dark-gold", "lilac-grey",
  ],
};

const FIGHTING_STYLES = ["Wrestling", "Brawler", "High Flyer", "Technician", "Powerhouse", "Martial Arts", "Hardcore", "Showman"];
const HEIGHT_CLASSES = { 36: "short", 37: "medium", 38: "tall", 39: "tall-shown-fake" };
const WEIGHT_CLASSES = { 500: "light-heavy", 501: "heavy", 502: "super-heavy", 503: "400-lb-shown-fake" };

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const title = (id) => id.charAt(0).toUpperCase() + id.slice(1).replace(/-/g, " ");

function fail(message) {
  throw new Error(message);
}

/** Prints JSON with one key per line, but keeps small flat objects and arrays on one line. */
export function prettyJson(value) {
  const flat = (v) => v === null || typeof v !== "object" || Object.values(v).every((c) => c === null || typeof c !== "object" || (Array.isArray(c) && c.every((x) => x === null || typeof x !== "object")));
  const inline = (v) => {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(inline).join(", ")}]`;
    const entries = Object.entries(v).map(([k, c]) => `${JSON.stringify(k)}: ${inline(c)}`);
    return entries.length ? `{ ${entries.join(", ")} }` : "{}";
  };
  const print = (v, indent) => {
    if (flat(v) && inline(v).length + indent.length <= 110) return inline(v);
    const inner = `${indent}  `;
    if (Array.isArray(v)) return `[\n${v.map((c) => inner + print(c, inner)).join(",\n")}\n${indent}]`;
    const entries = Object.entries(v).map(([k, c]) => `${inner}${JSON.stringify(k)}: ${print(c, inner)}`);
    return `{\n${entries.join(",\n")}\n${indent}}`;
  };
  return `${print(value, "")}\n`;
}

function write(file, value) {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, prettyJson(value));
}

/** Writes catalog files only in a full conversion. */
const writeCatalog = (file, value) => {
  if (!movesOnly) write(file, value);
};

// ------------------------------------------------------------------ catalog

for (const part of LAYOUT) {
  if (!fields.has(part.field)) fail(`layout field ${part.field} is not in the manifest`);
  for (const name of part.colourFields ?? []) {
    const colour = fields.get(name);
    if (colour?.kind !== "colour" && !colour?.swatch) fail(`${name} is not a colour field`);
  }
}
const covered = LAYOUT.flatMap((part) => [part.field, ...(part.colourFields ?? [])]);
for (const name of fields.keys()) if (covered.filter((n) => n === name).length !== 1) fail(`field ${name} must be laid out once`);

writeCatalog("data/creator/costume-layout.json", {
  $schema: "../../schemas/creator-costume-layout.schema.json",
  parts: LAYOUT,
});

const catalogLists = {};
for (const [listId, spec] of Object.entries(LISTS)) {
  const bound = LAYOUT.filter((part) => part.list === listId).map((part) => fields.get(part.field));
  const [field] = bound;
  for (const other of bound) {
    if (other.first !== field.first || other.last !== field.last || other.noneAtZero !== field.noneAtZero || JSON.stringify(other.female) !== JSON.stringify(field.female)) {
      fail(`fields sharing ${listId} must have the same range`);
    }
  }
  const last = Math.max(field.last, field.female?.last ?? 0);
  const width = Math.max(2, String(last).length);
  const items = [];
  for (let pack = field.noneAtZero ? 1 : 0; pack <= last; pack += 1) {
    const item = {
      id: `${spec.prefix}-${String(pack).padStart(width, "0")}`,
      label: spec.itemLabel ? spec.itemLabel(pack) : `Style ${pack}`,
      pack,
    };
    if (listId === "builds") {
      item.frame = manifest.tables.typeToSet[pack] >= manifest.tables.femaleFromSet ? "female" : "male";
    } else if (field.female) {
      if (pack >= field.female.first && pack <= field.female.last) item.frame = "female";
      else if (pack >= field.first && pack <= field.last) item.frame = "male";
      else fail(`${listId} pack ${pack} is in neither frame`);
    }
    items.push(item);
  }
  const list = { $schema: "../../../schemas/creator-parts.schema.json", label: spec.label };
  if (field.noneAtZero) list.none = true;
  list.items = items;
  writeCatalog(`data/creator/parts/${listId}.json`, list);
  catalogLists[listId] = new Map(items.map((item) => [item.pack, item.id]));
}

const colourLists = {};
const colourFile = { $schema: "../../schemas/creator-colours.schema.json" };
for (const [palette, ids] of Object.entries(COLOURS)) {
  if (ids.length !== manifest.swatches[palette].length) fail(`${palette} needs ${manifest.swatches[palette].length} colour names`);
  colourFile[palette] = ids.map((id, pack) => ({ id, label: title(id), pack }));
  colourLists[palette] = new Map(ids.map((id, pack) => [pack, id]));
}
writeCatalog("data/creator/colours.json", colourFile);

// ------------------------------------------------------------------ roster

const roster = JSON.parse(readFileSync(path.join(root, source, "roster.json"), "utf8"));
const originals = new Map(
  roster.wrestlers.map((id) => [id, JSON.parse(readFileSync(path.join(root, source, "wrestlers", `${id}.json`), "utf8"))]),
);
const idByName = new Map([...originals].map(([id, doc]) => [doc.profile.fullName, id]));
const dropped = [];

function costumeOf(costume) {
  const value = (name) => {
    const v = Number(costume.fields?.[name]?.value ?? 0);
    const f = fields.get(name);
    const low = Math.min(f.first, f.female?.first ?? f.first);
    const high = Math.max(f.last, f.female?.last ?? f.last);
    if (!Number.isInteger(v) || v < low || v > high) fail(`value ${v} for ${name} is out of range`);
    return v;
  };
  const out = {};
  for (const part of LAYOUT) {
    const v = value(part.field);
    if (!part.list) {
      out[part.key] = colourLists[part.colourList].get(v);
      continue;
    }
    if (v === 0 && fields.get(part.field).noneAtZero) continue;
    const item = catalogLists[part.list].get(v) ?? fail(`no ${part.list} item for ${v}`);
    const colours = (part.colourFields ?? []).map((name) => value(name));
    if (part.colourList === "costume") while (colours.length && colours.at(-1) === 0) colours.pop();
    out[part.key] = colours.length ? { item, colours: colours.map((c) => colourLists[part.colourList].get(c)) } : item;
  }
  return out;
}

function sized(raw, classes, offset) {
  if (raw in classes) return classes[raw];
  return raw + offset;
}

// ------------------------------------------------------------------ moves

// Moves are keyed by the extracted slot number (1–291, as docs/combat/COMBAT.md numbers them) and
// named by MOVES.json id. When several moves share a name, the one whose own slots (slot_ids) are
// most often held at that slot number by moves with unique names wins, if clearly ahead.
// Anything still open goes to local/roster/unmatched-moves.json, one entry per name and slot
// number: set its "choose" to a move id and run with --moves to apply it to every wrestler.
const UNMATCHED_FILE = "local/roster/unmatched-moves.json";
const catalogMoves = read("data/combat/MOVES.json").moves;
const moveIds = new Set(catalogMoves.map((move) => move.move_id));
const moveKey = (name) => (name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const movesByName = new Map();
for (const move of catalogMoves) {
  const key = moveKey(move.name);
  movesByName.set(key, [...(movesByName.get(key) ?? []), move]);
}
const slotIdsOf = (move) => move.slot_ids.split(",").filter(Boolean);
const filled = (entry) => entry.move && entry.move !== "NONE";
const choiceKey = (entry) => `${entry.move} @ ${entry.slot}`;

const votes = new Map();
for (const doc of originals.values()) {
  for (const entry of doc.moveset?.slots ?? []) {
    const named = filled(entry) ? movesByName.get(moveKey(entry.move)) : undefined;
    if (named?.length !== 1) continue;
    const tally = votes.get(entry.slot) ?? { total: 0, slots: new Map() };
    tally.total += 1;
    for (const slotId of new Set(slotIdsOf(named[0]))) tally.slots.set(slotId, (tally.slots.get(slotId) ?? 0) + 1);
    votes.set(entry.slot, tally);
  }
}
const score = (slot, move) => {
  const tally = votes.get(slot);
  if (!tally) return 0;
  return Math.max(0, ...slotIdsOf(move).map((slotId) => (tally.slots.get(slotId) ?? 0) / tally.total));
};

const earlier = existsSync(path.join(root, UNMATCHED_FILE)) ? read(UNMATCHED_FILE) : {};
const choices = new Map();
for (const [key, record] of Object.entries(earlier)) {
  if (!record.choose) continue;
  if (moveIds.has(record.choose)) choices.set(key, record.choose);
  else console.log(`Ignoring "choose": "${record.choose}" for ${key}: not a move id in MOVES.json.`);
}

const unmatched = new Map();
function movesOf(id, doc) {
  const moves = {};
  for (const entry of doc.moveset?.slots ?? []) {
    if (!filled(entry)) continue;
    if (!Number.isInteger(entry.slot) || entry.slot < 1 || entry.slot > 291) fail(`${id}: slot ${entry.slot} is outside 1–291`);
    const candidates = movesByName.get(moveKey(entry.move)) ?? [];
    let chosen = choices.get(choiceKey(entry));
    if (!chosen && candidates.length === 1) chosen = candidates[0].move_id;
    if (!chosen && candidates.length > 1) {
      const [best, next] = candidates
        .map((move) => ({ id: move.move_id, score: score(entry.slot, move) }))
        .sort((a, b) => b.score - a.score);
      if (best.score >= 0.2 && best.score - next.score >= 0.1) chosen = best.id;
    }
    if (chosen) {
      moves[entry.slot] = chosen;
      continue;
    }
    const key = choiceKey(entry);
    const record = unmatched.get(key) ?? {
      category: entry.category,
      candidates: candidates.map((move) => move.move_id),
      wrestlers: [],
      // A choice that could not be used (not a move id) is kept so it can be corrected.
      choose: earlier[key]?.choose ?? null,
    };
    record.wrestlers.push(id);
    unmatched.set(key, record);
  }
  return moves;
}

function writeUnmatched() {
  const list = Object.fromEntries(
    [...unmatched].sort((a, b) => b[1].wrestlers.length - a[1].wrestlers.length || a[0].localeCompare(b[0])),
  );
  write(UNMATCHED_FILE, list);
  const uses = [...unmatched.values()].reduce((sum, record) => sum + record.wrestlers.length, 0);
  console.log(`${uses} filled slots (${unmatched.size} name and slot pairs) could not be named: see ${UNMATCHED_FILE}.`);
}

if (movesOnly) {
  let added = 0;
  for (const [id, doc] of originals) {
    const file = `data/roster/wrestlers/${id}.json`;
    const wrestler = read(file);
    const moves = { ...(wrestler.moves ?? {}) };
    for (const [slot, move] of Object.entries(movesOf(id, doc))) {
      if (moves[slot] !== undefined) continue;
      moves[slot] = move;
      added += 1;
    }
    if (Object.keys(moves).length !== Object.keys(wrestler.moves ?? {}).length) write(file, { ...wrestler, moves });
  }
  console.log(`Added ${added} moves to empty slots.`);
  writeUnmatched();
  process.exit(0);
}

// ------------------------------------------------------------------ wrestlers

const rosterOut = new Set(roster.wrestlers);
rmSync(path.join(root, "data/roster/wrestlers"), { recursive: true, force: true });
for (const [id, doc] of originals) {
  if (doc.id !== id) fail(`${id}.json has id ${doc.id}`);
  const p = doc.profile;
  const style = FIGHTING_STYLES[p.style?.index ?? 0];
  if (p.style && p.style.name !== style) fail(`${id}: style ${p.style.name} does not match index ${p.style.index}`);
  const ref = (name) => {
    const target = idByName.get(name);
    if (!target || !rosterOut.has(target)) dropped.push(`${id}: "${name}"`);
    return target;
  };
  const out = { $schema: "../../../schemas/roster-wrestler.schema.json", name: p.fullName, shortName: p.shortName };
  if (p.ringName) out.ringName = p.ringName;
  out.height = sized(p.heightRaw, HEIGHT_CLASSES, 60);
  out.weight = sized(p.weightRaw, WEIGHT_CLASSES, 100);
  out.style = slug(style);
  const a = p.attributes;
  out.attributes = { speed: a.speed, weapon: a.specificWeapon ?? 0, attack: a.attack, defence: a.defence };
  const partner = p.partner ? ref(p.partner) : undefined;
  if (partner) out.partner = partner;
  const rivals = (p.rivals ?? []).map(ref).filter(Boolean);
  if (rivals.length) out.rivals = rivals;
  out.costumes = doc.look.costumes.map(costumeOf);
  const moves = movesOf(id, doc);
  if (Object.keys(moves).length) out.moves = moves;
  write(`data/roster/wrestlers/${id}.json`, out);
}

write("data/roster/roster.json", {
  $schema: "../../schemas/roster.schema.json",
  template: "default",
  wrestlers: roster.wrestlers,
});

const written = readdirSync(path.join(root, "data/roster/wrestlers")).length;
console.log(`Wrote ${Object.keys(LISTS).length} part lists, colours, the costume layout and ${written} wrestlers.`);
if (dropped.length) console.log(`Dropped rival/partner names that are not on the roster:\n  ${dropped.join("\n  ")}`);
writeUnmatched();
