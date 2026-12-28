/* VPG Rig 2.0 (see VPG-RIG.md).
   The game models come on two different skeletons. This file puts an assembled wrestler, that is a body, a head and
   whatever is attached to it, onto one VPG skeleton: 71 bones, or 73 on the female rig. The preview and the GLB export
   both use the result. No Babylon and no page access in here, so it also runs in Node. */
(() => {
'use strict';

/* The 71 bones in skin joint order, parents first: [name, parent, local rest rotation, rest position in metres].
   Every clip relies on these names, this order and these rotations. Positions differ from character to character. */
const TEMPLATE = [
    ['root', null, [-0.7071068, 0, 0, 0.7071068], [0, 0, 0]],
    ['ik_hand_root', 'root', [0.7071066, 0, 0, 0.7071069], [0, 0, 0]],
    ['ik_hand_gun', 'ik_hand_root', [0, 1e-7, 0, 1], [0, 0, 0]],
    ['ik_hand_l', 'ik_hand_gun', [0, -1e-7, 0, 1], [0.7935499, 1.4407996, -0.0654005]],
    ['ik_hand_r', 'ik_hand_gun', [0, -1e-7, 0, 1], [-0.79355, 1.4407996, -0.0654005]],
    ['pelvis', 'root', [0.7904685, 0, 0, 0.6125028], [0, 0.9167, -0.0501]],
    ['spine_01', 'pelvis', [-0.0647027, 1e-7, 0, 0.9979046], [0, 1.0505, -0.0156]],
    ['spine_02', 'spine_01', [-0.0772798, -1e-7, 0, 0.9970095], [0, 1.1736002, -0.0004]],
    ['spine_03', 'spine_02', [-0.0002686, 0, 0, 1], [0, 1.3148004, -0.0049001]],
    ['clavicle_l', 'spine_03', [-0.6040207, -0.345103, -0.3567177, 0.6235507], [0.0188, 1.4579007, 0.0713999]],
    ['upperarm_l', 'clavicle_l', [0.1802696, 0.6838499, -0.1798365, 0.6837478], [0.1918999, 1.4408007, -0.0654001]],
    ['lowerarm_l', 'upperarm_l', [0.0171823, -0.0000203, 6e-7, 0.9998524], [0.4663, 1.4408006, -0.0701001]],
    ['hand_l', 'lowerarm_l', [-0.0086197, -4e-7, -2e-7, 0.9999629], [0.7389003, 1.4408004, -0.0654]],
    ['index_01_l', 'hand_l', [0, 0.7071095, 0, 0.7071041], [0.8588003, 1.4388007, -0.0345]],
    ['index_02_l', 'index_01_l', [0, 0, 0, 1], [0.8995004, 1.4388006, -0.0345]],
    ['index_03_l', 'index_02_l', [0, 0, 0, 1], [0.9343004, 1.4388006, -0.0345]],
    ['index_04_leaf_l', 'index_03_l', [0, 1, 0, 0.0000035], [0.9644005, 1.4388006, -0.0345]],
    ['middle_01_l', 'hand_l', [-0.0167025, 0.7069122, -0.0167026, 0.7069068], [0.8605004, 1.4412009, -0.0602]],
    ['middle_02_l', 'middle_01_l', [0, 0, 0.0015136, 0.9999989], [0.9028004, 1.441201, -0.0622]],
    ['middle_03_l', 'middle_02_l', [0, 0, -0.0011296, 0.9999993], [0.9367004, 1.4412008, -0.0637]],
    ['middle_04_leaf_l', 'middle_03_l', [0, 1, 0, 0.0000035], [0.9711003, 1.4412007, -0.0653]],
    ['pinky_01_l', 'hand_l', [-0.0237061, 0.706712, -0.0237062, 0.7067066], [0.8466002, 1.4392009, -0.1062]],
    ['pinky_02_l', 'pinky_01_l', [0, 0, -0.0008343, 0.9999996], [0.8868002, 1.439201, -0.1089]],
    ['pinky_03_l', 'pinky_02_l', [0, 0, 0.0006097, 0.9999998], [0.9144003, 1.4392011, -0.1108]],
    ['pinky_04_leaf_l', 'pinky_03_l', [2e-7, 1, 0, 0.0000037], [0.9425004, 1.4392012, -0.1127]],
    ['ring_01_l', 'hand_l', [-0.0125887, 0.7069974, -0.0125888, 0.706992], [0.8580002, 1.4409007, -0.0825]],
    ['ring_02_l', 'ring_01_l', [0, 0, 0.0000122, 1], [0.8973003, 1.4409007, -0.0839]],
    ['ring_03_l', 'ring_02_l', [0, 0, -0.001067, 0.9999994], [0.9282003, 1.4409011, -0.085]],
    ['ring_04_leaf_l', 'ring_03_l', [0, 1, 0, 0.0000037], [0.9600004, 1.4409013, -0.0862001]],
    ['thumb_01_l', 'hand_l', [0.2474133, 0.9457945, 0.2034411, 0.053584], [0.7662003, 1.4180009, -0.0318]],
    ['thumb_02_l', 'thumb_01_l', [-0.0001357, -0.0000741, 0.0000481, 1], [0.8004004, 1.398801, -0.0141]],
    ['thumb_03_l', 'thumb_02_l', [0.000248, 0.0000809, -0.0005359, 0.9999999], [0.8394004, 1.3769011, 0.0061]],
    ['thumb_04_leaf_l', 'thumb_03_l', [1e-7, 0.5061781, 0, 0.862429], [0.8719004, 1.3587013, 0.0229]],
    ['clavicle_r', 'spine_03', [-0.6040207, 0.3451029, 0.3567176, 0.6235508], [-0.0188, 1.4579007, 0.0713999]],
    ['upperarm_r', 'clavicle_r', [0.1802697, -0.68385, 0.1798365, 0.6837476], [-0.1918999, 1.4408006, -0.0654001]],
    ['lowerarm_r', 'upperarm_r', [0.0171824, 0.0000205, -4e-7, 0.9998524], [-0.4662999, 1.4408006, -0.0701001]],
    ['hand_r', 'lowerarm_r', [-0.0086197, 5e-7, 0, 0.9999629], [-0.7388999, 1.4408005, -0.0653999]],
    ['index_01_r', 'hand_r', [0, -0.7071096, 0, 0.7071039], [-0.8587998, 1.4388007, -0.0344999]],
    ['index_02_r', 'index_01_r', [0, 0, 0, 1], [-0.8994999, 1.4388008, -0.0344999]],
    ['index_03_r', 'index_02_r', [0, 0, 0, 1], [-0.9343, 1.438801, -0.0344999]],
    ['index_04_leaf_r', 'index_03_r', [0, -1, 0, 0.0000037], [-0.9644, 1.4388011, -0.0344999]],
    ['middle_01_r', 'hand_r', [-0.0167024, -0.7069122, 0.0167025, 0.7069067], [-0.8604999, 1.4412007, -0.0601999]],
    ['middle_02_r', 'middle_01_r', [0, 0, -0.0015136, 0.9999989], [-0.9028, 1.441201, -0.0621999]],
    ['middle_03_r', 'middle_02_r', [0, 0, 0.0011296, 0.9999993], [-0.9367, 1.4412012, -0.0636999]],
    ['middle_04_leaf_r', 'middle_03_r', [1e-7, -1, 0, 0.0000037], [-0.9711001, 1.4412015, -0.0652999]],
    ['pinky_01_r', 'hand_r', [-0.023706, -0.7067121, 0.0237061, 0.7067065], [-0.8465998, 1.4392008, -0.1061999]],
    ['pinky_02_r', 'pinky_01_r', [0, 0, 0.0008343, 0.9999996], [-0.8867997, 1.439201, -0.1088999]],
    ['pinky_03_r', 'pinky_02_r', [0, 0, -0.0006095, 0.9999998], [-0.9143998, 1.4392009, -0.1107999]],
    ['pinky_04_leaf_r', 'pinky_03_r', [0, -1, 0, 0.0000037], [-0.9424999, 1.4392011, -0.1126999]],
    ['ring_01_r', 'hand_r', [-0.0125887, -0.7069973, 0.0125888, 0.7069921], [-0.8579998, 1.4409004, -0.0824999]],
    ['ring_02_r', 'ring_01_r', [0, 0, -0.0000122, 1], [-0.8972999, 1.4409007, -0.0838999]],
    ['ring_03_r', 'ring_02_r', [0, 0, 0.0010671, 0.9999994], [-0.9282, 1.4409012, -0.0849999]],
    ['ring_04_leaf_r', 'ring_03_r', [0, -1, 0, 0.0000035], [-0.9600001, 1.4409013, -0.0861999]],
    ['thumb_01_r', 'hand_r', [0.2474127, -0.9457946, -0.2034414, 0.0535843], [-0.7661999, 1.4180008, -0.0317999]],
    ['thumb_02_r', 'thumb_01_r', [-0.0001354, 0.0000741, -0.0000481, 1], [-0.8003998, 1.3988005, -0.0140999]],
    ['thumb_03_r', 'thumb_02_r', [0.000248, -0.000081, 0.0005354, 0.9999999], [-0.8393998, 1.3769007, 0.0061001]],
    ['thumb_04_leaf_r', 'thumb_03_r', [1e-7, -0.5061779, 0, 0.8624291], [-0.8718999, 1.3587006, 0.0229001]],
    ['neck_01', 'spine_03', [0.110986, 0, 0, 0.993822], [0, 1.4876005, -0.0105001]],
    ['Head', 'neck_01', [-0.0786743, 0, 0, 0.9969004], [0, 1.5687005, 0.0050998]],
    ['thigh_l', 'pelvis', [0.9924845, 0, 0, 0.1223704], [0.089, 0.9321, 0.0014]],
    ['calf_l', 'thigh_l', [0.0365859, -0.0001312, -0.0000048, 0.9993305], [0.089, 0.5318001, -0.0014001]],
    ['foot_l', 'calf_l', [-0.5290714, -0.0003281, 0.0003435, 0.8485772], [0.089, 0.1037, -0.0358001]],
    ['ball_l', 'foot_l', [0.0001371, -0.9643067, 0.2647874, 0.0004995], [0.089, 0.0152, 0.1131999]],
    ['ball_leaf_l', 'ball_l', [0, 0, 0, 1], [0.089, 0.0152, 0.1920999]],
    ['thigh_r', 'pelvis', [0.9924845, 0, 1e-7, 0.1223704], [-0.089, 0.9321, 0.0014]],
    ['calf_r', 'thigh_r', [0.0365859, -0.0001312, -0.0000048, 0.9993305], [-0.089, 0.5318, -0.0014001]],
    ['foot_r', 'calf_r', [-0.5290715, -0.0003281, 0.0003435, 0.8485772], [-0.089, 0.1037001, -0.0358001]],
    ['ball_r', 'foot_r', [0.0001371, -0.9643067, 0.2647875, 0.0004995], [-0.089, 0.0152001, 0.1131999]],
    ['ball_leaf_r', 'ball_r', [0, 0, 0, 1], [-0.089, 0.0152001, 0.1921]],
    ['socket_offhand', 'root', [0.7071066, 0, 0, 0.7071069], [0, 0, 0]],
    ['socket_offhand_grip', 'socket_offhand', [0, 0, 0, 1], [0.79355, 1.4407996, -0.0654004]],
].map(([name, parent, rotation, head]) => ({ name, parent, rotation, head }));
const T = Object.fromEntries(TEMPLATE.map(b => [b.name, b.head]));

/* The two extra bones of the female rig hang from spine_03. Their world rest rotation points local Y out of the chest. */
const BREASTS = ['breast_l', 'breast_r'], BREAST_PARENT = 'spine_03', BREAST_ROTATION = [Math.SQRT1_2, 0, 0, Math.SQRT1_2], BREAST_LENGTH = .07;
const INDEX = Object.fromEntries([...TEMPLATE.map(b => b.name), ...BREASTS].map((n, i) => [n, i]));

/* ---------- source bone -> VPG bone. "*" stands for the side, l or r. ---------- */
const both = (pre, o) => Object.fromEntries(['l', 'r'].flatMap(s => Object.entries(o).map(([k, v]) => [pre(s) + k, `${v}_${s}`])));
const NAMES = {
  // SvR 2009 and 2010, custom parts and roster
  root: 'pelvis', kosi: 'spine_01', mune: 'spine_03', kubi: 'neck_01', atama: 'Head', d_kuchi: 'Head', mabuta: 'Head', mayuge: 'Head',
  ...both(s => s + '_', { sakotsu: 'clavicle', ninoude: 'upperarm', hizi: 'lowerarm', te: 'hand', yubi00: 'thumb_01', yubi10: 'middle_01', momo: 'thigh', sune: 'calf', ashi: 'foot' }),
  // SvR 2008 has a fourth spine bone, which joins the third; its "Root" is the hips
  world_root: 'root', RootNode: 'root', Root: 'pelvis', Spine1: 'spine_01', Spine2: 'spine_02', Spine3: 'spine_03', Spine4: 'spine_03', Neck: 'neck_01', Head: 'Head', Jaw: 'Head', Brow: 'Head',
  ...both(s => s.toUpperCase() + '_', { Clavicle: 'clavicle', UpperArm: 'upperarm', LowerArm: 'lowerarm', Wrist: 'hand', Thumb: 'thumb_01', Finger1: 'middle_01', Finger2: 'middle_02', Thigh: 'thigh', Lowleg: 'calf', Ankle: 'foot' }),
};

/* ---------- small vector and quaternion helpers ---------- */
const add = (a, b) => a.map((x, i) => x + b[i]), sub = (a, b) => a.map((x, i) => x - b[i]), mul = (a, k) => a.map(x => x * k), dist = (a, b) => Math.hypot(...sub(a, b));
const qmul = ([ax, ay, az, aw], [bx, by, bz, bw]) => [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
const qinv = ([x, y, z, w]) => [-x, -y, -z, w];
const qnorm = q => { const l = Math.hypot(...q); return q.map(x => x / l); };
const turn = (q, v) => qmul(qmul(q, [...v, 0]), qinv(q)).slice(0, 3);

/* ---------- reading a source GLB ---------- */
const TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }, WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
function readGlb(u8) { const v = new DataView(u8.buffer, u8.byteOffset), l = v.getUint32(12, true); return { j: JSON.parse(new TextDecoder().decode(u8.subarray(20, 20 + l))), b: u8.subarray(28 + l, 28 + l + v.getUint32(20 + l, true)) }; }
function accessor({ j, b }, i) {
  const a = j.accessors[i], v = j.bufferViews[a.bufferView], A = TYPES[a.componentType], at = (v.byteOffset || 0) + (a.byteOffset || 0), n = a.count * WIDTH[a.type];
  if (!A || a.sparse || v.byteStride) throw new Error('Unsupported mesh data');
  const d = new A(b.slice(at, at + n * A.BYTES_PER_ELEMENT).buffer); return a.normalized ? Float32Array.from(d, x => x / (A === Uint8Array ? 255 : 65535)) : d;
}
/* The game models carry no normals. Average the faces meeting at each point, skipping any that face the other way, so seams and two-sided cloth shade cleanly. */
function addNormals(prims) {
  const at = new Map(), key = (v, i) => `${Math.round(v[i] * 500)},${Math.round(v[i + 1] * 500)},${Math.round(v[i + 2] * 500)}`, owns = [];
  for (const { positions: v, indices: ix } of prims) { const own = new Float32Array(v.length); owns.push(own);
    for (let t = 0; t < ix.length; t += 3) { const [a, b, c] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3], ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2], n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
      for (const i of [a, b, c]) { if (own[i] * n[0] + own[i + 1] * n[1] + own[i + 2] * n[2] >= 0) for (let k = 0; k < 3; k++) own[i + k] += n[k]; const q = key(v, i); at.has(q) ? at.get(q).push(n) : at.set(q, [n]); } } }
  prims.forEach((p, m) => { const own = owns[m], out = p.normals = new Float32Array(own.length);
    for (let i = 0; i < own.length; i += 3) { let x = 0, y = 0, z = 0; for (const n of at.get(key(p.positions, i)) || []) if (n[0] * own[i] + n[1] * own[i + 1] + n[2] * own[i + 2] > 0) { x += n[0]; y += n[1]; z += n[2]; } const l = Math.hypot(x, y, z); out.set(l ? [x / l, y / l, z / l] : [0, 1, 0], i); } });
}
/* One source GLB: its joints by VPG name, and its primitives, each with only its own vertices and with weights on VPG joints.
   Everything is still in the game's units. In these files the bind pose is the T-pose and mesh nodes sit at the origin.
   Pieces without a skin (hair, hats, glasses) are held in head space and follow Head. */
