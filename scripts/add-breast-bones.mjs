#!/usr/bin/env node
/**
 * Turns a converted VPG Rig 2.0 character (71 joints) into one on the female rig (73 joints):
 * adds `breast_l` and `breast_r` under `spine_03` and paints their skin weights.
 *
 * The GLB is edited directly instead of going through Blender, so its 71 bones, geometry,
 * UVs and textures stay byte for byte as they were. Each breast is found as the most forward
 * point of the body beside the breastbone. The skin around it follows the bone fully and less
 * with distance; the falloff is short below the breast, where the skin meets the ribs, and long
 * above it, where the skin stretches up to the collarbone. What the breast bone takes is taken
 * evenly from the vertex's other bones.
 *
 * A character that already has the bones is refused, because its original weights are gone:
 * convert it again first.
 *
 * Usage (Node 22.6+):
 *   node --experimental-strip-types --no-warnings scripts/add-breast-bones.mjs FILE.glb [--out OUT.glb]
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (file) => import(pathToFileURL(path.join(repo, file)).href);
const { VPG_RIG_TEMPLATE } = await load("src/content/vpgRigTemplate.ts");
const { BREAST_BONES, BREAST_PARENT, BREAST_REST_ROTATION, BREAST_BONE_LENGTH } = await load("src/content/vpgFemaleRig.ts");

/** How far the weights reach from the most forward point, in metres for a body REFERENCE_HEIGHT tall. */
const REACH = { inward: 0.085, outward: 0.085, up: 0.15, down: 0.085, depth: 0.11 };
/** Share of the reach that moves as one, so the breast keeps its shape and only its edge stretches. */
const CORE = 0.3;
const REFERENCE_HEIGHT = 1.75;
/** Where to look for the breast: metres to the side at REFERENCE_HEIGHT, and between which bones. */
const SEARCH = { inner: 0.03, outer: 0.15, from: "spine_02", to: "clavicle_l" };

const FLOAT = 5126;
const UNSIGNED_BYTE = 5121;
const UNSIGNED_SHORT = 5123;
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function fail(message) {
  console.error(`add-breast-bones: ${message}`);
  process.exit(1);
}

// ---------------------------------------------------------------- column-major 4x4 matrices

function compose({ matrix, translation: t = [0, 0, 0], rotation: [x, y, z, w] = [0, 0, 0, 1], scale: s = [1, 1, 1] }) {
  if (matrix) return [...matrix];
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

function multiply(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

/** Inverse of a rotation and translation (the rig's rest pose has no scale). */
function invertRigid(m) {
  const t = [m[12], m[13], m[14]];
  const row = (c) => -(m[c * 4] * t[0] + m[c * 4 + 1] * t[1] + m[c * 4 + 2] * t[2]);
  return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, row(0), row(1), row(2), 1];
}

const conjugate = ([x, y, z, w]) => [-x, -y, -z, w];
const multiplyQuat = ([ax, ay, az, aw], [bx, by, bz, bw]) => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
];

// ---------------------------------------------------------------- GLB

function readGlb(file) {
  const bytes = readFileSync(file);
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67) fail(`${file} is not a GLB file`);
  const jsonLength = bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8"));
  const start = 20 + jsonLength + 8;
  const bin = Buffer.from(bytes.subarray(start, start + bytes.readUInt32LE(20 + jsonLength)));
  if (doc.buffers.length !== 1) fail("only GLBs with a single buffer are supported");
  return { doc, views: doc.bufferViews.map((view) => bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength)) };
}

