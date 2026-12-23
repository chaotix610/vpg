import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HdModelIndex } from "@/content/characterCatalog";
import { readGlbMeshes, type GlbMeshData } from "@/content/glbReader";
import { ROOT, manifest } from "./creatorFiles";

/**
 * Pictures of arms and legs go round the limb once, with the front at column 16 of 32: laces, shin
 * pads and knee caps are drawn there. scripts/turn-limb-pictures.py puts the extracted meshes right.
 */

const CREATOR = path.join(ROOT, "public/assets/characters/creator");
const hdIndex = JSON.parse(readFileSync(path.join(CREATOR, "hd-models.json"), "utf8")) as HdModelIndex;
const files = new Map<string, ReturnType<typeof readGlbMeshes>>();
const part = ({ src, node }: { src: string; node: string }): GlbMeshData => {
  let file = files.get(src);
  if (!file) files.set(src, (file = readGlbMeshes(new Uint8Array(readFileSync(path.join(CREATOR, src))))));
  return file.get(node)!;
};

const COLUMNS = 32;
const FRONT = 16;
const LIMB = /^(left|right)_(upper_leg|lower_leg|upper_arm|forearm)$/;
const limbs = Object.entries(manifest.models).filter(([, { node }]) => LIMB.test(node));

/** The column of the picture that faces forward, averaged over the triangles that do. */
function frontColumn({ positions: p, uvs, indices }: GlbMeshData): number {
  let [x, y] = [0, 0];
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
    const side = (to: number, axis: number) => p[to * 3 + axis] - p[a * 3 + axis];
    const normal = [
      side(b, 1) * side(c, 2) - side(b, 2) * side(c, 1),
      side(b, 2) * side(c, 0) - side(b, 0) * side(c, 2),
      side(b, 0) * side(c, 1) - side(b, 1) * side(c, 0),
    ];
    const area = Math.hypot(...normal);
    if (!area || normal[2] <= 0) continue;
    const share = area * (normal[2] / area) ** 4;
    const angle = (((uvs![a * 2] + uvs![b * 2] + uvs![c * 2]) / 3) * 2 * Math.PI) / COLUMNS;
    x += share * Math.cos(angle);
    y += share * Math.sin(angle);
  }
  return ((Math.atan2(y, x) / (2 * Math.PI)) * COLUMNS + COLUMNS) % COLUMNS;
}

describe("pictures of arms and legs", () => {
  it.each([
    { name: "classic", models: manifest.models },
    { name: "HD", models: hdIndex.models },
  ])("$name parts show the front of the picture in front", ({ models }) => {
    expect(limbs.length).toBeGreaterThan(500);
    const turned = limbs.flatMap(([model, { src, node }]) => {
      const column = frontColumn(part(models[model]));
      return Math.abs(column - FRONT) < 7 ? [] : [`${src} ${node}: ${column.toFixed(1)}`];
    });
    expect(turned).toEqual([]);
  });
});
