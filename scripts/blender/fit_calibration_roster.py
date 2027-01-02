"""Rebuild the eight historical SvR pairs, preferring registered high-poly targets.

Run with Blender in background mode, see docs/plans/hd-character-creator-2-unified-architecture.md.
These are provisional surface targets, independent of the slider basis. Keep
the artist-dressed pilot presets separate from this neutral calibration set.
"""
import json
import sys
from itertools import product
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fit_exact_head_morph as fit
import sculpt_exact_body_and_head_blender as joint
from creator2_highpoly_targets import install_targets
from fit_exact_head_morph import UNIFIED, smoothstep
from fit_pilot_shapes import load_glb_bytes, ROSTER_R, VPG2_METRES
from sculpt_exact_head_blender import build_adj, make_lap_solver, order_loop, align_ring


# Explicit primitive selection excludes hair, hats, eyes, teeth,
# etc. A pad or boot filling a gap gets the same low weight as loose cloth.
# The cut scalp is completed using the unified skull, never the hairstyle.
REFERENCES = [
    # roster id, file stem, name, sex, face, body, loose cloth
    ("Edge", "edge", "Edge", "male", 5, [0, 1, 2, 4, 5, 6], [2, 6]),
    ("Bigshow", "big_show", "Big Show", "male", 4, [0, 1, 2, 3, 6, 7, 8, 10], [8, 10]),
    ("HHH", "triple_h", "Triple H", "male", 5, [0, 1, 2, 3, 6, 7, 8, 9], [1, 7, 9]),
    ("Shawn", "shawn_michaels", "Shawn Michaels", "male", 5, [2, 3, 4, 6, 8], [8]),
    ("Benjamin", "shelton_benjamin", "Shelton Benjamin", "male", 4, [0, 1, 2, 3, 6, 7, 8, 10], [7]),
    ("Eve", "eve", "Eve", "female", 4, [0, 1, 3, 5], [3]),
    ("Stephanie", "stephanie_mcmahon", "Stephanie McMahon", "female", 6, [1, 2, 3, 7], [2]),
    ("KellyKelly", "kelly_kelly", "Kelly Kelly", "female", 3, [0, 1, 4], []),
]


def reference(key, face_index, body_indices, loose, year=2010):
    def part(which):
        path = ROSTER_R / f"{year}_{key}_{which}.js"
        meshes, bones = fit.read_glb_meshes(load_glb_bytes(path))
        return [(p * VPG2_METRES, t) for p, t in meshes.values()], bones

    bodies, bones = part("B")
    heads, _ = part("H")
    ground = np.array([0., min(p[:, 1].min() for p, t in bodies), 0.])
    selected = [(bodies[i][0] - ground, bodies[i][1]) for i in body_indices]
    cloth = np.concatenate([np.full(len(bodies[i][1]), i in loose) for i in body_indices])
    points, tris = heads[face_index]
    points = points - ground
    poses = {k: p * VPG2_METRES - ground for k, p in bones.items()}
    # Use the hand span including the fingers, even though they are excluded
    # from the surface projection. The shared rig alone gives several wrestlers
    # identical wingspans despite significant differences in their meshes.
    half_span = max(np.max(abs(p[:, 0])) for p, _ in bodies)
    return (points, tris), selected, cloth, poses, half_span


def landmarks(face):
    """Measure the eye openings, central nose, chin and crown in the reference frame."""
    p, t, _ = fit.weld_vertices(*face, tol=4)
    x, y, z = p.T
    nose = p[z.argmax()]
    chin = y[(abs(x) < .025) & (z > .075)].min()
    loops = [p[r] for r in fit.find_boundary_loops(p, t)]
    sockets = [r for r in loops if len(r) <= 7 and .012 < abs(r[:, 0].mean()) < .055
               and .012 < r[:, 1].mean() - nose[1] < .075]
    # Some faces have painted eyes or only the inner socket wall. Do not
    # shrink the unified lid aperture to a three-vertex tunnel in that case.
    eye_y = np.mean([r[:, 1].mean() for r in sockets]) if len(sockets) == 2 else nose[1] + .042
    spacing = np.mean([abs(r[:, 0].mean()) for r in sockets]) if len(sockets) == 2 else .033
    return dict(chin=chin, eye=eye_y, spacing=spacing, nose=nose[2], crown=y.max(),
                sockets=len(sockets), width=abs(x).max())


