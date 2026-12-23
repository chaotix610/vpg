import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ timeout: 120_000 });

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function openCharacterEditor(page: Page) {
  await page.goto("./");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Character Editor", exact: true }).click();
  await expect(page.getByRole("heading", { name: "CHARACTER EDITOR", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "SELECT WRESTLER", exact: true })).toBeVisible();
  await expect(page.locator('.stage-canvas[data-active="true"]')).toBeVisible({ timeout: 60_000 });
}

async function canvasHasContent(page: Page, selector: string): Promise<boolean> {
  return page.locator(selector).evaluate((canvas: HTMLCanvasElement) => {
    const probe = document.createElement("canvas");
    probe.width = 64;
    probe.height = 64;
    const ctx = probe.getContext("2d")!;
    ctx.drawImage(canvas, 0, 0, 64, 64);
    const data = ctx.getImageData(0, 0, 64, 64).data;
    const colours = new Set<number>();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 20) colours.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    }
    return colours.size > 15;
  });
}

test("character editor renders a 71-bone VPG Rig 2.0 wrestler and navigates all console screens with D-Pad", async ({
  page,
}) => {
  const errors = trackErrors(page);
  await openCharacterEditor(page);

  // Uses the 71-bone VPG Rig 2.0 (not the 19-bone AKI rig)
  await expect(page.locator("[data-rig-bones]")).toHaveAttribute("data-rig-bones", "71");
  await expect(page.locator("[data-model-facts]")).toContainText("71 VPG BONES");
  await expect.poll(() => canvasHasContent(page, ".stage-canvas")).toBe(true);

  // Select The Rock from roster -> enters CHARACTER OPTIONS
  await page.locator('[data-wrestler-id="the-rock"]').click();
  await expect(page.getByRole("heading", { name: "CHARACTER OPTIONS", exact: true })).toBeVisible();
  await expect(page.locator("[data-wrestler-title]")).toHaveText("THE ROCK");

  // Analog stick (WASD by default) rotates model left/right and zooms in/out without moving menu cursor
  const readCam = async () =>
    page.locator(".stage-canvas").evaluate((el: HTMLCanvasElement) => ({
      alpha: Number(el.dataset.camAlpha),
      radius: Number(el.dataset.camRadius),
    }));
  const cam0 = await readCam();
  await page.keyboard.down("KeyA");
  await page.waitForTimeout(220);
  await page.keyboard.up("KeyA");
  const camLeft = await readCam();
  expect(camLeft.alpha).toBeGreaterThan(cam0.alpha + 0.15);

  await page.keyboard.down("KeyD");
  await page.waitForTimeout(420);
  await page.keyboard.up("KeyD");
  const camRight = await readCam();
  expect(camRight.alpha).toBeLessThan(cam0.alpha - 0.1);

  await page.keyboard.down("KeyW");
  await page.waitForTimeout(250);
  await page.keyboard.up("KeyW");
  const camIn = await readCam();
  expect(camIn.radius).toBeLessThan(cam0.radius - 0.25);

  await page.keyboard.down("KeyS");
  await page.waitForTimeout(450);
  await page.keyboard.up("KeyS");
  const camOut = await readCam();
  expect(camOut.radius).toBeGreaterThan(camIn.radius + 0.4);
  await expect(page.locator('[data-option-id="profile"]')).toHaveClass(/game-bar--active/);

  // D-Pad Right reaches top-right BACK bar; Left returns to options list
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("[data-nav-back]")).toHaveClass(/game-bar--active/);
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[data-option-id="profile"]')).toHaveClass(/game-bar--active/);

  // D-Pad Down to APPEARANCE and Enter -> 2-column Appearance hub
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-option-id="appearance"]')).toHaveClass(/game-bar--active/);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "APPEARANCE", exact: true })).toBeVisible();
  await expect(page.locator('[data-appearance-cat="body"]')).toHaveClass(/game-bar--active/);

  // 2D D-Pad across left column -> right column -> top-right BACK -> back to BODY
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-appearance-cat="head"]')).toHaveClass(/game-bar--active/);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('[data-appearance-cat="gloves"]')).toHaveClass(/game-bar--active/);
  await page.keyboard.press("ArrowUp");
  await expect(page.locator('[data-appearance-cat="tattoo"]')).toHaveClass(/game-bar--active/);
  await page.keyboard.press("ArrowUp");
  await expect(page.locator("[data-nav-back]")).toHaveClass(/game-bar--active/);
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[data-appearance-cat="body"]')).toHaveClass(/game-bar--active/);

  // Open BODY detail, step value with D-Pad Right, open/close Quick Picker with Enter/Escape
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "BODY", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  const buildPicker = page.getByRole("dialog", { name: "Build" });
  await expect(buildPicker.getByRole("tab", { name: "Male", exact: true })).toHaveAttribute("aria-selected", "true");
  const activeBuild = await page.locator('[data-field-row="look:body_type"]').textContent();
  await buildPicker.getByRole("tab", { name: "Female", exact: true }).click();
  await expect(buildPicker.getByRole("button", { name: "Build 13", exact: true })).toBeVisible();
  await expect(buildPicker.getByRole("button", { name: "Build 0", exact: true })).toHaveCount(0);
  await expect(page.locator('[data-field-row="look:body_type"]')).toHaveText(activeBuild ?? "");
  await page.keyboard.press("Escape");
  await expect(page.locator(".picker-box")).toHaveCount(0);

  // B/Escape returns APPEARANCE DETAIL -> APPEARANCE -> CHARACTER OPTIONS
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-appearance-cat="body"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-option-id="appearance"]')).toBeVisible();

  // Navigate to MOVES (10 categories + 3D ring + real VPG Rig 2.0 animations)
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-option-id="moves"]')).toHaveClass(/game-bar--active/);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "MOVES", exact: true })).toBeVisible();
  await expect(page.locator("[data-move-cat]")).toHaveCount(10);
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-move-cat="standing"]')).toHaveClass(/game-bar--active/);
  await page.keyboard.press("ArrowUp");
  await expect(page.locator('[data-move-cat="grappling"]')).toHaveClass(/game-bar--active/);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "GRAPPLING", exact: true })).toBeVisible();
  await expect(page.locator('[role="listbox"] [role="option"]').first()).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => canvasHasContent(page, ".stage-canvas")).toBe(true);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // Open FIGHTING STYLE -> toggle 71-bone VPG Rig overlay and verify 71 (52 DEF)
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-option-id="fightingStyle"]')).toHaveClass(/game-bar--active/);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "FIGHTING STYLE", exact: true })).toBeVisible();
  await expect(page.getByText("71 (52 DEF)")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('[data-style-row="rig"]')).toContainText("BODY 52 BONES");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('[data-style-row="rig"]')).toContainText("ALL 71 BONES");
  await page.keyboard.press("Escape");

  // Open PARAMETERS (2-column OFFENSE / DEFENSE sliders) -> adjust Offense HEAD & switch column with R to Defense HEAD
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-option-id="parameter"]')).toHaveClass(/game-bar--active/);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "PARAMETERS", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "OFFENSE", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "DEFENSE", exact: true })).toBeVisible();
  const offenseHead = page.locator('[data-param-row="attack.head"]');
  await expect(offenseHead).toHaveClass(/cfg-param-slider--active/);
  const beforeOffenseHead = Number(await offenseHead.locator(".cfg-param-slider__knob").textContent());
  await page.keyboard.press("ArrowRight");
  await expect(offenseHead.locator(".cfg-param-slider__knob")).toHaveText(String(Math.min(5, beforeOffenseHead + 1)));
  await page.keyboard.press("KeyE"); // R: jump to DEFENSE column
  await expect(page.locator('[data-param-row="defence.head"]')).toHaveClass(/cfg-param-slider--active/);
  await page.keyboard.press("Escape");

  // Back out to SELECT WRESTLER -> Settings menu
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "SELECT WRESTLER", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Character Editor", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("character editor creates via D-Pad, persists, exports 71-bone VPG GLB, plays in Animation Viewer, and deletes", async ({
  page,
}) => {
  const errors = trackErrors(page);
  await openCharacterEditor(page);

  // Roster starts on slot 1 (DEFAULT WRESTLER); D-Pad Up reaches + CREATE NEW WRESTLER
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "CHARACTER OPTIONS", exact: true })).toBeVisible();
  await expect(page.locator("[data-wrestler-title]")).toContainText("NEW WRESTLER");

  // Enter PROFILE (option 0) and edit FULL NAME inline
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "PROFILE", exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  const fullNameInput = page.locator(".inline-text");
  await expect(fullNameInput).toBeVisible();
  await fullNameInput.fill("VPG CHAMPION");
  await fullNameInput.press("Enter");
  await expect(page.locator("[data-wrestler-title]")).toHaveText("VPG CHAMPION");

  // Back to CHARACTER OPTIONS -> APPEARANCE -> RING ATTIRE -> adjust attire & colour
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.locator('[data-appearance-cat="ring_attire"]').click();
  await expect(page.getByRole("heading", { name: "RING ATTIRE", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  // Values are named by data/creator/: colour 1 after Drawn is Black.
  await expect(page.locator('[data-field-row="look:ring_attire_color_1"]')).toContainText("BLACK");
  await expect.poll(() => canvasHasContent(page, ".stage-canvas")).toBe(true);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // DOWNLOAD JSON writes a data/roster/wrestlers/ file naming parts by id
  await page.locator('[data-option-id="profile"]').click();
  const jsonDownload = page.waitForEvent("download");
  await page.locator('[data-profile-row="downloadJson"]').click();
  const jsonPath = await (await jsonDownload).path();
  const file = JSON.parse(readFileSync(jsonPath!, "utf8"));
  expect(file.$schema).toBe("../../../schemas/roster-wrestler.schema.json");
  expect(file.name).toBe("VPG CHAMPION");
  expect(file.costumes[0].ringAttire).toEqual({ item: expect.stringMatching(/^ring-\d+$/), colours: ["black"] });
  expect(file).not.toHaveProperty("profile");
  await page.keyboard.press("Escape");

  // Open PROFILE -> EXPORT VPG GLB and verify its 71-bone skin
  await page.locator('[data-option-id="profile"]').click();
  const downloadPromise = page.waitForEvent("download");
  await page.locator('[data-profile-row="exportGlb"]').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^vpg-champion-c1-vpg\.glb$/);
  const glbPath = await download.path();
  expect(glbPath).toBeTruthy();
  const glbBuf = readFileSync(glbPath!);
  expect(glbBuf.readUInt32LE(0)).toBe(0x46546c67);
  const jsonLen = glbBuf.readUInt32LE(12);
  const gltf = JSON.parse(glbBuf.subarray(20, 20 + jsonLen).toString("utf8"));
  expect(gltf.skins[0].joints).toHaveLength(71);

  // Reload page and confirm custom wrestler persisted in SELECT WRESTLER
  await openCharacterEditor(page);
  const customRow = page.locator(".game-bar--roster", { hasText: "VPG CHAMPION" });
  await expect(customRow).toBeVisible();

  // Confirm custom wrestler can also be opened in Animation Viewer
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Animation Viewer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Animation Viewer" })).toBeVisible();
  await page.locator(".row", { hasText: "Character" }).click();
  // Custom wrestlers come last, so page through the list until this one shows.
  const customOption = page.getByRole("option", { name: "VPG CHAMPION (Custom)" });
  await expect(page.getByRole("listbox", { name: "Character" })).toBeVisible();
  await expect(async () => {
    if (!(await customOption.isVisible())) await page.keyboard.press("ArrowRight");
    await expect(customOption).toBeVisible({ timeout: 250 });
  }).toPass({ timeout: 5000 });
  await customOption.click();
  await expect(page.locator(".row", { hasText: "Character" })).toContainText("VPG CHAMPION (Custom)");
  await page.getByRole("button", { name: "Back to Menu", exact: true }).click();

  // Delete custom wrestler (two-press confirmation inside PROFILE)
  await page.getByRole("button", { name: "Character Editor", exact: true }).click();
  await expect(page.locator('.stage-canvas[data-active="true"]')).toBeVisible({ timeout: 60_000 });
  await page.locator(".game-bar--roster", { hasText: "VPG CHAMPION" }).click();
  await page.locator('[data-option-id="profile"]').click();
  const deleteRow = page.locator('[data-profile-row="delete"]');
  await deleteRow.click();
  await expect(deleteRow).toContainText("CONFIRM DELETE");
  await deleteRow.click();
  await expect(page.getByRole("heading", { name: "SELECT WRESTLER", exact: true })).toBeVisible();
  await expect(page.locator(".game-bar--roster", { hasText: "VPG CHAMPION" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("HD character editor sits beside the classic one and dresses wrestlers with HD parts", async ({ page }) => {
  const errors = trackErrors(page);
  const hdParts: string[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/creator/meshes-hd/")) hdParts.push(response.url());
  });
  await page.goto("./");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("button", { name: "Character Editor", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "HD Character Editor", exact: true }).click();
  await expect(page.getByRole("heading", { name: "HD CHARACTER EDITOR", exact: true })).toBeVisible();
  await expect(page.locator('.stage-canvas[data-active="true"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("[data-rig-bones]")).toContainText("HD");
  await expect(page.locator("[data-rig-bones]")).toHaveAttribute("data-rig-bones", "71");
  await expect.poll(() => canvasHasContent(page, ".stage-canvas")).toBe(true);
  expect(hdParts.length).toBeGreaterThan(0);

  await page.locator('[data-wrestler-id="the-rock"]').click();
  await expect(page.getByRole("heading", { name: "HD CHARACTER OPTIONS", exact: true })).toBeVisible();
  await expect(page.locator("[data-wrestler-title]")).toHaveText("THE ROCK");
  await expect.poll(() => canvasHasContent(page, ".stage-canvas")).toBe(true);

  // The HD export carries the same 71-bone skin, with up to four influences per vertex.
  await page.locator('[data-option-id="profile"]').click();
  const downloadPromise = page.waitForEvent("download");
  await page.locator('[data-profile-row="exportGlb"]').click();
  const glbBuf = readFileSync((await (await downloadPromise).path())!);
  const gltf = JSON.parse(glbBuf.subarray(20, 20 + glbBuf.readUInt32LE(12)).toString("utf8"));
  expect(gltf.skins[0].joints).toHaveLength(71);
  const vertices = gltf.meshes[0].primitives.reduce(
    (sum: number, primitive: { attributes: { POSITION: number } }) => sum + gltf.accessors[primitive.attributes.POSITION].count,
    0,
  );
  expect(vertices).toBeGreaterThan(5000);

  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "HD Character Editor", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("HD character editor gives a woman a sculpted head with its own hair, and keeps and exports it", async ({ page }) => {
  const errors = trackErrors(page);
  const openHair = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "HD Character Editor", exact: true }).click();
    await expect(page.locator('.stage-canvas[data-active="true"]')).toBeVisible({ timeout: 60_000 });
    await page.locator('[data-wrestler-id="trish-stratus"]').click();
    await page.locator('[data-option-id="appearance"]').click();
  };
  const pick = async (row: string, title: string, option: string) => {
    await page.locator(`[data-field-row="look:${row}"]`).click();
    const picker = page.getByRole("dialog", { name: title });
    await picker.getByRole("tab", { name: "Sculpted", exact: true }).click();
    await picker.getByRole("button", { name: option, exact: true }).click();
    await expect(page.locator(".picker-box")).toHaveCount(0);
  };
  await page.goto("./");
  await openHair();
  await page.locator('[data-appearance-cat="head"]').click();
  const headFile = page.waitForResponse((response) => response.url().endsWith("/creator/sculpted/vpg-female-01.glb"));
  await pick("head_shape", "Head shape", "Generic 01");
  expect((await headFile).ok()).toBe(true);
  await expect(page.locator('[data-field-row="look:head_shape"]')).toContainText("GENERIC 01");
  await page.keyboard.press("Escape");
  await page.locator('[data-appearance-cat="face"]').click();
  await expect(page.locator('[data-field-row="look:face_number"]')).toContainText("PART OF THE HEAD");
  await page.keyboard.press("Escape");
  await page.locator('[data-appearance-cat="hair"]').click();
  await pick("hair_type", "Hair style", "Buns");
  await expect(page.locator('[data-field-row="look:hair_type"]')).toContainText("BUNS");
  await expect.poll(() => canvasHasContent(page, ".stage-canvas")).toBe(true);

  await page.reload();
  await openHair();
  await page.locator('[data-appearance-cat="hair"]').click();
  await expect(page.locator('[data-field-row="look:hair_type"]')).toContainText("BUNS");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator('[data-option-id="profile"]').click();
  const downloadPromise = page.waitForEvent("download");
  await page.locator('[data-profile-row="exportGlb"]').click();
  const glbBuf = readFileSync((await (await downloadPromise).path())!);
  const gltf = JSON.parse(glbBuf.subarray(20, 20 + glbBuf.readUInt32LE(12)).toString("utf8"));
  const alphaModes = Object.fromEntries(gltf.materials.map((material: { name: string; alphaMode: string }) => [material.name, material.alphaMode]));
  expect(alphaModes).toMatchObject({ head_mat: "MASK", hair_mat: "BLEND", face_details_mat: "BLEND" });
  expect(alphaModes).not.toHaveProperty("face_mat");
  expect(gltf.skins[0].joints).toHaveLength(71);
  expect(errors).toEqual([]);
});

test("HD character editor puts a woman on a sculpted body with the female rig, and keeps and exports it", async ({ page }) => {
  const errors = trackErrors(page);
  const openBody = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "HD Character Editor", exact: true }).click();
    await expect(page.locator('.stage-canvas[data-active="true"]')).toBeVisible({ timeout: 60_000 });
    await page.locator('[data-wrestler-id="lita"]').click();
    await page.locator('[data-option-id="appearance"]').click();
    await page.locator('[data-appearance-cat="body"]').click();
  };
  const pick = async (folder: string, option: string) => {
    await page.locator('[data-field-row="look:body_type"]').click();
    const picker = page.getByRole("dialog", { name: "Build" });
    await picker.getByRole("tab", { name: folder, exact: true }).click();
    await picker.getByRole("button", { name: option, exact: true }).click();
    await expect(page.locator(".picker-box")).toHaveCount(0);
  };
  const bones = page.locator("[data-rig-bones]");
  await page.goto("./");
  await openBody();
  await expect(bones).toHaveAttribute("data-rig-bones", "71");
  const bodyFile = page.waitForResponse((response) => response.url().endsWith("/creator/sculpted/body-vpg-female-01.glb"));
  await pick("Sculpted", "Generic 01");
  expect((await bodyFile).ok()).toBe(true);
  await expect(bones).toHaveAttribute("data-rig-bones", "73");
  await expect(page.locator('[data-field-row="look:body_type"]')).toContainText("GENERIC 01");
  await expect.poll(() => canvasHasContent(page, ".stage-canvas")).toBe(true);
  // One of the original builds takes the two bones away again.
  await pick("Female", "Build 15");
  await expect(bones).toHaveAttribute("data-rig-bones", "71");
  await pick("Sculpted", "Superhero");
  await expect(bones).toHaveAttribute("data-rig-bones", "73");

  await page.reload();
  await openBody();
  await expect(page.locator('[data-field-row="look:body_type"]')).toContainText("SUPERHERO");
  await expect(bones).toHaveAttribute("data-rig-bones", "73");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator('[data-option-id="profile"]').click();
  const downloadPromise = page.waitForEvent("download");
  await page.locator('[data-profile-row="exportGlb"]').click();
  const glbBuf = readFileSync((await (await downloadPromise).path())!);
  const gltf = JSON.parse(glbBuf.subarray(20, 20 + glbBuf.readUInt32LE(12)).toString("utf8"));
  const joints = gltf.skins[0].joints.map((joint: number) => gltf.nodes[joint].name);
  expect(joints).toHaveLength(73);
  expect(joints.slice(71)).toEqual(["breast_l", "breast_r"]);
  expect(gltf.nodes.find((node: { name: string }) => node.name === "spine_03").children).toEqual(expect.arrayContaining([71, 72]));
  expect(errors).toEqual([]);
});

test("HD character editor gives a man a sculpted hairstyle and beard on his original head", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("./");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "HD Character Editor", exact: true }).click();
  await expect(page.locator('.stage-canvas[data-active="true"]')).toBeVisible({ timeout: 60_000 });
  await page.locator('[data-wrestler-id="the-rock"]').click();
  await page.locator('[data-option-id="appearance"]').click();
  for (const { category, row, title, option, file } of [
    { category: "hair", row: "hair_type", title: "Hair style", option: "Long", file: "hair-long" },
    { category: "facial_hair", row: "facial_hair", title: "Facial hair", option: "Full beard", file: "hair-beard" },
  ]) {
    await page.locator(`[data-appearance-cat="${category}"]`).click();
    await page.locator(`[data-field-row="look:${row}"]`).click();
    const picker = page.getByRole("dialog", { name: title });
    await picker.getByRole("tab", { name: "Sculpted", exact: true }).click();
    const loaded = page.waitForResponse((response) => response.url().endsWith(`/creator/sculpted/${file}.glb`));
    await picker.getByRole("button", { name: option, exact: true }).click();
    expect((await loaded).ok()).toBe(true);
    await expect(page.locator(`[data-field-row="look:${row}"]`)).toContainText(option.toUpperCase());
    if (category === "hair") await expect(page.locator('[data-field-row="look:front_hair"]')).toContainText("PART OF THE HAIRSTYLE");
    await page.keyboard.press("Escape");
  }
  await expect.poll(() => canvasHasContent(page, ".stage-canvas")).toBe(true);
  expect(errors).toEqual([]);
});

