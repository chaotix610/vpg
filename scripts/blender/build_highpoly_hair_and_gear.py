#!/usr/bin/env python3
"""
Extract High-Poly 3D Hair (inverse-warped into neutral base_head.glb rest space with REAL alpha transparency!)
and High-Poly 3D Clothing Gear for Undertaker & Jeff Hardy from Undertaker-highpoly.glb & jeff-hardy-highpoly.glb.

Outputs (overwriting low-poly PSP versions, keeping 100% modular/unskinned/NM=0 Creator 2 contracts):
  Hair:
    - public/assets/characters/creator2/unified/hair/undertaker_hair.glb   (1,568t, alphaMode=MASK, cutoff=0.30)
    - public/assets/characters/creator2/unified/hair/jeff_hardy_hair.glb   (736t, alphaMode=MASK, cutoff=0.35)
  Clothing:
    - public/assets/characters/creator2/unified/clothing_meshes/undertaker_boots_2010.glb   (1,056t)
    - public/assets/characters/creator2/unified/clothing_meshes/jeff_hardy_pants_2010.glb   (3,200t)
    - public/assets/characters/creator2/unified/clothing_meshes/jeff_hardy_boots_2010.glb   (704t)

Run headless:
  /opt/blender/blender -b --factory-startup --python scripts/blender/build_highpoly_hair_and_gear.py
"""

from __future__ import annotations

import json
import struct
import subprocess
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

REPO = Path(__file__).resolve().parents[2]
UNIFIED = REPO / "public/assets/characters/creator2/unified"
ANALYSIS_DIR = REPO / "scripts/blender/exact_head_fits"
TEX_TMP = Path("/tmp/hp_rebake/tex")
TEX_TMP.mkdir(parents=True, exist_ok=True)

sys.path.insert(0, str(REPO / "scripts/blender"))
import build_creator2_pilot_assets as pilot
import fit_exact_head_morph as base_fit
import rebake_highpoly_assets as rebake


def upscale_images_4x(obj, prefix: str) -> None:
    """Save embedded material images, upscale 4x via system python3 PIL LANCZOS + gentle unsharp, reload & pack."""
    seen = set()
    to_upscale = []
    for mat in obj.data.materials:
        if not mat or not mat.use_nodes:
            continue
        for node in mat.node_tree.nodes:
            if node.type == "TEX_IMAGE" and node.image is not None and node.image.name not in seen:
                img = node.image
                seen.add(img.name)
                safe = "".join(c if c.isalnum() or c in "_-" else "_" for c in img.name)
                src_p = TEX_TMP / f"{prefix}_{safe}_src.png"
                dst_p = TEX_TMP / f"{prefix}_{safe}_4x.png"
                img.filepath_raw = str(src_p)
                img.file_format = "PNG"
                img.save()
                to_upscale.append((img, src_p, dst_p))

    if not to_upscale:
        return

    jobs = [(str(s), str(d)) for _, s, d in to_upscale]
    py_code = (
        "import json\n"
        "from PIL import Image, ImageFilter\n"
        f"jobs = {json.dumps(jobs)}\n"
        "for s, d in jobs:\n"
        "    im = Image.open(s).convert('RGBA')\n"
        "    w, h = im.size\n"
        "    nw, nh = w * 4, h * 4\n"
        "    r, g, b, a = im.split()\n"
        "    rgb = Image.merge('RGB', (r, g, b)).resize((nw, nh), Image.Resampling.LANCZOS)\n"
        "    rgb = rgb.filter(ImageFilter.UnsharpMask(radius=1.0, percent=30, threshold=2))\n"
        "    a_up = a.resize((nw, nh), Image.Resampling.LANCZOS)\n"
        "    rr, gg, bb = rgb.split()\n"
        "    Image.merge('RGBA', (rr, gg, bb, a_up)).save(d)\n"
        "print('UPSCALED', len(jobs))\n"
    )
    res = subprocess.run(["python3", "-c", py_code], capture_output=True, text=True, check=True)
    print(f"  [{prefix}] {res.stdout.strip()}")

    for img, _, dst_p in to_upscale:
        # A packed GLB image can reload its original bytes instead of the PNG.
        upscaled = bpy.data.images.load(str(dst_p), check_existing=False)
        upscaled.colorspace_settings.name = img.colorspace_settings.name
        upscaled.pack()
        img.user_remap(upscaled)


