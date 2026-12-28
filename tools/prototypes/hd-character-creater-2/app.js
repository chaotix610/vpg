/* Wrestler Creator: proof of concept.
   Bodies, heads and accessories are GLBs loaded by Babylon. Each creator-part material is named
   "slot|default texture|wrap"; a slot's texture is composited here from the chosen layers, the way the DS games do it.
   rig.js puts the assembled wrestler on the VPG skeleton; the preview and the export both use its result. */
(() => {
'use strict';
const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) k in n && k !== 'list' ? n[k] = v : n.setAttribute(k, v); n.append(...kids.filter(k => k != null)); return n; };

/* ---------- data: plain script files, so the page also works opened straight from disk ---------- */
const CC = window.CC = { bytes: {}, tex: {}, asset(id, b64) { CC.bytes[id] = Uint8Array.from(atob(b64), c => c.charCodeAt(0)); }, textures(kit, t) { CC.tex[kit] = t; } };
const scripts = {};
const script = src => scripts[src] ??= new Promise((ok, no) => { const s = el('script', { src, onload: ok, onerror: () => { delete scripts[src]; no(new Error('Could not load ' + src)); } }); document.head.append(s); });
const loadBytes = async id => { if (!CC.bytes[id]) await script(`data/${/^20/.test(id) ? 'r' : 'm'}/${id}.js`); return CC.bytes[id]; };
const loadKit = kit => script(`data/tex${kit}.js`);
const pixels = {};
async function px(kit, name) {
  const key = kit + name; if (pixels[key]) return pixels[key];
  const b64 = CC.tex[kit][name]; if (!b64) return null;
  const im = new Image(); im.src = 'data:image/png;base64,' + b64; await im.decode();
  const c = el('canvas', { width: im.width, height: im.height }), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0);
  return pixels[key] = g.getImageData(0, 0, im.width, im.height);
}

/* ---------- state ---------- */
const NECK = [0, 16.738, 0];
const SIZES = { ms: 'Lean', mm: 'Medium', ml: 'Large', mx: 'Super heavy' };
const customBody = (kit = '10') => ({ src: kit, size: 'mm', jacket: '', jtex: '', jcolor: null, pants: '', ptex: '', pcolor: null, layers: {} });
const customHead = (kit = '10') => ({ src: kit, hair: kit === '10' ? 'a01' : 'h001', special: '', layers: {} });
const newState = () => ({ name: 'New challenger', body: customBody(), head: customHead(), skin: null, hairColor: '#4a2f1d', inkOver: false, acc: [], height: 1, bulk: 1 });
let state, pieces = [], rig = null, bones = {}, building = 0, pose = 'stand', tab = 'roster';
const isKit = s => s === '10' || s === '09';
const isMascot = s => /^mk\d$/.test(s);
const who = id => CC.catalog.roster.find(r => r.id === id);
const kitCats = kit => CC.catalog.kits[kit].cats;
const HEADCATS = ['face', 'eye', 'lip', 'paint', 'brow', 'beard', 'mask'];
const layerOf = cat => (HEADCATS.includes(cat) ? state.head : state.body).layers;

/* ---------- texture compositing ---------- */
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
const SKIN_REF = [196, 132, 109];
function tintSkin(d, color) { const t = hex(color).map((c, i) => c * 255 / SKIN_REF[i]); const o = new Uint8ClampedArray(d); for (let i = 0; i < o.length; i += 4) for (let k = 0; k < 3; k++) o[i + k] = d[i + k] * t[k]; return o; }
function dye(d, color, hair) {
  const c = hex(color), n = d.length / 4, V = new Float32Array(n), Sx = new Float32Array(n), H = new Float32Array(n), hist = new Float32Array(24);
  for (let i = 0; i < n; i++) { if (!d[i * 4 + 3]) continue; const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2], M = Math.max(r, g, b), m = Math.min(r, g, b), D = M - m;
    V[i] = M / 255; Sx[i] = M ? D / M : 0; H[i] = D ? (M === r ? ((g - b) / D + 6) % 6 : M === g ? (b - r) / D + 2 : (r - g) / D + 4) / 6 : 0; hist[Math.floor(H[i] * 24) % 24] += Sx[i] * V[i]; }
  const main = (hist.indexOf(Math.max(...hist)) + .5) / 24, vs = [];
  const hit = i => hair ? 1 : (Math.abs(((H[i] - main + 1.5) % 1) - .5) < .085 ? Math.min(1, Math.max(0, (Sx[i] - .08) * 2.2)) : 0);
  for (let i = 0; i < n; i++) if (d[i * 4 + 3] && hit(i) > .4) vs.push(V[i]);
  if (!vs.length) return d;
  vs.sort((a, b) => a - b); const top = vs[Math.floor(vs.length * .9)] || 1, o = new Uint8ClampedArray(d);
  for (let i = 0; i < n; i++) { if (!d[i * 4 + 3]) continue; const w = hit(i); if (!w) continue; const v = V[i] / top;
    for (let k = 0; k < 3; k++) { let x = c[k] * Math.min(v, 1); if (v > 1) x += (1 - x) * Math.min(.5, (v - 1) * .5); o[i * 4 + k] = d[i * 4 + k] * (1 - w) + x * 255 * w; } }
  return o;
}
/* layers for one slot, bottom first: [texture name, colour, kind] */
function recipe(kit, slot, def, piece) {
  const cat = CC.catalog.kits[kit], [cls, part] = slot.split(':'), B = state.body, H = state.head, out = [];
  const add = (key, kind = 'main') => { const c = cat.cats.find(c => c.key === key), pick = layerOf(key)[key]; let id = pick?.id; if (!id && c.required) id = c.options[0].id; const o = id && c.options.find(o => o.id === id); if (o?.tex[part]) out.push([o.tex[part], kind === 'hair' ? state.hairColor : kind === 'skin' ? state.skin : pick?.color, kind]); };
  if (cls === 'h') {
    if (part.startsWith('eye')) { add('eye'); add('paint'); add('mask'); return out.slice(-1); }
    if (!part.startsWith('face')) return [[def]];
    add('face', 'skin'); add('lip', 'skin'); add('paint'); 
    { const c = cat.cats.find(c => c.key === 'brow'), o = c.options.find(o => o.id === H.layers.brow?.id); if (o) out.push([Object.values(o.tex)[0], state.hairColor, 'hair']); }
    { const c = cat.cats.find(c => c.key === 'beard'), o = c.options.find(o => o.id === H.layers.beard?.id); if (o) out.push([Object.values(o.tex)[0], state.hairColor, 'hair']); }
    if (part.startsWith('face')) { const c = cat.cats.find(c => c.key === 'lip'), o = c.options.find(o => o.id === H.layers.lip?.id); if (o) out.splice(1, 0, [Object.values(o.tex)[0], state.skin, 'skin']); }
    const line = cat.hair.find(h => h.id === H.hair)?.face; if (line && !H.special) out.push([line, state.hairColor, 'hair']);
    add('mask'); return out;
  }
  if (cls === 'b') {
    const trunks = /pants|shorts/.test(part), ink = () => ['tatfront', 'tatback', 'tatarm', 'tatleg'].forEach(k => add(k));
    if (trunks) { add('trunks'); add('tattrunk'); add('belt'); return out; }
    const base = kit === '10' ? `b${cat.skin[B.size]}_${part}` : `a${cat.skin[B.size]}_${part}`; out.push([CC.tex[kit][base] ? base : def, state.skin, 'skin']);
    if (!state.inkOver) ink();
    ['top', 'sleeves', 'legs'].forEach(k => add(k)); if (state.inkOver) ink();
    ['strap', 'elbow', 'wrist', 'glove', 'knee', 'boot'].forEach(k => add(k)); return out;
  }
  if (cls === 'j') { out.push([def.replace(/_\d+_/, `_${B.jtex}_`), B.jcolor, 'main']); if (state.inkOver && part.startsWith('body')) for (const k of ['tatfront', 'tatback']) { const p = B.layers[k], o = p && cat.cats.find(c => c.key === k).options.find(o => o.id === p.id); if (o) out.push([Object.values(o.tex)[0], p.color, 'main']); } return out; }
  if (cls === 'p') { out.push([def.replace(/_\d+_/, `_${B.ptex}_`), B.pcolor, 'main']); const p = B.layers.belt, o = p && cat.cats.find(c => c.key === 'belt').options.find(o => o.id === p.id); if (o && B.pants !== '01') out.push([Object.values(o.tex)[0], p.color, 'main']); return out; }
  if (cls === 'k') return [[def, B.jcolor, 'main']];
  return [[def, piece.role === 'acc' ? piece.color : piece.special ? null : state.hairColor, piece.role === 'acc' ? 'main' : /^e/.test(def) && piece.role !== 'hair' ? 'none' : 'hair']];
}
async function compose(kit, slot, def, piece) {
  const layers = recipe(kit, slot, def, piece); let out = null;
  for (const [name, color, kind] of layers) {
    let im = await px(kit, name); if (!im) im = out ? null : await px(kit, def); if (!im) continue;
    let d = im.data; if (color && kind && kind !== 'none') d = kind === 'skin' ? tintSkin(d, color) : dye(d, color, kind === 'hair');
    if (!out) { out = { w: im.width, h: im.height, data: new Uint8ClampedArray(d) }; continue; }
    const o = out.data; for (let y = 0; y < out.h; y++) for (let x = 0; x < out.w; x++) { const i = (y * out.w + x) * 4, j = (Math.floor(y * im.height / out.h) * im.width + Math.floor(x * im.width / out.w)) * 4, a = d[j + 3] / 255; if (!a) continue; const b = o[i + 3] / 255, na = a + b * (1 - a); for (let k = 0; k < 3; k++) o[i + k] = (d[j + k] * a + o[i + k] * b * (1 - a)) / na; o[i + 3] = na * 255; }
  }
  let soft = 0, clear = 0; for (let i = 3; i < out.data.length; i += 4) { if (out.data[i] === 0) clear++; else if (out.data[i] < 250) soft++; }
  out.alpha = soft > out.data.length / 4 * .01 ? 'BLEND' : clear + soft ? 'MASK' : 'OPAQUE'; return out;
}

