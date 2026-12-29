/**
 * Multi-year attire texture-transfer matcher for HD Character Creator 2.
 *
 * When a wrestler selects one of their own alternate-year attires (e.g. 2009
 * Undertaker attire on 2010 Undertaker, 2009 Cena on 2010 Cena, 2009 Triple H
 * on 2010 Triple H, etc.) whose clothing meshes share the same 3D layout & UVs
 * as their newest 2010 body mesh, we swap ONLY the clothing textures directly
 * onto the 2010 mesh instead of overlaying duplicate geometry.
 *
 * Skin/body/arm/hand/tattoo materials are NEVER transferred — only clothing!
 */

import type { Vpg2ParsedPiece, Vpg2Primitive } from "./creator2Rig";
import { classifyRosterBodyMaterial } from "./creator2UnifiedMesh";

export interface AttireTextureTransferPlan {
  mode: "texture-transfer";
  /** Map from target body material name -> source attire material name. */
  materialMap: ReadonlyMap<string, string>;
}

export interface AttireMeshOverlayPlan {
  mode: "mesh-overlay";
}

export type AttireTransferPlan = AttireTextureTransferPlan | AttireMeshOverlayPlan;

interface PrimStats {
  matName: string;
  cls: "clothing" | "masked-clothing" | "skin";
  verts: number;
  cx: number;
  cy: number;
  cz: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

function normalizeClothingStem(matName: string): string {
  return matName
    .toLowerCase()
    .replace(/^_+/, "")
    .replace(/_?\d+$/, "")
    .replace(/_+$/, "")
    .replace(/^(hiji|wlbow|elb)$/, "elbow")
    .replace(/^(shose|shoes?|kutu)$/, "boot")
    .replace(/^hiza$/, "knee")
    .replace(/^(tekubi|teku)$/, "wrist")
    .replace(/^zubon$/, "pants");
}

function isLikelyClothingPrim(matName: string, p: Vpg2Primitive, hipY: number): boolean {
  const cls = classifyRosterBodyMaterial(matName);
  if (cls === "clothing") return true;
  if (cls === "skin") {
    // Some wrestlers (Edge, Morrison, Shawn, Vince) name tights/trousers `leg`, `leg_L`, `Leg3`
    if (/^leg(_?[lr])?\d*$/i.test(matName)) {
      let minY = Infinity, maxY = -Infinity;
      for (let i = 1; i < p.positions.length; i += 3) {
        if (p.positions[i] < minY) minY = p.positions[i];
        if (p.positions[i] > maxY) maxY = p.positions[i];
      }
      // Full-length trousers/tights span > 5.0 units vertically (calf-to-waist), whereas bare shins are shorter
      return maxY - minY > 4.2 && minY < hipY * 0.4;
    }
    return false;
  }
  // `masked-clothing`: allow generic `Material*` on SvR 2009/2010 only when NOT bare hands/arms/torso
  if (/^Material/i.test(matName)) {
    let minY = Infinity, maxY = -Infinity, maxAbsX = 0;
    for (let i = 0; i < p.positions.length; i += 3) {
      const ax = Math.abs(p.positions[i]);
      const y = p.positions[i + 1];
      if (ax > maxAbsX) maxAbsX = ax;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    // Exclude hands/arms reaching past forearm (> 5.5) and bare upper chest without lower garments
    if (maxAbsX > 5.2 && minY > hipY) return false;
    // Allow boots, knee pads, trunks, tights, trousers, waistbands, belts, wrist wraps
    return minY < hipY + 1.5;
  }
  return false;
}

function computePrimStats(src: Vpg2ParsedPiece): PrimStats[] {
  const hipY = src.joints.thigh_l && src.joints.thigh_r
    ? (src.joints.thigh_l[1] + src.joints.thigh_r[1]) * 0.5
    : 9.6;
  const mats = src.glb.j.materials;
  const out: PrimStats[] = [];
  for (const p of src.prims) {
    const matName = mats[p.material]?.name ?? "";
    const v = p.positions;
    const nv = v.length / 3;
    if (!nv) continue;
    let cx = 0, cy = 0, cz = 0;
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      cx += x; cy += y; cz += z;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    out.push({
      matName,
      cls: isLikelyClothingPrim(matName, p, hipY) ? "clothing" : "skin",
      verts: nv,
      cx: cx / nv,
      cy: cy / nv,
      cz: cz / nv,
      minX, maxX, minY, maxY, minZ, maxZ,
    });
  }
  return out;
}

function boxIoU(a: PrimStats, b: PrimStats): number {
  const ix = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX));
  const iy = Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
  const iz = Math.max(0, Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ));
  const inter = ix * iy * iz;
  if (inter <= 0) return 0;
  const volA = Math.max(1e-4, (a.maxX - a.minX) * (a.maxY - a.minY) * (a.maxZ - a.minZ));
  const volB = Math.max(1e-4, (b.maxX - b.minX) * (b.maxY - b.minY) * (b.maxZ - b.minZ));
  return inter / (volA + volB - inter);
}