function parse(u8) {
  const glb = readGlb(u8), { j } = glb, node = j.nodes.find(n => n.mesh != null), skin = node.skin != null && j.skins[node.skin], joints = {}, lookup = [];
  if (skin) { const all = skin.joints.map(i => j.nodes[i].name), inv = accessor(glb, skin.inverseBindMatrices);
    all.forEach((name, i) => { const to = NAMES[name]; if (!to) throw new Error(`No VPG bone for "${name}"`); lookup.push(INDEX[to]);
      // position of the joint: minus the inverse bind translation, turned back by the inverse bind rotation
      const m = inv.subarray(i * 16, i * 16 + 16), at = [0, 1, 2].map(r => -(m[r * 4] * m[12] + m[r * 4 + 1] * m[13] + m[r * 4 + 2] * m[14]));
      joints[to] ??= at; }); } // the first bone of a merged group is the one nearest the hips or neck, and gives the position
  const prims = j.meshes[node.mesh].primitives.map(({ attributes: A, indices, material }) => {
    const ix = accessor(glb, indices), used = [...new Set(ix)].sort((a, b) => a - b), to = new Map(used.map((v, i) => [v, i]));
    const pick = (k, w) => { const d = accessor(glb, A[k]), o = new Float32Array(used.length * w); used.forEach((v, i) => { for (let c = 0; c < w; c++) o[i * w + c] = d[v * w + c]; }); return o; };
    const p = { material, positions: pick('POSITION', 3), uvs: pick('TEXCOORD_0', 2), indices: Uint16Array.from(ix, v => to.get(v)), joints: new Uint8Array(used.length * 4), weights: new Float32Array(used.length * 4), colors: null };
    if (A.COLOR_0 != null) { const w = WIDTH[j.accessors[A.COLOR_0].type], c = pick('COLOR_0', w); p.colors = new Float32Array(used.length * 4).map((_, i) => i % 4 < w ? c[(i >> 2) * w + i % 4] : 1); }
    const J = skin && pick('JOINTS_0', 4), W = skin && pick('WEIGHTS_0', 4);
    for (let i = 0; i < used.length; i++) { const w = new Map(); if (skin) for (let c = i * 4; c < i * 4 + 4; c++) if (W[c] > 0) { const b = lookup[J[c]]; w.set(b, (w.get(b) || 0) + W[c]); } setWeights(p, i, w.size ? w : new Map([[INDEX.Head, 1]])); }
    return p; });
  addNormals(prims);
  return { glb, skinned: !!skin, joints, prims };
}
function setWeights(p, i, map) { // the four strongest, adding up to 1
  const top = [...map].filter(e => e[1] > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4), sum = top.reduce((s, e) => s + e[1], 0);
  for (let c = 0; c < 4; c++) { p.joints[i * 4 + c] = top[c]?.[0] ?? 0; p.weights[i * 4 + c] = (top[c]?.[1] ?? 0) / sum; }
}

