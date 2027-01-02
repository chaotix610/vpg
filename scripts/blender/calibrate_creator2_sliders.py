#!/usr/bin/env python3
"""Fit the shared Creator 2 slider endpoints on corresponding skin vertices (NumPy).

Run from the repository root with OPENBLAS_NUM_THREADS=1 python3
scripts/blender/calibrate_creator2_sliders.py [--check]. The authored Phase 1.5
basis stays immutable, including for old saves. All calculations below use mm.
"""
import argparse
import copy
import json
from pathlib import Path

import numpy as np

from creator2_highpoly_targets import TARGETS, check_sources
from build_creator2_slider_basis import UNIFIED, pack_int16, read_glb_data

# The original nine solutions are also the benchmark for the published
# profiles. Preserve that objective and use the robust pass on newer fits.
PHASE_2_FITS = {"2010_Taker", "2010_Jeff", "2010_Bigshow", "2010_HHH", "2010_Shawn",
                "2010_Benjamin", "2010_Eve", "2010_Stephanie", "2010_KellyKelly"}
HOLDOUT = {"2010_Shawn", "2010_KellyKelly"} | {s.id for s in TARGETS.values() if s.id not in PHASE_2_FITS}
HIGHPOLY_HOLDOUT = {"2010_Edge", "2010_Matt", "2010_Shawn"}
PARTS = ("body", "head")
REPORT = Path(__file__).with_name("slider_calibration.json")
MANIFEST = UNIFIED / "manifest.json"
OUTPUT = {k: f"morphs/sliders/{k}_refined.json" for k in PARTS}
HIGHPOLY_OUTPUT = {k: f"morphs/sliders/{k}_highpoly.json" for k in PARTS}
HIGHPOLY_SHIFT = (("neckDepth", [0, 0, 38]), ("neckHeight", [0, 24, 0]))


def morph(part, name):
    doc = json.loads((UNIFIED / "morphs" / part / (name + ".json")).read_text())
    if doc["target"] != part or name != doc["id"]:
        raise ValueError(name)
    return np.array(doc["deltas"]).reshape(doc["vertexCount"], 3) * 1000


def normals(pos, tris):
    a, b, c = pos[tris].transpose(1, 0, 2)
    return np.cross(b - a, c - a)


def batch_normals(pos, tris):
    return np.cross(pos[:, tris[:, 1]] - pos[:, tris[:, 0]], pos[:, tris[:, 2]] - pos[:, tris[:, 0]])


def ramp(t):
    u = np.clip(t, 0.0, 1.0)
    return u * u * (3.0 - 2.0 * u)


def bell(a, centre, sigma):
    return np.exp(-0.5 * ((a - centre) / sigma) ** 2)