/**
 * Determine whether `attireSrc` (e.g. `2009_Taker_B`) can transfer its clothing
 * textures directly onto `targetBodySrc` (e.g. `2010_Taker_B`) without overlaying
 * any extra geometry.
 *
 * Only enabled when `sameCharacter` is true and both bodies share compatible
 * per-part clothing meshes (SvR 2009 ↔ SvR 2010).
 */
export function planAttireTransfer(
  targetBodySrc: Vpg2ParsedPiece,
  attireSrc: Vpg2ParsedPiece,
  sameCharacter: boolean,
): AttireTransferPlan {
  if (!sameCharacter) return { mode: "mesh-overlay" };

  // SvR 2008 uses region-merged `*_MT` UV atlases which don't share 2010's per-part UVs
  const srcIs2008 = attireSrc.glb.j.materials.some((m) => /_mt$/i.test(m.name ?? ""));
  const dstIs2008 = targetBodySrc.glb.j.materials.some((m) => /_mt$/i.test(m.name ?? ""));
  if (srcIs2008 !== dstIs2008) return { mode: "mesh-overlay" };

  const targetCloth = computePrimStats(targetBodySrc).filter((s) => s.cls === "clothing");
  const attireCloth = computePrimStats(attireSrc).filter((s) => s.cls === "clothing");
  if (!targetCloth.length || !attireCloth.length) return { mode: "mesh-overlay" };

  const map = new Map<string, string>();
  const usedAttire = new Set<string>();

  // Pass 1: Exact material name match (preserves distinct slots like `tights` vs `tights_2`, `Wrist` vs `Wrist_02`)
  for (const t of targetCloth) {
    if (map.has(t.matName)) continue;
    const exact = attireCloth.find((a) => !usedAttire.has(a.matName) && a.matName === t.matName);
    if (exact) {
      map.set(t.matName, exact.matName);
      usedAttire.add(exact.matName);
    }
  }

  // Pass 2: Normalized clothing stem match (e.g. `elbow` <= `Hiji`, `boot2` <= `boot1`, `Zubon1` <= `Zubon`)
  for (const t of targetCloth) {
    if (map.has(t.matName)) continue;
    const tStem = normalizeClothingStem(t.matName);
    if (!tStem || tStem === "material") continue;
    let best: PrimStats | null = null;
    let bestScore = -Infinity;
    for (const a of attireCloth) {
      if (usedAttire.has(a.matName)) continue;
      if (normalizeClothingStem(a.matName) !== tStem) continue;
      const d = Math.hypot(t.cx - a.cx, t.cy - a.cy, t.cz - a.cz);
      const score = boxIoU(t, a) * 2 - d * 0.15;
      if (score > bestScore) {
        bestScore = score;
        best = a;
      }
    }
    if (best) {
      map.set(t.matName, best.matName);
      usedAttire.add(best.matName);
    }
  }

  // Pass 3: 3D spatial & vertex-count match for generic `Material*` primitives (e.g. Shawn 2009, Cody, Vickie, Taker boots)
  for (const t of targetCloth) {
    if (map.has(t.matName)) continue;
    let best: PrimStats | null = null;
    let bestScore = 0.45;
    for (const a of attireCloth) {
      if (usedAttire.has(a.matName)) continue;
      const iou = boxIoU(t, a);
      const d = Math.hypot(t.cx - a.cx, t.cy - a.cy, t.cz - a.cz);
      const vRatio = Math.min(t.verts, a.verts) / Math.max(t.verts, a.verts);
      const score = iou * 0.7 + vRatio * 0.3 - d * 0.08;
      if (iou >= 0.35 && d < 1.8 && score > bestScore) {
        bestScore = score;
        best = a;
      }
    }
    if (best) {
      map.set(t.matName, best.matName);
      usedAttire.add(best.matName);
    }
  }

  // Require strong clothing match coverage so we only use texture-transfer when the meshes truly match
  const coverage = map.size / targetCloth.length;
  if (map.size >= 2 && coverage >= 0.55) {
    return { mode: "texture-transfer", materialMap: map };
  }
  return { mode: "mesh-overlay" };
}