/** What the preview canvas draws, as shares of its pixels, and how colourful the drawn part is. */
async function drawn(page: Page): Promise<{ solid: number; colour: number; wire: number; bones: number }> {
  return page.locator(".stage-canvas").evaluate((canvas: HTMLCanvasElement) => {
    const copy = document.createElement("canvas");
    copy.width = canvas.width;
    copy.height = canvas.height;
    const ctx = copy.getContext("2d")!;
    ctx.drawImage(canvas, 0, 0);
    const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
    let [solid, colour, wire, bones] = [0, 0, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = data.subarray(i, i + 4);
      if (a < 200) continue; // the booth shows through, or only the soft floor shadow is here
      solid += 1;
      colour += Math.max(r, g, b) - Math.min(r, g, b);
      if (b > 200 && b - r > 25) wire += 1;
      if (g > 180 && b < 150 && r < 215) bones += 1;
    }
    const pixels = data.length / 4;
    return { solid: solid / pixels, colour: colour / Math.max(solid, 1), wire: wire / pixels, bones: bones / pixels };
  });
}

for (const editor of ["Character Editor", "HD Character Editor"]) {
  test(`${editor} preview shows and hides the armature and mesh, and draws texture, clay or wireframe`, async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto("./");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: editor, exact: true }).click();
    await expect(page.locator('.stage-canvas[data-active="true"]')).toBeVisible({ timeout: 60_000 });
    await page.locator('[data-wrestler-id="the-rock"]').click();
    await expect(page.locator("[data-wrestler-title]")).toHaveText("THE ROCK");

    const controls = page.getByRole("group", { name: "Preview view" });
    const button = (name: string) => controls.getByRole("button", { name, exact: true });
    const pressed = (name: string, on: boolean) => expect(button(name)).toHaveAttribute("aria-pressed", String(on));

    // The textured mesh without the armature, as before.
    await pressed("armature", false);
    await pressed("mesh", true);
    await pressed("TEXTURE", true);
    await expect.poll(async () => (await drawn(page)).solid).toBeGreaterThan(0.08);
    const textured = await drawn(page);
    expect(textured.bones).toBeLessThan(0.001);
    expect(textured.wire).toBeLessThan(0.001);

    // Clay is the same solid shape without the colours.
    await button("CLAY").click();
    await pressed("CLAY", true);
    await pressed("TEXTURE", false);
    await expect.poll(async () => (await drawn(page)).colour).toBeLessThan(textured.colour * 0.7);
    expect((await drawn(page)).solid).toBeGreaterThan(textured.solid * 0.7);

    // Wireframe leaves gaps between the lines, and stays on when another wrestler is dressed.
    await button("WIREFRAME").click();
    await expect.poll(async () => (await drawn(page)).wire).toBeGreaterThan(0.01);
    expect((await drawn(page)).solid).toBeLessThan(textured.solid * 0.8);
    await page.keyboard.press("Escape");
    await page.locator('[data-wrestler-id="steve-austin"]').click();
    await expect(page.locator("[data-wrestler-title]")).toHaveText("STEVE AUSTIN");
    await expect.poll(async () => (await drawn(page)).wire).toBeGreaterThan(0.01);

    // The mesh and the armature are hidden and shown on their own.
    await button("mesh").click();
    await pressed("mesh", false);
    await expect(button("CLAY")).toBeDisabled();
    await expect.poll(async () => (await drawn(page)).solid).toBeLessThan(0.001);
    await button("armature").click();
    await pressed("armature", true);
    await expect.poll(async () => (await drawn(page)).bones).toBeGreaterThan(0.004);

    // A click leaves the keyboard with the menus; a control reached with Tab takes Enter itself.
    await expect(button("armature")).not.toBeFocused();
    await button("armature").focus();
    await page.keyboard.press("Enter");
    await pressed("armature", false);
    await button("armature").blur();

    // The FIGHTING STYLE rows, which a controller can reach, set the same view.
    await page.locator('[data-option-id="fightingStyle"]').click();
    const row = page.locator('[data-style-row="mesh"]');
    await expect(row).toContainText("HIDDEN");
    await row.click();
    await expect(row).toContainText("TEXTURE");
    await pressed("mesh", true);
    await pressed("TEXTURE", true);
    await expect.poll(async () => (await drawn(page)).solid).toBeGreaterThan(0.05);
    expect(errors).toEqual([]);
  });
}