/* ---------- scene ---------- */
const canvas = $('#view');
let engine, scene, cam, holder;
function initScene() {
  engine = new BABYLON.Engine(canvas, true, { preserveDrawingBuffer: true, stencil: false }, true);
  scene = new BABYLON.Scene(engine); scene.useRightHandedSystem = true; scene.clearColor = new BABYLON.Color4(0, 0, 0, 0);
  cam = new BABYLON.ArcRotateCamera('cam', Math.PI / 2 - .35, 1.45, 40, new BABYLON.Vector3(0, 9.3, 0), scene); cam.fov = .55; cam.minZ = .5; cam.lowerRadiusLimit = 7; cam.upperRadiusLimit = 80; cam.upperBetaLimit = 1.75; cam.wheelDeltaPercentage = .02; cam.pinchDeltaPercentage = .01; cam.panningSensibility = 90; cam.attachControl(canvas, true);
  holder = new BABYLON.TransformNode('holder', scene);
  const s = BABYLON.MeshBuilder.CreateDisc('shadow', { radius: 4.2, tessellation: 48 }, scene), m = new BABYLON.StandardMaterial('sh', scene), t = new BABYLON.DynamicTexture('st', 128, scene), g = t.getContext(), r = g.createRadialGradient(64, 64, 4, 64, 64, 64); r.addColorStop(0, 'rgba(20,28,34,.5)'); r.addColorStop(1, 'rgba(20,28,34,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); t.update(); t.hasAlpha = true; m.diffuseTexture = t; m.useAlphaFromDiffuseTexture = true; m.disableLighting = true; m.emissiveColor = new BABYLON.Color3(.08, .11, .13); m.backFaceCulling = false; s.material = m; s.rotation.x = -Math.PI / 2; s.position.y = -.02; s.isPickable = false;
  initLights();
  engine.runRenderLoop(() => scene.render()); new ResizeObserver(() => { engine.resize(); frame(); }).observe(canvas);
}

/* ---------- shading views (preview only; exports are always textured) ---------- */
const VIEWS = { tex: 'Textured', texlit: 'Textured + lighting', wire: 'Wireframe', clay: 'Clay', claylit: 'Clay + lighting' };
let view = 'tex', stageLights, clayLights, wireMat;
function initLights() {
  const V = BABYLON.Vector3, C = BABYLON.Color3, sky = (name, i, ground) => { const l = new BABYLON.HemisphericLight(name, V.Up(), scene); l.intensity = i; l.groundColor = ground; l.specular = C.Black(); return l; }, sun = (name, i, dir, col) => { const l = new BABYLON.DirectionalLight(name, dir, scene); l.intensity = i; l.diffuse = col; return l; };
  stageLights = [sky('sky', .55, new C(.32, .34, .4)), sun('key', 1.15, new V(.75, -.7, -1), new C(1, .96, .88)), sun('rim', .7, new V(-.8, -.35, .9), new C(.72, .84, 1))];
  const front = sun('front', .75, V.Forward(), C.White()); front.specular = C.Black(); clayLights = [sky('soft', .38, new C(.7, .7, .7)), front];
  scene.onBeforeRenderObservable.add(() => { if (view === 'clay') front.direction = cam.getForwardRay().direction; }); // plain clay is lit evenly from the camera, so it looks the same from every side
  wireMat = new BABYLON.StandardMaterial('wire', scene); wireMat.wireframe = true; wireMat.disableLighting = true; wireMat.emissiveColor = new C(.09, .11, .13); wireMat.backFaceCulling = false;
}
function clayOf(m) {
  if (m.clay) return m.clay; const c = m.clay = new BABYLON.StandardMaterial('clay', scene); c.diffuseColor = new BABYLON.Color3(.76, .64, .56); c.specularColor = new BABYLON.Color3(.06, .06, .06); c.specularPower = 24; c.backFaceCulling = m.backFaceCulling; c.twoSidedLighting = true; c.sideOrientation = m.sideOrientation;
  m.onDisposeObservable.add(() => c.dispose()); clayCut(m); return c;
}
// Keep cut-out shapes such as hair and straps, without the texture's colours.
function clayCut(m) { const c = m.clay; if (!c) return; const cut = m.transparencyMode && m.albedoTexture; c.opacityTexture = cut ? m.albedoTexture : null; c.transparencyMode = cut ? 1 : 0; c.alphaCutOff = m.transparencyMode === 1 ? m.alphaCutOff : .25; }
function applyView() {
  const lit = view === 'texlit', clay = view === 'clay' || view === 'claylit';
  for (const l of stageLights) l.setEnabled(lit || view === 'claylit'); for (const l of clayLights) l.setEnabled(view === 'clay');
  stageLights.forEach((l, i) => { l.intensity = (lit ? [.95, 2.1, 1.1] : [.42, .78, .5])[i]; }); // skin textures already have shading painted in, so they need more light than clay
  for (const p of pieces) { if (!p.parts) continue;
    for (const m of p.container.materials) { m.unlit = !lit; m.metallic = 0; m.roughness = .8; m.twoSidedLighting = true; }
    for (const m of p.parts) { m.skin0 ??= { mat: m.material, tint: m.useVertexColors }; m.material = clay ? clayOf(m.skin0.mat) : view === 'wire' ? wireMat : m.skin0.mat; m.useVertexColors = m.skin0.tint && (lit || view === 'tex'); } }
}

let camMode = 'body';
function headTop() { const h = pieces.find(p => p.role === 'head'); if (!h?.src) return 0; if (h.top == null) { h.top = 0; for (const { positions: v } of h.src.prims) for (let i = 1; i < v.length; i += 3) h.top = Math.max(h.top, v[i]); } return h.top + (h.offset?.[1] || 0); }
function frame() {
  const neck = (isKit(state.body.src) || isMascot(state.body.src) ? NECK : who(state.body.src).neck)[1] * state.height, face = camMode === 'face', top = Math.max(neck * 1.24, headTop() * state.height), high = pose === 'victory' ? Math.max(top, neck * 1.62) : top, tall = face ? Math.max(5.5, (top - neck) * 1.5) : high * 1.12, wide = face ? 5.5 : pose === 'tpose' ? 22 : pose === 'victory' ? 15 : 10, a = engine.getAspectRatio(cam);
  cam.target = new BABYLON.Vector3(0, face ? neck + (top - neck) * .33 : high * .49, 0); cam.radius = Math.max(tall, wide / a) / 2 / Math.tan(cam.fov / 2) + (face ? 1.5 : 1);
}

/* ---------- the skeleton in the preview: one VPG rig for the whole wrestler ---------- */
let skeleton;
function buildSkeleton() {
  const B = BABYLON; for (const p of pieces) for (const m of p.parts) m.skeleton = null; // the old one goes, so nothing may still point to it
  bones.root?.dispose(); skeleton?.dispose(); skeleton = new B.Skeleton('VPG_Rig_2_0', 'vpg', scene); bones = {}; const made = [];
  for (const b of rig.bones) { const node = new B.TransformNode(b.name, scene), at = B.Vector3.FromArray(b.translation), q = B.Quaternion.FromArray(b.rotation), up = rig.bones[b.parent];
    node.parent = up ? bones[up.name] : holder; node.position = at; node.rotationQuaternion = q; bones[b.name] = node;
    const bone = new B.Bone(b.name, skeleton, made[b.parent] || null, B.Matrix.Compose(B.Vector3.One(), q, at)); bone.linkTransformNode(node); made.push(bone); }
}
/* Fit the rig to the current parts and proportions. Called again while a proportion slider moves. */
function fitRig() {
  rig = VPG.assemble(pieces, { height: state.height, bulk: state.bulk, female: !!who(state.body.src)?.female }); buildSkeleton();
  pieces.forEach((p, i) => p.parts.forEach((m, k) => { const g = rig.pieces[i][k], d = new BABYLON.VertexData(); d.positions = g.positions; d.normals = g.normals; d.uvs = g.uvs; d.colors = g.colors; d.indices = g.indices; d.matricesIndices = Float32Array.from(g.joints); d.matricesWeights = g.weights; d.applyToMesh(m, true); m.numBoneInfluencers = 4; m.skeleton = skeleton; }));
  holder.scaling.setAll(rig.scale / VPG.METRES); // the rig is in metres; the stage, camera and lights keep the game's units
  applyPose();
}

/* ---------- poses: rotations about world axes, mirrored for the right side ---------- */
const POSES = {
  stand: { label: 'Stand', upperarm: [0, 0, -66], lowerarm: [0, -22, 0], thigh: [0, 0, 5] },
  guard: { label: 'Guard', upperarm: [0, -55, -38], lowerarm: [0, -88, 18], thigh: [-14, 0, 9], calf: [20, 0, 0] },
  victory: { label: 'Victory', upperarm: [0, 0, 48], lowerarm: [0, 0, 22], thigh: [0, 0, 8] },
  tpose: { label: 'T-pose' } };
function applyPose() {
  if (!rig) return; const Q = BABYLON.Quaternion, P = POSES[pose], d = Math.PI / 180;
  for (const bone of ['upperarm', 'lowerarm', 'thigh', 'calf']) for (const [side, s] of [['l', 1], ['r', -1]]) { const b = rig.bones[VPG.INDEX[`${bone}_${side}`]], node = bones[b.name], rest = Q.FromArray(b.rotation), up = Q.FromArray(rig.bones[b.parent].world), r = P[bone]; if (!r) { node.rotationQuaternion = rest; continue; }
    const R = Q.RotationAxis(BABYLON.Axis.X, r[0] * d).multiply(Q.RotationAxis(BABYLON.Axis.Y, r[1] * d * s)).multiply(Q.RotationAxis(BABYLON.Axis.Z, r[2] * d * s)); node.rotationQuaternion = Q.Inverse(up).multiply(R).multiply(up).multiply(rest); }
}

/* ---------- assembling the wrestler ---------- */
function plan() {
  const B = state.body, H = state.head, list = [], big = isKit(B.src) && /m[lx]/.test(B.size) ? 'ml' : 'mm';
  if (isMascot(B.src)) list.push({ role: 'body', id: `10_${B.src}_B`, kit: '10', neck: NECK });
  else if (isKit(B.src)) { const j = B.jacket && 'j' + B.jacket, p = B.pants && 'p' + B.pants, s = j || p ? '_' + (j || '') + (p || '') : ''; list.push({ role: 'body', id: `${B.src}_${B.size}${s}_B`, kit: B.src, neck: NECK }); }
  else list.push({ role: 'body', id: B.src + '_B', neck: who(B.src).neck });
  if (H.src === '10') list.push({ role: 'head', kit: '10', neck: NECK, special: !!H.special, id: H.special ? '10_' + H.special : H.hair === 'e19' ? '10_e19' : H.hair ? `10_${H.hair}_${big}_H` : `10_${big}_H` });
  else if (H.src === '09') { list.push({ role: 'head', kit: '09', neck: NECK, id: `09_${big}_H` }); if (CC.catalog.kits['09'].hairMesh.includes(H.hair)) list.push({ role: 'hair', attach: true, kit: '09', id: '09_' + H.hair }); }
  else list.push({ role: 'head', id: H.src + '_H', neck: who(H.src).neck });
  for (const a of state.acc) list.push({ role: 'acc', attach: true, kit: a.kit, id: `${a.kit}_${a.id}`, color: a.color });
  return list;
}
const say = t => { $('#status').textContent = t; };
let sayTimer; const flash = t => { say(t); clearTimeout(sayTimer); sayTimer = setTimeout(() => say(''), 3500); };
async function paint(p) {
  if (!p.kit) return; p.images = {};
  for (const m of p.container.materials) { const [slot, def, wrap] = m.name.split('|'); if (!def) continue; const im = p.images[m.name] = await compose(p.kit, slot, def, p);
    const t = new BABYLON.RawTexture(im.data, im.w, im.h, BABYLON.Engine.TEXTUREFORMAT_RGBA, scene, false, false, BABYLON.Texture.NEAREST_SAMPLINGMODE), W = { C: 0, R: 1, M: 2 };
    t.wrapU = W[wrap[0]]; t.wrapV = W[wrap[1]]; t.hasAlpha = im.alpha !== 'OPAQUE'; m.albedoTexture?.dispose(); m.albedoTexture = t; if (!m.painted) { m.painted = true; m.onDisposeObservable.add(() => m.albedoTexture?.dispose()); } m.useAlphaFromAlbedoTexture = true; m.transparencyMode = { OPAQUE: 0, MASK: 1, BLEND: 3 }[im.alpha]; m.needDepthPrePass = im.alpha === 'BLEND'; clayCut(m); }
}
// Keep a loaded piece's meshes and materials, and drop the game skeleton it came with.
function takeParts(p) {
  const c = p.container; c.addAllToScene(); c.animationGroups.forEach(a => a.stop()); p.src = VPG.parse(CC.bytes[p.id]); p.parts = c.meshes.filter(m => m.getTotalVertices());
  if (p.parts.length !== p.src.prims.length) throw new Error(`${p.id} did not load as expected`);
  for (const m of p.parts) { m.skeleton = null; m.parent = holder; m.position.setAll(0); m.rotationQuaternion = null; m.rotation.setAll(0); m.scaling.setAll(1); m.alwaysSelectAsActiveMesh = true; m.isPickable = false; }
  c.skeletons.forEach(s => s.dispose()); c.skeletons = []; const rest = [...c.transformNodes, ...c.meshes].filter(n => !p.parts.includes(n)); rest.forEach(n => n.dispose(true)); c.transformNodes = []; c.meshes = [...p.parts]; c.rootNodes = [...p.parts];
}
async function build() {
  const run = ++building, list = plan(); say('Loading parts\u2026');
  try {
    const kits = new Set(list.map(p => p.kit).filter(Boolean)); await Promise.all([...kits].map(loadKit)); await Promise.all(list.map(p => loadBytes(p.id)));
    const next = [], drop = () => next.forEach(p => { if (!pieces.includes(p)) p.container.dispose(); });
    for (const p of list) {
      const old = pieces.find(o => o.id === p.id && o.role === p.role && !next.includes(o));
      if (old) { Object.assign(old, { color: p.color, special: p.special }); next.push(old); }
      else { p.container = await BABYLON.LoadAssetContainerAsync(CC.bytes[p.id], scene, { pluginExtension: '.glb', name: p.id }); next.push(p); }
      if (run !== building) { drop(); return; }
      await paint(next.at(-1)); if (run !== building) { drop(); return; }
    }
    for (const p of pieces) if (!next.includes(p)) p.container.dispose();
    pieces = next; const body = pieces[0], head = pieces.find(p => p.role === 'head');
    for (const p of pieces) if (!p.parts) takeParts(p);
    for (const p of pieces) if (!p.attach) p.offset = p === body ? [0, 0, 0] : p.neck.map((n, i) => Math.abs(body.neck[i] - n) < .01 ? 0 : body.neck[i] - n);
    for (const p of pieces) if (p.attach) p.offset = head.src.joints.Head.map((x, i) => x + head.offset[i]);
    fitRig(); applyView(); say('');
  } catch (e) { console.error(e); if (run === building) say(e.message + '. Try that part again.'); }
}
let last = Promise.resolve();
function update(redraw = true) { if (redraw) render(); persist(); return last = build(); }

/* ---------- GLB export: Armature > one skinned mesh per piece + the VPG skeleton, all sharing one skin ---------- */
const pngOf = im => new Promise(ok => { const c = el('canvas', { width: im.w, height: im.h }); c.getContext('2d').putImageData(new ImageData(im.data, im.w, im.h), 0, 0); c.toBlob(async b => ok(new Uint8Array(await b.arrayBuffer())), 'image/png'); });
async function exportGlb() {
  const J = { asset: { version: '2.0', generator: 'Wrestler Creator (VPG Rig 2.0)' }, scene: 0, scenes: [{ name: state.name, nodes: [] }], nodes: [], meshes: [], skins: [], materials: [], textures: [], images: [], samplers: [], accessors: [], bufferViews: [], buffers: [], extensionsUsed: ['KHR_materials_unlit'] };
  const chunks = []; let size = 0; const push = u8 => { const pad = -size & 3; if (pad) { chunks.push(new Uint8Array(pad)); size += pad; } const o = size; chunks.push(u8); size += u8.length; return o; };
  const view = (d, target) => J.bufferViews.push({ buffer: 0, byteOffset: push(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)), byteLength: d.byteLength, ...target && { target } }) - 1;
  const W = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }, C = new Map([[Uint8Array, 5121], [Uint16Array, 5123], [Float32Array, 5126]]);
  const data = (d, type, target, more) => J.accessors.push({ bufferView: view(d, target), componentType: C.get(d.constructor), count: d.length / W[type], type, ...more }) - 1;
  const box = v => { const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < v.length; i++) { min[i % 3] = Math.min(min[i % 3], v[i]); max[i % 3] = Math.max(max[i % 3], v[i]); } return { min, max }; };
  for (const b of rig.bones) { J.nodes.push({ name: b.name, translation: b.translation, rotation: b.rotation }); if (b.parent >= 0) (J.nodes[b.parent].children ??= []).push(J.nodes.length - 1); }
  J.skins.push({ name: 'VPG_Rig_2_0', skeleton: 0, joints: rig.bones.map((_, i) => i), inverseBindMatrices: data(Float32Array.from(rig.bones.flatMap(b => b.inverseBind)), 'MAT4') });
  const arm = { name: 'Armature', children: [] }; if (Math.abs(rig.scale - 1) > 1e-4) arm.scale = [rig.scale, rig.scale, rig.scale];
  for (const [i, p] of pieces.entries()) {
    const { j, b } = p.src.glb, base = {}; for (const k of ['materials', 'textures', 'images', 'samplers']) base[k] = J[k].length;
    for (const x of j.images || []) { const v = j.bufferViews[x.bufferView], o = v.byteOffset || 0; J.images.push({ ...x, name: x.name || undefined, bufferView: view(b.subarray(o, o + v.byteLength)) }); } for (const x of j.samplers || []) J.samplers.push(x); for (const x of j.textures || []) J.textures.push({ ...x, source: x.source + base.images, sampler: x.sampler + base.samplers });
    for (const m of j.materials) { const n = structuredClone(m), im = p.images?.[m.name];
      if (im) { const [slot, def, wrap] = m.name.split('|'), W = { C: 33071, R: 10497, M: 33648 }; J.images.push({ name: slot.replace(':', '_'), mimeType: 'image/png', bufferView: view(await pngOf(im)) }); J.samplers.push({ magFilter: 9728, minFilter: 9728, wrapS: W[wrap[0]], wrapT: W[wrap[1]] }); J.textures.push({ source: J.images.length - 1, sampler: J.samplers.length - 1 });
        n.name = (slot[0] === 'o' ? def : slot.replace(':', '_')); (n.pbrMetallicRoughness ??= {}).baseColorTexture = { index: J.textures.length - 1 }; delete n.alphaMode; if (im.alpha !== 'OPAQUE') n.alphaMode = im.alpha; }
      else if (n.pbrMetallicRoughness?.baseColorTexture) n.pbrMetallicRoughness.baseColorTexture.index += base.textures; J.materials.push(n); }
    const primitives = rig.pieces[i].map(g => ({ attributes: { POSITION: data(g.positions, 'VEC3', 34962, box(g.positions)), NORMAL: data(g.normals, 'VEC3', 34962), TEXCOORD_0: data(g.uvs, 'VEC2', 34962), ...g.colors && { COLOR_0: data(g.colors, 'VEC4', 34962) }, JOINTS_0: data(g.joints, 'VEC4', 34962), WEIGHTS_0: data(g.weights, 'VEC4', 34962) }, indices: data(g.indices, 'SCALAR', 34963), material: g.material + base.materials }));
    J.meshes.push({ name: p.id, primitives }); arm.children.push(J.nodes.push({ name: p.id, mesh: J.meshes.length - 1, skin: 0 }) - 1);
  }
  arm.children.push(0); J.scenes[0].nodes.push(J.nodes.push(arm) - 1);
  for (const k of Object.keys(J)) if (Array.isArray(J[k]) && !J[k].length && k !== 'buffers') delete J[k];
  push(new Uint8Array(0)); const bin = size + (-size & 3); J.buffers = [{ byteLength: bin }];
  let js = new TextEncoder().encode(JSON.stringify(J)); const jl = js.length + (-js.length & 3), out = new Uint8Array(28 + jl + bin), v = new DataView(out.buffer); out.fill(32, 20, 20 + jl); out.set(js, 20);
  [0x46546c67, 2, out.length, jl, 0x4e4f534a].forEach((x, i) => v.setUint32(i * 4, x, true)); v.setUint32(20 + jl, bin, true); v.setUint32(24 + jl, 0x4e4942, true); let o = 28 + jl; for (const c of chunks) { out.set(c, o); o += c.length; } return out;
}
const slug = () => state.name.trim().replace(/[^\w-]+/g, '_') || 'wrestler';
function download(data, name, type) { const a = el('a', { href: URL.createObjectURL(new Blob([data], { type })), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }

/* ---------- storage ---------- */
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('wc.' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('wc.' + k, JSON.stringify(v)); return true; } catch { return false; } } };
const persist = () => store.set('current', state);
function valid(s) { try { const n = newState(), ok = x => isKit(x) || isMascot(x) || !!who(x); if (!ok(s.body.src) || !ok(s.head.src) || isMascot(s.head.src)) return null; const r = { ...n, ...s, name: String(s.name).slice(0, 28), acc: (s.acc || []).filter(a => CC.catalog.kits[a.kit]?.acc.includes(a.id)) }; r.body.layers ??= {}; r.head.layers ??= {}; return r; } catch { return null; } }