def section(meshes, axis, cut):
    """Bounds of triangle/plane intersections, independent of tessellation density."""
    crossings = []
    for p, t in meshes:
        a, b = p[t[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)].transpose(1, 0, 2)
        hit = (a[:, axis] < cut) != (b[:, axis] < cut)
        if hit.any():
            u, v = a[hit], b[hit]
            crossings.append(u + (v - u) * ((cut - u[:, axis]) / (v[:, axis] - u[:, axis]))[:, None])
    if not crossings:
        raise ValueError(f"Empty reference section {axis} at {cut}")
    p = np.vstack(crossings)
    return p.min(0), p.max(0)


def initial_warp(joints, meshes, face, female, half_span):
    """Place the limb chains and facial landmarks before local surface registration."""
    knee, hip, shoulder = [joints[k][1] for k in ("l_sune", "l_momo", "l_ninoude")]
    wrist = joints["l_te"][0]
    chest = hip + .67 * (shoulder - hip)
    chest_lo, chest_hi = section(meshes, 1, chest)
    waist_lo, waist_hi = section(meshes, 1, hip + .32 * (shoulder - hip))
    arm_lo, arm_hi = section(meshes, 0, wrist * .46)
    # Avoid taking a flared sleeve or coat as the actual bare skin outline.
    sizes = np.array([waist_hi - waist_lo, chest_hi - chest_lo])
    natural = np.array([[.235, .18], [.344, .245]]) if female else np.array([[.270, .21], [.380, .26]])
    torso = np.clip(sizes[:, [0, 2]] / natural, .76, 1.40)
    hip_lo, hip_hi = section(meshes, 1, hip)
    hip_x, hip_z = np.clip((hip_hi - hip_lo)[[0, 2]] / ([.35, .225] if female else [.34, .235]), .85, 1.45)
    upper = np.clip((arm_hi - arm_lo)[[1, 2]] / (.10 if female else .135), .75, 1.3)
    mid = (arm_hi + arm_lo) / 2
    length = .622 if female else .678
    # Chin and scalp cuts can lie below the actual jaw or crown. Retain the
    # measured face extent while allowing space for the top of the skull.
    chin = np.clip(face["chin"], shoulder + .09, face["eye"] - .095)
    top = max(face["crown"], face["eye"] + .091)
    width = np.clip(face["width"] / (.078 if female else .087), .90, 1.16)
    nose = face["nose"] - (.104 if female else .1105)
    z_shift = np.clip(nose, .02, .065)
    # Source rigs have their own pivots. Pose coordinates on the unified
    # skeleton are mapped by the same field as the skin and finger chains.
    def warp(p):
        x, y, z = p.T
        ax = abs(x)
        t = smoothstep(1.1, 1.32, y)
        sx, sz = (torso[0, :, None] * (1 - t) + torso[1, :, None] * t)
        arm = smoothstep(.15, .31, ax) * smoothstep(1.20, 1.33, y)
        leg = 1 - smoothstep(.72, .92, y)
        waist = smoothstep(.92, 1.085, y)
        sx = hip_x + (sx - hip_x) * waist
        sz = hip_z + (sz - hip_z) * waist
        leg_x = np.clip(joints["l_momo"][0] / .11, .85, 1.15)
        skull = smoothstep(1.478, 1.552, y) * (1 - smoothstep(.095, .16, ax))
        eye = np.exp(-((y - 1.638) / .032)**2) * smoothstep(.035, .065, z)
        q = np.empty_like(p)
        q[:, 0] = x * ((1 - leg) * sx + leg * leg_x)
        q[:, 1] = np.interp(y, [0, .094, .53, .932, 1.406, 1.50, 1.746],
                            [0, joints["l_ashi"][1], knee, hip, shoulder, shoulder + .09, shoulder + .336])
        q[:, 2] = z * ((1 - leg) * sz + leg) + .017 + .041 * leg
        # Keep the map monotone across short arms and broad shoulders.
        shoulder_x = min(.165 * torso[1, 0], wrist * .33)
        span = (wrist - shoulder_x) / (length - .165)
        fingers = .812825 if female else .892015
        hand = wrist + (ax - length) * ((half_span - wrist) / (fingers - length))
        arm_x = np.sign(x) * np.where(ax < length, shoulder_x + (ax - .165) * span, hand)
        arm_p = np.column_stack((arm_x, (y - 1.406) * upper[0] + mid[1],
                                 (z + .060) * upper[1] + mid[2]))
        q += (arm_p - q) * arm[:, None]
        # Extend the upper-arm mapping to meet the torso without folding
        # the shoulder when a character has a shorter wingspan than the base.
        transverse = np.where(ax <= .165, x * (shoulder_x / .165), arm_x)
        q[:, 0] += (transverse - q[:, 0]) * smoothstep(1.20, 1.32, y)
        head_p = np.column_stack((x * (width + eye * (np.clip(face["spacing"] / .033, .90, 1.16) - width)),
                                  np.interp(y, [1.46, 1.524, 1.638, 1.750 if female else 1.74633],
                                            [chin - .064, chin, face["eye"], top]),
                                  z + z_shift))
        q += (head_p - q) * skull[:, None]
        return q
    return warp


