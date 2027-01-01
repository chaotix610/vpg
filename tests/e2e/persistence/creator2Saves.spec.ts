import { expect, test, type Page } from "@playwright/test";

const KEY = "vpg.creator2.mine";
const stored = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), KEY);
const save = (page: Page) => page.getByRole("button", { name: /SAVE WRESTLER/ }).click();
const names = async (page: Page) => (await stored(page)).map((e: { name: string }) => e.name);

test("keeps unreadable wrestlers and asks before replacing or renaming one", async ({ page }) => {
  test.setTimeout(120_000);
  const lost = { id: "lost", name: "Hornswoggle", body: { src: "2010_Hornswoggle", layers: {} }, head: { src: "2010_Hornswoggle", layers: {} } };
  await page.addInitScript(([key, value]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, value);
  }, [KEY, JSON.stringify([lost])]);
  const openBase = async () => {
    await page.goto("./?unified=male");
    await expect(page.locator("canvas.stage-canvas")).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
  };
  const openProfile = async () => {
    await page.getByRole("option", { name: /UNIFIED BASE \(MALE\).*BASE/ }).click();
    await page.getByRole("button", { name: /PROFILE & EXPORT/ }).click();
  };
  const dialog = page.getByRole("alertdialog");

  await openBase();
  const row = page.getByRole("option", { name: /HORNSWOGGLE/ });
  await expect(row).toContainText("CAN'T OPEN");
  await row.click();
  const file = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "DOWNLOAD ITS FILE" }).click();
  expect((await file).suggestedFilename()).toMatch(/hornswoggle/i);

  await openProfile();
  await save(page);
  await expect.poll(() => names(page)).toEqual(["Unified Base (Male)", "Hornswoggle"]);
  const [first] = await stored(page);
  // The open wrestler is updated without a question
  await save(page);
  await expect(dialog).toHaveCount(0);
  expect((await stored(page)).map((e: { id: string }) => e.id)).toEqual([first.id, "lost"]);

  // A fresh wrestler of the same name does not replace it. Escape backs out.
  await openBase();
  await openProfile();
  await save(page);
  await expect(dialog).toContainText("already have");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await stored(page)).toHaveLength(2);
  await save(page);
  await page.keyboard.press("Enter");
  await expect.poll(() => names(page)).toEqual(["Unified Base (Male) 2", "Unified Base (Male)", "Hornswoggle"]);

  // Renaming keeps the wrestler's id
  const copy = (await stored(page))[0].id;
  const name = page.locator("input[type=text]").first();
  await name.fill("Champion");
  await name.press("Enter");
  await save(page);
  await dialog.getByRole("button", { name: /RENAME TO CHAMPION/ }).click();
  await expect.poll(() => names(page)).toEqual(["Champion", "Unified Base (Male)", "Hornswoggle"]);
  expect((await stored(page))[0].id).toBe(copy);
  expect((await stored(page))[2]).toEqual(lost);
});