/* ---------- interface ---------- */
const YEARS = [2010, 2009, 2008], gameName = y => `SvR ${y}`, rosterName = y => gameName(y) + ' roster';
const TABS = { roster: 'Roster', head: 'Head', body: 'Body', outfit: 'Outfit', gear: 'Gear', ink: 'Ink', extras: 'Extras' };
const SWATCH = ['#1a1a1c', '#f2f2f2', '#7d8287', '#b01522', '#e2611c', '#e8b91f', '#27843b', '#1f51b5', '#5c2d91', '#d8489a', '#5b3a20'];
const SKINS = ['#f3c9a8', '#dfa984', '#c4846d', '#a96a4a', '#86502f', '#62371f', '#40241a'];
const HAIRS = ['#17130f', '#4a2f1d', '#7a4a24', '#b98a45', '#e3c97a', '#a33a17', '#9a9a9a', '#ececec', '#b01522', '#2b58c8', '#d8489a'];
const img = src => el('img', { src, alt: '', loading: 'lazy' });
const texSrc = (kit, n) => CC.tex[kit]?.[n] ? 'data:image/png;base64,' + CC.tex[kit][n] : null;
const thumb = id => CC.thumbs[id] ? 'data:image/webp;base64,' + CC.thumbs[id] : null;
const row = (label, ...k) => el('div', { className: 'row' }, el('label', { textContent: label, htmlFor: k[0].id || '' }), ...k);
function colors(label, value, set, list = SWATCH, allowOriginal = true) {
  const w = el('div', { className: 'color', role: 'group', 'aria-label': label });
  if (allowOriginal) { const b = el('button', { className: 'orig', textContent: 'Original', onclick: () => set(null) }); b.setAttribute('aria-pressed', !value); w.append(b); }
  for (const c of list) { const b = el('button', { className: 'sw', title: c, onclick: () => set(c) }); b.style.background = c; b.setAttribute('aria-label', `${label} ${c}`); b.setAttribute('aria-pressed', value === c); w.append(b); }
  w.append(el('input', { type: 'color', value: value || '#888888', 'aria-label': label + ', any colour', onchange: e => set(e.target.value) })); return w;
}
function grid(items, sel, pick, { none, big } = {}) {
  const g = el('div', { className: 'grid' + (big ? ' big' : '') });
  if (none) items = [{ id: '', label: none }, ...items];
  for (const it of items) { const b = el('button', { title: it.label, onclick: () => pick(it.id) }, it.src ? img(it.src) : null, big ? el('span', { textContent: it.label }) : it.src ? null : it.label); b.setAttribute('aria-pressed', String(sel) === String(it.id)); b.setAttribute('aria-label', it.label); g.append(b); }
  return g;
}
const openCats = new Set(['face', 'top', 'trunks', 'elbow', 'tatfront']), chip = {};
const CUTS = { '10': { '02': 'Full', '03': 'Crew neck', '04': 'Cropped', '05': 'High neck', '06': 'Singlet', '07': 'Low singlet', '08': 'Open front', '09': 'Low cut' }, '09': { 1: 'Cut A', 2: 'Full', 3: 'Cut B', 4: 'Cut C', 5: 'Cut D', 6: 'Cut E', 7: 'Cut F' } };
function catBlock(kit, key) {
  const c = kitCats(kit).find(c => c.key === key), L = layerOf(key), cur = L[key]; if (!c.options.length) return null;
  const set = (id, color = L[key]?.color ?? null) => { if (!id) delete L[key]; else L[key] = { id, color }; update(); };
  const label = o => `${c.label} ${c.options.indexOf(o) + 1}`, now = c.options.find(o => o.id === cur?.id);
  const box = el('div'); let opts = c.options;
  if (key === 'top') { const f = kit === '10' ? 2 : 1, cuts = [...new Set(opts.map(o => o.id.slice(0, f)))], on = chip[kit] ??= cur?.id.slice(0, f) || cuts[0]; const w = el('div', { className: 'chips' }); for (const k of cuts) { const b = el('button', { textContent: CUTS[kit][k] || k, onclick: () => { chip[kit] = k; const same = cur && c.options.find(o => o.id === k + cur.id.slice(f)); same ? set(same.id) : render(); } }); b.setAttribute('aria-pressed', k === on); w.append(b); } box.append(w); opts = opts.filter(o => o.id.startsWith(on)); }
  if (c.dye === 'main' && cur) box.append(colors(c.label + ' colour', cur.color, v => set(cur.id, v)));
  box.append(grid(opts.map(o => ({ id: o.id, label: label(o), src: texSrc(kit, Object.values(o.tex)[0]) })), cur?.id ?? (c.required ? c.options[0].id : ''), set, { none: c.required ? null : 'None' }));
  const d = el('details', { open: openCats.has(key), ontoggle: e => e.target.open ? openCats.add(key) : openCats.delete(key) }, el('summary', {}, c.label, el('span', { textContent: now ? label(now).replace(c.label, 'No.') : c.required ? 'Default' : 'None' })), box); d.dataset.cat = key; return d;
}
function sourcePicker(part) {
  const P = state[part], s = el('select', { id: 'src-' + part, onchange: e => { const v = e.target.value; state[part] = isKit(v) ? (part === 'body' ? customBody(v) : customHead(v)) : isMascot(v) ? { ...customBody(), src: v } : { src: v, layers: {} }; if (isMascot(v)) { state.head = { ...customHead(), special: { mk1: 'e42', mk2: 'e43', mk3: 'e44' }[v] }; } update(); } });
  const opt = (v, t) => el('option', { value: v, textContent: t, selected: P.src === v }), group = (l, ...o) => { const g = el('optgroup', { label: l }); g.append(...o); return g; };
  s.append(group('Build your own', opt('10', '2010 parts'), opt('09', '2009 parts')));
  if (part === 'body') s.append(group('Mascot suits', opt('mk1', 'Bear'), opt('mk2', 'Panda'), opt('mk3', 'Tiger')));
  for (const y of YEARS) s.append(group(rosterName(y), ...CC.catalog.roster.filter(r => r.year === y).map(r => opt(r.id, r.name))));
  return row(part === 'body' ? 'Body from' : 'Head from', s);
}
const locked = part => el('div', { className: 'note' }, el('p', { textContent: isMascot(state[part].src) ? 'Mascot suits have no separate clothing.' : `This is ${who(state[part].src).name}\u2019s own ${part}, so its look is fixed. Start a custom ${part} to choose each part.` }), el('button', { textContent: `Start a custom ${part}`, onclick: () => { state[part] = part === 'body' ? customBody() : customHead(); update(); } }));
let query = '';
const PAGES = {
  roster(b) {
    const mine = store.get('mine', []);
    if (mine.length) { b.append(el('h2', { textContent: 'Saved' })); for (const [i, s] of mine.entries()) b.append(el('div', { className: 'row' }, el('button', { textContent: s.name, style: 'flex:1;text-align:left', onclick: () => { const v = valid(structuredClone(s)); if (v) { state = v; load(); } else flash(`${s.name} uses parts that are no longer in the creator.`); } }), el('button', { textContent: 'Delete', 'aria-label': 'Delete ' + s.name, onclick: () => { mine.splice(i, 1); store.set('mine', mine); render(); } }))); }
    const list = el('div'), draw = () => { list.replaceChildren(); const q = query.toLowerCase(); let n = 0; for (const y of YEARS) { const r = CC.catalog.roster.filter(r => r.year === y && r.name.toLowerCase().includes(q)); n += r.length; if (r.length) list.append(el('h2', { textContent: rosterName(y) }), grid(r.map(r => ({ id: r.id, label: r.name, src: thumb(r.id) })), state.body.src === state.head.src ? state.body.src : '-', id => { pickRoster(id); }, { big: true })); } if (!n) list.append(el('p', { textContent: `Nobody on the roster matches \u201c${query}\u201d.` })); };
    b.append(el('div', { className: 'row' }, el('input', { type: 'search', placeholder: 'Find a wrestler', 'aria-label': 'Find a wrestler', value: query, oninput: e => { query = e.target.value; draw(); } }), el('button', { textContent: 'New', onclick: () => { state = newState(); tab = 'head'; load(); } }), el('button', { textContent: 'Open file', onclick: openFile })), list); draw();
  },
  head(b) {
    b.append(sourcePicker('head')); const H = state.head, kit = H.src; if (!isKit(kit)) return b.append(locked('head')); const K = CC.catalog.kits[kit];
    b.append(el('h2', { textContent: 'Skin tone' }), colors('Skin tone', state.skin, v => { state.skin = v; update(); }, SKINS));
    b.append(el('h2', { textContent: 'Hair' }), colors('Hair colour', state.hairColor, v => { state.hairColor = v; update(); }, HAIRS));
    b.append(grid(K.hair.filter(h => h.id).map((h, i) => ({ id: h.id, label: 'Hair ' + (i + 1), src: thumb(`${kit}_${h.id}`) || texSrc(kit, h.face) })), H.special ? '-' : H.hair, id => { H.hair = id; H.special = ''; update(); }, { none: 'Bald' }));
    if (K.special.length) b.append(el('h2', { textContent: 'Mascot head' }), grid(K.special.map((id, i) => ({ id, label: ['Pumpkin', 'Bear', 'Panda', 'Tiger'][i], src: thumb('10_' + id) })), H.special, id => { H.special = id; update(); }, { none: 'None' }));
    b.append(el('h2', { textContent: 'Face' }), ...['face', 'eye', 'brow', 'lip', 'beard', 'paint', 'mask'].map(k => catBlock(kit, k)).filter(Boolean));
  },
  body(b) {
    b.append(sourcePicker('body')); const B = state.body, kit = B.src;
    if (isKit(kit)) { b.append(el('h2', { textContent: 'Physique' })); const seg = el('div', { className: 'chips' }); for (const s of Object.keys(CC.catalog.kits[kit].skin).sort((a, c) => 'smlx'.indexOf(a[1]) - 'smlx'.indexOf(c[1]))) { const x = el('button', { textContent: SIZES[s], onclick: () => { B.size = s; update(); } }); x.setAttribute('aria-pressed', B.size === s); seg.append(x); } b.append(seg, el('h2', { textContent: 'Skin tone' }), colors('Skin tone', state.skin, v => { state.skin = v; update(); }, SKINS)); }
    else b.append(locked('body'));
    b.append(el('h2', { textContent: 'Proportions' })); for (const [k, l] of [['height', 'Height'], ['bulk', 'Width']]) { const o = el('output', { textContent: Math.round(state[k] * 100) + '%' }); b.append(row(l, el('input', { type: 'range', id: k, min: .8, max: 1.2, step: .01, value: state[k], oninput: e => { state[k] = +e.target.value; o.textContent = Math.round(state[k] * 100) + '%'; if (rig && pieces.every(p => p.parts)) fitRig(); persist(); }, onchange: frame }), o)); }
  },
  outfit(b) {
    const B = state.body, kit = B.src; if (!isKit(kit)) return b.append(locked('body')); const K = CC.catalog.kits[kit];
    const wear = (title, set, pre, key, tex, col, names) => { b.append(el('h2', { textContent: title })); const w = el('div', { className: 'chips' }); for (const [v, l] of [['', 'None'], ...Object.keys(set).filter(k => set[k].length).map((k, i) => [k, names[i] || k])]) { const x = el('button', { textContent: l, onclick: () => { B[key] = v; if (v && !set[v].includes(B[tex])) B[tex] = set[v][0]; update(); } }); x.setAttribute('aria-pressed', B[key] === v); w.append(x); } b.append(w); if (B[key]) b.append(colors(title + ' colour', B[col], v => { B[col] = v; update(); }), grid(set[B[key]].map((t, i) => ({ id: t, label: `${title} ${i + 1}`, src: texSrc(kit, `${pre}${B[key]}_${t}_${pre === 'j' ? (kit === '10' ? 'body1' : 'body') : (kit === '10' ? 'pants1' : 'pants')}`) })), B[tex], t => { B[tex] = t; update(); })); };
    wear('Jacket', K.jackets, 'j', 'jacket', 'jtex', 'jcolor', ['Short sleeve', 'Long sleeve', 'Loose sleeve']); wear('Pants', K.pants, 'p', 'pants', 'ptex', 'pcolor', ['Shorts', 'Knee length', 'Trousers', 'Wide leg']);
    b.append(el('h2', { textContent: 'Ring attire' }), ...['trunks', 'top', 'sleeves', 'legs'].map(k => catBlock(kit, k)).filter(Boolean));
  },
  gear(b) { const kit = state.body.src; if (!isKit(kit)) return b.append(locked('body')); b.append(el('h2', { textContent: 'Gear' }), ...['elbow', 'wrist', 'glove', 'belt', 'knee', 'boot', 'strap'].map(k => catBlock(kit, k)).filter(Boolean)); },
  ink(b) { const kit = state.body.src; if (!isKit(kit)) return b.append(locked('body')); b.append(el('h2', { textContent: 'Tattoos and logos' })); const w = el('div', { className: 'chips' }); for (const [v, l] of [[false, 'On skin'], [true, 'Over clothes']]) { const x = el('button', { textContent: l, onclick: () => { state.inkOver = v; update(); } }); x.setAttribute('aria-pressed', state.inkOver === v); w.append(x); } b.append(w, ...['tatfront', 'tatback', 'tatarm', 'tatleg', 'tattrunk'].map(k => catBlock(kit, k)).filter(Boolean)); },
  extras(b) {
    b.append(el('p', { textContent: 'Hats, masks, glasses and more. Wear as many as you like, on any head.', style: 'margin-top:0' }));
    for (const [i, a] of state.acc.entries()) b.append(el('div', { className: 'row' }, img(thumb(`${a.kit}_${a.id}`)), el('button', { textContent: 'Remove', 'aria-label': 'Remove accessory ' + (i + 1), onclick: () => { state.acc.splice(i, 1); update(); } })), colors('Accessory colour', a.color, v => { a.color = v; update(); }));
    for (const kit of ['10', '09']) { b.append(el('h2', { textContent: `20${kit} accessories` })); const g = grid(CC.catalog.kits[kit].acc.map((id, i) => ({ id, label: 'Accessory ' + (i + 1), src: thumb(`${kit}_${id}`) })), '-', id => { const i = state.acc.findIndex(a => a.kit === kit && a.id === id); i < 0 ? state.acc.push({ kit, id, color: null }) : state.acc.splice(i, 1); update(); }); [...g.children].forEach((x, i) => x.setAttribute('aria-pressed', state.acc.some(a => a.kit === kit && a.id === CC.catalog.kits[kit].acc[i]))); b.append(g); }
  }
};
let shown; const need = () => ({ head: state.head.src, outfit: state.body.src, gear: state.body.src, ink: state.body.src }[tab]);
function render() {
  const k = need(); if (isKit(k) && !CC.tex[k]) { loadKit(k).then(render, e => say(e.message)); }
  const b = $('#body'), top = shown === tab ? b.scrollTop : 0, f = document.activeElement, focus = b.contains(f) ? [f.tagName, f.getAttribute('aria-label') || f.textContent] : null; shown = tab;
  b.replaceChildren(); PAGES[tab](b); b.scrollTop = top; if (focus) [...b.querySelectorAll(focus[0])].find(x => (x.getAttribute('aria-label') || x.textContent) === focus[1])?.focus({ preventScroll: true });
  for (const t of $('#tabs').children) t.setAttribute('aria-selected', t.dataset.t === tab);
  for (const [w, v] of [['#poses', pose], ['#cams', camMode], ['#views', view]]) for (const x of $(w).children) x.setAttribute('aria-pressed', x.dataset.v === v);
  const lab = s => isKit(s) ? `custom (20${s} parts)` : isMascot(s) ? 'mascot suit' : `${who(s).name}, ${gameName(who(s).year)}`, B = lab(state.body.src), H = lab(state.head.src); $('#billing').textContent = B === H ? B[0].toUpperCase() + B.slice(1) : `Head: ${H}. Body: ${B}.`; if (document.activeElement !== $('#name')) $('#name').value = state.name;
}
async function load() { const done = update(); await done; frame(); }
function pickRoster(id) { state = { ...newState(), name: who(id).name, body: { src: id, layers: {} }, head: { src: id, layers: {} } }; return load(); }
const any = a => a[Math.floor(Math.random() * a.length)], maybe = p => Math.random() < p;
function randomize() {
  const s = newState(), K = CC.catalog.kits['10'], opt = k => any(kitCats('10').find(c => c.key === k).options).id, A = any(SWATCH), C = any(SWATCH), L = (o, k, p, c = null) => { if (maybe(p)) o.layers[k] = { id: opt(k), color: c }; };
  s.name = any(['Iron', 'Mad', 'Kid', 'Doctor', 'El', 'King', 'Razor', 'Captain', 'Atomic', 'Lonesome']) + ' ' + any(['Voltage', 'Malone', 'Tormenta', 'Bruiser', 'Granite', 'Diablo', 'Avalanche', 'Hawkins', 'Sledge', 'Comet']);
  s.skin = any(SKINS); s.hairColor = any(HAIRS); s.head.hair = any(K.hair).id; s.body.size = any(Object.keys(K.skin));
  L(s.head, 'face', 1); L(s.head, 'eye', 1); L(s.head, 'brow', .9); L(s.head, 'lip', .4); L(s.head, 'beard', .5); L(s.head, 'paint', .15); L(s.head, 'mask', .12, A);
  L(s.body, 'trunks', 1, A); L(s.body, 'top', .35, A); L(s.body, 'legs', .2, A); L(s.body, 'elbow', .6, C); L(s.body, 'wrist', .5, C); L(s.body, 'glove', .3, C); L(s.body, 'belt', .25); L(s.body, 'knee', .6, C); L(s.body, 'boot', .9, C); L(s.body, 'tatarm', .3); L(s.body, 'tatback', .25);
  if (maybe(.35)) { s.body.pants = any(Object.keys(K.pants)); s.body.ptex = any(K.pants[s.body.pants]); s.body.pcolor = A; } if (maybe(.12)) { s.body.jacket = any(Object.keys(K.jackets)); s.body.jtex = any(K.jackets[s.body.jacket]); s.body.jcolor = C; }
  state = s; return load();
}
function openFile() { const i = el('input', { type: 'file', accept: '.json', onchange: async () => { try { const v = valid(JSON.parse(await i.files[0].text())); if (!v) throw 0; state = v; load(); } catch { flash('That file is not a saved wrestler.'); } } }); i.click(); }
function saveMine() { const mine = store.get('mine', []), i = mine.findIndex(m => m.name === state.name), s = structuredClone(state); i < 0 ? mine.unshift(s) : mine[i] = s; const ok = store.set('mine', mine); download(JSON.stringify(state, null, 1), slug() + '.json', 'application/json'); if (tab === 'roster') render(); flash(ok ? 'Saved to the Roster tab and as a file' : 'Saved as a file'); }

