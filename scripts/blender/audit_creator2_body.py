"""Audit density and linear interpolation on all fitted high-poly references.

Run in headless Blender. The source is clothed and has cutouts. Comparing
triangle counts alone would confuse clothing detail with anatomical resolution.
"""
import json
import sys
from pathlib import Path

import numpy as np
from mathutils.bvhtree import BVHTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
from creator2_highpoly_targets import MODELS, TARGETS, check_sources
from sculpt_exact_body_and_head_blender import UNIFIED, fit, make_tree


def zones(centres):
    x, y, _ = np.abs(centres).T
    return np.select(
        [y < .13, y < .5, y < .88, y < 1.07, x > .675, x > .43, x > .215,
         (y > 1.413) & (x < .095), y < 1.21],
        ["feet", "shins", "thighs", "hips", "hands", "forearms", "upperArms", "neck", "abdomen"],
        default="chestAndShoulders",
    )


def audit(slug, spec, rest, tris, zone):
    meshes, _ = fit.load_glb_meshes(MODELS / spec.filename)
    shift = [0, -min(p[:, 1].min() for p, _ in meshes.values()), 0]
    skin = [(p, t) for name, (p, t) in meshes.items()
            if ("_body_" in name.lower() or "_head_neck" in name.lower())
            and not any(x in name.lower() for x in ("pocket", "_acce", "_elbow"))]
    if spec.prefix:
        # Use the same anatomical surface set as the joint solver. The
        # trousers may be used for both the hip and lower limb sections.
        groups, _ = spec.select(meshes)
        skin = list({id(part): part for key, parts in groups.items() if key != "pads" for part in parts}.values())
    ref = make_tree(skin, shift)
    doc = json.loads((UNIFIED / f"morphs/body/{slug}_exact.json").read_text())
    fitted = rest + np.array(doc["deltas"]).reshape(-1, 3)
    tree = BVHTree.FromPolygons(fitted, tris, all_triangles=True)
    # Assign each reference triangle to its closest fitted zone in world space.
    centres = np.vstack([p[t].mean(1) + shift for p, t in skin])
    mapped = zone[[tree.find_nearest(c)[2] for c in centres]]
    # How much source relief does the linear triangle miss inside its boundary?
    # Subtract the signed distance predicted by interpolation of its corners.
    # Reject samples crossing cutouts, folds, and strongly divergent surfaces.
    def query(points):
        hits = [ref.find_nearest(p) for p in points]
        return np.array([list(h[0]) for h in hits]), np.array([list(h[1]) for h in hits])

    v, vn = query(fitted)
    samples = fitted[tris].mean(1)
    c, cn = query(samples)
    residual = abs(((v[tris].mean(1) - c) * cn).sum(1)) * 1000
    valid = ((vn[tris] * cn[:, None]).sum(2).min(1) > .65)
    valid &= np.linalg.norm(c - samples, axis=1) < .012
    valid &= np.linalg.norm((v - fitted)[tris], axis=2).max(1) < .012
    result = {}
    for name in sorted(set(zone)):
        mask = zone == name
        values = residual[mask & valid]
        result[str(name)] = {
            "baseTriangles": int(mask.sum()), "sourceTriangles": int((mapped == name).sum()),
            "samples": len(values),
            "medianMm": round(float(np.median(values)), 3) if len(values) else None,
            "p95Mm": round(float(np.percentile(values, 95)), 3) if len(values) else None,
        }
    return result


if __name__ == "__main__":
    meshes, _ = fit.load_glb_meshes(UNIFIED / "base_body.glb")
    pos, faces = meshes["UnifiedBody"]
    region = zones(pos[faces].mean(1))
    check_sources()
    results = {slug: audit(slug, spec, pos, faces, region) for slug, spec in TARGETS.items()}
    Path(__file__).with_name("body_density_audit.json").write_text(json.dumps(results, indent=2) + "\n")
    for name, data in results.items():
        print(name, *data.items(), sep="\n")
