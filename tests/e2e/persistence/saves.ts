import type { Page } from "@playwright/test";

/** What the save database holds of one kind, in list order. */
export function savedRecords(page: Page, collection: string): Promise<{ id: string; value: Record<string, unknown> }[]> {
  return page.evaluate((kind) => new Promise((resolve, reject) => {
    const open = indexedDB.open("vpg-saves");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const all = open.result.transaction("records").objectStore("records").getAll();
      all.onsuccess = () => {
        open.result.close();
        resolve(all.result.filter((r) => r.collection === kind).sort((a, b) => a.order - b.order));
      };
    };
  }), collection);
}
