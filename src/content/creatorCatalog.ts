import { FIGHTING_STYLE_NAMES } from "./characterMenus";
import { WEAPON_LIST, type PartAssets, type PartFolders } from "./creatorPartAssets";
import {
  heightText,
  weightText,
  type CostumeFieldValue,
  type WrestlerCostume,
  type WrestlerDocument,
  type WrestlerSummary,
} from "./characterLook";

/**
 * The Character Creator's editable catalog (`data/creator/`) and roster
 * (`data/roster/`), and the adapter between roster wrestler files and the
 * numeric `WrestlerDocument` that the look rules and renderer work on.
 *
 * Pure: the data is passed in, so Node tests use it exactly as the app does
 * (`creatorData.ts` loads the files for the app).
 */

export type Frame = "male" | "female";
export type ColourListId = "skin" | "hair" | "costume";

export interface CatalogItemFile {
  readonly id: string;
  readonly label: string;
  readonly pack: number;
  readonly frame?: Frame;
  readonly hidden?: boolean;
  readonly custom?: true;
  /**
   * A sculpted head, hairstyle or beard: its key in `sculpted/heads.json` (`bald` for no hair).
   * For a build: a sculpted body, by its key in `sculpted/bodies.json`.
   * Offered by the HD creator only; elsewhere the item looks like its `pack`.
   */
  readonly hd?: string;
  readonly subcategory?: string;
  readonly assets?: PartAssets;
}

export interface PartListFile {
  readonly $schema?: string;
  readonly label: string;
  readonly none?: true;
  readonly items: readonly CatalogItemFile[];
}

export type ColoursFile = Readonly<Record<ColourListId, readonly CatalogItemFile[]>>;

export interface LayoutPart {
  readonly key: string;
  readonly field: string;
  readonly list?: string;
  readonly colourFields?: readonly string[];
  readonly colourList?: ColourListId;
}

export interface CostumeLayoutFile {
  readonly parts: readonly LayoutPart[];
}

export type CostumePartValue = string | { readonly item: string; readonly colours: readonly string[] };
export type RosterCostume = Readonly<Record<string, CostumePartValue>>;

export interface Ratings {
  readonly head: number;
  readonly body: number;
  readonly arms: number;
  readonly legs: number;
  readonly flying: number;
}

export interface RosterWrestlerFile {
  readonly $schema?: string;
  readonly name: string;
  readonly shortName: string;
  readonly ringName?: string;
  readonly height: number | string;
  readonly weight: number | string;
  readonly style: string;
  readonly attributes: {
    readonly speed: number;
    readonly weapon?: number;
    readonly weaponPart?: string;
    readonly attack: Ratings;
    readonly defence: Ratings;
  };
  readonly partner?: string;
  readonly rivals?: readonly string[];
  readonly costumes: readonly RosterCostume[];
  /** move_id from data/combat/MOVES.json by slot number (1–291); empty slots are left out. */
  readonly moves?: Readonly<Record<string, string>>;
}

export interface RosterFile {
  readonly template: string;
  readonly wrestlers: readonly string[];
}

export const WRESTLER_SCHEMA = "../../../schemas/roster-wrestler.schema.json";

/** Height and weight classes, by the raw value the look rules use. */
const HEIGHT_CLASS_IDS: Readonly<Record<number, string>> = { 36: "short", 37: "medium", 38: "tall", 39: "tall-shown-fake" };
const WEIGHT_CLASS_IDS: Readonly<Record<number, string>> = {
  500: "light-heavy",
  501: "heavy",
  502: "super-heavy",
  503: "400-lb-shown-fake",
};
const HEIGHT_INCHES_AT_ZERO = 60;
const WEIGHT_POUNDS_AT_ZERO = 100;

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const STYLE_IDS = FIGHTING_STYLE_NAMES.map(slug);

const rawOf = (value: number | string, classes: Readonly<Record<number, string>>, offset: number, what: string): number => {
  if (typeof value === "number") return value - offset;
  const entry = Object.entries(classes).find(([, id]) => id === value);
  if (!entry) throw new Error(`Unknown ${what} "${value}"`);
  return Number(entry[0]);
};

const sizeOf = (raw: number, classes: Readonly<Record<number, string>>, offset: number): number | string =>
  classes[raw] ?? raw + offset;

// ------------------------------------------------------------------ catalog

