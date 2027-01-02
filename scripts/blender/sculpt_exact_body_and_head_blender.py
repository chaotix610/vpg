"""Fit all registered high-poly targets in their grounded, high-poly rest frames.

/opt/blender/blender -b --factory-startup --python-exit-code 1 \
    --python scripts/blender/sculpt_exact_body_and_head_blender.py

The detached head solve supplies the feature correspondence. The final solve
has ONE unknown per physical vertex across both GLBs, including the collar.
Only at export do we split UV seams, skin, eyes and teeth back into file order.
"""
import json
import sys
from pathlib import Path

import numpy as np
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fit_exact_head_morph as fit
import sculpt_exact_head_blender as head
from fit_exact_head_morph import UNIFIED, REPO, smoothstep
from creator2_highpoly_targets import MODELS, TARGETS, check_sources, install_targets


# Art direction on top of the scans, in metres. Their lid rims float 2-8 mm in
# front of the eyeball, and their hooded look is painted on. HOOD lowers the
# middle of the upper lid margin; SEAT is the lid thickness left over the eye.
HOOD = {"undertaker": 0.0017, "jeff_hardy": 0.0021, "goldberg_rigged": 0.0007}
SEAT = 0.0009


def section_center(meshes, axis, value):
    """Bounding centre of the actual plane/triangle intersections, independent of sampling density."""
    sections = []
    for points, faces in meshes:
        edges = faces[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
        lo, hi = points[edges].transpose(1, 0, 2)
        cuts = (lo[:, axis] < value) != (hi[:, axis] < value)
        if cuts.any():
            a, b = lo[cuts], hi[cuts]
            u = (value - a[:, axis]) / (b[:, axis] - a[:, axis])
            sections.append(a + (b - a) * u[:, None])
    if not sections:
        return None
    p = np.vstack(sections)
    return (p.max(0) + p.min(0)) / 2


def fitted_joints(rest, target, groups, ground):
    # Retain anatomical pivots and finger chains from the reference VPG rig.
    # Its two skeletons are nearly identical even though their builds differ.
    # Correct transverse offsets using sections of the actual torso and limbs.
    out = {}
    for name, p in rest.items():
        if name == "Armature" or p[1] < 0.012:
            continue  # root and floor markers
        q = target[name].copy()
        if name.startswith("spine_"):
            c = section_center(groups["torso"] + groups["hips"], 1, q[1])
        elif name.startswith(("lowerarm_", "upperarm_")):
            c = section_center(groups["arms"], 0, q[0])
        elif name == "neck_01":
            c = section_center(groups["neck"], 1, q[1])
        else:
            c = None
        if c is not None:
            q += np.clip((c - q) * 0.65, -0.022, 0.022)
        out[name] = q + ground
    for name, q in out.items():
        if name.endswith("_l"):
            other = out[name[:-1] + "r"]
            q[:] = (q + other * [-1, 1, 1]) / 2
            other[:] = q * [-1, 1, 1]
        elif not name.endswith("_r"):
            q[0] = 0
    return out


def reference_groups(meshes):
    # Match only anatomical surfaces or tight cloth. Never shrink skin onto
    # pockets, necklaces, gloves, elbow pads, hair, or the toes of a boot.
    def select(*parts):
        return [mesh for name, mesh in meshes.items() if any(p in name.lower() for p in parts)]
    arms = select("_body_arm_")
    # One arm stops at each end of Undertaker's elbow pad. Use the complete
    # bare arm as its contralateral reference instead of fitting to the pad.
    if select("_body_elbow"):
        p, t = max(arms, key=lambda mesh: len(mesh[1]))
        arms = [(p, t), (p * [-1, 1, 1], t[:, ::-1])]
    return {
        "torso": select("_body_tanktop", "_body_body4"),
        "arms": arms + select("_body_wrist"),
        "hips": select("_body_tights", "_body_zubon1"),
        "neck": select("_neck", "_tattoa1", "_head_material.001", "_head_material2.001"),
    }


def make_tree(meshes, shift):
    pts, tris = [], []
    for p, t in meshes:
        tris.extend(t + len(pts))
        pts.extend(p + shift)
    return BVHTree.FromPolygons(pts, tris, all_triangles=True)


def boundary_kdtree(meshes, shift):
    """KDTree of vertices lying on open boundary edges of a welded mesh group."""
    pts, tris = [], []
    for p, t in meshes:
        if not len(t):
            continue
        tris.extend(t + len(pts))
        pts.extend(p + shift)
    if not tris:
        return None
    w_pts, w_tris, _ = fit.weld_vertices(np.asarray(pts), np.asarray(tris), tol=5)
    edges = w_tris[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
    unique_e, counts = np.unique(np.sort(edges, axis=1), axis=0, return_counts=True)
    rim = np.unique(unique_e[counts == 1])
    if not len(rim):
        return None
    kd = KDTree(len(rim))
    for i, pt in enumerate(w_pts[rim]):
        kd.insert(pt, i)
    kd.balance()
    return kd


def mirror_indices(p):
    # A full pairwise distance matrix costs >1 GB for the welded mesh.
    tree = KDTree(len(p))
    for i, point in enumerate(p):
        tree.insert(point, i)
    tree.balance()
    idx = np.array([tree.find(point)[1] for point in p * [-1, 1, 1]])
    if not np.array_equal(idx[idx], np.arange(len(p))):
        raise ValueError("Base vertices must have unique mirror partners")
    return idx


def relax_flips(rest, posed, tris, normals, mirror, mobility):
    """Restore projected area by sliding vertices along their local BVH tangent.

    The derivative of signed double area at A is (B-C) cross N. Summing
    corrections over incident triangles lets adjacent folds untangle together.
    Allow a normal component only when the tangent alone cannot open a crease.
    """
    a, b, c = rest[tris].transpose(1, 0, 2)
    n = np.cross(b - a, c - a)
    area = np.linalg.norm(n, axis=1)
    n /= area[:, None]
    out = posed.copy()
    for step in range(600):
        a, b, c = out[tris].transpose(1, 0, 2)
        ratio = np.einsum("ij,ij->i", np.cross(b - a, c - a), n) / area
        bad = np.flatnonzero(ratio < 0.04)
        if not len(bad):
            return out
        faces = tris[bad]
        v = out[faces]
        grad = np.cross(v[:, [1, 2, 0]] - v[:, [2, 0, 1]], n[bad, None])
        if step < 24:
            normal = normals[faces]
            tangent = grad - normal * np.sum(grad * normal, axis=2, keepdims=True)
            # Near a sharp crease the tangent may be almost perpendicular
            # to the required correction. Limit the condition number there.
            direction = .9 * tangent + .1 * grad
        else:
            direction = grad
        direction = direction * mobility[faces, None]
        scale = (0.095 - ratio[bad]) * area[bad] / np.maximum(np.sum(grad * direction, axis=(1, 2)), 1e-16)
        delta = np.zeros_like(out)
        np.add.at(delta, faces, direction * scale[:, None, None])
        delta /= np.maximum(1, np.bincount(faces.ravel(), minlength=len(out)))[:, None]
        delta /= np.maximum(1, np.linalg.norm(delta, axis=1) / 0.0015)[:, None]
        out = fit.symmetrize_positions(out + delta, mirror)
    raise ValueError(f"Could not safely open {len(bad)} folded triangles")


def body_seed(p, rest, joints):
    # Smooth volumetric warp through the limb chains. Foot and finger shape
    # comes from the base under the bulky footwear/gloves of the references.
    names = [k for k in joints if not k.startswith(("ik_", "socket_", "clavicle_"))]
    src = np.array([rest[k] for k in names])
    dst = np.array([joints[k] for k in names])
    warped = fit.tps_rbf_warp(src, dst, p, reg=0.018)
    # The neck pivot sits higher inside the reference rig. Place the collar
    # relative to the shoulder line so the throat still has room under the chin.
    w = smoothstep(1.33, 1.465, p[:, 1]) * (1 - smoothstep(.10, .22, abs(p[:, 0])))
    shoulder_lift = joints["upperarm_l"][1] - rest["upperarm_l"][1]
    warped[:, 1] += w * (p[:, 1] + shoulder_lift - warped[:, 1])
    sole = 1 - smoothstep(0.01, 0.14, p[:, 1])
    warped[:, 1] += sole * (p[:, 1] - p[:, 1].min() - warped[:, 1])
    return warped


def align_ears(base, seed, face, reference):
    """Align the helix before nearest-surface queries can latch onto the temple."""
    for side in (-1, 1):
        def helix(points):
            x, y, z = points.T
            band = points[(side*x > .065) & (abs(y - 1.735) < .052) & (z < .058)]
            outer = band[side * band[:, 0] > (side * band[:, 0]).max() - .006]
            return np.median(outer, axis=0)
        offset = np.clip(helix(reference) - helix(seed[face]), -.016, .016)
        x, y, z = base[face].T
        ear = smoothstep(.064, .081, side*x) * (1 - smoothstep(.030, .060, abs(y - 1.619)))
        ear *= 1 - smoothstep(.025, .060, abs(z + .020))
        seed[face] += ear[:, None] * offset


def seat_eyes(slug, rim, eyes, *, hood=None):
    """Fit each eyeball behind its lid rim, then hood the lids over it.

    Returns goals for the rim, middle and inner socket rings (N, 3, 3) and the
    moved eyeball vertices. Both sides use the same mirrored transform.
    """
    left = eyes[:, 0] > 0
    ball = eyes[left]
    c0 = (ball.max(0) + ball.min(0)) / 2
    r0 = np.linalg.norm(ball - c0, axis=1).max()
    side = np.where(rim[:, 0] > 0, 1., -1.)
    p = rim * np.stack([side, np.ones(len(rim)), np.ones(len(rim))], axis=1)
    # Bounded search over the eye's x, z and size. Penalize an eyeball in
    # front of the lid far more than one a little too deep behind it.
    best = None
    for dx in np.linspace(-.0008, .0004, 7):
        for dz in np.linspace(-.001, .0045, 12):
            for scale in np.linspace(1., 1.09, 4):
                c = c0 + [dx, 0, dz]
                gap = np.linalg.norm(p - c, axis=1) - r0 * scale - SEAT
                cost = np.mean(np.where(gap < 0, 9 * gap ** 2, gap ** 2)) + .02 * (dx ** 2 + dz ** 2)
                if best is None or cost < best[0]:
                    best = cost, c, scale
    _, c, scale = best
    r = r0 * scale
    lo, hi = p[:, 0].min(), p[:, 0].max()
    u = np.clip((p[:, 0] - lo) / (hi - lo), 0, 1)
    middle = np.median(p[:, 1])
    corner = np.sin(np.pi * u) ** .7
    upper = smoothstep(middle, middle + .0022, p[:, 1])
    goal = p.copy()
    goal[:, 1] -= (HOOD.get(slug, .001) if hood is None else hood) * corner * upper
    # Bring the margin down onto the cornea. The corners keep their place.
    rho2 = np.sum((goal[:, :2] - c[:2]) ** 2, axis=1)
    front = c[2] + np.sqrt(np.maximum((r + SEAT) ** 2 - rho2, 0))
    blend = corner * (.45 + .30 * upper)
    goal[:, 2] += np.where(rho2 < (.93 * r) ** 2, blend * (front - goal[:, 2]), 0)
    # The inner ring ends just under the eye's surface: no gap at any angle.
    offset = goal[:, :2] - c[:2]
    rho = np.linalg.norm(offset, axis=1)
    lateral = np.minimum(rho + .0012, .955 * r)
    inner = np.empty_like(goal)
    inner[:, :2] = c[:2] + offset * (lateral / np.maximum(rho, 1e-6))[:, None]
    inner[:, 2] = c[2] + np.sqrt((r - .0004) ** 2 - lateral ** 2)
    inner[:, 2] = np.minimum(inner[:, 2], goal[:, 2] - .0006)
    rings = np.stack([goal, .5 * (goal + inner), inner], axis=1)
    rings[:, :, 0] *= side[:, None]
    moved = eyes.copy()
    for which, sign in ((left, 1.), (~left, -1.)):
        mirror = np.array([sign, 1., 1.])
        moved[which] = (eyes[which] - c0 * mirror) * scale + c * mirror
    print(f"{slug}: eye moved {np.round((c - c0) * 1000, 2)} mm, scale {scale:.3f}")
    return rings, moved, c - c0, scale


def ring_hops(adj, seeds, limit):
    hops = np.full(len(adj), limit + 1)
    hops[seeds] = 0
    edge = list(seeds)
    for step in range(1, limit + 1):
        edge = {n for v in edge for n in adj[v] if hops[n] > step}
        hops[list(edge)] = step
    return hops


def regularize_lids(base, measured, amount):
    """Preserve an ordered outer lid where a socket cut pinches or is painted."""
    result = measured.copy()
    for side in (-1, 1):
        keep = side*base[:, 0] > 0
        points = base[keep]
        raw = measured[keep]
        scale = np.clip(np.ptp(raw, axis=0) / np.ptp(points, axis=0), [.85, .7, .8], [1.35, 1.2, 1.2])
        clean = (points - points.mean(0))*scale + raw.mean(0)
        result[keep] += amount*(clean-raw)
    return result


def clear_eyeballs(pos, columns, balls):
    """Put the outside rim above the cornea, inside rim under it, after smoothing."""
    for sign in (-1, 1):
        ball = balls[balls[:, 0]*sign > 0]
        c = (ball.max(0)+ball.min(0))*.5
        r = np.linalg.norm(ball-c, axis=1).max()
        for ring, gap in ((0, .00032), (2, -.00024)):
            ids = columns[:, ring]
            ids = ids[pos[ids, 0]*sign > 0]
            v = pos[ids]-c
            length = np.linalg.norm(v, axis=1)
            change = (r+gap-length)*np.sign(gap)
            pos[ids] += v*(np.sign(gap)*np.maximum(0, change)/length)[:, None]


def fit_lip_surface(base, pos, mouth, result, offset, solve):
    """Carry the lip folds over holes and recessed tooth cards in the SvR heads.

    Nearest points on the back of the mouth can be several centimetres behind
    the skin. Anchor the lip seam to the measured width and centre instead.
    Continue its displacement to the surrounding cheek, nose tip and chin.
    """
    markers = result["analysis"]["landmarkDeltasMm"]
    center = np.array(markers["mouth_center"]["targetMm"])/1000 + offset
    # The landmark denotes the recessed seam. Measure the outer vermilion
    # instead of pulling the whole muzzle back to the inner mouth wall.
    front = result["th_al"] + offset
    band = front[(abs(front[:, 0]) < .014) & (abs(front[:, 1] - center[1]) < .010), 2]
    if len(band):
        center[2] = np.percentile(band, 98) - .0035
    width = markers["mouth_corner_l"]["targetMm"][0]/1000
    seam = base[mouth[:, 0]]
    origin = np.array([0., seam[:, 1].mean(), seam[:, 2].max()])
    shape = base - origin
    x, y, z = shape.T
    a = abs(x)
    patch = (1 - smoothstep(.035, .061, a)) * smoothstep(-.052, -.030, y)
    patch *= (1 - smoothstep(.029, .046, y)) * smoothstep(-.048, -.029, z)
    # The lip tuck itself keeps its cross section, including the inner wall.
    move = pos - base
    local = center - origin + shape * [np.clip(width/seam[:, 0].max(), .88, 1.19)-1., 0., 0.]
    core = (1 - smoothstep(.024, .038, a)) * (1 - smoothstep(.009, .019, abs(y)))
    core *= smoothstep(-.03, -.018, z)
    core[mouth] = 1
    patch[mouth] = 1
    # A short, open jaw can attract several rows beneath the lip to the
    # very same cut edge. Recover chin height from the lower landmark and
    # span the missing skin with the original cross-section.
    chin = np.array(markers["chin_bot"]["targetMm"])/1000 + offset
    chin_base = np.array(markers["chin_bot"]["baseMm"])/1000
    under = (a < .020) & (base[:, 2] > .04) & (base[:, 1] > 1.51)
    if pos[under, 1].min() - chin[1] > .010:
        jaw = (1-smoothstep(.019, .058, a)) * smoothstep(.012, .055, base[:, 2])
        jaw *= (1-smoothstep(-.024, -.010, y)) * smoothstep(1.488, 1.515, base[:, 1])
        local += (chin - chin_base - local)*jaw[:, None]
        core = np.maximum(core, jaw**3)
        patch = np.maximum(patch, np.minimum(1., 2*jaw))
    pins = 500*(1-patch)**7 + .0001
    locked = 25*core
    motion = solve(1., pins + locked, move*pins[:, None] + local*locked[:, None], x0=move)
    return pos + (motion - move)*patch[:, None]


def solve_joint(slug, result, body, rest, joints, groups, ground, *, complete_scalp=False, initial_body=None):
    bp, bt = body
    hp, ht = result["bh_raw"], result["bh_idx"]
    base, tris, raw_map = fit.weld_vertices(
        np.vstack([bp, hp]), np.vstack([bt, ht + len(bp)]), tol=6
    )
    ib, ih = np.split(raw_map, [len(bp)])
    collar = np.intersect1d(ib, ih)
    if len(collar) != 30:
        raise ValueError(f"Unexpected collar: {len(collar)} physical points")
    # Convert head solver indices (which skip UV splits) to the joined graph.
    head_map = ih[np.unique(result["skin_map"], return_index=True)[1]]
    neck = head_map[result["neck_vertices"]]
    columns = head_map[result["eye_columns"]]
    mouth = head_map[result["mouth_columns"]]
    mirror = mirror_indices(base)
    adj = head.build_adj(len(base), tris)
    solve = head.make_lap_solver(len(base), adj)
    offset = ground - result["shift"]
    seed = np.zeros_like(base)
    seed[ih] = result["bh_fitted"] + offset
    seed[ib] = body_seed(bp, rest, joints) if initial_body is None else initial_body
    # Transfer the fitted shoulder motion across the entire neck column,
    # imposing the skull and the new collar as shared Dirichlet boundaries.
    pins = np.full(len(base), 1000.)
    pins[neck] = 0
    pins[collar] = 1000
    motion = solve(1., pins, (seed - base) * pins[:, None], x0=seed - base)
    seed[neck] = (base + motion)[neck]
    seed = fit.symmetrize_positions(seed, mirror)
    y, x = base[:, 1], abs(base[:, 0])
    body_ids = np.unique(ib)
    face = np.setdiff1d(head_map, np.r_[neck, columns.ravel(), mouth.ravel()])
    # Include the complete jaw, ears and cranium. Where the reference has a
    # cutout under hair, reject tangential projections onto the cut edge.
    raw_face = result["th_al"] + offset
    skull = result["surface"]
    is_modern = slug in TARGETS and bool(TARGETS[slug].prefix)
    scalp_meshes = groups.get("scalp", []) if is_modern else []
    scalp_tree = make_tree(scalp_meshes, ground) if scalp_meshes else None
    align_ears(base, seed, face, raw_face)
    seed = fit.symmetrize_positions(seed, mirror)
    crown_top = raw_face[:, 1].max()
    if is_modern:
        # Preserve the detached head solver's anatomical TPS skull rather than
        # replacing the forehead/temples with an ear-wide ellipsoid. Only mask
        # regions genuinely missing from the source skull (open back/crown).
        skull_pts = np.vstack([raw_face] + [p + ground for p, _ in scalp_meshes])
        z_back = skull_pts[:, 2].min()
        y_top = skull_pts[:, 1].max()
        if complete_scalp:
            cap = face[:0]
            cap_weight = np.zeros(0)
        elif scalp_meshes:
            cap = face[seed[face, 2] < z_back + 0.018]
            cap_weight = 1.0 - smoothstep(z_back - 0.004, z_back + 0.018, seed[cap, 2]) if len(cap) else np.zeros(0)
        else:
            cap = face[(seed[face, 2] < z_back + 0.025) | (seed[face, 1] > y_top - 0.012)]
            cap_weight = np.maximum(
                1.0 - smoothstep(z_back + 0.002, z_back + 0.028, seed[cap, 2]),
                smoothstep(y_top - 0.020, y_top - 0.002, seed[cap, 1]),
            ) if len(cap) else np.zeros(0)
        cap_mask = np.zeros(len(seed))
        cap_mask[cap] = cap_weight
        face_boundary = boundary_kdtree([(raw_face - ground, result["th_widx"])] + scalp_meshes, ground)
        body_boundary = boundary_kdtree(
            groups["torso"] + groups["hips"] + groups["arms"] + groups["neck"] + groups.get("legs", []), ground
        )
        markers = result["analysis"]["landmarkDeltasMm"]
        mc_y = markers["mouth_center"]["targetMm"][1] / 1000.0 + offset[1]
        band_z = raw_face[(np.abs(raw_face[:, 0]) < 0.016) & (np.abs(raw_face[:, 1] - mc_y) < 0.012), 2]
        target_lip_z = float(np.percentile(band_z, 98)) - 0.0035 if len(band_z) else float(seed[mouth[:, 0], 2].max())
        lip_z_orig = float(seed[mouth[:, 0], 2].max())
        mouth_cavity = (result["analysis"].get("targetMouthType") == "open") or (slug == "edge")
        lip_y = float(seed[mouth[:, 0], 1].mean())
        if not mouth_cavity and abs(lip_y - mc_y) > 0.0045:
            seed[mouth, 1] += mc_y - lip_y
    else:
        mouth_cavity = False
        # Both original references have a scalp opening. Extend the cut perimeter over a
        # rounded cap under the hair, without attracting the crown to the cut edge.
        cap = face[:0] if complete_scalp else face[base[face, 1] > 1.685]
        radius = np.array([np.max(abs(raw_face[:, 0])) * .97, .116, .119])
        center = np.array([0., crown_top - radius[1] + .008, .031])
        direction = base[cap] - [0., 1.630, -.018]
        dome = center + direction / np.linalg.norm(direction / radius, axis=1)[:, None]
        cap_weight = smoothstep(1.685, 1.741, base[cap, 1])
        seed[cap] += (dome - seed[cap]) * cap_weight[:, None]
        # Limit drift near the frontal scalp rim, but allow the missing part of
        # the skull to follow the cap. Keep all authored brow and temple surfaces.
        cap_mask = np.zeros(len(seed))
        cap_mask[cap] = cap_weight
        face_boundary = None
        body_boundary = None
    # The ear, underside of the jaw and nape cross the reference's separate
    # face and neck meshes. The UV island boundary is not an anatomical cut.
    tree = make_tree(groups["torso"] + groups["hips"] + groups["arms"] + groups["neck"] + groups.get("legs", [])
                     + [(raw_face - ground, result["th_widx"])] + scalp_meshes, ground)
    in_pad = np.zeros(len(base))
    if is_modern:
        # Split paired pad meshes by side so an elbow or knee pad AABB never
        # spans across the torso or hips between the two limbs.
        for pad, _ in groups.get("pads", []):
            pw = pad + ground
            sides = [pw[pw[:, 0] < -0.01], pw[pw[:, 0] > 0.01]] if (pw[:, 0].min() < -0.05 and pw[:, 0].max() > 0.05) else [pw]
            for sub in sides:
                if not len(sub):
                    continue
                lo = sub.min(0) + 0.004
                hi = sub.max(0) - 0.004
                dist_box = np.linalg.norm(np.maximum(0.0, np.maximum(lo - seed, seed - hi)), axis=1)
                in_pad = np.maximum(in_pad, 1.0 - smoothstep(0.0, 0.008, dist_box))
    border = face[(base[face, 1] < 1.615) & (base[face, 2] < .015)]
    face = np.setdiff1d(face, border)
    shin = .15 if "legs" in groups else .415
    lower = .15 if "legs" in groups else (.57 if slug in ("jeff_hardy", "matt_hardy") else .42)
    if "legs" in groups:
        # The reference ends at the boot shaft. Below that, preserve the
        # anatomical leg rather than pulling the shins up to the cut edge.
        shin = lower = max(.15, min(p[:, 1].min() for p, _ in groups["legs"]) - .01)
    body_ids = body_ids[(y[body_ids] > lower) & (x[body_ids] < 0.675)]
    body_ids = np.union1d(body_ids, np.r_[neck, border])
    # The reference trousers are loose. Only constrain hip/upper thigh volume,
    # leaving room for the separate garment and preserving the inner legs.
    garment = (1 - smoothstep(0.77, 1.07, y)) if slug in ("jeff_hardy", "matt_hardy") else np.zeros(len(base))
    # Some models have painted socket boundaries, with no open edge loop.
    # In that case use the fitted lid columns in the eye-card landmark frame.
    scan_rim = result["eye_targets"] is not None
    eyes = result["eye_targets"] + offset if scan_rim else seed[columns[:, 0]].copy()
    rim = eyes
    if is_modern:
        rim = regularize_lids(base[columns[:, 0]], eyes, .12 if scan_rim else .25)
    eye_goal, eyeballs, eye_shift, eye_scale = seat_eyes(slug, rim, result["be_fitted"] + offset)
    # The scan's lid folds are too narrow for closest-point queries, which
    # crumpled the skin between rim and brow. Let the surface in gradually.
    lid_hops = ring_hops(adj, columns.ravel(), 6)
    lid_trust = np.interp(lid_hops, [0, 1, 2, 4], [0, .06, .45, 1] if is_modern else [0, .04, .35, 1])
    mobility = np.ones(len(base))
    mobility[columns[:, 0]] = 0.1
    mobility[mouth[:, 0]] = 0.2
    pos = seed.copy()
    for alpha, weight, radius in [(6., 2., 0.070), (3., 6., 0.050), (1.2, 12., 0.030), (0.65, 22., 0.020)]:
        normals = fit.compute_vertex_normals(pos, tris)
        target = seed.copy()
        w = np.full(len(seed), 0.25)
        w[mouth] = 40
        w[columns] = 55
        w[columns[:, 0]] = 150
        target[columns] = eye_goal
        for ids, surface, origin in [(body_ids, tree, np.zeros(3)), (face, skull, offset)]:
            for v in ids:
                q, normal, _, d = surface.find_nearest(pos[v] - origin, radius)
                hit_world = None if q is None else np.array(q) + origin
                used_scalp = False
                if surface is skull and scalp_tree is not None and (base[v, 1] > 1.695 or base[v, 2] < 0.015):
                    qs, ns, _, ds = scalp_tree.find_nearest(pos[v], radius)
                    if qs is not None and (q is None or ds + 0.002 < d):
                        q, normal, d = qs, ns, ds
                        hit_world = np.array(qs)
                        used_scalp = True
                if q is None:
                    continue
                normal = np.array(normal)
                if normals[v] @ normal < 0.12:
                    continue
                delta = hit_world - pos[v]
                if abs(delta @ normal) < 0.45 * d and d > 0.001:
                    continue
                if is_modern:
                    if surface is tree:
                        if d > 0.010 and body_boundary is not None and body_boundary.find(hit_world)[2] < 0.0035:
                            continue
                    elif face_boundary is not None and face_boundary.find(hit_world)[2] < 0.0045:
                        # Allow stitched face/scalp seams where the complementary scalp surface meets the rim.
                        if not (scalp_tree is not None and not used_scalp and base[v, 1] > 1.66 and scalp_tree.find_nearest(hit_world, 0.008)[0] is not None):
                            continue
                normals[v] = normal
                w[v] = weight
                if surface is tree:
                    w[v] *= smoothstep(shin, shin + .125, y[v]) * (1 - smoothstep(0.58, 0.68, x[v]))
                    w[v] *= 1 - 0.97 * garment[v]
                    w[v] *= 1 - in_pad[v]
                    delta -= normal * 0.014 * garment[v]
                else:
                    w[v] *= (1 - cap_mask[v]) * lid_trust[v]
                target[v] = pos[v] + delta
        w[cap] += weight * cap_weight
        target[cap] += (seed[cap] - target[cap]) * cap_weight[:, None]
        # Keep the uncovered crown above the last row of a cut scalp. Preserve
        # curvature by carrying a displacement field instead of smoothing XYZ.
        disp = solve(alpha, w, w[:, None] * (target - seed), x0=pos - seed)
        disp[:, 1] *= smoothstep(0.01, 0.12, y)
        pos = fit.symmetrize_positions(seed + disp, mirror)
        pos = relax_flips(base, pos, tris, normals, mirror, mobility)
    # Carry the clean lid shape of the base mesh between the seated rim and
    # the fitted brow, cheek and nose, by smoothing displacement, not XYZ.
    pins = np.interp(lid_hops, [0, 1, 2, 3, 4, 5, 6], [0, .04, .25, 2.5, 20, 200, 1000])
    motion = pos - base
    motion[columns] = eye_goal - base[columns]
    pins[columns] = 1000
    motion = solve(1., pins, motion * pins[:, None], x0=motion)
    pos = fit.symmetrize_positions(base + motion, mirror)
    if is_modern and mouth_cavity and not complete_scalp:
        pos = fit_lip_surface(base, pos, mouth, result, offset, solve)
        pos = fit.symmetrize_positions(pos, mirror)
    if is_modern and slug == "jbl":
        # Smooth the upper-forehead hair-fringe seam on JBL_Face/atama2 without
        # disturbing the brow ridge, eyes, or facial anatomy below.
        fh_blend = smoothstep(1.672, 1.698, base[:, 1]) * smoothstep(0.010, 0.045, base[:, 2])
        fh_blend[columns] = 0
        fh_w = 2.0 + 250.0 * (1.0 - fh_blend)
        fh_res = pos - seed
        fh_filt = solve(3.5, fh_w, fh_w[:, None] * fh_res, x0=fh_res)
        pos += fh_blend[:, None] * (fh_filt - fh_res)
        pos = fit.symmetrize_positions(pos, mirror)
    if initial_body is not None:
        # Smooth only the shoulder transition where a female suit/sleeve meets
        # the arm, keeping the conformed facial anatomy crisp.
        shoulder = smoothstep(.09, .18, x)*(1-smoothstep(.34, .46, x))*smoothstep(1.21, 1.34, y)
        blend = shoulder
        blend[mouth] = 0
        blend[columns] = 0
        weight = 1.5 + 200*(1-blend)
        residual = pos-seed
        filtered = solve(3., weight, weight[:, None]*residual, x0=residual)
        pos += blend[:, None]*(filtered-residual)
        pos = fit.symmetrize_positions(pos, mirror)
    normals = fit.compute_vertex_normals(pos, tris)
    pos = relax_flips(base, pos, tris, normals, mirror, mobility)
    if slug in TARGETS and TARGETS[slug].prefix:
        for _ in range(12):
            clear_eyeballs(pos, columns, eyeballs)
            pos = relax_flips(base, pos, tris, normals, mirror, mobility)
            seat = eye_seat(pos, columns, eyeballs)
            if seat["lidOverEyeMm"][0] > .05 and seat["socketUnderEyeMm"][1] < -.025:
                break
        else:
            raise ValueError(f"{slug}: failed to seat eyelids {seat}")
    print(f"{slug}: {len(base)} welded points, {len(collar)} shared collar points")
    skin = body_ids[garment[body_ids] == 0]
    loose = body_ids[garment[body_ids] > 0]
    front = head_map[result["facial_vertices"]]
    distances = np.array([skull.find_nearest(pos[i] - offset)[3] for i in front])
    body_distances = np.array([tree.find_nearest(pos[i])[3] for i in skin])
    for region, worst in (("face", front[distances.argmax()]), ("body", skin[body_distances.argmax()])):
        print(f"{region} max distance sample {worst}: base {base[worst]}, fitted {pos[worst]}")
    quality = {
        "bodyAndNeckSurface": metrics(body_distances),
        "frontFace": metrics(distances),
        "eyelids": metrics(np.linalg.norm(pos[columns[:, 0]] - eye_goal[:, 0], axis=1)),
        "eyelidsFromScan": metrics(np.linalg.norm(pos[columns[:, 0]] - eyes, axis=1)),
        "eyeSeat": eye_seat(pos, columns, eyeballs),
    }
    if not scan_rim:
        quality["eyelidsFromFittedRim"] = quality.pop("eyelidsFromScan")
    if groups.get("pads"):
        # Keep the full score above. Where the source cuts away the skin
        # under equipment, the nearest hit often lies on a distant cut edge.
        points = pos[skin] - ground
        covered = np.zeros(len(points), bool)
        for pad, _ in groups["pads"]:
            covered |= ((points >= pad.min(0)) & (points <= pad.max(0))).all(1)
        quality["insidePadBounds"] = metrics(body_distances[covered])
        quality["outsidePadBounds"] = metrics(body_distances[~covered])
    if len(loose):
        trousers = make_tree(groups["hips"], ground)
        quality["looseTrouserDistance"] = metrics([trousers.find_nearest(pos[i])[3] for i in loose])
    eye = {"balls": eyeballs, "shift": eye_shift, "scale": eye_scale}
    return pos[ib], pos[ih], offset, quality, eye


def eye_seat(pos, columns, eyeballs):
    """Clearance of the lid margin over the eyeball, and of the socket's inner ring under it."""
    out = {}
    for ring, name in ((0, "lidOverEyeMm"), (2, "socketUnderEyeMm")):
        gaps = []
        for sign in (1, -1):
            ball = eyeballs[eyeballs[:, 0] * sign > 0]
            c = (ball.max(0) + ball.min(0)) / 2
            r = np.linalg.norm(ball - c, axis=1).max()
            p = pos[columns[:, ring]]
            gaps.append((np.linalg.norm(p[p[:, 0] * sign > 0] - c, axis=1) - r) * 1000)
        gaps = np.concatenate(gaps)
        out[name] = [round(float(gaps.min()), 3), round(float(gaps.max()), 3)]
    return out


def metrics(distances):
    mm = np.array(distances) * 1000
    return {"vertices": len(mm), "meanMm": round(float(mm.mean()), 3),
            "p95Mm": round(float(np.percentile(mm, 95)), 3), "maxMm": round(float(mm.max()), 3)}


def export_morph(slug, part, base, fitted, bones):
    delta = np.round(fitted - base, 8)
    if part == "body":
        # Negate the original Float32 exactly instead of rounding through zero.
        soles = fitted[:, 1] <= 1e-8
        delta[soles, 1] = -base[soles, 1]
    return {
        "id": slug + "_exact", "target": part, "vertexCount": len(base),
        "female": False, "deltas": delta.ravel().tolist(), "boneHeadDeltas": bones,
    }


def verify_morphs(body_doc, head_doc, body, head_skin, quality):
    """Check the actual Float32 runtime arrays, including independent UV copies."""
    bp, bt = body
    hp, ht = head_skin
    slug = body_doc["id"]
    b = bp.astype("f") + np.array(body_doc["deltas"], "f").reshape(-1, 3)
    h = hp.astype("f") + np.array(head_doc["deltas"], "f").reshape(-1, 3)[:len(hp)]
    collar = json.loads((UNIFIED / "manifest.json").read_text())["neckCollar"]
    bc = b[collar["bodyVertexIndices"]]
    hc = h[collar["headVertexIndices"]]
    distances = np.linalg.norm(bc[:, None] - hc, axis=2)
    gap = max(distances.min(axis=1).max(), distances.min(axis=0).max())
    for src, dst, idx in [(bp, b, bt), (hp, h, ht)]:
        flips, dots = fit.count_flipped_tris(src, dst, idx)
        if flips or not np.all(dots > 0):
            raise ValueError(f"{slug}: {flips} inverted or degenerate triangles after serialization")
    if gap > 5e-8 or abs(b[:, 1].min()) > 5e-8:
        raise ValueError(f"{slug}: collar gap {gap}, floor {b[:, 1].min()}")
    quality.update({
        "collarGapMm": float(gap * 1000), "groundMm": round(float(b[:, 1].min() * 1000), 4),
        "bodyFlips": 0, "headFlips": 0,
    })
    return b, h


def fit_anchor(slug, spec):
    path = MODELS / spec.filename
    meshes, bones = fit.load_glb_meshes(path)
    base_meshes, rest = fit.load_glb_meshes(UNIFIED / "base_body.glb")
    bp, bt = base_meshes["UnifiedBody"]
    ground = np.array([0., -min(p[:, 1].min() for p, _ in meshes.values()), 0.])
    groups, parts = spec.select(meshes) if spec.prefix else (reference_groups(meshes), None)
    joints = fitted_joints(rest, bones, groups, ground)
    r = head.sculpt_head_in_blender(path, slug, spec.label, write=False, target_meshes=parts)
    initial = None
    if spec.female:
        female = json.loads((UNIFIED / "morphs/body/female_base.json").read_text())
        origin = {k: p + np.array(female["boneHeadDeltas"].get(k, [0, 0, 0])) for k, p in rest.items()}
        initial = body_seed(bp + np.array(female["deltas"]).reshape(-1, 3), origin, joints)
    b, h, offset, quality, eye_fit = solve_joint(slug, r, (bp, bt), rest, joints, groups, ground,
                                                 initial_body=initial, complete_scalp=spec.id == "goldberg")
    if spec.prefix:
        b[:, 1] -= b[:, 1].min() * (1 - smoothstep(.01, .08, b[:, 1]))
    hp, ht = r["bh_raw"], r["bh_idx"]
    eyes = eye_fit["balls"]
    teeth = r["bt_fitted"] + offset
    joint_delta = {k: np.round(p - rest[k], 8).tolist() for k, p in joints.items()}
    body_doc = export_morph(slug, "body", bp, b, joint_delta)
    head_doc = export_morph(slug, "head", np.vstack([hp, r["be_raw"], r["bt_raw"]]),
                            np.vstack([h, eyes, teeth]), {k: joint_delta[k] for k in ("Head", "neck_01")})
    if spec.female:
        body_doc["female"] = head_doc["female"] = True
        body_doc["breastHeads"] = {k: np.round(bones[k]+ground, 8).tolist() for k in ("breast_l", "breast_r")}
    b, h = verify_morphs(body_doc, head_doc, (bp, bt), (hp, ht), quality)
    hc = h[json.loads((UNIFIED / "manifest.json").read_text())["neckCollar"]["headVertexIndices"]]
    print(slug, quality, "crown", h[:, 1].max())
    analysis = r["analysis"]
    if spec.prefix:
        analysis["headToBodyProportions"]["target"]["torsoMesh"] = spec.torso_node(meshes)
    analysis["method"] = "welded_body_neck_head_bvh_laplacian"
    analysis["alignmentShiftMeters"] = np.round(ground, 8).tolist()
    analysis["projectionOffsetMeters"] = np.round(-offset, 8).tolist()
    analysis["bodyMorphFile"] = str((UNIFIED / f"morphs/body/{slug}_exact.json").relative_to(REPO))
    analysis["fitQuality"] = quality
    # Move the detached solver's target landmarks to the same absolute frame as
    # the exported eyes, teeth and head. Recompute measurements after relaxation.
    def translate(mm):
        return np.round(np.array(mm) + offset * 1000, 2).tolist()
    for landmark in analysis["landmarkDeltasMm"].values():
        for key in ("targetMm", "deltaMm"):
            landmark[key] = translate(landmark[key])
    eye = analysis["eyeTransform"]
    eye["leftCenterDeltaMm"] = np.round(translate(eye["leftCenterDeltaMm"]) + eye_fit["shift"] * 1000, 2).tolist()
    eye["scale"] = round(eye["scale"] * float(eye_fit["scale"]), 4)
    eye["seatShiftMm"] = np.round(eye_fit["shift"] * 1000, 2).tolist()
    eye["upperLidHoodMm"] = HOOD.get(slug, .001) * 1000
    analysis["teethDeltaMm"] = translate(analysis["teethDeltaMm"])
    analysis["regionVertexStatsMm"] = head.region_deltas(hp, r["landmarks"], h - hp)
    chin = h[(abs(hp[:, 0]) < .020) & (hp[:, 2] > .04), 1].min()
    analysis["headToBodyProportions"].update({
        "fittedCrownM": round(float(h[:, 1].max()), 5),
        "fittedHeadHeightMm": round(float(h[:, 1].max() - chin) * 1000, 1),
        "fittedNeckGapAboveCollarMm": round(float(chin - hc[hc[:, 2].argmax(), 1]) * 1000, 1),
    })
    return body_doc, head_doc, analysis


def main():
    check_sources()
    only = sys.argv[sys.argv.index("--only")+1].split(",") if "--only" in sys.argv else TARGETS
    fits = {slug: fit_anchor(slug, TARGETS[slug]) for slug in only}
    for slug, (body_doc, head_doc, analysis) in fits.items():
        for doc in (body_doc, head_doc):
            path = UNIFIED / "morphs" / doc["target"] / (doc["id"] + ".json")
            path.write_text(json.dumps(doc, separators=(",", ":")) + "\n")
        path = Path(__file__).parent / "exact_head_fits" / f"{slug}_head_delta_analysis.json"
        path.write_text(json.dumps(analysis, indent=2) + "\n")

    manifest_path = UNIFIED / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    install_targets(manifest, only)
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