async function start() {
  if (!window.BABYLON) return say('Babylon.js did not load. The page needs an internet connection for cdnjs.');
  say('Loading\u2026');
  try { await Promise.all([script('data/catalog.js'), script('data/thumbs.js'), loadKit('10')]); } catch (e) { return say(e.message + '. Keep the data folder next to index.html.'); }
  for (const [t, l] of Object.entries(TABS)) { const x = el('button', { textContent: l, role: 'tab', onclick: () => { tab = t; render(); } }); x.dataset.t = t; $('#tabs').append(x); }
  $('#tabs').onkeydown = e => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; const k = Object.keys(TABS); tab = k[(k.indexOf(tab) + d + k.length) % k.length]; render(); $(`[data-t=${tab}]`).focus(); };
  for (const [v, p] of Object.entries(POSES)) { const x = el('button', { textContent: p.label, onclick: () => { pose = v; applyPose(); frame(); render(); } }); x.dataset.v = v; $('#poses').append(x); }
  for (const [v, l] of [['body', 'Full body'], ['face', 'Close-up']]) { const x = el('button', { textContent: l, onclick: () => { camMode = v; frame(); render(); } }); x.dataset.v = v; $('#cams').append(x); }
  for (const [v, l] of Object.entries(VIEWS)) { const x = el('button', { textContent: l, onclick: () => { view = v; applyView(); render(); } }); x.dataset.v = v; $('#views').append(x); }
  $('#name').oninput = e => { state.name = e.target.value; persist(); };
  $('#random').onclick = randomize; $('#save').onclick = saveMine;
  $('#shot').onclick = () => { scene.render(); canvas.toBlob(b => download(b, slug() + '.png', 'image/png')); };
  $('#export').onclick = async e => { const b = e.currentTarget; b.disabled = true; try { await last; download(await exportGlb(), slug() + '.glb', 'model/gltf-binary'); flash('Exported ' + slug() + '.glb'); } catch (x) { console.error(x); flash('Export failed: ' + x.message); } b.disabled = false; };
  state = valid(store.get('current', null) || {}) || { ...newState(), name: 'John Cena', body: { src: '2010_Cena', layers: {} }, head: { src: '2010_Cena', layers: {} } };
  initScene(); await load();
}
Object.defineProperties(CC, { state: { get: () => state }, pieces: { get: () => pieces }, rig: { get: () => rig }, bones: { get: () => bones } });
Object.assign(CC, { set(s) { state = valid(s); return load(); }, pickRoster, randomize, exportGlb, compose, newState, customBody, customHead, setView(p, c) { pose = p; camMode = c; applyPose(); frame(); render(); }, setShading(v) { view = v; applyView(); render(); }, idle: () => last, ready: null });
CC.ready = start();
})();