def smooth_field(points, delta, pitch):
    """Average a displacement field on a quadratic B-spline lattice.

    A source facet can span dozens of target triangles. Sampling the correction
    back at the original vertices preserves the base lips, eyelids and nostrils.
    """
    coord = (points - points.min(0)) / pitch
    cell = np.floor(coord + .5).astype(int)
    x = coord - cell
    basis = (.5 * (.5 - x)**2, .75 - x*x, .5 * (.5 + x)**2)
    size = cell.max(0) + 3
    grid = np.zeros((np.prod(size), 4))
    fields = np.column_stack((delta, np.ones(len(points))))
    samples = []
    for i, j, k in product(range(3), repeat=3):
        at = np.ravel_multi_index((cell + [i, j, k]).T, size)
        w = (basis[i][:, 0] * basis[j][:, 1] * basis[k][:, 2])[:, None]
        np.add.at(grid, at, fields * w)
        samples.append((at, w))
    grid[:, :3] /= np.maximum(grid[:, 3:], 1e-10)
    return sum(grid[at, :3] * w for at, w in samples)


def eye_columns(base, tris, adj):
    """Trace the inner, middle and visible lid rings from the two socket holes."""
    rings = []
    for hole in fit.find_boundary_loops(base, tris):
        if len(hole) != 32:
            continue
        inner = set(hole)
        middle = {j for v in inner for j in adj[v]} - inner
        rim = {j for v in middle for j in adj[v]} - middle - inner
        out = order_loop(sorted(rim), adj)
        mid = align_ring(out, order_loop(sorted(middle), adj), base)
        inside = align_ring(mid, order_loop(sorted(inner), adj), base)
        rings.extend(zip(out, mid, inside))
    if len(rings) != 64:
        raise ValueError("Missing unified eyelid loops")
    return np.array(rings)


