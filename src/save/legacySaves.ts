/**
 * Player work from before the database, when each kind of save was one
 * localStorage value. Read once to fill the database and then left in place as
 * a fallback copy. Entries nobody can read any more come along unchanged.
 */

export type Collection = "creator2" | "arenas" | "drafts" | "characters" | "characterEdits" | "characterLog";

export interface PlayerRecord {
  collection: Collection;
  id: string;
  /** List position, lowest first. */
  order: number;
  value: unknown;
}

export const LEGACY_KEYS = {
  creator2: "vpg.creator2.mine",
  arenas: "vpg-arenas",
  draft: "vpg-arena-draft",
  characters: "vpg-characters",
} as const;

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One record per list entry, under its own id where that is usable and free. */
function fromList(collection: Collection, list: readonly unknown[]): PlayerRecord[] {
  const own = list.map((entry) => (isRecord(entry) && typeof entry.id === "string" ? entry.id : ""));
  const used = new Set<string>();
  return list.map((value, order) => {
    let id = own[order];
    if (!id || used.has(id)) {
      let n = order;
      do id = `saved-${n++}`;
      while (own.includes(id) || used.has(id));
    }
    used.add(id);
    return { collection, id, order, value };
  });
}

const damaged = (collection: Collection, text: string): PlayerRecord =>
  ({ collection, id: "damaged", order: 0, value: { name: "Damaged saves", damaged: text } });

export function legacyRecords(read: (key: string) => string | null): PlayerRecord[] {
  const load = (key: string, collection: Collection, convert: (value: unknown) => PlayerRecord[] | null): PlayerRecord[] => {
    const text = read(key);
    if (text === null) return [];
    try {
      return convert(JSON.parse(text)) ?? [damaged(collection, text)];
    } catch {
      return [damaged(collection, text)];
    }
  };
  return [
    ...load(LEGACY_KEYS.creator2, "creator2", (v) => (Array.isArray(v) ? fromList("creator2", v) : null)),
    ...load(LEGACY_KEYS.arenas, "arenas", (v) =>
      isRecord(v) && v.version === 1 && Array.isArray(v.arenas) ? fromList("arenas", v.arenas) : null),
    ...load(LEGACY_KEYS.draft, "drafts", (v) => [{ collection: "drafts", id: "arena", order: 0, value: v }]),
    ...load(LEGACY_KEYS.characters, "characters", (v) => {
      if (!isRecord(v) || v.version !== 1) return null;
      const edits = isRecord(v.edited) ? Object.entries(v.edited) : [];
      return [
        ...fromList("characters", Array.isArray(v.created) ? v.created : []),
        ...edits.map(([id, value], order): PlayerRecord => ({ collection: "characterEdits", id, order, value })),
        ...(Array.isArray(v.changes) ? [{ collection: "characterLog" as const, id: "log", order: 0, value: v.changes }] : []),
      ];
    }),
  ];
}