/* ---------- placing the bones on this wrestler's joints ---------- */
function placeBones(P, toe) {
  const N = {}; for (const n of ['root', 'ik_hand_root', 'ik_hand_gun', 'socket_offhand', 'pelvis']) N[n] = [...T[n]];
  for (const n of ['spine_01', 'spine_03', 'neck_01', 'Head']) N[n] = P[n];
  N.spine_02 = P.spine_02 || add(N.spine_01, mul(sub(N.spine_03, N.spine_01), (T.spine_02[1] - T.spine_01[1]) / (T.spine_03[1] - T.spine_01[1])));
  for (const s of ['l', 'r']) { const b = n => `${n}_${s}`, side = s === 'l' ? 1 : -1;
    for (const n of ['upperarm', 'lowerarm', 'hand', 'middle_01', 'thumb_01', 'thigh', 'calf', 'foot']) N[b(n)] = P[b(n)];
    const c = P[b('clavicle')]; N[b('clavicle')] = [side * Math.max(Math.abs(c[0]), T.clavicle_l[0]), c[1], c[2]]; // 2009 and 2010 keep both collarbones on the centre line
    // Fingers the game does not have take the template hand's shape, at this hand's size.
    const size = dist(N[b('middle_01')], N[b('hand')]) / dist(T[b('middle_01')], T[b('hand')]), from = (n, base) => N[b(n)] = add(N[b(base)], mul(sub(T[b(n)], T[b(base)]), size));
    for (const f of ['index', 'ring', 'pinky']) from(f + '_01', 'middle_01');
    for (const f of ['index', 'middle', 'ring', 'pinky', 'thumb']) ['_01', '_02', '_03', '_04_leaf'].reduce((up, k) => { if (P[b(f + k)]) N[b(f + k)] = P[b(f + k)]; else from(f + k, f + up); return k; });
    from('ik_hand', 'hand'); if (s === 'l') N.socket_offhand_grip = add(N.hand_l, mul(sub(T.socket_offhand_grip, T.hand_l), size));
    const foot = N[b('foot')], tf = T[b('foot')], tb = T[b('ball')], tl = T[b('ball_leaf')], long = (toe[s] - foot[2]) / (tl[2] - tf[2]);
    N[b('ball')] = P[b('ball')] || [foot[0], foot[1] * tb[1] / tf[1], foot[2] + (tb[2] - tf[2]) * long];
    N[b('ball_leaf')] = [N[b('ball')][0], N[b('ball')][1], toe[s]]; }
  return N;
}
function skeleton(N, extra) {
  const bones = [], by = {}; for (const t of [...TEMPLATE, ...extra]) { const up = by[t.parent], rotation = t.world ? qmul(qinv(up.world), t.world) : qnorm(t.rotation), world = up ? qmul(up.world, rotation) : rotation, head = t.head && t.world ? t.head : N[t.name], translation = up ? turn(qinv(up.world), sub(head, up.head)) : head;
    const x = turn(world, [1, 0, 0]), y = turn(world, [0, 1, 0]), z = turn(world, [0, 0, 1]), dot = a => -(a[0] * head[0] + a[1] * head[1] + a[2] * head[2]);
    bones.push(by[t.name] = { name: t.name, parent: up ? bones.indexOf(up) : -1, rotation, translation, world, head, inverseBind: [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, dot(x), dot(y), dot(z), 1] }); }
  return bones;
}

