import { legacyRecords, type Collection, type PlayerRecord } from "./legacySaves";

/**
 * The player's work in one IndexedDB database: a record per saved wrestler,
 * arena or draft, and the imported images they share.
 *
 * Everything but the images is read into memory at startup, so screens can list
 * and open saves without waiting. A write only touches the records it names.
 * Records this version cannot open therefore stay as they are, and two tabs only
 * meet when they save the same wrestler or arena.
 */

// VirtualProGrappler-V2 uses `vpg-player-data`, and both may run on one localhost address.
export const DATABASE_NAME = "vpg-saves";
const DATABASE_VERSION = 1;
const OLD_IMAGES = "vpg-images";
const OPEN_TIMEOUT = 4000;

export type { Collection, PlayerRecord } from "./legacySaves";

export interface Change {
  collection: Collection;
  id: string;
  /** Left out to delete the record. */
  value?: unknown;
  /** Put a new record before the others instead of after them. */
  first?: boolean;
}

let db: IDBDatabase | null = null;
let problem = "Saves have not loaded yet.";
let records: PlayerRecord[] = [];
let channel: BroadcastChannel | null = null;
let askedToPersist = false;
const listeners = new Set<(changed: ReadonlySet<Collection> | null) => void>();

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Browser storage request failed."));
  });
}

export function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Browser storage refused the change."));
  });
}

function open(name: string, version: number, upgrade: (db: IDBDatabase) => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("Browser storage is unavailable."));
    let settled = false;
    const fail = (error: unknown) => {
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error("Browser storage did not answer. Close other game tabs and reload.")), OPEN_TIMEOUT);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(name, version);
    } catch (error) {
      return fail(error);
    }
    req.onupgradeneeded = () => {
      if (settled) req.transaction?.abort();
      else upgrade(req.result);
    };
    req.onblocked = () => fail(new Error("Browser storage is in use by an older game tab. Close it and reload."));
    req.onerror = () => fail(req.error ?? new Error("Browser storage could not be opened."));
    req.onsuccess = () => {
      if (settled) return req.result.close();
      settled = true;
      clearTimeout(timer);
      resolve(req.result);
    };
  });
}

/** Images imported before they shared this database. */
async function oldImages(): Promise<unknown[]> {
  const old = await open(OLD_IMAGES, 1, (fresh) => fresh.createObjectStore("images", { keyPath: "id" }));
  try {
    return await request(old.transaction("images").objectStore("images").getAll());
  } finally {
    old.close();
  }
}

function readLegacy(): PlayerRecord[] {
  return legacyRecords((key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  });
}

/** Copy earlier saves in, all or nothing. The originals stay where they were. */
async function moveIn(target: IDBDatabase): Promise<void> {
  if (await request(target.transaction("meta").objectStore("meta").get("save"))) return;
  const images = await oldImages();
  const legacy = readLegacy();
  const tx = target.transaction(["meta", "records", "images"], "readwrite");
  const finished = done(tx);
  const meta = tx.objectStore("meta");
  const check = meta.get("save");
  check.onsuccess = () => {
    // Another tab may have got here first
    if (check.result) return;
    for (const record of legacy) tx.objectStore("records").put(record);
    for (const image of images) tx.objectStore("images").put(image);
    meta.put({ id: newId(), name: "My Save", createdAt: new Date().toISOString() }, "save");
  };
  await finished;
}

async function readAll(): Promise<void> {
  if (!db) return;
  const all: PlayerRecord[] = await request(db.transaction("records").objectStore("records").getAll());
  records = all.sort((a, b) => a.order - b.order);
}

const publish = (changed: ReadonlySet<Collection> | null = null) => listeners.forEach((listener) => listener(changed));

function disconnected(): void {
  db = null;
  problem = "Browser storage was closed. Reload the game to save again.";
}