function writeGlb(file, doc, views) {
  const pad = (length) => (4 - (length % 4)) % 4;
  let offset = 0;
  const chunks = [];
  doc.bufferViews.forEach((view, index) => {
    view.byteOffset = offset;
    view.byteLength = views[index].length;
    const fill = pad(views[index].length);
    chunks.push(views[index], Buffer.alloc(fill));
    offset += views[index].length + fill;
  });
  doc.buffers[0].byteLength = offset;
  const text = Buffer.from(JSON.stringify(doc), "utf8");
  const json = Buffer.concat([text, Buffer.alloc(pad(text.length), 0x20)]);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + json.length + offset, 8);
  header.writeUInt32LE(json.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(offset, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  writeFileSync(file, Buffer.concat([header, json, binHeader, ...chunks]));
}

/** Reads and writes the elements of one accessor in place. */
function access(doc, views, index) {
  const acc = doc.accessors[index];
  const width = WIDTH[acc.type];
  const size = { [FLOAT]: 4, [UNSIGNED_BYTE]: 1, [UNSIGNED_SHORT]: 2 }[acc.componentType];
  if (!size || acc.sparse || acc.bufferView === undefined) fail(`accessor ${index} has an unsupported layout`);
  const data = views[acc.bufferView];
  const stride = doc.bufferViews[acc.bufferView].byteStride ?? width * size;
  const at = (i, c) => (acc.byteOffset ?? 0) + i * stride + c * size;
  const read = { 4: (o) => data.readFloatLE(o), 1: (o) => data.readUInt8(o), 2: (o) => data.readUInt16LE(o) }[size];
  const write = { 4: (v, o) => data.writeFloatLE(v, o), 1: (v, o) => data.writeUInt8(v, o), 2: (v, o) => data.writeUInt16LE(v, o) }[size];
  return {
    count: acc.count,
    float: acc.componentType === FLOAT,
    get: (i) => Array.from({ length: width }, (_, c) => read(at(i, c))),
    set: (i, values) => values.forEach((value, c) => write(value, at(i, c))),
  };
}

// ---------------------------------------------------------------- main

const args = process.argv.slice(2);
const outFlag = args.indexOf("--out");
const out = outFlag >= 0 ? args.splice(outFlag, 2)[1] : args[0];
if (args.length !== 1 || !out) fail("usage: add-breast-bones.mjs FILE.glb [--out OUT.glb]");

const { doc, views } = readGlb(args[0]);
const parentOf = new Map(doc.nodes.flatMap((node, index) => (node.children ?? []).map((child) => [child, index])));
const world = (index) => {
  const local = compose(doc.nodes[index]);
  return parentOf.has(index) ? multiply(world(parentOf.get(index)), local) : local;
};
const nodeIndex = (name) => doc.nodes.findIndex((node) => node.name === name);
const headOf = (name) => world(nodeIndex(name)).slice(12, 15);

if (BREAST_BONES.some((name) => nodeIndex(name) >= 0)) fail(`${args[0]} already has breast bones; convert the character again first`);
const names = (skin) => skin.joints.map((joint) => doc.nodes[joint].name);
const standard = VPG_RIG_TEMPLATE.map((bone) => bone.name);
if (!doc.skins?.length || doc.skins.some((skin) => names(skin).join() !== standard.join())) {
  fail(`${args[0]} is not on VPG Rig 2.0 (71 joints in the template's order)`);
}

// Rest positions of every skinned vertex. The rest pose is the bind pose, so they are the stored ones.
const primitives = doc.nodes.flatMap((node, index) => {
  if (node.mesh === undefined || node.skin === undefined) return [];
  if (world(index).some((value, k) => Math.abs(value - (k % 5 === 0 ? 1 : 0)) > 1e-5)) fail(`mesh node ${node.name} is not at the origin`);
  return doc.meshes[node.mesh].primitives.map(({ attributes }) => ({
    positions: access(doc, views, attributes.POSITION),
    joints: access(doc, views, attributes.JOINTS_0),
    weights: access(doc, views, attributes.WEIGHTS_0),
  }));
});
const vertices = primitives.flatMap(({ positions }) => Array.from({ length: positions.count }, (_, i) => positions.get(i)));
const height = vertices.reduce((top, v) => Math.max(top, v[1]), -Infinity) - vertices.reduce((low, v) => Math.min(low, v[1]), Infinity);
const scale = height / REFERENCE_HEIGHT;

const lowest = headOf(SEARCH.from)[1];
const highest = headOf(SEARCH.to)[1];
const mostForward = (side) => {
  let best = null;
  for (const v of vertices) {
    const x = (v[0] * side) / scale;
    if (x > SEARCH.inner && x < SEARCH.outer && v[1] > lowest && v[1] < highest && (!best || v[2] > best[2])) best = v;
  }
  return best ?? fail("no chest found between spine_02 and the collarbones");
};
// The two sides share one mirrored point, so the bones are symmetric even where the mesh is not quite.
const [left, right] = [mostForward(1), mostForward(-1)];
const tip = [(left[0] - right[0]) / 2, (left[1] + right[1]) / 2, (left[2] + right[2]) / 2];

const parentIndex = nodeIndex(BREAST_PARENT);
const parentWorld = world(parentIndex);
const parentInverse = invertRigid(parentWorld);
let parentRotation = [0, 0, 0, 1];
for (let i = parentIndex; i !== undefined; i = parentOf.get(i)) parentRotation = multiplyQuat(doc.nodes[i].rotation ?? [0, 0, 0, 1], parentRotation);

const bones = BREAST_BONES.map((name, k) => {
  const side = k === 0 ? 1 : -1;
  const head = [tip[0] * side, tip[1], tip[2] - BREAST_BONE_LENGTH];
  const translation = multiply(parentInverse, compose({ translation: head })).slice(12, 15);
  const node = { name, rotation: multiplyQuat(conjugate(parentRotation), BREAST_REST_ROTATION), translation };
  doc.nodes.push(node);
  const index = doc.nodes.length - 1;
  (doc.nodes[parentIndex].children ??= []).push(index);
  parentOf.set(index, parentIndex);
  return { index, joint: standard.length + k, side, bind: invertRigid(world(index)) };
});

for (const skin of doc.skins) {
  skin.joints.push(...bones.map((bone) => bone.index));
  const accessor = doc.accessors[skin.inverseBindMatrices];
  if (accessor.count !== standard.length) continue; // shared with a skin already done
  if (accessor.byteOffset) fail("the inverse bind matrices share a buffer view");
  views[accessor.bufferView] = Buffer.concat([
    views[accessor.bufferView],
    Buffer.from(Float32Array.from(bones.flatMap((bone) => bone.bind)).buffer),
  ]);
  accessor.count += bones.length;
}

/** 1 around the most forward point of the breast on `side`, easing to 0 at REACH. */
function follow(v, side) {
  const dx = (v[0] * side - tip[0]) / scale;
  const dy = (v[1] - tip[1]) / scale;
  const dz = (v[2] - tip[2]) / scale;
  const reach = Math.hypot(
    dx / (dx > 0 ? REACH.outward : REACH.inward),
    dy / (dy > 0 ? REACH.up : REACH.down),
    dz / REACH.depth,
  );
  const t = Math.min(Math.max((1 - reach) / (1 - CORE), 0), 1);
  return t * t * (3 - 2 * t);
}

let touched = 0;
for (const { positions, joints, weights } of primitives) {
  if (!weights.float) fail("skin weights must be stored as floats");
  for (let i = 0; i < positions.count; i += 1) {
    const v = positions.get(i);
    const pull = bones.map((bone) => ({ joint: bone.joint, weight: follow(v, bone.side) })).filter((entry) => entry.weight > 0.004);
    if (!pull.length) continue;
    const taken = pull.reduce((sum, entry) => sum + entry.weight, 0);
    const share = Math.min(taken, 1);
    const own = joints.get(i);
    const kept = weights.get(i).map((weight, c) => ({ joint: own[c], weight: weight * (1 - share) }));
    const all = [...kept, ...pull.map((entry) => ({ ...entry, weight: (entry.weight / taken) * share }))]
      .filter((entry) => entry.weight > 1e-4)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 4);
    const total = all.reduce((sum, entry) => sum + entry.weight, 0);
    while (all.length < 4) all.push({ joint: 0, weight: 0 });
    joints.set(i, all.map((entry) => entry.joint));
    weights.set(i, all.map((entry) => entry.weight / total));
    touched += 1;
  }
}

writeGlb(out, doc, views);
console.log(`${out}: ${standard.length + bones.length} joints, breast tip at ${tip.map((value) => value.toFixed(3)).join(", ")} m, ${touched} of ${vertices.length} vertices follow`);