export interface CatalogOption {
  readonly value: number;
  readonly id: string;
  readonly label: string;
  readonly hidden: boolean;
  readonly frame?: Frame;
  readonly custom?: true;
  readonly hd?: string;
  readonly subcategory?: string;
  readonly assets?: PartAssets;
}

/** A part list or colour palette: its options in menu order, looked up by value or id. */
export interface CatalogChoices {
  readonly label: string;
  /** The part can be left off: value 0 is None and is not one of the options. */
  readonly none: boolean;
  readonly options: readonly CatalogOption[];
  readonly byValue: ReadonlyMap<number, CatalogOption>;
  readonly byId: ReadonlyMap<string, CatalogOption>;
}

function choices(label: string, none: boolean, items: readonly CatalogItemFile[]): CatalogChoices {
  const options = items.map((item) => ({
    value: item.pack,
    id: item.id,
    label: item.label,
    hidden: Boolean(item.hidden),
    frame: item.frame,
    custom: item.custom,
    hd: item.hd,
    subcategory: item.subcategory,
    assets: item.assets,
  }));
  return {
    label,
    none,
    options,
    byValue: new Map(options.filter((option) => !option.custom).map((option) => [option.value, option])),
    byId: new Map(options.map((option) => [option.id, option])),
  };
}

export class CreatorCatalog {
  readonly layout: readonly LayoutPart[];
  readonly lists: ReadonlyMap<string, CatalogChoices>;
  readonly colours: Readonly<Record<ColourListId, CatalogChoices>>;
  /** The choices each look field takes its value from, by manifest field name. */
  readonly byField: ReadonlyMap<string, CatalogChoices>;

  constructor(
    layout: CostumeLayoutFile,
    lists: Readonly<Record<string, PartListFile>>,
    colours: ColoursFile,
    readonly folders: PartFolders = {},
  ) {
    this.layout = layout.parts;
    this.lists = new Map(Object.entries(lists).map(([id, list]) => [id, choices(list.label, Boolean(list.none), list.items)]));
    this.colours = {
      skin: choices("Skin colours", false, colours.skin),
      hair: choices("Hair colours", false, colours.hair),
      costume: choices("Costume colours", false, colours.costume),
    };
    const byField = new Map<string, CatalogChoices>();
    for (const part of this.layout) {
      const list = part.list ? this.lists.get(part.list) : undefined;
      const palette = part.colourList ? this.colours[part.colourList] : undefined;
      const own = list ?? palette;
      if (own) byField.set(part.field, own);
      for (const name of part.colourFields ?? []) if (palette) byField.set(name, palette);
    }
    this.byField = byField;
  }

  weapon(value: number, id?: string): CatalogOption | undefined {
    const choices = this.lists.get(WEAPON_LIST);
    const custom = id && choices?.byId.get(id);
    return custom && custom.value === value ? custom : choices?.byValue.get(value);
  }

  private partChoices(part: LayoutPart): { item: CatalogChoices; colours?: CatalogChoices } {
    const palette = part.colourList ? this.colours[part.colourList] : undefined;
    const list = part.list ? this.lists.get(part.list) : palette;
    if (!list) throw new Error(`The costume layout names a missing list for ${part.key}`);
    return { item: list, colours: part.list ? palette : undefined };
  }

  /** The look field values one roster costume sets. Unknown ids throw. */
  costumeValues(costume: RosterCostume): Record<string, number> {
    const values: Record<string, number> = {};
    const known = new Set(this.layout.map((part) => part.key));
    for (const key of Object.keys(costume)) if (!known.has(key)) throw new Error(`Unknown costume part "${key}"`);
    for (const part of this.layout) {
      const lists = this.partChoices(part);
      const value = costume[part.key];
      const itemId = value === undefined ? undefined : typeof value === "string" ? value : value.item;
      let pack = 0;
      if (itemId !== undefined) {
        const option = lists.item.byId.get(itemId);
        if (!option) throw new Error(`Unknown ${part.key} "${itemId}"`);
        pack = option.value;
      }
      values[part.field] = pack;
      const chosen = value !== undefined && typeof value !== "string" ? value.colours : [];
      (part.colourFields ?? []).forEach((name, index) => {
        const colourId = chosen[index];
        const option = colourId === undefined ? undefined : lists.colours?.byId.get(colourId);
        if (colourId !== undefined && !option) throw new Error(`Unknown ${part.key} colour "${colourId}"`);
        values[name] = option?.value ?? 0;
      });
    }
    return values;
  }