def weighted_k4_delta(query_pts: np.ndarray, base_pts: np.ndarray, base_deltas: np.ndarray) -> np.ndarray:
    """Exact mirror of `bindMeshToSurface(k=4)` + `deformBoundMesh` in `src/content/creator2Unified.ts`."""
    # Compute squared distances in small chunks so memory stays tiny
    nq = len(query_pts)
    out = np.zeros((nq, 3), dtype=np.float64)
    k = 4
    chunk = 256
    for i0 in range(0, nq, chunk):
        q = query_pts[i0 : i0 + chunk]  # (m, 3)
        diff = q[:, None, :] - base_pts[None, :, :]  # (m, nb, 3)
        d2 = np.sum(diff * diff, axis=2)  # (m, nb)
        idx = np.argpartition(d2, k, axis=1)[:, :k]  # (m, k)
        rows = np.arange(len(q))[:, None]
        near_d2 = d2[rows, idx]
        w = 1.0 / (near_d2 + 1e-10)
        w /= np.sum(w, axis=1, keepdims=True)
        out[i0 : i0 + chunk] = np.sum(base_deltas[idx] * w[:, :, None], axis=1)
    return out


def patch_glb_materials(glb_path: Path, alpha_cutoff: float | None = None, double_sided: bool = True) -> None:
    """Patch GLB JSON chunk directly (4-byte aligned!) to guarantee doubleSided & explicit alphaMode MASK."""
    raw = glb_path.read_bytes()
    magic, version, total_len = struct.unpack_from("<III", raw, 0)
    assert magic == 0x46546C67 and version == 2 and total_len == len(raw)

    json_len, json_type = struct.unpack_from("<II", raw, 12)
    assert json_type == 0x4E4F534A  # JSON
    json_bytes = raw[20 : 20 + json_len]
    bin_off = 20 + json_len
    bin_len, bin_type = struct.unpack_from("<II", raw, bin_off)
    assert bin_type == 0x004E4942  # BIN\0
    bin_chunk = raw[bin_off : bin_off + 8 + bin_len]

    doc = json.loads(json_bytes.decode("utf-8").rstrip(" \x00"))
    for mat in doc.get("materials", []):
        if double_sided:
            mat["doubleSided"] = True
        if alpha_cutoff is not None:
            mat["alphaMode"] = "MASK"
            mat["alphaCutoff"] = float(alpha_cutoff)

    new_json = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    pad = (4 - (len(new_json) % 4)) % 4
    new_json += b" " * pad
    new_total = 12 + 8 + len(new_json) + len(bin_chunk)
    out = struct.pack("<III", magic, version, new_total) + struct.pack("<II", len(new_json), json_type) + new_json + bin_chunk
    glb_path.write_bytes(out)
    print(f"  PATCHED {glb_path.name}: mats={len(doc.get('materials', []))} doubleSided={double_sided} alphaCutoff={alpha_cutoff}")