/* ---------- female rig: find each breast as the most forward point beside the breastbone and let the skin around it follow. Same method as VPG's add-breast-bones.mjs. ---------- */
function addBreasts(prims, N, tall) {
  const k = tall / 1.75, best = {}, each = f => { for (const p of prims) for (let i = 0; i < p.positions.length; i += 3) f(p.positions[i], p.positions[i + 1], p.positions[i + 2], p, i / 3); };
  each((x, y, z) => { const s = x > 0 ? 1 : -1, a = x * s / k; if (a > .03 && a < .15 && y > N.spine_02[1] && y < N.clavicle_l[1] && !(best[s]?.[2] >= z)) best[s] = [x, y, z]; });
  if (!best[1] || !best[-1]) throw new Error('No chest found for the female rig');
  const tip = [(best[1][0] - best[-1][0]) / 2, (best[1][1] + best[-1][1]) / 2, (best[1][2] + best[-1][2]) / 2];
  const follow = (x, y, z) => { const dx = (x - tip[0]) / k, dy = (y - tip[1]) / k, dz = (z - tip[2]) / k, t = Math.min(1, Math.max(0, (1 - Math.hypot(dx / .085, dy / (dy > 0 ? .15 : .085), dz / .11)) / .7)); return t * t * (3 - 2 * t); };
  each((x, y, z, p, i) => { const pull = [follow(x, y, z), follow(-x, y, z)].map(w => w > .004 ? w : 0), sum = pull[0] + pull[1]; if (!sum) return; const share = Math.min(1, sum), w = new Map();
    for (let c = i * 4; c < i * 4 + 4; c++) if (p.weights[c]) w.set(p.joints[c], p.weights[c] * (1 - share)); pull.forEach((v, s) => w.set(INDEX[BREASTS[s]], v / sum * share)); setWeights(p, i, w); });
  return BREASTS.map((name, s) => ({ name, parent: BREAST_PARENT, world: BREAST_ROTATION, head: [s ? -tip[0] : tip[0], tip[1], tip[2] - BREAST_LENGTH] }));
}

