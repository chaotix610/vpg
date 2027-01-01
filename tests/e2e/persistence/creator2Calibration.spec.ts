import { expect, test, type Page } from "@playwright/test";

const stage = (page: Page) => page.locator("canvas.stage-canvas");
const current = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("vpg.creator2.current")!).unified);

async function expectFit(page: Page, id: string, morph: string, sex: "male" | "female") {
  const canvas = stage(page);
  await expect(canvas).toHaveAttribute("data-wrestler", id);
  await expect(canvas).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
  await expect(canvas).toHaveAttribute("data-bones", sex === "female" ? "73" : "71");
  await expect(canvas).toHaveAttribute("data-unified", sex);
  await expect(canvas).toHaveAttribute("data-ground-mm", "0.0000");
  await expect(canvas).toHaveAttribute("data-collar-gap-mm", "0.0000");
  expect(await current(page)).toMatchObject({ bodyMorph: morph, headMorph: morph, sex });
}

test.describe("Creator 2 calibration roster", () => {
  test.setTimeout(90_000);

  test("opens all ten neutral fits separately and returns to the dressed roster", async ({ page }) => {
    await page.goto("./?preset=2010_Eve");
    await expect(stage(page)).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
    expect((await current(page)).meshes).toContainEqual({ id: "eve_dress_2010", color: null });
    await page.getByRole("option", { name: /CALIBRATION/ }).click();
    await expect(page.locator("[data-calibration-id]")).toHaveCount(10);
    await expect(page.getByRole("option", { name: /HIGH POLY/ })).toHaveCount(2);
    await expect(page.getByRole("option", { name: /ROSTER FIT/ })).toHaveCount(8);
    await expectFit(page, "2010_Taker", "undertaker_exact", "male");
    expect((await current(page)).meshes).toEqual([]);
    const search = page.getByRole("searchbox", { name: "Search wrestlers" });
    await search.fill("Eve");
    await expect(page.locator("[data-calibration-id]")).toHaveCount(1);
    await page.locator('[data-calibration-id="2010_Eve"]').hover();
    await expectFit(page, "2010_Eve", "eve_calibration", "female");
    expect((await current(page)).layers).toEqual([{ id: "female_base_attire", color: null }]);
    await page.getByRole("option", { name: /ALL WRESTLERS/ }).click();
    await expect(page.locator("[data-calibration-id]")).toHaveCount(0);
    await expect.poll(async () => (await current(page)).meshes).toContainEqual({ id: "eve_dress_2010", color: null });
  });

  test("switches reference and pure sliders on the holdout and the new female fit, and edits without a fitted morph", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const fetched: string[] = [];
    page.on("request", (req) => fetched.push(req.url()));
    await page.goto("./?calibration=2010_Shawn&fit=sliders&cam=face&view=claylit");
    const canvas = stage(page);
    const only = page.getByRole("button", { name: "SLIDERS ONLY", exact: true });
    const reference = page.getByRole("button", { name: "REFERENCE", exact: true });
    await expect(canvas).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
    await expect(only).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("option", { name: /HOLDOUT/ })).toHaveCount(1);
    await expect(page.getByRole("option", { name: /TRAINING/ })).toHaveCount(9);
    const shawn = await current(page);
    expect(shawn).toMatchObject({ sliderProfile: "refined", bodyMorph: null, headMorph: null, sex: "male" });
    expect(shawn.sliders.height).not.toBe(0);
    expect(shawn.sliders.headWidth).not.toBe(0);
    expect(fetched.some((path) => path.includes("shawn_michaels_calibration.json"))).toBe(false);
    for (const part of ["head", "body"]) expect(fetched.some((path) => path.endsWith(part + "_refined.bin"))).toBe(true);
    await reference.click();
    await expectFit(page, "2010_Shawn", "shawn_michaels_calibration", "male");
    expect(Object.values((await current(page)).sliders).every((n) => n === 0)).toBe(true);
    await only.click();
    await expect(canvas).toHaveAttribute("data-ready", "true");
    expect(await current(page)).toEqual(shawn);
    await expect(page.getByRole("button", { name: "FACE", exact: true })).toHaveAttribute("aria-pressed", "true");
    const kelly = page.locator('[data-calibration-id="2010_KellyKelly"]');
    await kelly.hover();
    await expect(canvas).toHaveAttribute("data-wrestler", "2010_KellyKelly");
    await expect(canvas).toHaveAttribute("data-ready", "true");
    await expect(canvas).toHaveAttribute("data-bones", "73");
    const before = await current(page);
    expect(before).toMatchObject({ sliderProfile: "proportions", bodyMorph: null, headMorph: null, sex: "female" });
    expect(fetched.some((path) => path.endsWith("body_proportions.bin"))).toBe(true);
    expect(before.sliders).not.toEqual(shawn.sliders);
    await kelly.click();
    await page.locator("[data-option-id=appearance]").click();
    await page.locator("[data-appearance-cat=face]").click();
    await page.locator("[data-field-row=unified_sculpt]").click();
    const pin = page.locator("[data-pin=nose]");
    await expect(pin).toBeVisible();
    const box = (await pin.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 16, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.locator("[data-sculpt=apply]").click();
    await expect.poll(async () => (await current(page)).sliders.noseWidth).not.toEqual(before.sliders.noseWidth);
    expect(await current(page)).toMatchObject({
      headMorph: null, bodyMorph: null, sliderProfile: "proportions", sliders: { height: before.sliders.height },
    });
    await expect(canvas).toHaveAttribute("data-collar-gap-mm", "0.0000");
    await expect(canvas).toHaveAttribute("data-ground-mm", "0.0000");
    expect(errors).toEqual([]);
  });

  for (const [id, morph, sex] of [
    ["2010_Hornswoggle", "hornswoggle_calibration", "male"],
    ["2010_Stephanie", "stephanie_mcmahon_calibration", "female"],
  ] as const) {
    test(`sculpts the fitted ${id} head without replacing its body or losing the weld`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (err) => errors.push(err.message));
      await page.goto(`./?calibration=${id}&cam=face&view=claylit`);
      await expect(stage(page)).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
      await expectFit(page, id, morph, sex);
      await page.locator(`[data-calibration-id="${id}"]`).click();
      await page.locator("[data-option-id=appearance]").click();
      await page.locator("[data-appearance-cat=face]").click();
      await page.locator("[data-field-row=unified_sculpt]").click();
      const pin = page.locator("[data-pin=nose]");
      await expect(pin).toBeVisible();
      const box = (await pin.boundingBox())!;
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 20, y - 10, { steps: 4 });
      await page.mouse.up();
      await page.locator("[data-sculpt=apply]").click();
      await expect.poll(async () => (await current(page)).sliders.noseWidth).toBeGreaterThan(0);
      await expectFit(page, id, morph, sex);
      expect(errors).toEqual([]);
    });
  }
});