def export_clean_glb(obj, out_glb: Path, ensure_double_sided: bool = True, wire_alpha: bool = False,
                     alpha_cutoff: float | None = None) -> None:
    """Clean degenerate/non-manifold edges, wire Base Color + OPTIONAL Alpha link, smooth-shade, export GLB."""
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0002)
    bmesh.ops.dissolve_degenerate(bm, dist=0.0001, edges=bm.edges)
    for _ in range(4):
        nm_edges = [e for e in bm.edges if len(e.link_faces) > 2]
        if not nm_edges:
            break
        bmesh.ops.split_edges(bm, edges=nm_edges)
        bmesh.ops.dissolve_degenerate(bm, dist=0.0001, edges=bm.edges)
    loose_v = [v for v in bm.verts if not v.link_faces]
    if loose_v:
        bmesh.ops.delete(bm, geom=loose_v, context="VERTS")
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    nm_count = sum(1 for e in bm.edges if len(e.link_faces) > 2)
    bm.to_mesh(obj.data)
    bm.free()

    for mat in obj.data.materials:
        if not mat:
            continue
        mat.use_nodes = True
        mat.use_backface_culling = not ensure_double_sided
        nt = mat.node_tree
        tex_n = next((n for n in nt.nodes if n.type == "TEX_IMAGE" and n.image), None)
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        out_n = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
        if not bsdf:
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        if not out_n:
            out_n = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf.inputs["Roughness"].default_value = 0.80 if wire_alpha else 0.85
        bsdf.inputs["Metallic"].default_value = 0.0
        if tex_n:
            nt.links.new(tex_n.outputs["Color"], bsdf.inputs["Base Color"])
            if wire_alpha:
                # REAL alpha transparency link (fixing the old `pass` stub!)
                nt.links.new(tex_n.outputs["Alpha"], bsdf.inputs["Alpha"])
        for l in list(out_n.inputs["Surface"].links):
            nt.links.remove(l)
        nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])

    for poly in obj.data.polygons:
        poly.use_smooth = True

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=str(out_glb),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_yup=True,
    )
    print(f"  EXPORTED {out_glb.name}: verts={len(obj.data.vertices)} tris={len(obj.data.polygons)} NM_edges={nm_count}")
    if alpha_cutoff is not None or ensure_double_sided:
        patch_glb_materials(out_glb, alpha_cutoff=alpha_cutoff, double_sided=ensure_double_sided)


