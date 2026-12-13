import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { CharacterManifest, WrestlerDocument } from "@/content/characterLook";
import {
  CreatorCatalog,
  expandWrestler,
  type ColoursFile,
  type CostumeLayoutFile,
  type PartListFile,
  type RosterFile,
  type RosterWrestlerFile,
} from "@/content/creatorCatalog";

/** Reads the Character Creator's data files from disk, as creatorData.ts bundles them for the app. */

export const ROOT = path.resolve(import.meta.dirname, "../../..");
const readJson = <T>(file: string): T => JSON.parse(readFileSync(path.join(ROOT, file), "utf8")) as T;

export const manifest = readJson<CharacterManifest>("public/assets/characters/creator/manifest.json");

const partsDir = "data/creator/parts";
const layout = readJson<CostumeLayoutFile>("data/creator/costume-layout.json");
const colours = readJson<ColoursFile>("data/creator/colours.json");
const partLists = (): Record<string, PartListFile> =>
  Object.fromEntries(
    readdirSync(path.join(ROOT, partsDir)).map((name) => [name.replace(/\.json$/, ""), readJson<PartListFile>(`${partsDir}/${name}`)]),
  );

export const catalog = new CreatorCatalog(layout, partLists(), colours);

/** A catalog built from edited copies of the part lists. */
export function catalogWith(edit: (lists: Record<string, { label: string; none?: true; items: Record<string, unknown>[] }>) => void) {
  const lists = structuredClone(partLists()) as unknown as Parameters<typeof edit>[0];
  edit(lists);
  return new CreatorCatalog(layout, lists as unknown as Record<string, PartListFile>, colours);
}

export const roster = readJson<RosterFile>("data/roster/roster.json");
export const wrestlerFileText = (id: string): string =>
  readFileSync(path.join(ROOT, "data/roster/wrestlers", `${id}.json`), "utf8");
export const wrestlerFile = (id: string): RosterWrestlerFile => JSON.parse(wrestlerFileText(id)) as RosterWrestlerFile;

const nameOf = (id: string) => (roster.wrestlers.includes(id) ? wrestlerFile(id).name : undefined);
export const idOf = (name: string) => roster.wrestlers.find((id) => wrestlerFile(id).name === name);

export const loadWrestler = (id: string): WrestlerDocument => expandWrestler(id, wrestlerFile(id), catalog, nameOf);