for (const editor of ["Character Editor", "HD Character Editor"]) {
  test(`${editor} keeps the camera still while parts are edited, and at mid-body when the height changes`, async ({ page }) => {
    const errors = trackErrors(page);
    const canvas = page.locator(".stage-canvas");
    const cameraY = () => canvas.evaluate((el: HTMLCanvasElement) => Number(el.dataset.camTargetY));
    const camera = () => canvas.evaluate(({ dataset: d }: HTMLCanvasElement) => `${d.camAlpha} ${d.camRadius} ${d.camTargetY}`);
    /** Longer than the camera takes to move to another view. */
    const settle = () => page.waitForTimeout(500);
    await page.goto("./");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: editor, exact: true }).click();
    await expect(page.locator('.stage-canvas[data-active="true"]')).toBeVisible({ timeout: 60_000 });
    await page.locator('[data-wrestler-id="the-rock"]').click();
    await page.locator('[data-option-id="appearance"]').click();
    await settle();

    // Turned by hand, and brought closer with the wheel over the head, which is where the wheel goes: that view stays too.
    await page.keyboard.press("KeyA", { delay: 200 });
    const middleY = await cameraY();
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.2);
    for (let i = 0; i < 4; i += 1) await page.mouse.wheel(0, -240);
    await expect.poll(async () => Number(await canvas.getAttribute("data-cam-radius"))).toBeLessThan(2.2);
    await page.waitForTimeout(1500); // the wheel glides to a stop
    expect(await cameraY()).toBeGreaterThan(middleY + 0.15);
    const before = await camera();
    for (const [category, field] of [["face", "face_number"], ["hair", "hair_type"], ["feet", "boots"]]) {
      await page.locator(`[data-appearance-cat="${category}"]`).click();
      const row = page.locator(`[data-field-row="look:${field}"]`);
      const old = (await row.textContent()) ?? "";
      await page.keyboard.press("ArrowRight");
      await expect(row).not.toHaveText(old);
      await settle();
      expect(await camera(), `${category} open`).toBe(before);
      await page.keyboard.press("Escape");
      await settle();
      expect(await camera(), `${category} closed`).toBe(before);
    }

    // Leaving APPEARANCE shows the whole wrestler from the front. A new height moves the camera in proportion.
    await page.keyboard.press("Escape");
    await expect.poll(async () => Number(await canvas.getAttribute("data-cam-radius"))).toBeCloseTo(3.55, 3);
    expect(Number(await canvas.getAttribute("data-cam-target-x"))).toBeCloseTo(0, 3);
    await page.locator('[data-option-id="profile"]').click();
    const middle = await cameraY();
    expect(middle).toBeLessThan(1);
    const height = page.locator('[data-profile-row="height"]');
    const inches = async () => {
      const [, feet, rest] = /(\d+)\D+(\d+)/.exec((await height.textContent()) ?? "")!;
      return Number(feet) * 12 + Number(rest);
    };
    const tall = await inches();
    await height.getByRole("button", { name: "Previous HEIGHT", exact: true }).click();
    await expect.poll(inches).not.toBe(tall);
    expect((await cameraY()) / middle).toBeCloseTo((await inches()) / tall, 3);
    expect(errors).toEqual([]);
  });
}