def build_highpoly_hairs(bh_raw: np.ndarray) -> None:
    print("\n================ 1. EXTRACTING HIGH-POLY 3D HAIR (INVERSE-WARPED) ================")
    specs = [
        (
            "undertaker",
            "undertaker_hair.glb",
            REPO / "public/assets/characters/models/Undertaker-highpoly.glb",
            ("Undertaker_head__c_hair1.001", "Undertaker_head__b_hair2.001"),
            0.30,
        ),
        (
            "jeff_hardy",
            "jeff_hardy_hair.glb",
            REPO / "public/assets/characters/models/jeff-hardy-highpoly.glb",
            ("Jeff_Hardy_head_Top1", "Jeff_Hardy_head_Material6", "Jeff_Hardy_head_Material"),
            0.35,
        ),
    ]
    n_skin = len(bh_raw)
    for slug, out_name, glb_path, hair_objs, cutoff in specs:
        analysis = json.loads((ANALYSIS_DIR / f"{slug}_head_delta_analysis.json").read_text())
        shift = analysis["alignmentShiftMeters"]
        x_bias = float(analysis.get("targetXBiasMeters", 0.0))
        rigid_delta = Vector((float(shift[0]) - x_bias, -float(shift[2]), float(shift[1])))

        morph_doc = json.loads((UNIFIED / f"morphs/head/{slug}_exact.json").read_text())
        skin_deltas = np.array(morph_doc["deltas"], dtype=np.float64).reshape(-1, 3)[:n_skin]

        rebake.clear_scene()
        morphed_head = rebake.load_morphed_unified_head(slug, bh_raw)
        hair_obj = rebake.import_named_meshes_joined(glb_path, hair_objs, out_name.replace(".glb", ""))
        for v in hair_obj.data.vertices:
            v.co += rigid_delta
        hair_obj.data.update()

        # Gently push ONLY scalp-contacting vertices (within 25mm of morphed head) outside morphed head
        deps = bpy.context.evaluated_depsgraph_get()
        bvh_m = BVHTree.FromObject(morphed_head, deps)
        pushed_m = 0
        for v in hair_obj.data.vertices:
            loc, norm, _, dist = bvh_m.find_nearest(v.co)
            if loc is None or dist > 0.025:
                continue
            signed = (v.co - loc).dot(norm)
            if signed < 0.0025:
                v.co += norm * min(0.0025 - signed, 0.012)
                pushed_m += 1
        if slug == "undertaker":
            # The scan's front lip stands off the scalp like a cap; comb it down to the roots
            co = np.array([v.co[:] for v in hair_obj.data.vertices])
            top = co[:, 2].max()
            crown = co[:, 2] > top - 0.075
            for i in np.flatnonzero(crown):
                loc, norm, _, _ = bvh_m.find_nearest(co[i])
                lift = (Vector(co[i]) - loc).dot(norm)
                edge = co[crown & (np.abs(co[:, 0] - co[i, 0]) < 0.018), 1].min()
                keep = base_fit.smoothstep(0.004, 0.055, co[i, 1] - edge)
                if lift > 0.0015:
                    hair_obj.data.vertices[i].co = Vector(co[i]) - norm * (lift - 0.0015) * float(1 - keep)
        hair_obj.data.update()
        print(f"  [{slug}_hair] pushed {pushed_m} scalp-contacting verts outside morphed head")

        # Fixed-point inverse warp from morphed head space -> neutral base_head.glb rest space (glTF Y-up)
        v_morphed = np.array([[v.co.x, v.co.z, -v.co.y] for v in hair_obj.data.vertices], dtype=np.float64)
        # Start near the original scalp instead of querying the rest mesh
        # from above the crown after the full-body height change. Keep each
        # vertex's best iterate when its four nearest neighbours change.
        v_rest = v_morphed + np.array(analysis.get("projectionOffsetMeters", (0, 0, 0)))
        best = v_rest.copy()
        best_error = np.full(len(best), np.inf)
        for it in range(24):
            d_est = weighted_k4_delta(v_rest, bh_raw, skin_deltas)
            v_next = v_morphed - d_est
            error = np.linalg.norm(v_next - v_rest, axis=1)
            better = error < best_error
            best[better] = v_rest[better]
            best_error[better] = error[better]
            omega = 0.55 if it < 16 else 0.35
            v_rest = (1.0 - omega) * v_rest + omega * v_next
        v_rest = best
        # Round-trip verification matching Creator 2 runtime `bindMeshToSurface + deformBoundMesh`
        v_check = v_rest + weighted_k4_delta(v_rest, bh_raw, skin_deltas)
        rt_err_mm = np.linalg.norm(v_check - v_morphed, axis=1) * 1000.0
        worst_i = int(np.argmax(rt_err_mm))
        print(
            f"  [{slug}_hair] inverse-warp round-trip error: mean={rt_err_mm.mean():.4f} mm "
            f"p95={np.percentile(rt_err_mm,95):.4f} mm max={rt_err_mm.max():.4f} mm "
            f"(worst={np.round(v_morphed[worst_i],3).tolist()})"
        )

        for i, v in enumerate(hair_obj.data.vertices):
            gx, gy, gz = v_rest[i]
            v.co = Vector((float(gx), float(-gz), float(gy)))
        hair_obj.data.update()

        # Also check neutral base_head clearance WITHOUT deleting hair_obj!
        bpy.data.objects.remove(morphed_head, do_unlink=True)
        before_n = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=str(UNIFIED / "base_head.glb"))
        neutral_head = None
        for o in list(bpy.data.objects):
            if o in before_n:
                continue
            if o.type == "MESH" and "UnifiedHead" in o.name:
                neutral_head = o
            else:
                bpy.data.objects.remove(o, do_unlink=True)
        neutral_head.parent = None
        neutral_head.modifiers.clear()
        bpy.ops.object.select_all(action="DESELECT")
        neutral_head.select_set(True)
        bpy.context.view_layer.objects.active = neutral_head
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        deps_n = bpy.context.evaluated_depsgraph_get()
        bvh_n = BVHTree.FromObject(neutral_head, deps_n)
        pushed_n = 0
        for v in hair_obj.data.vertices:
            loc, norm, _, dist = bvh_n.find_nearest(v.co)
            if loc is None or dist > 0.025:
                continue
            signed = (v.co - loc).dot(norm)
            if signed < 0.0020:
                v.co += norm * min(0.0020 - signed, 0.008)
                pushed_n += 1
        hair_obj.data.update()
        bpy.data.objects.remove(neutral_head, do_unlink=True)
        print(f"  [{slug}_hair] neutral clearance pushed {pushed_n} verts")

        upscale_images_4x(hair_obj, f"{slug}_hair")
        export_clean_glb(
            hair_obj,
            UNIFIED / "hair" / out_name,
            ensure_double_sided=True,
            wire_alpha=True,
            alpha_cutoff=cutoff,
        )