/* ---------- the whole wrestler ----------
   pieces: [{ role, src: parse(...), offset: [x, y, z] }], the body first; offset moves a piece in game units.
   Clips expect the hips at the template's height, soles on the floor and no scale on any bone. So the body is brought to that
   hip height, Width goes into the shape itself, and the overall size is one even scale for the Armature node. */
const HIP = 9.6875, METRES = T.thigh_l[1] / HIP; // hip height of a 2009/2010 body, whose Armature scale is 1
function assemble(pieces, { height = 1, bulk = 1, female = false } = {}) {
  const body = pieces[0], head = pieces.find(p => p.role === 'head'), B = body.src.joints; let floor = Infinity;
  for (const p of body.src.prims) for (let i = 1; i < p.positions.length; i += 3) floor = Math.min(floor, p.positions[i]);
  const hip = mul(add(B.thigh_l, B.thigh_r), .5), tall = T.thigh_l[1] / (hip[1] - floor), wide = tall * bulk / height;
  const place = v => [(v[0] - hip[0]) * wide, (v[1] - floor) * tall, (v[2] - hip[2]) * wide + T.thigh_l[2]];
  const P = {}; for (const [n, v] of Object.entries(B)) P[n] = place(v); P.Head = place(add(head.src.joints.Head, head.offset)); P.neck_01 ??= place(add(head.src.joints.neck_01, head.offset));
  const out = pieces.map(({ src, offset: o }) => src.prims.map(p => { const v = p.positions, n = p.normals, positions = new Float32Array(v.length), normals = new Float32Array(v.length);
    for (let i = 0; i < v.length; i += 3) { positions.set(place([v[i] + o[0], v[i + 1] + o[1], v[i + 2] + o[2]]), i); const x = n[i] / wide, y = n[i + 1] / tall, z = n[i + 2] / wide, l = Math.hypot(x, y, z); normals[i] = x / l; normals[i + 1] = y / l; normals[i + 2] = z / l; }
    return { ...p, positions, normals, joints: p.joints.slice(), weights: p.weights.slice() }; }));
  const toe = { l: -Infinity, r: -Infinity };
  for (const p of out[0]) for (let i = 0; i < p.joints.length; i++) for (const s of ['l', 'r']) if (p.weights[i] > .3 && (p.joints[i] === INDEX['foot_' + s] || p.joints[i] === INDEX['ball_' + s])) toe[s] = Math.max(toe[s], p.positions[(i >> 2) * 3 + 2]);
  let top = 0; for (const p of out[pieces.indexOf(head)]) for (let i = 1; i < p.positions.length; i += 3) top = Math.max(top, p.positions[i]);
  const N = placeBones(P, toe), extra = female ? addBreasts(out[0], N, top) : [];
  return { bones: skeleton(N, extra), pieces: out, scale: height * hip[1] / HIP };
}

globalThis.VPG = { TEMPLATE, INDEX, METRES, readGlb, parse, assemble };
})();