  /** Writes look field values as a roster costume: ids, with None parts and trailing drawn colours left out. */
  costumeOf(values: Readonly<Record<string, number>>, fields?: WrestlerCostume["fields"]): Record<string, CostumePartValue> {
    const out: Record<string, CostumePartValue> = {};
    for (const part of this.layout) {
      const lists = this.partChoices(part);
      const value = values[part.field] ?? 0;
      if (lists.item.none && value === 0) continue;
      const itemId = fields?.[part.field]?.partId;
      const selected = itemId ? lists.item.byId.get(itemId) : undefined;
      const option = selected?.value === value ? selected : lists.item.byValue.get(value);
      if (!option) throw new Error(`No ${part.key} has value ${value}`);
      const colours = (part.colourFields ?? []).map((name) => values[name] ?? 0);
      if (part.colourList === "costume") while (colours.length && colours[colours.length - 1] === 0) colours.pop();
      if (!colours.length) {
        out[part.key] = option.id;
        continue;
      }
      out[part.key] = {
        item: option.id,
        colours: colours.map((colour) => {
          const entry = lists.colours?.byValue.get(colour);
          if (!entry) throw new Error(`No ${part.key} colour has value ${colour}`);
          return entry.id;
        }),
      };
    }
    return out;
  }
}

// ------------------------------------------------------------------ wrestlers

/**
 * Builds the editor's numeric document from a roster file. `nameOf` turns
 * partner and rival ids into the names the editor shows; unknown ones are kept as written.
 */
export function expandWrestler(
  id: string,
  file: RosterWrestlerFile,
  catalog: CreatorCatalog,
  nameOf: (id: string) => string | undefined = () => undefined,
): WrestlerDocument {
  const heightRaw = rawOf(file.height, HEIGHT_CLASS_IDS, HEIGHT_INCHES_AT_ZERO, "height");
  const weightRaw = rawOf(file.weight, WEIGHT_CLASS_IDS, WEIGHT_POUNDS_AT_ZERO, "weight");
  const styleIndex = STYLE_IDS.indexOf(file.style);
  if (styleIndex < 0) throw new Error(`Unknown style "${file.style}"`);
  const a = file.attributes;
  const costumes: WrestlerCostume[] = file.costumes.map((costume) => {
    const fields: Record<string, CostumeFieldValue> = {};
    for (const [name, value] of Object.entries(catalog.costumeValues(costume))) {
      fields[name] = { label: name, group: "", value };
    }
    for (const part of catalog.layout) {
      const selected = costume[part.key];
      const id = typeof selected === "string" ? selected : selected?.item;
      if (id && catalog.byField.get(part.field)?.byId.get(id)?.custom) fields[part.field].partId = id;
    }
    return { fields };
  });
  return {
    id,
    rosterIndex: null,
    profile: {
      fullName: file.name,
      shortName: file.shortName,
      ringName: file.ringName ?? null,
      height: heightText(heightRaw),
      weight: weightText(weightRaw),
      heightRaw,
      weightRaw,
      attributes: {
        speed: a.speed,
        specificWeapon: a.weapon ?? 0,
        ...(a.weaponPart && catalog.weapon(a.weapon ?? 0, a.weaponPart)?.custom ? { weaponPart: a.weaponPart } : {}),
        attack: { ...a.attack },
        defence: { ...a.defence },
      },
      style: { index: styleIndex, name: FIGHTING_STYLE_NAMES[styleIndex] },
      partner: file.partner ? (nameOf(file.partner) ?? file.partner) : null,
      rivals: (file.rivals ?? []).map((rival) => nameOf(rival) ?? rival),
    },
    look: { costumes },
    ...(file.moves ? { moves: { ...file.moves } } : {}),
  };
}

const ratings = (r: Ratings): Ratings => ({ head: r.head, body: r.body, arms: r.arms, legs: r.legs, flying: r.flying });

/**
 * Writes an editor document as a roster file. `values` gives each costume's
 * look field values (use `CharacterLookBook.record` so they are in range);
 * `idOf` turns partner and rival names into roster ids, keeping unknown names as written.
 */
