import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ timeout: 120_000 });

async function openTestRoom(page: Page) {
  await page.goto("./");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Test Room", exact: true }).click();
  await expect(page.locator('.test-room[data-ready="true"]')).toBeVisible({ timeout: 90_000 });
}

const at = async (page: Page, id: string, axis: "x" | "z") =>
  Number(await page.locator(`[data-fighter="${id}"]`).getAttribute(`data-${axis}`));

test("the player walks and runs while the opponent stands idle", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (entry) => entry.type() === "error" && errors.push(entry.text()));
  await openTestRoom(page);

  const player = page.locator('[data-fighter="player"]');
  await page.screenshot({ path: test.info().outputPath("start.png") });
  await page.keyboard.down("ArrowRight");
  await expect(player).toHaveAttribute("data-motion", "walkRight");
  await expect.poll(() => at(page, "player", "x")).toBeGreaterThan(0.5);
  await page.screenshot({ path: test.info().outputPath("walk.png") });
  await page.keyboard.up("ArrowRight");
  await expect(player).toHaveAttribute("data-motion", "stand");

  await page.keyboard.down("ArrowLeft");
  await page.keyboard.press("KeyK");
  await page.keyboard.up("ArrowLeft");
  await expect(player).toHaveAttribute("data-motion", "run");
  await page.screenshot({ path: test.info().outputPath("run.png") });
  // The wall ends the run.
  await expect(player).toHaveAttribute("data-motion", "stand", { timeout: 60_000 });
  expect(await at(page, "player", "x")).toBeCloseTo(-9.67);

  await expect(page.locator('[data-fighter="opponent"]')).toHaveAttribute("data-motion", "stand");
  expect(await at(page, "opponent", "x")).toBe(0);
  expect(await at(page, "opponent", "z")).toBe(1.5);
  expect(errors).toEqual([]);
});

test("the menu swaps wrestlers between both creators and remembers them", async ({ page }) => {
  await openTestRoom(page);
  await page.keyboard.press("Space");
  await page.getByLabel("You", { exact: true }).selectOption("kane");
  await page.getByLabel("Model", { exact: true }).first().selectOption("classic");
  await expect(page.locator(".readout")).toContainText("KANE");

  // The D-pad works the menu instead of the wrestler, and Escape closes it.
  await page.keyboard.press("ArrowDown");
  await expect(page.getByLabel("Costume", { exact: true }).nth(1)).toBeVisible();
  await expect(page.locator('[data-fighter="player"]')).toHaveAttribute("data-motion", "stand");
  await page.waitForTimeout(3000);
  await page.screenshot({ path: test.info().outputPath("menu.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Menu", exact: true })).toBeVisible();

  await openTestRoom(page);
  await expect(page.locator(".readout")).toContainText("KANE");
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await expect(page.getByLabel("Model", { exact: true }).first()).toHaveValue("classic");
  await page.getByRole("button", { name: "Exit to Settings", exact: true }).click();
  await expect(page.getByRole("button", { name: "Test Room", exact: true })).toBeVisible();
});