def register(base, tris, seed, ib, ih, face, bodies, cloth, eyes_raw):
    """Solve displacement on the welded graph. Protect cavities and hidden skin."""
    mirror = joint.mirror_indices(base)
    adj = build_adj(len(base), tris)
    solve = make_lap_solver(len(base), adj)
    pos = fit.symmetrize_positions(seed, mirror)
    skull = joint.make_tree([face], np.zeros(3))
    skin = joint.make_tree(bodies, np.zeros(3))
    x, y, z = base.T
    # The reference eye and mouth holes vary from 3 vertices to no hole at
    # all. Keep both globes and the unified socket/mouth walls in their frame.
    eyes = np.hypot((abs(x) - .033) / .020, (y - 1.638) / .012)
    lips = np.hypot(x / .032, (y - 1.567) / .011)
    protect = np.minimum(eyes, lips)
    face_w = smoothstep(.005, .052, z) * smoothstep(1.522, 1.544, y) * (1 - smoothstep(1.68, 1.735, y))
    face_w *= smoothstep(.94, 1.65, protect)
    skin_w = smoothstep(.11, .37, y) * (1 - smoothstep(.58, .68, abs(x)))
    front = np.unique(ih)
    body = np.unique(ib)
    front = front[face_w[front] > 0]
    body = body[skin_w[body] > 0]
    pins = (protect < .94) & (z > .034) & (y > 1.54)
    mobility = np.where(pins, .15, 1.)
    for alpha, strength, radius in [(5., 1.5, .075), (3., 3., .045), (1.5, 5., .030)]:
        normals = fit.compute_vertex_normals(pos, tris)
        target = seed.copy()
        weights = np.full(len(base), .22)
        weights[pins] = 45
        for ids, tree, trust in ((body, skin, skin_w), (front, skull, face_w)):
            for v in ids:
                point, normal, index, distance = tree.find_nearest(pos[v], radius)
                if point is None:
                    continue
                n = np.array(normal)
                if abs(n @ normals[v]) < .32:
                    continue
                # A match to the edge of a missing surface must not pull the
                # surrounding anatomy into a cutout. Use only normal motion.
                step = (np.array(point) - pos[v]) @ n
                if abs(step) < .55 * distance:
                    continue
                confidence = trust[v]
                if tree is skin and cloth[index]:
                    confidence *= .14
                    step -= np.sign(n @ normals[v]) * .008
                weights[v] += strength * confidence
                target[v] = pos[v] + np.clip(step, -.026, .026) * n
                normals[v] = n
        delta = solve(alpha, weights, (target - seed) * weights[:, None], x0=pos - seed)
        delta *= smoothstep(.035, .15, y)[:, None]
        pos = fit.symmetrize_positions(seed + delta, mirror)
        pos = joint.relax_flips(base, pos, tris, normals, mirror, mobility)

    # Regularise the fitted displacement in millimetres, not graph hops.
    # A much finer lattice is needed for the densely sampled nose and lips.
    delta = pos - seed
    filtered = smooth_field(base, delta, .036)
    head_ids = np.unique(ih)
    blend = smoothstep(1.494, 1.545, base[head_ids, 1])[:, None]
    filtered[head_ids] += (smooth_field(base[head_ids], delta[head_ids], .010) - filtered[head_ids]) * blend
    filtered *= smoothstep(.04, .18, y)[:, None]
    pos = fit.symmetrize_positions(seed + filtered, mirror)
    cols = eye_columns(base, tris, adj)
    # Move each eyeball by the local displacement of the eyelid. The
    # female starter, unlike the male, also moves the skin around the eye.
    balls = eyes_raw.copy()
    for side in [-1, 1]:
        ring = cols[side * x[cols[:, 0]] > 0, 0]
        balls[side * eyes_raw[:, 0] > 0] += (pos[ring] - base[ring]).mean(0)
    goals, balls, _, _ = joint.seat_eyes("roster", pos[cols[:, 0]], balls, hood=.0008)
    pos[cols] = goals
    normals = fit.compute_vertex_normals(pos, tris)
    pos = joint.relax_flips(base, pos, tris, normals, mirror, mobility)
    def measure(ids, tree):
        return joint.metrics([tree.find_nearest(pos[v])[3] for v in ids])
    quality = {
        "eyeSeat": joint.eye_seat(pos, cols, balls),
        "frontFace": measure(front[face_w[front] > .95], skull),
        "bodySurface": measure(body[skin_w[body] > .95], skin),
    }
    return pos, balls, quality


