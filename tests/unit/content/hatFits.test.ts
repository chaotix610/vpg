import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HdModelIndex } from "@/content/characterCatalog";
import { CharacterLookBook } from "@/content/characterLook";
import { readGlbMeshes, type GlbMeshData } from "@/content/glbReader";
import { CharacterComposer } from "@/render/character/CharacterComposer";
import { ROOT, loadWrestler, manifest } from "./creatorFiles";

/** The hats, and the heads and faces under them, that scripts/build-hat-fits.py fits to men and women. */

const CREATOR = path.join(ROOT, "public/assets/characters/creator");
const hdIndex = JSON.parse(readFileSync(path.join(CREATOR, "hd-models.json"), "utf8")) as HdModelIndex;
const files = new Map<string, ReturnType<typeof readGlbMeshes>>();
const part = ({ src, node }: { src: string; node: string }): GlbMeshData => {
  let file = files.get(src);
  if (!file) files.set(src, (file = readGlbMeshes(new Uint8Array(readFileSync(path.join(CREATOR, src))))));
  return file.get(node)!;
};
const classic = (model: number) => part(manifest.models[String(model)]);

const HATS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const WEARERS = [
  { sex: "male", id: "the-rock" },
  { sex: "female", id: "trish-stratus" },
] as const;

/** Every head shape and hairstyle of a sex under every hat: the models of hat, head and face. */
const worn = WEARERS.flatMap(({ sex, id }) => {
  const book = new CharacterLookBook(manifest);
  return Object.entries(manifest.tables.head.lists[sex]).flatMap(([shape, hairs]) =>
    Object.keys(hairs).flatMap((hair) =>
      HATS.map((hat) => {
        const costume = book.normalise(structuredClone(loadWrestler(id).look.costumes[0]));
        for (const [field, value] of [["head_shape", Number(shape)], ["hair_type", Number(hair)], ["hats_caps", hat]] as const) {
          book.setValue(costume, field, value);
        }
        const models = new Map(book.recipe(costume).dressed.map((entry) => [entry.slot, entry.model]));
        return { name: `${sex} shape ${shape} hair ${hair} hat ${hat}`, sex, hat: models.get(21), head: models.get(5), face: models.get(20) };
      }),
    ),
  );
});
const bare = (sex: "male" | "female", which: 0 | 1) => [
  ...new Set(Object.values(manifest.tables.head.lists[sex]).flatMap((hairs) => Object.values(hairs).map((pair) => pair[which]))),
];

/** The points of a part, from a row of its picture on, that another has in the same place: how many, and of these the share that reads the same row. */
function shared(a: GlbMeshData, b: GlbMeshData, from = 0): { share: number; met: number; sameRow: number } {
  let [all, met, same] = [0, 0, 0];
  for (let i = 0; i < a.positions.length / 3; i += 1) {
    if (a.uvs![i * 2 + 1] < from) continue;
    all += 1;
    let [hit, onRow] = [false, false];
    for (let j = 0; j < b.positions.length / 3; j += 1) {
      const far = Math.hypot(...[0, 1, 2].map((k) => a.positions[i * 3 + k] - b.positions[j * 3 + k]));
      if (far > 0.6) continue;
      hit = true;
      onRow ||= Math.abs(a.uvs![i * 2 + 1] - b.uvs![j * 2 + 1]) < 1;
    }
    if (hit) met += 1;
    if (onRow) same += 1;
  }
  return { share: all ? met / all : 0, met, sameRow: met ? same / met : 0 };
}
const faceShare = (model: number, others: number[]) => Math.max(...others.map((other) => shared(classic(model), classic(other), 32).share));

describe("hats on men and women", () => {
  it("leave nobody without a head or face", () => {
    expect(worn.length).toBeGreaterThan(1500);
    expect(worn.filter(({ head, face }) => !head || !face).map(({ name }) => name)).toEqual([]);
    const models = new Set(worn.flatMap(({ hat, head, face }) => [hat, head, face]).filter((model) => !!model));
    expect([...models].filter((model) => !manifest.models[String(model)] || !hdIndex.models[String(model)])).toEqual([]);
  });

  it("go with a face of the wearer's own sex, down to the chin", () => {
    for (const { sex } of WEARERS) {
      const faces = [...new Set(worn.filter((wearer) => wearer.sex === sex).map(({ face }) => face!))];
      const other = sex === "male" ? "female" : "male";
      const wrong = faces.filter((face) => {
        const own = faceShare(face, bare(sex, 1));
        return own < 0.9 || own <= faceShare(face, bare(other, 1));
      });
      expect(wrong, sex).toEqual([]);
    }
  });

  it("go with heads and faces that read the same rows of their picture as bare ones", () => {
    for (const { sex } of WEARERS) {
      const own = worn.filter((wearer) => wearer.sex === sex);
      for (const which of [0, 1] as const) {
        const models = [...new Set(own.map((wearer) => (which ? wearer.face! : wearer.head!)))];
        const misread = models.filter((model) => {
          const others = bare(sex, which).map((other) => shared(classic(model), classic(other)));
          return !others.some(({ met, sameRow }) => met >= 8 && sameRow > 0.7);
        });
        expect(misread, `${sex} ${which ? "faces" : "heads"}`).toEqual([]);
      }
    }
  });

  it("keep the original's size in HD", () => {
    const size = ({ positions }: GlbMeshData, axis: number) => {
      const values = positions.filter((_, i) => i % 3 === axis);
      return Math.max(...values) - Math.min(...values);
    };
    const hats = [...new Set(worn.map(({ hat }) => hat).filter((model) => !!model))] as number[];
    expect(hats.length).toBeGreaterThan(20);
    for (const axis of [0, 1]) {
      const scales = hats.map((model) => size(part(hdIndex.models[String(model)]), axis) / size(classic(model), axis));
      const middle = [...scales].sort((a, b) => a - b)[scales.length >> 1];
      scales.forEach((scale, i) => expect(Math.abs(scale / middle - 1), `hat model ${hats[i]}, axis ${axis}`).toBeLessThan(0.07));
    }
  });

  it("are not painted on a woman's shoulders", async () => {
    const book = new CharacterLookBook(manifest);
    const costume = book.normalise(structuredClone(loadWrestler("trish-stratus").look.costumes[0]));
    const composer = new CharacterComposer(manifest, (src) => Promise.resolve(readFileSync(path.join(CREATOR, src))));
    const head = async (hat: number) => {
      book.setValue(costume, "hats_caps", hat);
      return (await composer.compose(book.recipe(costume).plan)).tiles[5];
    };
    const plain = await head(0);
    const helmet = await head(5);
    const top = 5 * plain.width;
    expect([...helmet.indices.slice(0, top)]).toEqual([...plain.indices.slice(0, top)]);
    expect([...helmet.indices.slice(top)]).not.toEqual([...plain.indices.slice(top)]);
  });
});