class Skin:
    def __init__(self, part, manifest):
        self.part = part
        meshes, joints = read_glb_data(UNIFIED / manifest["base" + part.title()])
        mesh = meshes["Unified" + part.title()]
        p = self.base = mesh["pos"].astype(float) * 1000
        self.female = morph(part, "female_base")
        self.tris = mesh["tris"]
        self.joints = {name: v * 1000 for name, v in joints.items()}
        if part == "head":
            self.eyes = meshes["UnifiedEyes"]["pos"].astype(float) * 1000
        self.meta = json.loads((UNIFIED / manifest["sliders"][part]).read_text())
        self.keys = list(self.meta["sliders"])
        raw = (UNIFIED / self.meta["binFile"]).read_bytes()
        self.step = self.meta["scale"] * 1000

        def read(female):
            data = []
            for entry in self.meta["sliders"].values():
                for side in ("Pos", "Neg"):
                    at = ("female" + side if female and "femalePosOffset" in entry else side.lower()) + "Offset"
                    data.append(np.frombuffer(raw, "<i2", p.size, entry[at]).reshape(p.shape))
            return np.array(data, dtype=float) * self.step

        self.authored = [read(False), read(True)]
        self.local = np.zeros_like(self.authored)
        self.change = np.zeros_like(self.authored[0])
        self.override = np.repeat([k.startswith("chest") for k in self.keys], 2)
        self.bust = np.zeros_like(self.change[self.override])
        # Do the smoothing on welded connectivity, then copy to all UV splits.
        xyz, self.first, index = np.unique(np.rint(p * 1000).astype(int), axis=0, return_index=True, return_inverse=True)
        self.index = index.reshape(-1)
        vertices = {tuple(x): i for i, x in enumerate(xyz)}
        self.mirror = np.array([vertices[tuple(x)] for x in xyz * [-1, 1, 1]])
        edges = self.index[self.tris[:, [[0, 1], [1, 2], [2, 0]]]].reshape(-1, 2)
        self.i, self.j = np.unique(np.vstack([edges, edges[:, ::-1]]), axis=0).T
        self.degree = np.bincount(self.i)
        self.ring = np.array(manifest["neckCollar"][part + "VertexIndices"])
        self._geo_kernel = {}

    def endpoints(self, female):
        result = self.authored[female] + np.rint(self.change / self.step) * self.step
        if female:
            result[self.override] = self.authored[1][self.override] + np.rint(self.bust / self.step) * self.step
        return result + self.local[female]

    def smooth(self, fields, passes):
        d = fields[:, self.first].copy()
        for _ in range(passes):
            for field in d:
                for axis in field.T:
                    axis += .5 * (np.bincount(self.i, axis[self.j]) / self.degree - axis)
        d = .5 * (d + d[:, self.mirror] * [-1, 1, 1])
        return d[:, self.index]

    def spatial_smooth(self, fields, sigma_mm, hops=5):
        """Metric-uniform Gaussian smooth over topological k-hop neighborhoods (no cross-slit bleed)."""
        key = (sigma_mm, hops)
        if key not in self._geo_kernel:
            n = len(self.first)
            adj = [[] for _ in range(n)]
            for u, v in zip(self.i.tolist(), self.j.tolist()):
                adj[u].append(v)
            pts = self.base[self.first]
            rows, cols, vals = [], [], []
            inv2 = 0.5 / (sigma_mm * sigma_mm)
            lim2 = (2.6 * sigma_mm) ** 2
            for s in range(n):
                visited = {s}
                frontier = [s]
                p0 = pts[s]
                for _ in range(hops):
                    nxt = []
                    for u in frontier:
                        for v in adj[u]:
                            if v not in visited:
                                d2 = float(((pts[v] - p0) ** 2).sum())
                                if d2 <= lim2:
                                    visited.add(v)
                                    nxt.append(v)
                    frontier = nxt
                    if not frontier:
                        break
                nb = np.fromiter(visited, dtype=np.int32)
                d2 = ((pts[nb] - p0) ** 2).sum(axis=1)
                w = np.exp(-d2 * inv2)
                w /= w.sum()
                rows.append(np.full(len(nb), s, dtype=np.int32))
                cols.append(nb)
                vals.append(w)
            self._geo_kernel[key] = (np.concatenate(rows), np.concatenate(cols), np.concatenate(vals))
        r_idx, c_idx, w_val = self._geo_kernel[key]
        d = fields[:, self.first]
        out = np.zeros_like(d)
        for k in range(len(d)):
            for ax in range(3):
                out[k, :, ax] = np.bincount(r_idx, weights=d[k, c_idx, ax] * w_val, minlength=len(self.first))
        out = .5 * (out + out[:, self.mirror] * [-1, 1, 1])
        return out[:, self.index]

    def refine(self, weights, errors, female):
        # Local ridge regression. A channel can learn in its own anatomical
        # footprint, with more freedom where its authored displacement is large.
        # Solve the dual (one row per training subject) instead of a huge
        # block-diagonal system with one column per endpoint per vertex.
        body = self.part == "body"
        seed = np.concatenate([self.authored[0], self.authored[1][self.override]])
        amp = np.linalg.norm(seed, axis=2)
        # The female chest controls have local bust masks. Learn these
        # separately so changing them will never stretch the entire torso.
        weights = np.hstack((weights, weights[:, self.override] * female[:, None]))
        weights[np.ix_(female, np.where(self.override)[0])] = 0
        peak = amp.max(axis=1, keepdims=True)
        support = np.minimum(amp / (.35 * peak), 1.)
        radius = np.clip(peak * .45, 4 if body else 1, 22 if body else 6)
        support *= radius / (10 if body else 4)
        if not body:
            # Skull height, width and depth span the cranium, including
            # points on the centreline where one authored axis is zero.
            assert self.keys[:3] == ["headHeight", "headWidth", "headDepth"]
            y = self.base[:, 1]
            fade = np.clip((y - 1495) / 55, 0, 1)
            support[:6] = 2 * fade
            amp[:6] = np.maximum(amp[:6], 10 * fade)
            radius[:6] = 11
        if body:
            support *= np.clip(self.base[:, 1] / 90, 0, 1)
        else:
            support[:, self.ring] = 0
        cov = (support.T ** 2)[:, :, None] * weights.T
        gram = weights @ cov + .65 * np.eye(len(weights))
        alpha = np.linalg.solve(gram, self.smooth(errors, 3).transpose(1, 0, 2))
        delta = (cov @ alpha).transpose(1, 0, 2)
        # A single subject should not be able to redefine a control. Limit
        # accumulated corrections and keep movement continuous at mask edges.
        proposal = np.concatenate((self.change, self.bust)) + .85 * self.smooth(delta, 5)
        limit = np.minimum(amp * 1.5, radius)
        proposal *= np.minimum(1., limit / np.maximum(1e-9, np.linalg.norm(proposal, axis=2)))[:, :, None]
        proposal = self.smooth(proposal, 2 if body else 4)
        if body:
            proposal[:, self.base[:, 1] < 2, 1] = 0
        else:
            proposal[:, self.ring] = 0
        # Backtrack only the offending endpoint. Test quantized data, both bases.
        for i, d in enumerate(proposal):
            if i >= len(self.change):
                j = i - len(self.change)
                dest, sexes, k = self.bust[j], (1,), np.where(self.override)[0][j]
            else:
                dest, sexes, k = self.change[i], ((0,) if self.override[i] else (0, 1)), i
            for _ in range(12):
                q = np.rint(d / self.step) * self.step
                if all(self.safe(self.base + self.female * f, self.authored[f][k] + q) for f in sexes):
                    dest[:] = d
                    break
                d = (dest + d) * .5

    def blend_masks(self):
        """Soften overlapping masks, especially forehead ridges above the brows.

        A locally affine fit keeps linear scaling intact. Use a spatial kernel
        so the smoothing radius is independent of the local tessellation.
        Exclude hands, collar, openings and the separate female chest fields.
        """
        body = self.part == "body"
        x, y = np.abs(self.base[:, 0]), self.base[:, 1]
        if body:
            blend = (np.clip((y - 650)/180, 0, 1) * np.clip((1430 - y)/90, 0, 1)
                     * np.clip((250 - x)/100, 0, 1))
        else:
            blend = np.clip((y - 1646)/20, 0, 1)
        blend = blend**2 * (3 - 2 * blend)
        points = self.base[self.first]
        fields = self.endpoints(0)
        female_fields = self.endpoints(1)
        values = fields[:, self.first].transpose(1, 0, 2).reshape(len(points), -1)
        smooth = fields.copy()
        for i in self.first[blend[self.first] > 0]:
            offsets = (points - self.base[i]) / (44 if body else 16)
            d2 = (offsets**2).sum(axis=1)
            near = d2 < 16
            design = np.column_stack((np.ones(near.sum()), offsets[near]))
            wt = design.T * np.exp(-.5 * d2[near])
            a = np.linalg.solve(wt @ design + np.diag([0, .01, .01, .1]), wt)[0]
            smooth[:, i] += blend[i] * ((a @ values[near]).reshape(-1, 3) - fields[:, i])
        smooth = self.smooth(smooth, 0)
        for j, d in enumerate(smooth):
            if np.abs(fields[j, blend > 0]).max() < .1:
                continue
            q = np.round((d - fields[j]) / self.step) * self.step
            if not self.safe(self.base, fields[j] + q):
                continue
            if not self.override[j] and not self.safe(self.base + self.female, female_fields[j] + q):
                continue
            self.change[j] += q

    def openings(self):
        """The inner socket, visible eyelid (two rings out) and mouth boundary."""
        edges = self.index[self.tris[:, [[0, 1], [1, 2], [2, 0]]]].reshape(-1, 2)
        edge, count = np.unique(np.sort(edges, axis=1), axis=0, return_counts=True)
        rim = self.first[np.unique(edge[count == 1])]
        x, y, _ = self.base[rim].T
        socket = rim[(x > 0) & (y > 1610)]
        mouth = rim[(y > 1530) & (y < 1610)]

        def adjacent(ids):
            return np.unique(self.j[np.isin(self.i, ids)])
        inner = self.index[socket]
        middle = np.setdiff1d(adjacent(inner), inner)
        visible = self.first[np.setdiff1d(adjacent(middle), np.r_[inner, middle])]
        assert len(visible) == len(socket) == 32 and len(mouth) == 48
        return socket, visible, mouth

    def aperture(self):
        """Contrast the central upper and lower eyelids independently of socket position."""
        lid = self.openings()[1]
        x, y, _ = self.base[lid].T
        central = (x > 25) & (x < 42)
        return lid[central & (y > 1637)], lid[central & (y < 1637)]

    def regions(self):
        x, y, z = self.base.T
        x = abs(x)
        if self.part == "head":
            lid = self.openings()[1]
            return {
                "eyelids": np.r_[lid, self.first[self.mirror[self.index[lid]]]],
                "jaw": (y > 1515) & (y < 1575) & (z > 5) & ((x > 28) | (y < 1558)),
            }
        return {
            "shoulders": (x > 100) & (x < 290) & (y > 1270),
            "chest": (x < 175) & (y >= 1180) & (y <= 1380),
            "waist": (y >= 990) & (y < 1180),
            "hips": (y >= 820) & (y < 990),
            "legs": (y >= 105) & (y < 820),
        }

    def local_masks(self):
        """Support for a second, anatomically local residual fit, in rest mm."""
        x, y, z = self.base.T
        x = abs(x)
        def ramp(t):
            u = np.clip(t, 0, 1)
            return u*u*(3-2*u)
        def bell(a, centre, sigma):
            return np.exp(-.5 * ((a-centre)/sigma)**2)
        if self.part == "head":
            return {
                "eye": bell(x, 33, 18)*bell(y, 1638, 11)*ramp((z-40)/22),
                "jaw": ramp((y-1490)/38)*ramp((1600-y)/42)*ramp((z+32)/42),
            }
        torso = ramp((246-x)/100)
        return {
            "shoulders": ramp((y-1200)/155)*bell(x, 193, 94)*ramp((x-45)/75),
            "chest": torso*bell(y, 1290, 96)*ramp((1450-y)/75),
            "abdomen": torso*bell(y, 1140, 128),
            "waist": torso*bell(y, 951, 119),
            "legs": ramp((y-60)/110)*ramp((1050-y)/205),
            "arms": ramp((y-1200)/110)*ramp((x-195)/129)*ramp((735-x)/100),
        }

    def refine_regions(self, weights, errors, female):
        """Fit residuals only inside the selected controls' anatomical masks.

        Shoulders carry the whole arm, but here only the deltoid transition
        should learn a correction. The female torso and legs use independent
        fields. Keep the original direction and travel outside each mask.
        """
        body = self.part == "body"
        masks = self.local_masks()
        for sex in ((0, 1) if body else (0,)):
            rows = female == sex if body else np.ones(len(female), dtype=bool)
            columns, support = [], []
            for k, key in enumerate(self.keys):
                for name, mask in masks.items():
                    if not key.startswith(name) or (body and not sex and name not in ("shoulders", "chest", "arms")):
                        continue
                    if name in ("legs", "arms") and key.endswith("Height"):
                        continue
                    for j in (2*k, 2*k+1):
                        columns.append(j)
                        support.append(mask)
            support = np.array(support)
            w = weights[rows][:, columns]
            cov = (support.T ** 2)[:, :, None] * w.T
            gram = w @ cov + .42 * np.eye(len(w))
            alpha = np.linalg.solve(gram, self.smooth(errors[rows], 2 if body else 1).transpose(1, 0, 2))
            delta = self.smooth((cov @ alpha).transpose(1, 0, 2), 4 if body else 2)
            fields = self.endpoints(sex)
            for i, j in enumerate(columns):
                prev = self.local[sex][j]
                seed = fields[j] - prev
                proposal = prev + .78 * delta[i]
                limit = support[i] * (14 if body else 2.8)
                proposal *= np.minimum(1, limit / np.maximum(1.e-9, np.linalg.norm(proposal, axis=1)))[:, None]
                proposal = self.smooth(proposal[None], 2)[0]
                proposal[self.ring] = 0
                if body:
                    proposal[self.base[:, 1] < 2] = 0
                for _ in range(10):
                    q = np.rint(proposal / self.step) * self.step
                    if self.safe(self.base + sex*self.female, seed + q) and (body or self.safe(self.base + self.female, seed + q)):
                        prev[:] = q
                        if not body:
                            self.local[1][j] = q
                        break
                    proposal = (prev + proposal)*.5

    def fit_proportions(self, weights, errors):
        """Fit the three female bodies together after scoring the untouched holdout.

        Keep the signed coefficients and head endpoints fixed. Jointly constrain
        each endpoint and the three actual sums, including at the thumb webs
        and deltoids where a very small change can turn a triangle inside out.
        """
        x, y, _ = self.base.T
        x = abs(x)

        def ramp(t):
            u = np.clip(t, 0, 1)
            return u*u*(3-2*u)

        masks = self.local_masks()
        masks.update(
            hands=ramp((x-585)/110),
            feet=ramp((330-y)/215),
            arms=ramp((y-1200)/110)*ramp((x-150)/100)*ramp((800-x)/140),
            shoulders=ramp((y-1190)/120)*np.exp(-.5*((x-193)/130)**2)*ramp((x-40)/80),
            chest=ramp((240-x)/100)*np.exp(-.5*((y-1300)/125)**2)*ramp((1500-y)/65),
            legs=ramp((y-15)/105)*ramp((1100-y)/205),
            neck=ramp((y-1250)/100)*ramp((190-x)/95),
        )
        active = np.flatnonzero(weights.any(0))
        support = np.array([next((v for k, v in masks.items() if self.keys[i//2].startswith(k)),
                                 np.zeros_like(y)) for i in active])
        # Match the unchanged neck tangent as well as the collar positions.
        distance = np.linalg.norm(self.base[:, None] - self.base[self.ring], axis=2).min(1)
        fade = ramp((distance-8)/62)
        support *= ramp(y/35)*fade
        w = weights[:, active]
        cov = (support.T**2)[:, :, None]*w.T
        gram = w @ cov + .025*np.eye(len(w))
        rest = self.base + self.female
        fields = self.endpoints(1)[active]
        combinations = np.vstack([np.eye(len(active)), w])
        reference = [normals(p, self.tris) for p in (self.base, rest)]
        reference = [a / (a*a).sum(1)[:, None] for a in reference]
        current = np.zeros_like(fields)
        for _ in range(6):
            remaining = errors - np.einsum("ij,jkl->ikl", w, current)
            alpha = np.linalg.solve(gram, self.smooth(remaining, 1).transpose(1, 0, 2))
            proposal = current + .95*self.smooth((cov @ alpha).transpose(1, 0, 2), 3)
            proposal *= np.minimum(1, 24*support / np.maximum(1e-9, np.linalg.norm(proposal, axis=2)))[:, :, None]
            proposal = self.smooth(proposal, 1)
            proposal *= fade[:, None]
            proposal[:, y < 2] = 0
            # Back off on the welded graph, tapering over adjacent rings to
            # avoid creases. Retest after packing to the actual slider step.
            fraction = np.ones(len(self.first))
            for attempt in range(32):
                q = np.rint((current + (proposal-current)*fraction[self.index, None])/self.step)*self.step
                bad = np.zeros(len(self.tris), bool)
                for field in (combinations @ (fields + q).reshape(len(active), -1)).reshape(-1, len(x), 3):
                    normal = normals(rest + field, self.tris)
                    for ref in reference:
                        bad |= (normal*ref).sum(1) <= 0
                if not bad.any():
                    current = q
                    break
                affected = np.zeros_like(fraction)
                affected[self.index[self.tris[bad]]] = 1
                for _ in range(3):
                    np.maximum.at(affected, self.i, affected[self.j]*.7)
                affected = np.maximum(affected, affected[self.mirror])
                fraction *= 1 - (.6 if attempt < 12 else 1.)*affected
            else:
                raise ValueError("Could not preserve female body orientation")
        self.local[1, active] += current

    def safe(self, rest, delta):
        a, b = normals(rest, self.tris), normals(rest + delta, self.tris)
        return np.all((a * b).sum(1) > 0) and np.all((normals(self.base, self.tris) * b).sum(1) > 0)


class Model:
    """Same head transport as carryHead() including the nonuniform collar fade."""
    def __init__(self, manifest):
        b, h = self.body, self.head = [Skin(k, manifest) for k in PARTS]
        self.calibrated = False
        self.refined = False
        self.highpoly = False
        self.keys = b.keys + h.keys
        # Change neck reach relative to the collar (same mm on both bases).
        # These are travel bounds. Each subject solves for its own signed
        # fraction, and carryHead distributes it through the neck column.
        self.shift = np.zeros((2 * len(b.keys), 3))
        for key, direction in (("neckDepth", [0, 0, 26]), ("neckHeight", [0, 12, 0])):
            i = 2 * b.keys.index(key)
            self.shift[i:i+2] = [direction, -np.array(direction)]
        _, unique = np.unique(b.index[b.ring], return_index=True)
        self.ring = b.ring[np.sort(unique)]
        head_ring = h.base[h.ring]
        nearest = np.linalg.norm(b.base[self.ring, None] - head_ring, axis=2).argmin(1)
        ring = head_ring[nearest]
        self.weld = np.linalg.norm(head_ring[:, None] - ring, axis=2).argmin(1)
        dist = ((h.base[:, None] - ring) ** 2).sum(2)
        ix = np.argsort(dist, axis=1, kind="stable")[:, :3]
        w = 1 / (np.take_along_axis(dist, ix, axis=1) + .0001)
        y = ring[:, 1]
        t = np.clip((h.base[:, 1] - y.min()) / (np.ptp(y) + 70), 0, 1)
        self.bind = np.zeros_like(dist)
        np.put_along_axis(self.bind, ix, w / w.sum(1, keepdims=True) * (1 - t*t*(3-2*t))[:, None], axis=1)
        self.bind[h.ring] = np.eye(len(ring))[self.weld]

    def set_highpoly_shift(self):
        self.shift[:] = 0
        for key, direction in HIGHPOLY_SHIFT:
            i = 2 * self.body.keys.index(key)
            self.shift[i:i+2] = [direction, -np.array(direction)]

    def transported(self, female):
        b, h = self.body, self.head
        body = b.endpoints(female)
        head = h.endpoints(female)
        ring = body[:, self.ring]
        lift = ring.mean(axis=1)
        if self.calibrated:
            lift += self.shift
        else:
            for i, entry in enumerate(b.meta["sliders"].values()):
                for side, j in (("Pos", 2*i), ("Neg", 2*i+1)):
                    if "headShift" + side in entry:
                        lift[j] = np.array(entry["headShift" + side]) * 1000
                    elif side == "Neg" and "headShiftPos" in entry:
                        lift[j] = -lift[j - 1]
        carry = lift[:, None] + self.bind @ (ring - lift[:, None])
        return body, head, carry


def fit(gram, rhs):
    """Bounded coordinate descent. Each pair has two slopes but one signed DOF."""
    x = np.zeros(len(rhs))
    grad = rhs.copy()
    diag = gram.diagonal()
    for iteration in range(60):
        largest = 0.
        for i in range(0, len(rhs), 2):
            j = i + 1
            prev = i if x[i] else j
            if x[prev]:
                grad += gram[prev] * x[prev]
            up = min(1., max(0., grad[i] / diag[i]))
            dn = min(1., max(0., grad[j] / diag[j]))
            if up * (2*grad[i] - up*diag[i]) >= dn * (2*grad[j] - dn*diag[j]):
                dn = 0.
            else:
                up = 0.
            largest = max(largest, abs(up - dn - x[i] + x[j]))
            x[i], x[j] = up, dn
            if up or dn:
                k = i if up else j
                grad -= gram[k] * x[k]
        if iteration % 5 == 4:
            # Solve the free block together: height and segment length share
            # nearly identical global translations above the waist.
            for _ in range(10):
                free = np.where((x > 1e-8) & (x < 1 - 1e-8))[0]
                if not len(free):
                    break
                d = np.linalg.solve(gram[np.ix_(free, free)], grad[free])
                t = np.min(np.where(d > 0, (1 - x[free]), x[free]) / np.maximum(abs(d), 1e-12))
                x[free] = np.clip(x[free] + min(t, 1.) * d, 0, 1)
                grad = rhs - gram @ x
                if t >= 1:
                    break
        if largest < 1e-5:
            break
    return x


class Problem:
    def __init__(self, model, female, residual=None):
        b, h = model.body, model.head
        db, dh, carry = model.transported(female)
        self.n = len(db)
        self.cut = len(b.base)
        self.rest = np.vstack([s.base + s.female * female for s in (b, h)])
        self.tris = np.vstack([b.tris, h.tris + self.cut])
        self.norm = normals(self.rest, self.tris)
        self.norm /= (self.norm**2).sum(1)[:, None]
        reference = normals(np.vstack([b.base, h.base]), self.tris)
        self.original = reference / (reference**2).sum(1)[:, None]
        self.matrix = np.zeros((len(db) + len(dh), len(self.rest), 3))
        self.matrix[:self.n, :self.cut] = db
        self.matrix[:self.n, self.cut:] = carry
        self.matrix[self.n:, self.cut:] = dh
        # The source rigs stand at different depths. Eliminate one common
        # rigid Z translation analytically, never align head and torso apart.
        # Weight face detail and the collar, crown and arm-span landmarks,
        # which otherwise contribute very little beside the dense hands.
        self.w = np.ones(len(self.rest))
        self.w[self.cut:] = 4
        self.w[model.ring] = 25
        self.w[self.cut + np.argmax(h.base[:, 1])] = 700
        self.w[np.argmax(b.base[:, 0])] = 400
        self.w[np.argmin(b.base[:, 0])] = 400
        if model.refined:
            zones = h.regions()
            self.w[self.cut:][zones["eyelids"]] *= 5
            self.w[self.cut:][zones["jaw"]] *= 2.25
            for key, mask in b.regions().items():
                self.w[:self.cut][mask] *= 2.0 if key == "shoulders" else (1.4 if female else 1.)
            upper, lower = h.aperture()
            upper, lower = upper + self.cut, lower + self.cut
        if residual is not None:
            # One bounded inverse-distance pass reduces the leverage of
            # poorly sampled clothing and cut scalp surfaces. Normalize each
            # part independently to preserve the head/body balance.
            distances = np.linalg.norm(residual, axis=1)
            for section in (slice(None, self.cut), slice(self.cut, None)):
                e = distances[section]
                self.w[section] *= np.clip(np.median(e) / np.maximum(.01, e), .3, 2.)
        self.w /= self.w.sum()
        centered = self.matrix.copy()
        centered[:, :, 2] -= (self.matrix[:, :, 2] @ self.w)[:, None]
        self.at = (centered * self.w[None, :, None]).reshape(len(centered), -1)
        self.gram = self.at @ centered.reshape(len(centered), -1).T
        if model.refined:
            # Translation cancels between the two rims. Weight opening and
            # hood depth explicitly, so a good socket fit cannot mask a squint.
            diff = self.matrix[:, upper, 1:].mean(1) - self.matrix[:, lower, 1:].mean(1)
            penalty = diff * [.18, .035]
            self.gram += penalty @ diff.T
            for ids, sign in ((upper, 1), (lower, -1)):
                self.at.reshape(self.matrix.shape)[:, ids, 1:] += (sign / len(ids))*penalty[:, None, :]
        if model.highpoly:
            self.gram += np.diag([.25] * self.n + [.03] * len(dh))
        else:
            self.gram += np.diag([.48] * self.n + [.12] * len(dh))

    def solve(self, target):
        weights = fit(self.gram, self.at @ (target - self.rest).ravel())
        # Individual endpoints can be safe while their sum inverts a small
        # triangle. Project the offending signed-area constraint back into
        # slider space using the same quadratic metric. Never patch a vertex
        # on a particular character. Recheck after slider rounding.
        for _ in range(150):
            weights = np.round(weights, 4)
            posed = self.rest + np.einsum("i,ijk->jk", weights, self.matrix)
            n = normals(posed, self.tris)
            ref, ratio = min(((v, (n * v).sum(1)) for v in (self.norm, self.original)), key=lambda pair: pair[1].min())
            k = np.argmin(ratio)
            if ratio[k] > .02:
                break
            tri = self.tris[k]
            edges = posed[tri[[1,2,0]]] - posed[tri[[2,0,1]]]
            gradient = np.einsum("ij,kij->k", np.cross(edges, ref[k]), self.matrix[:, tri])
            active = np.where(weights > 0)[0]
            while len(active):
                sub = self.gram[np.ix_(active, active)]
                g = gradient[active]
                d = np.linalg.solve(sub, g)
                clipped = ((weights[active] == 1) & (d > 0))
                if not clipped.any():
                    if g @ d <= 1.e-14:
                        raise ValueError("No feasible area correction")
                    step = (.055 - ratio[k]) / (g @ d)
                    room = np.where(d > 0, 1 - weights[active], weights[active])
                    step = min(step, np.min(room / np.maximum(abs(d), 1e-12)))
                    weights[active] = np.clip(weights[active] + step * d, 0, 1)
                    break
                active = active[~clipped]
        else:
            raise ValueError(f"Could not restore triangle {k} (area ratio {ratio[k]})")
        bad = (ratio <= 0).sum()
        error = target - posed
        shift = self.w @ error[:, 2]
        error[:, 2] -= shift
        return weights, error, posed, bad, shift


def metres(delta):
    return np.round(delta / 1000, 8).tolist()


def calibrate_followers(model, skin, meta, fields):
    """Make joints and face parts follow their local change of shape."""
    if skin.part == "head":
        socket, visible, mouth = skin.openings()
        socket_points = skin.base[socket]
        for i, entry in enumerate(meta["sliders"].values()):
            for side, j in (("Pos", i*2), ("Neg", i*2+1)):
                delta = fields[0][j]
                # The change of centre follows the opening, including changes
                # from broad face and forehead controls. Retain authored tilt,
                # derive size from the socket and leave space under the lids.
                eye = entry.get("eye" + side, {"rotZ": 0, "scale": [0, 0, 0]})
                move = delta[visible].mean(0)
                width = np.ptp((socket_points + delta[socket])[:, 0]) / np.ptp(socket_points[:, 0]) - 1
                move[2] -= .18 * np.linalg.norm(delta[visible] - move, axis=1).mean()
                eye["scale"] = np.round([width, .3*width, .55*width], 6).tolist()
                move[2] -= eye["scale"][2] * np.ptp(skin.eyes[:, 2]) / 2
                if "eye" + side in entry or np.linalg.norm(move) > .01:
                    entry["eye" + side] = dict(eye, left=metres(move), right=metres(move * [-1, 1, 1]))
                teeth = delta[mouth].mean(0)
                if "teeth" + side in entry or np.linalg.norm(teeth) > .01:
                    entry["teeth" + side] = metres(teeth)
        return

    # Interpolate only the learned residual, on top of the anatomical rig
    # fields. Do not move the floor markers. The head follows the same lift
    # as the transported skin, including sex-specific collar movement.
    positions = np.array(list(skin.joints.values()))
    d2 = ((positions[:, None] - skin.base[skin.first]) ** 2).sum(2)
    near = np.argsort(d2, axis=1)[:, :24]
    w = 1 / (np.take_along_axis(d2, near, axis=1) + 1)
    w /= w.sum(1, keepdims=True)
    for female in (0, 1):
        lift = fields[female][:, model.ring].mean(1) + model.shift
        extra = fields[female] - skin.authored[female]
        offset = (extra[:, skin.first[near]] * w[None, :, :, None]).sum(2)
        for i, entry in enumerate(meta["sliders"].values()):
            for side, j in (("Pos", i*2), ("Neg", i*2+1)):
                if female and "femalePosOffset" not in entry:
                    continue
                if not female:
                    entry.pop("headShift" + side, None)
                    if model.shift[j].any():
                        entry["headShift" + side] = metres(lift[j])
                key = ("femaleBone" if female else "bone") + side
                bones = entry.setdefault(key, {})
                for (name, point), d in zip(skin.joints.items(), offset[j]):
                    if point[1] > 1 and np.linalg.norm(d) > .01:
                        bones[name] = metres(np.array(bones.get(name, [0, 0, 0])) * 1000 + d)
                bones["Head"] = metres(lift[j])


def encode(model, skin, output=OUTPUT):
    meta = copy.deepcopy(skin.meta)
    path = UNIFIED / output[skin.part]
    meta["binFile"] = str(path.with_suffix(".bin").relative_to(UNIFIED))
    binary = bytearray()
    fields = [skin.endpoints(f) for f in (0, 1)]
    for field in fields:
        if np.abs(field).max() >= 32767 * skin.step:
            raise ValueError(f"Int16 overflow in {skin.part} endpoints")
        if not np.array_equal(field, field[:, skin.first[skin.index]]):
            raise ValueError(f"Open UV seam in {skin.part} endpoints")
        if not np.array_equal(field[:, skin.first], field[:, skin.first[skin.mirror]] * [-1, 1, 1]):
            raise ValueError(f"Asymmetric {skin.part} endpoints")
        if skin.part == "head" and field[:, skin.ring].any():
            raise ValueError("Head field moved a collar vertex")
    for i, ch in enumerate(meta["sliders"].values()):
        if "femalePosOffset" not in ch and not np.array_equal(fields[0][2*i:2*i+2], fields[1][2*i:2*i+2]):
            ch["femalePosOffset"] = 0
            for side in ("Pos", "Neg"):
                ch["femaleBone"+side] = copy.deepcopy(ch.get("bone"+side, {}))
        for f, prefix in enumerate(("", "female")):
            if f and "femalePosOffset" not in ch:
                continue
            for side, j in (("Pos", i*2), ("Neg", i*2+1)):
                ch[(prefix + side if f else side.lower()) + "Offset"] = len(binary)
                binary.extend(pack_int16(fields[f][j], skin.step))
    calibrate_followers(model, skin, meta, fields)
    return {path: json.dumps(meta, separators=(",", ":")).encode(), path.with_suffix(".bin"): bytes(binary)}


def metrics(error):
    dist = np.linalg.norm(error, axis=1)
    return dict(mean=round(float(dist.mean()), 4), p95=round(float(np.percentile(dist, 95)), 4),
                maximum=round(float(dist.max()), 4))


def measure(model, solution):
    weights, error, posed, bad, shift = solution
    cut = len(model.body.base)
    b, h = error[:cut], error[cut:]
    front = (model.head.base[:, 2] > 35) & (model.head.base[:, 1] > 1520)
    upper, lower = model.head.aperture()
    return {
        "openingError": round(float(abs(h[upper, 1].mean() - h[lower, 1].mean())), 4),
        "regions": {name: metrics(err[mask]) for skin, err in ((model.body, b), (model.head, h))
                    for name, mask in skin.regions().items()},
        "alignZ": round(float(shift), 5),
        "head": metrics(h), "face": metrics(h[front]), "body": metrics(b),
        "crownError": round(float(posed[cut:, 1].max() - (posed[cut:, 1] + h[:, 1]).max()), 4),
        "spanError": round(float(np.ptp(posed[:cut, 0]) - np.ptp(posed[:cut, 0] + b[:, 0])), 4),
        "flips": int(bad), "atLimit": int((weights == 1).sum()),
    }


def sliders(model, solution):
    w = solution[0]
    return {key: round(float(value * 100), 2) for key, value in zip(model.keys, w[::2] - w[1::2])}


def solve_registered(model, problem, target, key, female=0):
    first = problem.solve(target)
    if model.highpoly or not model.refined or key in PHASE_2_FITS:
        return first
    return Problem(model, female, residual=first[1]).solve(target)


def evaluate(model, rows):
    problems = [Problem(model, f) for f in (0, 1)]
    solutions = {}
    for row in rows:
        target = np.vstack([s.base + morph(s.part, row["morph"])[:len(s.base)] for s in (model.body, model.head)])
        female = int(row["sex"] == "female")
        solutions[row["id"]] = solve_registered(model, problems[female], target, row["id"], female)
    return solutions


def load_profile(manifest, name="refinedSliders"):
    """Load shipped, quantized endpoints so roster changes never reshape saved characters."""
    model = Model(dict(manifest, sliders=manifest[name]))
    model.calibrated = True
    model.refined = name != "calibratedSliders"
    if name == "highpolySliders":
        model.highpoly = True
        model.set_highpoly_shift()
    return model


def _highpoly_body_masks(skin):
    x, y, _ = skin.base.T
    ax = np.abs(x)
    torso = ramp((275 - ax) / 95)
    ring_dist = np.linalg.norm(skin.base[:, None] - skin.base[skin.ring], axis=2).min(1)
    collar_fade = ramp((ring_dist - 6) / 48)
    floor_fade = ramp(y / 35)
    return {
        "height": ramp((y - 20) / 80),
        "neck": ramp((y - 1260) / 100) * ramp((195 - ax) / 95),
        "shoulders": ramp((y - 1180) / 120) * bell(ax, 215, 145) * ramp((ax - 35) / 75),
        "chest": torso * bell(y, 1295, 130) * ramp((1490 - y) / 65),
        "abdomen": torso * bell(y, 1130, 150) * ramp((1420 - y) / 90),
        "waist": ramp((295 - ax) / 95) * bell(y, 955, 175) * ramp((y - 680) / 110),
        "legs": ramp((y - 15) / 105) * ramp((1120 - y) / 210),
        "arms": ramp((y - 1190) / 110) * ramp((ax - 150) / 105) * ramp((800 - ax) / 135),
        "hands": ramp((ax - 585) / 110) * ramp((y - 1200) / 100),
        "feet": ramp((330 - y) / 215) * floor_fade,
    }, collar_fade, floor_fade


def _highpoly_head_masks(skin):
    x, y, z = skin.base.T
    ax = np.abs(x)
    ring_dist = np.linalg.norm(skin.base[:, None] - skin.base[skin.ring], axis=2).min(1)
    collar_fade = ramp((ring_dist - 4) / 36)
    return {
        "head": collar_fade,
        "forehead": ramp((y - 1628) / 26) * ramp((z + 45) / 70) * collar_fade,
        "face": ramp((y - 1495) / 40) * ramp((1715 - y) / 40) * ramp((z + 30) / 65) * collar_fade,
        "eye": bell(ax, 34, 21) * bell(y, 1638, 15) * ramp((z - 32) / 26),
        "nose": ramp((38 - ax) / 16) * bell(y, 1602, 26) * ramp((z - 48) / 26),
        "nostril": ramp((34 - ax) / 15) * bell(y, 1594, 20) * ramp((z - 54) / 22),
        "cheeks": bell(ax, 46, 26) * bell(y, 1602, 30) * ramp((z + 10) / 44),
        "mouth": ramp((48 - ax) / 20) * bell(y, 1570, 22) * ramp((z - 32) / 30),
        "jaw": ramp((y - 1485) / 35) * ramp((1610 - y) / 40) * ramp((z + 48) / 55) * collar_fade,
        "ears": ramp((ax - 52) / 22) * bell(y, 1628, 44) * ramp((30 - z) / 38) * collar_fade,
    }, collar_fade


def _safe_update(skin, model, cols, sexes_ep, proposal, prev, fields_base, sex_weights=None):
    """Per-channel graph backoff for endpoints + matched-sex training-sum backoff after Int16 quantization."""
    rest_m, rest_f = skin.base, skin.base + skin.female
    ref_m = normals(rest_m, skin.tris)
    ref_m /= (ref_m * ref_m).sum(1)[:, None]
    ref_f = normals(rest_f, skin.tris)
    ref_f /= (ref_f * ref_f).sum(1)[:, None]

    q = np.rint(proposal / skin.step) * skin.step
    cand = fields_base + q
    bad_ch = np.zeros(len(cols), dtype=bool)
    for sx in sexes_ep:
        rest = rest_f if sx else rest_m
        refs = (ref_m, ref_f) if sx else (ref_m,)
        nrm = batch_normals(rest[None] + cand, skin.tris)
        for ref in refs:
            bad_ch |= ((nrm * ref[None]).sum(2) <= 0).any(1)

    for idx_l in np.flatnonzero(bad_ch):
        frac = np.ones(len(skin.first))
        for attempt in range(24):
            qi = np.rint((prev[idx_l] + (proposal[idx_l] - prev[idx_l]) * frac[skin.index, None]) / skin.step) * skin.step
            ci = fields_base[idx_l] + qi
            bad_t = np.zeros(len(skin.tris), dtype=bool)
            for sx in sexes_ep:
                rest = rest_f if sx else rest_m
                refs = (ref_m, ref_f) if sx else (ref_m,)
                nrm = normals(rest + ci, skin.tris)
                for ref in refs:
                    bad_t |= (nrm * ref).sum(1) <= 0
            if not bad_t.any():
                q[idx_l] = qi
                break
            aff = np.zeros_like(frac)
            aff[skin.index[skin.tris[bad_t]]] = 1.0
            for _ in range(3):
                np.maximum.at(aff, skin.i, aff[skin.j] * 0.7)
            aff = np.maximum(aff, aff[skin.mirror])
            frac *= 1.0 - (0.6 if attempt < 12 else 1.0) * aff
        else:
            q[idx_l] = prev[idx_l]

    if sex_weights:
        frac = np.ones(len(skin.first))
        for attempt in range(24):
            q_cur = np.rint((prev + (q - prev) * frac[skin.index, None]) / skin.step) * skin.step
            cand = fields_base + q_cur
            bad_t = np.zeros(len(skin.tris), dtype=bool)
            for sx, w_sx, full_base in sex_weights:
                if len(w_sx) == 0:
                    continue
                rest = rest_f if sx else rest_m
                refs = (ref_m, ref_f) if sx else (ref_m,)
                sums = full_base + np.einsum("ij,jkl->ikl", w_sx, q_cur - prev)
                nrm = batch_normals(rest[None] + sums, skin.tris)
                for ref in refs:
                    bad_t |= ((nrm * ref[None]).sum(2) <= 0.01).any(0)
            if not bad_t.any():
                if attempt > 0:
                    for sx in sexes_ep:
                        rest = rest_f if sx else rest_m
                        refs = (ref_m, ref_f) if sx else (ref_m,)
                        nrm_e = batch_normals(rest[None] + cand, skin.tris)
                        for ref in refs:
                            bad_t |= ((nrm_e * ref[None]).sum(2) <= 0).any(0)
                if not bad_t.any():
                    return q_cur
            aff = np.zeros_like(frac)
            aff[skin.index[skin.tris[bad_t]]] = 1.0
            for _ in range(3):
                np.maximum.at(aff, skin.i, aff[skin.j] * 0.7)
            aff = np.maximum(aff, aff[skin.mirror])
            frac *= 1.0 - (0.6 if attempt < 12 else 1.0) * aff
        return prev
    return q


def verify_endpoints(model):
    """Verify every endpoint at -100/+100 on both sexes has 0 flips (including carried neck) and exact collar/ground."""
    b, h = model.body, model.head
    b_ref = [normals(b.base, b.tris), normals(b.base + b.female, b.tris)]
    h_ref = [normals(h.base, h.tris), normals(h.base + h.female, h.tris)]
    # Verify headShift channels share identical collar movement between male and female.
    db_m, db_f = b.endpoints(0), b.endpoints(1)
    for key, _ in HIGHPOLY_SHIFT:
        i = 2 * b.keys.index(key)
        if not np.allclose(db_m[i:i+2, model.ring], db_f[i:i+2, model.ring], atol=1e-6):
            raise ValueError(f"{key} collar ring differs between male and female")
    for f in (0, 1):
        db, dh, carry = model.transported(f)
        b_rest = b.base + f * b.female
        h_rest = h.base + f * h.female
        nb = batch_normals(b_rest[None] + db, b.tris)
        nh_c = batch_normals(h_rest[None] + carry, h.tris)
        fb = ((nb * b_ref[0][None]).sum(2) <= 0).sum(1) + ((nb * b_ref[f][None]).sum(2) <= 0).sum(1)
        fh_c = ((nh_c * h_ref[0][None]).sum(2) <= 0).sum(1) + ((nh_c * h_ref[f][None]).sum(2) <= 0).sum(1)
        for j in range(len(db)):
            if fb[j] or fh_c[j]:
                raise ValueError(f"Body endpoint sex={f} {b.keys[j//2]} {'+' if j%2==0 else '-'} flips: body={fb[j]} neck={fh_c[j]}")
            # Verify collar closure and ground level on every body endpoint.
            gap = np.linalg.norm((b_rest[model.ring] + db[j, model.ring])[model.weld]
                                 - (h_rest[h.ring] + carry[j, h.ring]), axis=1).max()
            if gap > 1e-3:
                raise ValueError(f"Body endpoint sex={f} {b.keys[j//2]} collar gap {gap:.4f} mm")
            ground = abs((b_rest[:, 1] + db[j, :, 1]).min())
            if ground > 0.05:
                raise ValueError(f"Body endpoint sex={f} {b.keys[j//2]} ground {ground:.4f} mm")
        nh = batch_normals(h_rest[None] + dh, h.tris)
        fh = ((nh * h_ref[0][None]).sum(2) <= 0).sum(1) + ((nh * h_ref[f][None]).sum(2) <= 0).sum(1)
        for j in range(len(dh)):
            if fh[j]:
                raise ValueError(f"Head endpoint sex={f} {h.keys[j//2]} {'+' if j%2==0 else '-'} flips: {fh[j]}")


def train_highpoly(model, rows):
    """Train the high-accuracy highpoly profile on all anatomical body and facial regions."""
    training = [r for r in rows if r["id"] not in HIGHPOLY_HOLDOUT]
    model.calibrated = True
    model.refined = True
    model.highpoly = True
    model.set_highpoly_shift()
    b, h = model.body, model.head
    female = np.array([r["sex"] == "female" for r in training])
    cut, nb = len(b.base), len(b.change)

    b_masks, b_cfade, b_ffade = _highpoly_body_masks(b)
    h_masks, _ = _highpoly_head_masks(h)

    def build_support(skin, masks, is_body):
        sup, lim = [], []
        amp = np.linalg.norm(skin.authored[0], axis=2)
        for k, key in enumerate(skin.keys):
            m = next((v for pfx, v in masks.items() if key.startswith(pfx)), np.ones(len(skin.base)))
            if is_body:
                if key == "height":
                    rad = 18.0
                elif key.startswith(("chest", "abdomen", "waist")):
                    rad = 46.0
                elif key.startswith(("shoulders", "legs")):
                    rad = 38.0
                elif key.startswith("arms"):
                    rad = 28.0
                elif key.startswith(("neck", "feet")):
                    rad = 26.0
                else:
                    rad = 18.0
            else:
                if key.startswith("head"):
                    rad = 14.0
                elif key.startswith(("forehead", "face", "jaw", "cheeks", "ears")):
                    rad = 13.0
                elif key.startswith(("mouth", "nose", "nostril")):
                    rad = 10.0
                else:
                    rad = 6.5
            for j in (2 * k, 2 * k + 1):
                peak = max(amp[j].max(), 1e-6)
                a_sup = np.minimum(amp[j] / (0.35 * peak), 1.0)
                if is_body:
                    if key.startswith(("chest", "abdomen", "waist", "shoulders", "legs", "neck")):
                        s = np.maximum(m, 0.5 * a_sup)
                    elif key.endswith("Height") and key not in ("height", "chestHeight", "abdomenHeight", "shouldersHeight", "neckHeight"):
                        s = m * a_sup
                    else:
                        s = m
                    s = s * b_ffade
                else:
                    s = m.copy()
                    if key.endswith(("Width", "XAxis", "Angle")):
                        # Keep lateral width/angle sliders from introducing sharp Y/Z steps across the x=0 philtrum seam.
                        s *= 0.15 + 0.85 * ramp(np.abs(skin.base[:, 0]) / 3.5)
                    s[skin.ring] = 0.0
                sup.append(s)
                lim.append(s * rad)
        return np.array(sup), np.array(lim)

    b_sup, b_lim = build_support(b, b_masks, True)
    h_sup, h_lim = build_support(h, h_masks, False)

    # Global multi-pass refinement: body torso/limb contours + head cranium/face basis.
    for step in range(5):
        print(f"Highpoly global pass {step + 1}/5", flush=True)
        fitted = evaluate(model, training)
        weights = np.array([res[0] for res in fitted.values()])
        errors = np.array([res[1] for res in fitted.values()])

        if step < 4:
            wb = weights[:, :nb]
            w_ext = np.hstack((wb, wb[:, b.override] * female[:, None]))
            w_ext[np.ix_(female, np.where(b.override)[0])] = 0
            sup_ext = np.vstack((b_sup, b_sup[b.override]))
            lim_ext = np.vstack((b_lim, b_lim[b.override]))
            scale_sup = sup_ext * np.sqrt(lim_ext.max(axis=1, keepdims=True) / 24.0)
            cov = (scale_sup.T ** 2)[:, :, None] * w_ext.T
            gram = w_ext @ cov + 0.40 * np.eye(len(w_ext))
            alpha = np.linalg.solve(gram, b.smooth(errors[:, :cut], 2).transpose(1, 0, 2))
            delta = b.smooth((cov @ alpha).transpose(1, 0, 2), 4)
            prop = np.concatenate((b.change, b.bust)) + 0.8 * delta
            mag = np.maximum(1e-9, np.linalg.norm(prop, axis=2))
            prop *= np.minimum(1.0, lim_ext / mag)[:, :, None]
            prop = b.smooth(prop, 2)
            prop[:, b.base[:, 1] < 2, 1] = 0
            for nk, _ in HIGHPOLY_SHIFT:
                ni = 2 * b.keys.index(nk)
                prop[ni:ni + 2, b.ring] = 0
            for i, d in enumerate(prop):
                if i >= len(b.change):
                    j = i - len(b.change)
                    dest, sexes, k = b.bust[j], (1,), np.where(b.override)[0][j]
                else:
                    dest, sexes, k = b.change[i], ((0,) if b.override[i] else (0, 1)), i
                for _ in range(12):
                    q = np.rint(d / b.step) * b.step
                    ok = True
                    for sx in sexes:
                        if not b.safe(b.base + b.female * sx, b.authored[sx][k] + q):
                            ok = False
                            break
                        ring = (b.authored[sx][k] + q)[model.ring]
                        lift = ring.mean(0) + model.shift[k]
                        carry = lift[None, :] + model.bind @ (ring - lift[None, :])
                        if not h.safe(h.base + h.female * sx, carry):
                            ok = False
                            break
                    if ok:
                        dest[:] = d
                        break
                    d = 0.5 * (dest + d)

        wh = weights[:, nb:]
        scale_h = h_sup * np.where(np.arange(len(h_sup)) < 6, 0.40, 1.0)[:, None]
        cov_h = (scale_h.T ** 2)[:, :, None] * wh.T
        gram_h = wh @ cov_h + 0.55 * np.eye(len(wh))
        alpha_h = np.linalg.solve(gram_h, h.smooth(errors[:, cut:], 2).transpose(1, 0, 2))
        delta_h = h.smooth((cov_h @ alpha_h).transpose(1, 0, 2), 4)
        prop_h = h.change + 0.8 * delta_h
        mag_h = np.maximum(1e-9, np.linalg.norm(prop_h, axis=2))
        prop_h *= np.minimum(1.0, h_lim / mag_h)[:, :, None]
        prop_h = h.spatial_smooth(h.smooth(prop_h, 2), 2.2, hops=4)
        prop_h[:, h.ring] = 0
        sex_w_h = []
        for sx in (0, 1):
            idx_sx = np.where(female == sx)[0]
            if len(idx_sx):
                _, dh_cur, carry_cur = model.transported(sx)
                full_h = (np.einsum("ij,jkl->ikl", weights[idx_sx, :nb], carry_cur)
                          + np.einsum("ij,jkl->ikl", weights[idx_sx, nb:], dh_cur))
                sex_w_h.append((sx, wh[idx_sx], full_h))
        prev_h = h.change.copy()
        h.change[:] = _safe_update(h, model, list(range(len(h.change))), (0, 1),
                                   prop_h, prev_h, h.authored[0], sex_weights=sex_w_h)

    # Local anatomical refinement across ALL body regions (both sexes) and ALL facial regions.
    for step in range(4):
        print(f"Highpoly local pass {step + 1}/4", flush=True)
        fitted = evaluate(model, training)
        weights = np.array([res[0] for res in fitted.values()])
        errors = np.array([res[1] for res in fitted.values()])

        for sx in (0, 1):
            rows_sx = female == sx
            cols = [j for k, key in enumerate(b.keys) if key != "height" for j in (2 * k, 2 * k + 1)]
            sup = b_sup[cols] * b_cfade[None, :]
            lim = b_lim[cols] * b_cfade[None, :] * (1.0 if sx == 1 else 0.85)
            w = weights[rows_sx][:, cols]
            cov = (sup.T ** 2)[:, :, None] * w.T
            gram = w @ cov + (0.30 if sx == 0 else 0.015) * np.eye(len(w))
            alpha = np.linalg.solve(gram, b.smooth(errors[rows_sx, :cut], 1).transpose(1, 0, 2))
            delta = b.smooth((cov @ alpha).transpose(1, 0, 2), 3)
            prev = b.local[sx, cols].copy()
            fields_base = b.endpoints(sx)[cols] - prev
            prop = prev + 0.85 * delta
            mag = np.maximum(1e-9, np.linalg.norm(prop, axis=2))
            prop *= np.minimum(1.0, lim / mag)[:, :, None]
            prop = b.smooth(prop, 1)
            prop *= b_cfade[None, :, None]
            prop[:, b.ring] = 0
            prop[:, b.base[:, 1] < 2] = 0
            full_b = np.einsum("ij,jkl->ikl", weights[rows_sx, :nb], b.endpoints(sx))
            b.local[sx, cols] = _safe_update(b, model, cols, (sx,), prop, prev, fields_base,
                                             sex_weights=[(sx, w, full_b)])

        h_cols = list(range(6, len(h.change)))
        sup_h = h_sup[h_cols]
        lim_h = h_lim[h_cols] * 0.85
        wh = weights[:, nb:][:, h_cols]
        cov_h = (sup_h.T ** 2)[:, :, None] * wh.T
        gram_h = wh @ cov_h + 0.40 * np.eye(len(wh))
        alpha_h = np.linalg.solve(gram_h, h.smooth(errors[:, cut:], 1).transpose(1, 0, 2))
        delta_h = h.smooth((cov_h @ alpha_h).transpose(1, 0, 2), 2)
        prev_h = h.local[0, h_cols].copy()
        fields_h_base = h.endpoints(0)[h_cols] - prev_h
        prop_h = prev_h + 0.80 * delta_h
        mag_h = np.maximum(1e-9, np.linalg.norm(prop_h, axis=2))
        prop_h *= np.minimum(1.0, lim_h / mag_h)[:, :, None]
        prop_h = h.spatial_smooth(h.smooth(prop_h, 1), 2.2, hops=4)
        prop_h[:, h.ring] = 0
        sex_w_h = []
        for sx in (0, 1):
            idx_sx = np.where(female == sx)[0]
            if len(idx_sx):
                _, dh_cur, carry_cur = model.transported(sx)
                full_h = (np.einsum("ij,jkl->ikl", weights[idx_sx, :nb], carry_cur)
                          + np.einsum("ij,jkl->ikl", weights[idx_sx, nb:], dh_cur))
                sex_w_h.append((sx, wh[idx_sx], full_h))
        updated_h = _safe_update(h, model, h_cols, (0, 1), prop_h, prev_h, fields_h_base,
                                 sex_weights=sex_w_h)
        h.local[0, h_cols] = updated_h
        h.local[1, h_cols] = updated_h

    # Smooth inherited nostril-base / upper-philtrum high-frequency kinks in the
    # total head slider field (including authored + refined base) so Sliders Clay
    # renders smoothly under the nose without shadow pinches.
    hx, hy, hz = h.base.T
    nostril_zone = (ramp((12.0 - np.abs(hx)) / 5.0)
                    * ramp((hy - 1580.0) / 6.0) * ramp((1602.0 - hy) / 6.0)
                    * ramp((hz - 82.0) / 10.0))
    all_h = list(range(len(h.change)))
    total_h = h.endpoints(0)
    smooth_total = h.spatial_smooth(total_h, 2.6, hops=4)
    delta_nostril = (smooth_total - total_h) * (0.60 * nostril_zone)[None, :, None]
    delta_nostril[:, h.ring] = 0
    prop_n = h.local[0] + delta_nostril
    fields_n_base = total_h - h.local[0]
    fitted_n = evaluate(model, training)
    weights_n = np.array([res[0] for res in fitted_n.values()])
    sex_w_n = []
    for sx in (0, 1):
        idx_sx = np.where(female == sx)[0]
        if len(idx_sx):
            _, dh_cur, carry_cur = model.transported(sx)
            full_h = (np.einsum("ij,jkl->ikl", weights_n[idx_sx, :nb], carry_cur)
                      + np.einsum("ij,jkl->ikl", weights_n[idx_sx, nb:], dh_cur))
            sex_w_n.append((sx, weights_n[idx_sx, nb:], full_h))
    cleaned_h = _safe_update(h, model, all_h, (0, 1), prop_n, h.local[0].copy(), fields_n_base,
                             sex_weights=sex_w_n)
    h.local[0] = cleaned_h
    h.local[1] = cleaned_h

    # Final female proportions polish (all 3 female targets are in training).
    fitted = evaluate(model, training)
    women_rows = [r for r in training if r["sex"] == "female"]
    w_f = np.array([fitted[r["id"]][0][:nb] for r in women_rows])
    e_f = np.array([fitted[r["id"]][1][:cut] for r in women_rows])
    b.fit_proportions(w_f, e_f)
    verify_endpoints(model)


def train(model, rows):
    training = [r for r in rows if r["id"] not in HOLDOUT]
    model.calibrated = True
    # Stabilize limb lengths and the moving collar first. Finish on the head
    # with the body basis frozen. Keep holdouts out of this benchmark.
    female = np.array([r["sex"] == "female" for r in training])
    cut = len(model.body.base)
    n = len(model.body.change)
    for step in range(1, 8):
        print(f"Training pass {step}/7", flush=True)
        fitted = evaluate(model, training)
        weights = np.array([result[0] for result in fitted.values()])
        errors = np.array([result[1] for result in fitted.values()])
        if step <= 5:
            model.body.refine(weights[:, :n], errors[:, :cut], female)
        if step >= 3:
            model.head.refine(weights[:, n:], errors[:, cut:], female)

    model.body.blend_masks()
    model.head.blend_masks()
    model.refined = True
    for step in range(4):
        print(f"Local refinement {step+1}/4", flush=True)
        fitted = evaluate(model, training)
        weights = np.array([result[0] for result in fitted.values()])
        errors = np.array([result[1] for result in fitted.values()])
        model.body.refine_regions(weights[:, :n], errors[:, :cut], female)
        model.head.refine_regions(weights[:, n:], errors[:, cut:], female)


def run(check, retrain=False):
    manifest = json.loads(MANIFEST.read_text())
    model = Model(manifest)
    rows = manifest["calibrationRoster"]
    check_sources()
    assert len(rows) == len({r["id"] for r in rows})
    assert {(r["id"], r["morph"]) for r in rows if r["source"] == "high-poly"} == {
        (spec.id, slug + "_exact") for slug, spec in TARGETS.items()
    }
    assert len(model.body.keys) == 27 and len(model.head.keys) == 47
    baseline = evaluate(model, rows)
    cut, n = len(model.body.base), len(model.body.change)
    previous = evaluate(load_profile(manifest, "calibratedSliders"), rows)
    if retrain:
        train(model, rows)
    else:
        # New high-poly candidates are independent tests. Reuse
        # the published basis and its original rig deltas for all older saves.
        model = load_profile(manifest)
    solutions = evaluate(model, rows)
    manifest["refinedSliders"] = OUTPUT
    report = {"units": "mm", "holdout": sorted(HOLDOUT), "characters": {}}
    for row in rows:
        key = row["id"]
        split = "holdout" if key in HOLDOUT else "training"
        row["reconstruction"] = {"profile": "refined", "split": split, "sliders": sliders(model, solutions[key])}
        before, after = measure(model, baseline[key]), measure(model, solutions[key])
        report["characters"][key] = {"split": split, "baseline": before, "calibrated": after,
                                     "calibratedSliders": sliders(model, solutions[key]),
                                     "previous": measure(model, previous[key]),
                                     "previousSliders": sliders(model, previous[key]),
                                     "baselineSliders": sliders(model, baseline[key])}
        print(key, split, *(f"{part} {before[part]['mean']} -> {after[part]['mean']}" for part in PARTS))
    assets = {}
    if retrain:
        for skin in (model.body, model.head):
            assets.update(encode(model, skin))

    # Score the original split above before using Kelly for production.
    # Keep Eve and Stephanie in this solve to constrain the shared controls.
    # Retain their original profiles in the editor (Eve's leg error rises).
    women = [r for r in rows if r["sex"] == "female"]
    report["productionHoldout"] = sorted(HOLDOUT - {r["id"] for r in women})
    weights = np.array([solutions[r["id"]][0][:n] for r in women])
    errors = np.array([solutions[r["id"]][1][:cut] for r in women])
    if retrain:
        model.body.fit_proportions(weights, errors)
    else:
        model = load_profile(manifest, "proportionSliders")
    output = dict(OUTPUT, body="morphs/sliders/body_proportions.json")
    manifest["proportionSliders"] = output
    if retrain:
        assets.update(encode(model, model.body, output))
    problem = Problem(model, 1)
    for row in women:
        key = row["id"]
        w = solutions[key][0]
        posed = problem.rest + np.einsum("i,ijk->jk", w, problem.matrix)
        error = np.vstack([s.base + morph(s.part, row["morph"])[:len(s.base)]
                           for s in (model.body, model.head)]) - posed
        shift = problem.w @ error[:, 2]
        error[:, 2] -= shift
        normal = normals(posed, problem.tris)
        bad = np.count_nonzero(((normal*problem.norm).sum(1) <= 0) |
                               ((normal*problem.original).sum(1) <= 0))
        if bad:
            raise ValueError(f"{key}: {bad} inverted or degenerate triangles in production fit")
        after = measure(model, (w, error, posed, bad, shift))
        result = report["characters"][key]
        result["proportions"] = after
        if key == "2010_KellyKelly":
            row["reconstruction"].update(profile="proportions", split="training")
        print(key, "proportions profile", result["calibrated"]["body"]["mean"], "->", after["body"]["mean"])

    # Train and publish the highpoly profile while leaving the 4 legacy profiles frozen.
    hp_model = load_profile(manifest, "refinedSliders")
    train_highpoly(hp_model, rows)
    manifest["highpolySliders"] = HIGHPOLY_OUTPUT
    for skin in (hp_model.body, hp_model.head):
        assets.update(encode(hp_model, skin, HIGHPOLY_OUTPUT))
    hp_solutions = evaluate(hp_model, rows)
    report["highpolyHoldout"] = sorted(HIGHPOLY_HOLDOUT)
    for row in rows:
        key = row["id"]
        hp_split = "holdout" if key in HIGHPOLY_HOLDOUT else "training"
        hp_after = measure(hp_model, hp_solutions[key])
        if hp_after["flips"]:
            raise ValueError(f"{key}: {hp_after['flips']} inverted or degenerate triangles in highpoly fit")
        result = report["characters"][key]
        for part in PARTS:
            tol = 0.05 if (row["source"] == "roster" and hp_split == "holdout") else 0.0
            if hp_after[part]["mean"] >= result["calibrated"][part]["mean"] + tol:
                raise ValueError(f"{key} {part}: highpoly {hp_after[part]['mean']} did not beat refined {result['calibrated'][part]['mean']}")
        result["highpolySplit"] = hp_split
        result["highpoly"] = hp_after
        result["highpolySliders"] = sliders(hp_model, hp_solutions[key])
        use_hp = True
        if key == "2010_KellyKelly" and hp_after["body"]["mean"] >= result["proportions"]["body"]["mean"]:
            use_hp = False
        if use_hp:
            row["reconstruction"] = {"profile": "highpoly", "split": hp_split, "sliders": result["highpolySliders"]}
        print(key, hp_split, "highpoly",
              *(f"{part} {result['calibrated'][part]['mean']} -> {hp_after[part]['mean']}" for part in PARTS))

    assets[MANIFEST] = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode()
    assets[REPORT] = (json.dumps(report, indent=2) + "\n").encode()
    for path, data in assets.items():
        if check:
            if path.read_bytes() != data:
                raise ValueError(f"Rebuild differs: {path}")
        else:
            path.write_bytes(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Compare without writing")
    parser.add_argument("--retrain", action="store_true", help="Refit the shared endpoints instead of reusing published profiles")
    args = parser.parse_args()
    run(args.check, args.retrain)
