import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { disableGameSaves } from "./saves";

test.beforeEach(async ({ context }) => {
  await disableGameSaves(context);
});

const UNIFIED = "public/assets/characters/creator2/unified/";
const stage = (page: Page) => page.locator("canvas.stage-canvas");
const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("vpg.creator2.current") ?? "null"));

/** Serve a preset for Jeff Hardy, made of parts that ship with the base meshes, whatever presets are installed. */
async function installPreset(page: Page, file: object | string = {}) {
  const manifest = JSON.parse(readFileSync(`${UNIFIED}manifest.json`, "utf8"));
  manifest.rosterPresets = [{ id: "2010_Jeff", label: "Jeff Hardy", file: "roster_presets/e2e_jeff.json" }];
  await page.route("**/creator2/unified/manifest.json", (route) => route.fulfill({ json: manifest }));
  const preset = {
    version: 1, id: "2010_Jeff", name: "Jeff Hardy", sex: "male", skin: "#dfa984", eyeColor: "#4a8c50", hairColor: "#b01522",
    sliders: { height: 10, chestWidth: -20 }, hair: "sample_long_hair", facialHair: "goatee_classic", eyebrows: "brows_natural",
    layers: [{ id: "trunks_black_classic", color: null }],
  };
  await page.route("**/roster_presets/e2e_jeff.json", (route) =>
    route.fulfill(typeof file === "string" ? { body: file } : { json: { ...preset, ...file } }));
}

async function open(page: Page, search: string) {
  await page.goto(`./${search}`);
  await expect(stage(page)).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
}

