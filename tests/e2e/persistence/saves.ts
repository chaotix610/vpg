import type { BrowserContext, Page } from "@playwright/test";

/**
 * Simulate an online / preview build without the local Save to Game endpoint
 * (returning 200 HTML just like `vite preview` SPA fallback, with no 404 console noise)
 * so browser-save E2E tests never write into the real project folders.
 */
export async function disableGameSaves(target: Page | BrowserContext): Promise<void> {
  await target.route("**/__vpg/game-saves", (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: "<!doctype html>" }),
  );
}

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