def build_undertaker_boots() -> None:
    """Scan boots, enclosed around the FITTED feet. Fitting them in the rest pose let the
    toes and calves through, because the body morph moves both after the fact."""
    import build_highpoly_accessories as fitted

    w = fitted.Wrestler("undertaker")
    rebake.clear_scene()
    boots = rebake.import_named_meshes_joined(
        fitted.MODELS / fitted.GLB["undertaker"],
        ("Undertaker_body_boot_c.001", "Undertaker_body_Material1.001"), "undertaker_boots_2010")
    boots.data.calc_loop_triangles()
    raw = np.array([(v.co.x, v.co.z, -v.co.y) for v in boots.data.vertices]) + w.ground
    tris = np.array([t.vertices for t in boots.data.loop_triangles])
    points, faces, back = base_fit.weld_vertices(raw, tris)
    rest = w.to_rest(fitted.fit_boots(w, points, faces), "body", "undertaker_boots_2010")[back]
    for v, (x, y, z) in zip(boots.data.vertices, rest):
        v.co = (x, -z, y)
    boots.data.update()
    upscale_images_4x(boots, "undertaker_boots_2010")
    export_clean_glb(boots, UNIFIED / "clothing_meshes/undertaker_boots_2010.glb")


def build_highpoly_gear() -> None:
    print("\n================ 2. EXTRACTING HIGH-POLY 3D GEAR ================")
    jeff_glb = REPO / "public/assets/characters/models/jeff-hardy-highpoly.glb"

    specs = [
        (
            "jeff_hardy_pants_2010.glb",
            jeff_glb,
            "Jeff_Hardy_body_",
            ("Jeff_Hardy_body_Zubon1", "Jeff_Hardy_body_Zubon_pocket1"),
            False,
            (1.05, 1.06),
            0.012,
        ),
        (
            "jeff_hardy_boots_2010.glb",
            jeff_glb,
            "Jeff_Hardy_body_",
            ("Jeff_Hardy_body_Boot1",),
            True,
            (1.05, 1.05),
            0.010,
        ),
    ]

    for out_name, glb_path, body_prefix, keep_objs, is_foot, xy_sc, clr in specs:
        rebake.clear_scene()
        dst_body = pilot.load_unified_mesh("base_body.glb", "UnifiedBody")
        dst_lm = pilot.compute_body_landmarks(dst_body)

        gear_obj, src_lm = rebake.import_body_and_filter_objects(glb_path, body_prefix, keep_objs)
        pilot.align_body_piecewise(gear_obj, src_lm, dst_lm, extra_xy_scale=xy_sc, is_footwear=is_foot)
        pushed = pilot.push_outside_skin(gear_obj, dst_body, min_clearance=clr, max_push=0.055)
        bpy.data.objects.remove(dst_body, do_unlink=True)
        print(f"  [{out_name}] pushed {pushed} verts for clearance")

        gear_obj.name = out_name.replace(".glb", "")
        upscale_images_4x(gear_obj, out_name.replace(".glb", ""))
        export_clean_glb(
            gear_obj,
            UNIFIED / "clothing_meshes" / out_name,
            ensure_double_sided=True,
            wire_alpha=False,
            alpha_cutoff=None,
        )


def main() -> None:
    if "--boots-only" in sys.argv:
        build_undertaker_boots()
        return
    base_meshes, _ = base_fit.load_glb_meshes(UNIFIED / "base_head.glb")
    bh_raw, _ = base_meshes["UnifiedHead"]
    build_highpoly_hairs(bh_raw)
    if "--hair-only" not in sys.argv:
        build_highpoly_gear()
        build_undertaker_boots()
    print("\nHIGHPOLY_HAIR_AND_GEAR_DONE")


if __name__ == "__main__":
    main()
