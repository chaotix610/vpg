import { expect, test, type Page } from "@playwright/test";

const stage = (page: Page) => page.locator("canvas.stage-canvas");
const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("vpg.creator2.current") ?? "null")?.unified);
const slider = (page: Page, key: string) => page.locator(`[data-slider=${key}]`);
const region = (page: Page, id: string) => page.locator(`[data-region=${id}]`);
const tool = (page: Page, id: string) => page.locator(`[data-sculpt=${id}]`);
const pin = (page: Page, id: string) => page.locator(`[data-pin=${id}]`);

async function openFace(page: Page, search: string) {
  await page.goto(`./${search}`);
  await expect(stage(page)).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "APPEARANCE", exact: true }).click();
  await page.locator("[data-appearance-cat=face]").click();
}

async function openSculpt(page: Page, search: string) {
  await openFace(page, search);
  await page.locator("[data-field-row=unified_sculpt]").click();
  await expect(pin(page, "nose")).toBeVisible();
}

async function centre(page: Page, id: string) {
  const box = (await pin(page, id).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function drag(page: Page, id: string, dx: number, dy: number) {
  const { x, y } = await centre(page, id);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

const number = async (page: Page, key: string) => Number(await slider(page, key).inputValue());

test.describe("Creator 2 Face Sculpt", () => {
  test.setTimeout(120_000);
  let errors: string[];
  test.beforeEach(({ page }) => {
    errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
  });
  test.afterEach(() => expect(errors).toEqual([]));

  for (const [name, search] of [
    ["male base", "?unified=male"],
    ["female base", "?unified=female"],
    ["fitted Jeff Hardy", "?preset=2010_Jeff"],
    ["fitted Undertaker", "?preset=2010_Taker"],
  ]) {
    test(`drags pins on the ${name}, in every view`, async ({ page }) => {
      await openSculpt(page, search);
      const views = page.getByRole("group", { name: "Camera" });
      await expect(views.getByRole("button", { name: "FRONT" })).toHaveAttribute("aria-pressed", "true");

      // Mirrored pins stand on either side of the nose, and both follow a drag of one of them
      const before = [await centre(page, "jaw-right"), await centre(page, "jaw-left"), await centre(page, "nose")];
      expect(before[0].x).toBeLessThan(before[2].x);
      expect(before[1].x).toBeGreaterThan(before[2].x);
      // Seen straight on: the pairs are level and as far from the middle
      expect(Math.abs((before[0].x + before[1].x) / 2 - before[2].x)).toBeLessThan(4);
      expect(Math.abs(before[0].y - before[1].y)).toBeLessThan(4);
      for (const id of ["ears-left", "ears-right", "eyes-left", "eyes-right", "forehead"]) await expect(pin(page, id)).toBeVisible();
      await drag(page, "jaw-left", 15, 0);
      await expect(region(page, "jaw")).toHaveAttribute("aria-pressed", "true");
      expect(await number(page, "jawWidth")).toBeGreaterThan(20);
      await expect.poll(async () => (await centre(page, "jaw-left")).x).toBeGreaterThan(before[1].x + 3);
      expect((await centre(page, "jaw-right")).x).toBeLessThan(before[0].x - 3);

      await views.getByRole("button", { name: "3/4" }).click();
      await expect(pin(page, "ears-right")).toHaveCount(0);
      await drag(page, "nose", 0, -12);
      expect(await number(page, "noseHeight")).toBeGreaterThan(8);

      await views.getByRole("button", { name: "PROFILE" }).click();
      const tip = await centre(page, "nose");
      for (const id of ["ears", "eyes", "cheeks", "jaw"]) {
        await expect(pin(page, `${id}-right`)).toHaveCount(0);
        await expect(pin(page, `${id}-left`)).toBeVisible();
      }
      // The left side of the face is seen, or the right one: outwards is away from the ear
      const out = Math.sign(tip.x - (await centre(page, "ears-left")).x);
      const depth = await number(page, "noseDepth");
      await drag(page, "nose", out * 12, 0);
      expect(await number(page, "noseDepth")).toBeGreaterThan(depth + 8);
      await expect.poll(async () => ((await centre(page, "nose")).x - tip.x) * out).toBeGreaterThan(1);

      await tool(page, "apply").click();
      await expect.poll(async () => (await saved(page)).sliders.noseDepth).toBeGreaterThan(8);
      await expect(stage(page)).toHaveAttribute("data-collar-gap-mm", "0.0000");
      expect(Number(await stage(page).getAttribute("data-ground-mm"))).toBeLessThan(0.001);
    });
  }

  test("keeps different sides through apply, save and reload", async ({ page }) => {
    await openSculpt(page, "?unified=female");
    await region(page, "eyes").click();
    await tool(page, "mirror").click();
    await page.locator("[data-side=left]").click();
    await slider(page, "eyeYAxis").fill("40");
    await page.locator("[data-side=right]").click();
    await expect(slider(page, "eyeYAxis")).toHaveValue("0");
    await drag(page, "mouth-right", 0, -10);
    const mouth = await number(page, "mouthHeight");
    expect(mouth).toBeGreaterThan(8);
    await page.locator("[data-side=left]").click();
    await expect(slider(page, "mouthHeight")).toHaveValue("0");

    // Nothing is stored before APPLY
    expect((await saved(page)).asymmetry).toEqual({});
    await tool(page, "apply").click();
    await expect.poll(async () => (await saved(page)).asymmetry).toEqual({ eyeYAxis: 20, mouthHeight: -mouth / 2 });

    // The ordinary slider moves the middle and keeps the difference
    await page.locator("[data-field-row^=menu_]", { hasText: "EYES" }).click();
    await page.locator("[data-field-row=menu_eye-shape]").click();
    const row = slider(page, "eyeYAxis");
    await expect(row).toHaveValue("20");
    await row.fill("30");
    await expect.poll(async () => (await saved(page)).sliders.eyeYAxis).toBe(30);
    expect((await saved(page)).asymmetry.eyeYAxis).toBe(20);

    for (let i = 0; i < 4; i += 1) await page.getByRole("button", { name: "BACK", exact: true }).click();
    await page.getByRole("button", { name: /PROFILE & EXPORT/ }).click();
    const file = page.waitForEvent("download");
    await page.getByRole("button", { name: /SAVE WRESTLER/ }).click();
    await file;
    await page.reload();
    await expect(stage(page)).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
    await page.locator('[role=option], .game-bar--roster', { hasText: "SAVED" }).first().click();
    await expect.poll(async () => (await saved(page)).asymmetry).toEqual({ eyeYAxis: 20, mouthHeight: -mouth / 2 });
    await page.getByRole("button", { name: "APPEARANCE", exact: true }).click();
    await page.locator("[data-open-sculpt]").click();
    await region(page, "eyes").click();
    await tool(page, "mirror").click();
    await expect(slider(page, "eyeYAxis")).toHaveValue("50");
    await page.locator("[data-side=right]").click();
    await expect(slider(page, "eyeYAxis")).toHaveValue("10");
  });

  test("undoes, resets, compares, cancels and asks before losing edits", async ({ page }) => {
    await openSculpt(page, "?unified=male&sliders=noseWidth:25");
    const at = await centre(page, "nose");
    await expect(tool(page, "undo")).toBeDisabled();

    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -100);
    await expect.poll(() => number(page, "noseDepth")).toBe(4);
    await page.keyboard.down("Shift");
    await page.mouse.wheel(0, 100);
    await page.keyboard.up("Shift");
    await expect.poll(() => number(page, "noseDepth")).toBe(3);
    await drag(page, "nose", 0, -20);
    const height = await number(page, "noseHeight");
    expect(height).toBeGreaterThan(20);
    await page.keyboard.press("Control+z");
    await expect(slider(page, "noseHeight")).toHaveValue("0");
    await expect(slider(page, "noseDepth")).toHaveValue("3");

    // Fine dragging goes a fifth of the way
    await page.keyboard.down("Shift");
    await drag(page, "nose", 0, -20);
    await page.keyboard.up("Shift");
    const fine = await number(page, "noseHeight");
    expect(fine).toBeGreaterThan(0);
    expect(fine).toBeLessThan(height / 3);

    await tool(page, "original").click();
    await expect(pin(page, "nose")).toHaveCount(0);
    await expect(slider(page, "noseHeight")).toHaveValue(String(fine));
    await tool(page, "original").click();
    await expect(pin(page, "nose")).toBeVisible();

    await region(page, "jaw").click();
    await slider(page, "jawWidth").fill("60");
    await region(page, "nose").click();
    await tool(page, "reset").click();
    await expect(slider(page, "noseHeight")).toHaveValue("0");
    await expect(slider(page, "noseWidth")).toHaveValue("25");
    await region(page, "jaw").click();
    await expect(slider(page, "jawWidth")).toHaveValue("60");

    await page.getByRole("button", { name: "PINS" }).click();
    await expect(pin(page, "nose")).toHaveCount(0);

    await page.getByRole("button", { name: "BACK", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await tool(page, "keep").click();
    await tool(page, "resetAll").click();
    await expect(slider(page, "jawWidth")).toHaveValue("0");
    await tool(page, "undo").click();
    await expect(slider(page, "jawWidth")).toHaveValue("60");
    await tool(page, "cancel").click();
    await expect(page.locator("[data-field-row=unified_sculpt]")).toBeVisible();
    await expect.poll(async () => (await saved(page)).sliders).toMatchObject({ noseWidth: 25, noseHeight: 0, jawWidth: 0 });
  });

  test("works from the keyboard", async ({ page }) => {
    await openSculpt(page, "?unified=male");
    await page.keyboard.press("ArrowRight");
    await expect(region(page, "mouth")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(slider(page, "mouthWidth")).toHaveValue("2");
    await page.keyboard.press("Enter");
    await expect(slider(page, "mouthWidth")).toHaveValue("0");
  });

  test("counts and resets opposite sides in the ordinary menu", async ({ page }) => {
    await openSculpt(page, "?unified=male");
    await region(page, "mouth").click();
    await tool(page, "mirror").click();
    await page.locator("[data-side=left]").click();
    await slider(page, "mouthWidth").fill("30");
    await page.locator("[data-side=right]").click();
    await slider(page, "mouthWidth").fill("-30");
    await drag(page, "neck-left", 0, -20);
    expect(await number(page, "neckHeight")).toBeGreaterThan(5);
    await tool(page, "apply").click();
    await expect.poll(async () => (await saved(page)).asymmetry).toEqual({ mouthWidth: 30 });
    await expect(page.locator("[data-field-row^=menu_]", { hasText: "MOUTH" })).toContainText("1 SET");
    await page.locator("[data-field-row=reset_group]").click();
    await expect.poll(async () => (await saved(page)).asymmetry).toEqual({});
  });
});