test.describe("Creator 2 roster presets", () => {
  test.setTimeout(120_000);

  for (const [id, morph] of [["2010_Jeff", "jeff_hardy_exact"], ["2010_Taker", "undertaker_exact"]]) {
    test(`keeps the shipped ${id} grounded and welded in both attires`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await open(page, `?preset=${id}`);
      const canvas = stage(page);
      await expect(canvas).toHaveAttribute("data-unified", "male");
      await expect(canvas).toHaveAttribute("data-wrestler", id);
      expect((await saved(page)).unified).toMatchObject({ headMorph: morph, bodyMorph: morph });
      const preview = page.getByRole("group", { name: "Attire preview" });
      for (const attire of ["RING", "ENTRANCE", "RING"]) {
        await preview.getByRole("button", { name: attire, exact: true }).click();
        await expect(canvas).toHaveAttribute("data-entrance", String(attire === "ENTRANCE"));
        await expect(canvas).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
        await expect(canvas).toHaveAttribute("data-bones", "71");
        await expect(canvas).toHaveAttribute("data-collar-gap-mm", "0.0000");
        await expect(canvas).toHaveAttribute("data-ground-mm", "0.0000");
      }
      expect(errors).toEqual([]);
    });
  }

  for (const [id, face] of [
    ["2010_HHH", "triple_h"], ["2010_Shawn", "shawn_michaels"], ["2010_Bigshow", "big_show"],
    ["2010_Jericho", "chris_jericho"], ["2010_Christian", "christian"], ["2010_Edge", "edge"],
    ["2010_Matt", "matt_hardy"], ["2009_JBL", "jbl"], ["2010_Stephanie", "stephanie_mcmahon"],
  ]) {
    test(`opens the dressed ${id} with editable sliders and no reference mesh`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("response", (response) => {
        if (response.status() >= 400 || /_(calibration|exact)\.json$/.test(response.url())) errors.push(response.url());
      });
      await open(page, `?preset=${id}&view=texlit`);
      const row = page.locator(`[data-wrestler-id="${id}"]`);
      await expect(row).toHaveAttribute("aria-selected", "true");
      await expect(row).toContainText("UNIFIED");
      await expect(stage(page)).toHaveAttribute("data-wrestler", id);
      await expect(stage(page)).toHaveAttribute("data-bones", id === "2010_Stephanie" ? "73" : "71");
      await expect(stage(page)).toHaveAttribute("data-collar-gap-mm", "0.0000");
      await expect(stage(page)).toHaveAttribute("data-ground-mm", "0.0000");
      const { unified } = await saved(page);
      expect(unified).toMatchObject({ face, sliderProfile: "highpoly", bodyMorph: null, headMorph: null });
      expect(Object.keys(unified.sliders)).toHaveLength(75);
      expect(unified.layers.length).toBeGreaterThan(0);
      expect(unified.meshes.length).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    });
  }

  test("compares the same dressed wrestler without stacking sliders on the reference", async ({ page }) => {
    await open(page, "?preset=2010_HHH&fit=reference");
    const reference = (await saved(page)).unified;
    expect(reference).toMatchObject({ headMorph: "triple_h_exact", bodyMorph: "triple_h_exact", face: "triple_h" });
    expect(Object.keys(reference.sliders).filter((key) => reference.sliders[key] !== 0)).toEqual(["muscleDefinition"]);
    await open(page, "?preset=2010_HHH&fit=sliders");
    const sliders = (await saved(page)).unified;
    expect(sliders).toMatchObject({ headMorph: null, bodyMorph: null, face: reference.face,
      hair: reference.hair, meshes: reference.meshes, layers: reference.layers });
    expect(sliders.sliders.muscleDefinition).toBe(reference.sliders.muscleDefinition);
    expect(sliders.sliders.height).not.toBe(0);
    await open(page, "?preset=goldberg&fit=sliders");
    expect((await saved(page)).unified).toMatchObject({
      headMorph: null, bodyMorph: null, sliderProfile: "highpoly", face: "goldberg", bodySkin: "goldberg",
    });
  });

  test("selects, saves and reloads a standalone Goldberg without requesting SvR parts", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400 || /\/r\/goldberg/i.test(response.url())) errors.push(response.url());
    });
    await open(page, "?preset=Goldberg&view=texlit");
    const row = page.locator('[data-wrestler-id="goldberg"]');
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(row).toContainText("UNIFIED");
    await expect(stage(page)).toHaveAttribute("data-bones", "71");
    await expect(stage(page)).toHaveAttribute("data-collar-gap-mm", "0.0000");
    await expect(stage(page)).toHaveAttribute("data-ground-mm", "0.0000");
    const before = (await saved(page)).unified;
    expect(before).toMatchObject({ bodySkin: "goldberg", face: "goldberg", facialHair: "goldberg_goatee",
      headMorph: "goldberg_rigged_exact", bodyMorph: "goldberg_rigged_exact", tattoos: ["goldberg_tribal"] });
    await row.click();
    await page.getByRole("button", { name: /PROFILE & EXPORT/ }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /SAVE WRESTLER/ }).click();
    await download;
    await open(page, "?preset=2010_Jeff");
    await page.getByRole("option", { name: /GOLDBERG.*SAVED/ }).click();
    await expect.poll(async () => (await saved(page)).unified).toEqual(before);
    await expect(stage(page)).toHaveAttribute("data-ready", "true");
    await page.getByRole("button", { name: "APPEARANCE", exact: true }).click();
    await page.locator("[data-appearance-cat=body]").click();
    await expect(page.locator("[data-field-row=unified_body_skin]")).toContainText(/GOLDBERG/i);
    await open(page, "?roster=goldberg&bodySkin=&facialHair=&tattoos=&clothing=goldberg_trunks");
    expect((await saved(page)).unified).toMatchObject({ bodySkin: "", meshes: [], tattoos: [], facialHair: "" });
    await open(page, "?roster=2010_Jeff&legacy=1");
    await expect(row).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("open from the address, take overrides, and fill the appearance menu", async ({ page }) => {
    await installPreset(page);
    await open(page, "?preset=jeff_hardy&facialHair=&sliders=height:-90");
    await expect(stage(page)).toHaveAttribute("data-unified", "male");
    await expect(stage(page)).toHaveAttribute("data-wrestler", "2010_Jeff");
    const state = await saved(page);
    expect(Object.keys(state.unified.sliders)).toHaveLength(75);
    expect(state).toMatchObject({
      name: "Jeff Hardy", skin: "#dfa984", hairColor: "#b01522",
      unified: { hair: "sample_long_hair", facialHair: "", sliders: { height: -90, chestWidth: -20, jawWidth: 0 } },
    });

    const row = page.locator('[data-wrestler-id="2010_Jeff"]');
    await expect(row).toContainText("UNIFIED");
    await expect(row).toHaveAttribute("aria-selected", "true");
    // Selecting the row keeps what the address changed
    await row.click();
    await page.locator('[data-option-id="appearance"]').click();
    await expect(page.locator("[data-appearance-cat]")).toHaveCount(17);
    expect((await saved(page)).unified.sliders.height).toBe(-90);
  });

  test("load when a roster row is chosen, and show the original for &legacy=1", async ({ page }) => {
    await installPreset(page);
    await open(page, "?roster=2010_Jeff&legacy=1");
    await expect(stage(page)).toHaveAttribute("data-wrestler", "2010_Jeff");
    await expect(stage(page)).not.toHaveAttribute("data-unified");
    await expect(page.locator('[data-wrestler-id="2010_Jeff"]')).not.toContainText("UNIFIED");

    await open(page, "?roster=2010_Cena");
    await expect(stage(page)).not.toHaveAttribute("data-unified");
    await page.locator('[data-wrestler-id="2010_Jeff"]').click();
    await expect(stage(page)).toHaveAttribute("data-unified", "male");
    await expect(stage(page)).toHaveAttribute("data-ready", "true");
    expect((await saved(page)).unified).toMatchObject({ facialHair: "goatee_classic", sliders: { height: 10 } });
  });

  test("fall back to the original when the preset file is broken", async ({ page }) => {
    await installPreset(page, { sex: "x" });
    await open(page, "?preset=2010_Jeff");
    await expect(stage(page)).toHaveAttribute("data-wrestler", "2010_Jeff");
    await expect(stage(page)).not.toHaveAttribute("data-unified");
    await expect(page.getByText(/SEX IS NEITHER/)).toBeVisible();
  });
});
