import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { vi } from "vitest";

/** An empty database and localStorage holding `legacy`. Returns the localStorage contents. */
export function freshSaves(legacy: Record<string, string> = {}): Map<string, string> {
  const store = new Map(Object.entries(legacy));
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  return store;
}

/** Make every write fail as a full disk would. */
export function refuseWrites() {
  return vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
}