export function compactWrestler(
  doc: WrestlerDocument,
  catalog: CreatorCatalog,
  values: (costume: WrestlerCostume) => Readonly<Record<string, number>>,
  idOf: (name: string) => string | undefined = () => undefined,
): RosterWrestlerFile {
  const p = doc.profile;
  const a = p.attributes;
  const partner = p.partner ? (idOf(p.partner) ?? p.partner) : undefined;
  const rivals = (p.rivals ?? []).filter(Boolean).map((rival) => idOf(rival) ?? rival);
  return {
    $schema: WRESTLER_SCHEMA,
    name: p.fullName,
    shortName: p.shortName ?? "",
    ...(p.ringName ? { ringName: p.ringName } : {}),
    height: sizeOf(Number(p.heightRaw ?? 13), HEIGHT_CLASS_IDS, HEIGHT_INCHES_AT_ZERO),
    weight: sizeOf(Number(p.weightRaw ?? 140), WEIGHT_CLASS_IDS, WEIGHT_POUNDS_AT_ZERO),
    style: STYLE_IDS[p.style?.index ?? 0] ?? STYLE_IDS[0],
    attributes: {
      speed: a.speed,
      weapon: a.specificWeapon ?? 0,
      ...(a.weaponPart && catalog.weapon(a.specificWeapon ?? 0, a.weaponPart)?.custom ? { weaponPart: a.weaponPart } : {}),
      attack: ratings(a.attack),
      defence: ratings(a.defence),
    },
    ...(partner ? { partner } : {}),
    ...(rivals.length ? { rivals } : {}),
    costumes: doc.look.costumes.map((costume) => catalog.costumeOf(values(costume), costume.fields)),
    ...(doc.moves && Object.keys(doc.moves).length ? { moves: { ...doc.moves } } : {}),
  };
}

/** The roster screen entry for a roster file, without expanding it. */
export function summaryOf(id: string, file: RosterWrestlerFile, catalog: CreatorCatalog): WrestlerSummary {
  return {
    id,
    rosterIndex: null,
    fullName: file.name || id,
    shortName: file.shortName,
    ringName: file.ringName ?? null,
    heightRaw: rawOf(file.height, HEIGHT_CLASS_IDS, HEIGHT_INCHES_AT_ZERO, "height"),
    weightRaw: rawOf(file.weight, WEIGHT_CLASS_IDS, WEIGHT_POUNDS_AT_ZERO, "weight"),
    costumeCount: file.costumes.length,
    bodyTypes: [...new Set(file.costumes.map((costume) => catalog.costumeValues(costume).body_type ?? 0))],
  };
}

/** Whether pasted JSON looks like a roster wrestler file (rather than an older full document). */
export function isRosterWrestlerFile(value: unknown): value is RosterWrestlerFile {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.name === "string" &&
    !("profile" in record) &&
    Array.isArray(record.costumes) &&
    record.costumes.length > 0 &&
    record.costumes.every((costume) => typeof costume === "object" && costume !== null && !Array.isArray(costume))
  );
}

/**
 * Formats JSON as the data files are written: one key per line, with small
 * flat objects and arrays kept on one line, so a downloaded wrestler can be
 * dropped into `data/roster/wrestlers/` and diffs cleanly.
 */
export function prettyJson(value: unknown): string {
  const isLeaf = (v: unknown) => v === null || typeof v !== "object";
  const flat = (v: unknown): boolean =>
    isLeaf(v) ||
    Object.values(v as object).every((child) => isLeaf(child) || (Array.isArray(child) && child.every(isLeaf)));
  const inline = (v: unknown): string => {
    if (isLeaf(v)) return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(inline).join(", ")}]`;
    const entries = Object.entries(v as object).map(([key, child]) => `${JSON.stringify(key)}: ${inline(child)}`);
    return entries.length ? `{ ${entries.join(", ")} }` : "{}";
  };
  const print = (v: unknown, indent: string): string => {
    if (flat(v) && inline(v).length + indent.length <= 110) return inline(v);
    const inner = `${indent}  `;
    if (Array.isArray(v)) return `[\n${v.map((child) => inner + print(child, inner)).join(",\n")}\n${indent}]`;
    const entries = Object.entries(v as object)
      .filter(([, child]) => child !== undefined)
      .map(([key, child]) => `${inner}${JSON.stringify(key)}: ${print(child, inner)}`);
    return `{\n${entries.join(",\n")}\n${indent}}`;
  };
  return `${print(value, "")}\n`;
}
