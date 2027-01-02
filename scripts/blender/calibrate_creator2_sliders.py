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
PARTS = ("body", "head")
REPORT = Path(__file__).with_name("slider_calibration.json")
MANIFEST = UNIFIED / "manifest.json"
OUTPUT = {k: f"morphs/sliders/{k}_refined.json" for k in PARTS}


def morph(part, name):
    doc = json.loads((UNIFIED / "morphs" / part / (name + ".json")).read_text())
    if doc["target"] != part or name != doc["id"]:
        raise ValueError(name)
    return np.array(doc["deltas"]).reshape(doc["vertexCount"], 3) * 1000


def normals(pos, tris):
    a, b, c = pos[tris].transpose(1, 0, 2)
    return np.cross(b - a, c - a)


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
    if not model.refined or key in PHASE_2_FITS:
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
    return model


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
