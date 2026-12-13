import colours from "#data/creator/colours.json";
import layout from "#data/creator/costume-layout.json";
import roster from "#data/roster/roster.json";
import {
  CreatorCatalog,
  type ColoursFile,
  type CostumeLayoutFile,
  type PartListFile,
  type RosterFile,
  type RosterWrestlerFile,
} from "./creatorCatalog";

/**
 * The Character Creator catalog and roster from `data/creator/` and
 * `data/roster/`, bundled into this module's chunk. Import it dynamically
 * (see `characterCatalog.ts`) so it loads only with the editor or viewer.
 */

const fileId = (file: string): string => file.split("/").pop()?.replace(/\.json$/i, "") ?? file;

const partModules = import.meta.glob("../../data/creator/parts/*.json", {
  eager: true,
  import: "default",
}) as Record<string, PartListFile>;

const wrestlerModules = import.meta.glob("../../data/roster/wrestlers/*.json", {
  eager: true,
  import: "default",
}) as Record<string, RosterWrestlerFile>;

export const creatorCatalog = new CreatorCatalog(
  layout as unknown as CostumeLayoutFile,
  Object.fromEntries(Object.entries(partModules).map(([file, list]) => [fileId(file), list])),
  colours as unknown as ColoursFile,
);

export const rosterFile: RosterFile = roster;

/** Roster wrestler files by id (the file name). */
export const rosterWrestlers: ReadonlyMap<string, RosterWrestlerFile> = new Map(
  Object.entries(wrestlerModules).map(([file, wrestler]) => [fileId(file), wrestler]),
);