/** Open the saves. If the browser refuses, earlier saves are still shown but nothing can be stored. */
export async function startPlayerData(): Promise<void> {
  try {
    const opened = await open(DATABASE_NAME, DATABASE_VERSION, (fresh) => {
      fresh.createObjectStore("meta");
      fresh.createObjectStore("records", { keyPath: ["collection", "id"] });
      fresh.createObjectStore("images", { keyPath: "id" });
    });
    try {
      await moveIn(opened);
      db = opened;
      await readAll();
    } catch (error) {
      db = null;
      opened.close();
      throw error;
    }
    opened.onversionchange = () => {
      opened.close();
      disconnected();
    };
    opened.onclose = disconnected;
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(DATABASE_NAME);
      channel.onmessage = () => void readAll().then(() => publish(), () => {});
    }
  } catch (error) {
    problem = reason(error);
    records = readLegacy();
    console.warn(`[vpg] Saves cannot be stored: ${problem}`);
  }
  publish();
}

/** Close the database. For tests; a page closes it by going away. */
export function stopPlayerData(): void {
  db?.close();
  channel?.close();
  db = channel = null;
  records = [];
  listeners.clear();
}

function reason(error: unknown): string {
  if (error instanceof DOMException && error.name === "QuotaExceededError") return "Browser storage is full.";
  return error instanceof Error ? error.message : String(error);
}

export const storageError = (error: unknown): Error => new Error(reason(error), { cause: error });

/** The open database, or an error that says why there is none. */
export function database(): IDBDatabase {
  if (!db) throw new Error(problem);
  return db;
}

export function newId(): string {
  // `randomUUID` is missing on plain http addresses other than localhost
  return globalThis.crypto?.randomUUID?.() ?? `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Called after saves of one kind, or of any, may have changed here or in another tab. Returns the way to stop. */
export function onPlayerData(listener: () => void, collection?: Collection): () => void {
  const heard = (changed: ReadonlySet<Collection> | null) => {
    if (!collection || !changed || changed.has(collection)) listener();
  };
  listeners.add(heard);
  return () => listeners.delete(heard);
}

/** Records in list order. Treat the values as read-only. */
export function recordsOf(collection: Collection): readonly PlayerRecord[] {
  return records.filter((r) => r.collection === collection);
}

/** Tell other tabs, and ask the browser once not to clear the saves when space runs low. */
export function announceChange(): void {
  channel?.postMessage("changed");
  if (askedToPersist) return;
  askedToPersist = true;
  void globalThis.navigator?.storage?.persist?.().catch(() => false);
}

function apply(puts: readonly PlayerRecord[], changes: readonly Change[]): void {
  const touched = new Set(changes.map((c) => `${c.collection}/${c.id}`));
  records = [...records.filter((r) => !touched.has(`${r.collection}/${r.id}`)), ...puts].sort((a, b) => a.order - b.order);
  publish(new Set(changes.map((c) => c.collection)));
}

/**
 * Store or delete records together, or not at all. Rejects with a readable reason.
 *
 * With `optimistic` the game sees the change at once and keeps it for this visit
 * even if it cannot be stored, for editors that save on every keystroke.
 */
export async function commit(changes: readonly Change[], options: { optimistic?: boolean } = {}): Promise<void> {
  const puts = changes
    .filter((c) => c.value !== undefined)
    .map((c, index): PlayerRecord => {
      const list = recordsOf(c.collection);
      const order =
        list.find((r) => r.id === c.id)?.order ??
        (c.first ? (list[0]?.order ?? 0) - 1 - index : (list[list.length - 1]?.order ?? -1) + 1 + index);
      // A plain copy: Vue proxies cannot be stored, and later edits must not reach the saved value
      return { collection: c.collection, id: c.id, order, value: JSON.parse(JSON.stringify(c.value)) };
    });
  if (options.optimistic) apply(puts, changes);
  try {
    const tx = database().transaction("records", "readwrite");
    const finished = done(tx);
    const store = tx.objectStore("records");
    try {
      for (const c of changes) if (c.value === undefined) store.delete([c.collection, c.id]);
      for (const record of puts) store.put(record);
      // Without waiting for the page, which may be closing
      tx.commit?.();
    } catch (error) {
      // Otherwise the changes before the refused one would still be stored
      finished.catch(() => {});
      tx.abort();
      throw error;
    }
    await finished;
  } catch (error) {
    throw storageError(error);
  }
  if (!options.optimistic) apply(puts, changes);
  announceChange();
}