def fit_one(key, slug, label, sex, face_index, body_indices, loose, year=2010):
    face, bodies, cloth, target, half_span = reference(key, face_index, body_indices, loose, year)
    lm = landmarks(face)
    female = sex == "female"
    warp = initial_warp(target, bodies, lm, female, half_span)
    bm, joints = fit.load_glb_meshes(UNIFIED / "base_body.glb")
    hm, _ = fit.load_glb_meshes(UNIFIED / "base_head.glb")
    bp, bt = bm["UnifiedBody"]
    hp, ht = hm["UnifiedHead"]
    base, tris, raw = fit.weld_vertices(np.vstack([bp, hp]), np.vstack([bt, ht + len(bp)]), tol=6)
    ib, ih = np.split(raw, [len(bp)])
    if len(np.intersect1d(ib, ih)) != 30:
        raise ValueError("Unexpected physical collar")
    start = base.copy()
    if female:
        for part, ids in (("body", ib), ("head", ih)):
            doc = json.loads((UNIFIED / f"morphs/{part}/female_base.json").read_text())
            start[ids] = base[ids] + np.array(doc["deltas"]).reshape(-1, 3)
            if part == "body":
                for k, d in doc["boneHeadDeltas"].items():
                    if k in joints:
                        joints[k] = joints[k] + np.array(d)
    seed = warp(start)
    seed[ib, 1] -= seed[ib, 1].min()
    eyes = hm["UnifiedEyes"][0]
    pos, balls, quality = register(base, tris, seed, ib, ih, face, bodies, cloth, eyes)
    # Position the moving pivots in the fitted frame, retaining the root and
    # ground markers. Use the same deltas in both files for the shared joints.
    _, rest = fit.load_glb_meshes(UNIFIED / "base_body.glb")
    names = [k for k, v in rest.items() if v[1] > .012]
    pivots = warp(np.array([joints[k] for k in names]))
    bones = {k: np.round(q - rest[k], 8).tolist() for k, q in zip(names, pivots)}
    teeth = hm["UnifiedTeeth"][0]
    lip = (abs(hp[:, 0]) < .021) & (abs(hp[:, 1] - 1.567) < .008) & (hp[:, 2] > .070)
    moved_teeth = teeth + (pos[ih][lip] - hp[lip]).mean(0)
    morph = slug + "_calibration"
    docs = []
    for kind, src, dst, offsets in [
        ("body", bp, pos[ib], bones),
        ("head", np.vstack([hp, eyes, teeth]), np.vstack([pos[ih], balls, moved_teeth]),
         {k: bones[k] for k in ("Head", "neck_01")}),
    ]:
        doc = joint.export_morph(slug, kind, src, dst, offsets)
        doc.update(id=morph, female=female)
        if female and kind == "body":
            breast = json.loads((UNIFIED / "morphs/body/female_base.json").read_text())["breastHeads"]
            doc["breastHeads"] = {k: warp(np.array([v]))[0].round(8).tolist() for k, v in breast.items()}
        docs.append(doc)
    b, h = joint.verify_morphs(*docs, (bp, bt), (hp, ht), quality)
    quality["fittedCrownMm"] = round(float(h[:, 1].max() * 1000), 2)
    chin = (abs(hp[:, 0]) < .020) & (hp[:, 2] > .04)
    quality["fittedChinMm"] = round(float(h[chin, 1].min() * 1000), 2)
    quality["fittedHeadHeightMm"] = round(quality["fittedCrownMm"] - quality["fittedChinMm"], 2)
    quality["fittedArmSpanMm"] = round(float(np.ptp(b[:, 0]) * 1000), 2)
    report = {
        "id": f"{year}_{key}", "name": label, "sex": sex, "morph": morph,
        "method": "svr_welded_landmarks_bvh_laplacian",
        "source": {"head": f"r/{year}_{key}_H.js", "body": f"r/{year}_{key}_B.js",
                   "faceTriangles": len(face[1]), "bodyTriangles": sum(len(t) for _, t in bodies),
                   "armSpanMm": round(float(half_span * 2000), 2),
                   "socketLoops": lm["sockets"], "measuredCrownMm": round(float(lm["crown"] * 1000), 2),
                   "chinMm": round(float(lm["chin"] * 1000), 2), "eyesMm": round(float(lm["eye"] * 1000), 2)},
        "fitQuality": quality,
    }
    print(key, quality, flush=True)
    return docs, report


def main():
    output = Path(__file__).parent / "exact_head_fits"
    manifest_path = UNIFIED / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    rows = [
        dict(id="2010_Taker", label="Undertaker", morph="undertaker_exact", sex="male", source="high-poly"),
        dict(id="2010_Jeff", label="Jeff Hardy", morph="jeff_hardy_exact", sex="male", source="high-poly"),
    ]
    # Solve and check the entire batch before replacing any installed assets.
    fits = [fit_one(*spec) for spec in REFERENCES]
    for docs, report in fits:
        name = report["name"]
        for doc in docs:
            part, morph = doc["target"], doc["id"]
            entries = manifest[part + "Morphs"]
            path = f"morphs/{part}/{morph}.json"
            entry = dict(id=morph, label=f"{name} (Calibration)", file=path, female=doc["female"])
            entries[:] = [e for e in entries if e["id"] != morph] + [entry]
            (UNIFIED / path).write_text(json.dumps(doc, separators=(",", ":")) + "\n")
        rows.append(dict(id=report["id"], label=name, morph=morph, sex=report["sex"], source="roster"))
        (output / f"{morph}_analysis.json").write_text(json.dumps(report, indent=2) + "\n")
    manifest["calibrationRoster"] = rows
    install_targets(manifest)
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
