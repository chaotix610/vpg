import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { build as viteBuild } from "vite";
import { savedRecords } from "./saves";

test.describe.configure({ timeout: 240_000 });

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".glb": "model/gltf-binary",
  ".bin": "application/octet-stream",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".woff2": "font/woff2",
};

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

interface RunningServer {
  url: string;
  stop(): Promise<void>;
}

async function startTempViteDev(tempRoot: string): Promise<RunningServer> {
  const port = await freePort();
  const viteBin = path.join(REPO_ROOT, "node_modules/.bin/vite");
  const child: ChildProcess = spawn(viteBin, ["--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    cwd: REPO_ROOT,
    env: { ...process.env, VPG_GAME_SAVES_ROOT: tempRoot },
    stdio: "pipe",
  });
  let logs = "";
  child.stderr?.on("data", (chunk) => (logs += String(chunk)));
  child.stdout?.on("data", (chunk) => (logs += String(chunk)));
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForHttp(`${url}/__vpg/game-saves`);
  } catch (error) {
    child.kill("SIGTERM");
    throw new Error(`${(error as Error).message}\n${logs}`);
  }
  return {
    url,
    async stop() {
      if (child.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        child.kill("SIGTERM");
        setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
        }, 3000);
      });
    },
  };
}

/** Static HTTP server mimicking a deployed production bundle (no `/__vpg/game-saves` endpoint). */
async function startBundleServer(distDir: string, tempPublicDir: string): Promise<RunningServer> {
  const repoPublicDir = path.join(REPO_ROOT, "public");
  const server = http.createServer((req, res) => {
    const rawPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
    const rel = rawPath === "/" ? "index.html" : rawPath.replace(/^\/+/, "");
    const candidates = [
      path.resolve(distDir, rel),
      path.resolve(tempPublicDir, rel),
      path.resolve(repoPublicDir, rel),
    ];
    for (const [candidate, root] of [
      [candidates[0], distDir],
      [candidates[1], tempPublicDir],
      [candidates[2], repoPublicDir],
    ] as const) {
      if (candidate !== root && !candidate.startsWith(root + path.sep)) continue;
      if (existsSync(candidate) && !readdirSyncSafeIsDir(candidate)) {
        const ext = path.extname(candidate).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
        res.end(readFileSync(candidate));
        return;
      }
    }
    // SPA fallback (like vite preview / static hosting)
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(readFileSync(path.join(distDir, "index.html")));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function readdirSyncSafeIsDir(filePath: string): boolean {
  try {
    readdirSync(filePath);
    return true;
  } catch {
    return false;
  }
}

async function openArenaScreen(page: Page, baseUrl: string, item: "Arena Editor" | "Arena Viewer") {
  await page.goto(`${baseUrl}/`);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: item, exact: true }).click();
}

test("remembers Save to Game vs My Saves, asks Replace or Copy on game arenas, and reports disk conflicts", async ({ page }) => {
  const errors = trackErrors(page);
  const rawArena = JSON.parse(readFileSync(path.join(REPO_ROOT, "data/environments/arenas/raw.json"), "utf8"));
  delete rawArena.$schema;

  let snapshot = {
    revision: "rev-1",
    arenas: { raw: rawArena } as Record<string, Record<string, unknown>>,
    characters: {} as Record<string, unknown>,
    customImages: {} as Record<string, "png" | "jpg">,
  };
  let rejectNextWithConflict = false;
  const posted: unknown[] = [];

  await page.route("**/__vpg/game-saves", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: snapshot });
    }
    const body = route.request().postDataJSON() as Record<string, unknown>;
    posted.push(body);
    if (rejectNextWithConflict) {
      rejectNextWithConflict = false;
      return route.fulfill({ status: 409, json: { error: "Game files changed on disk. Reload before saving." } });
    }
    if (body.kind === "arena") {
      const id = String(body.id);
      snapshot = {
        ...snapshot,
        revision: `rev-${posted.length + 1}`,
        arenas: { ...snapshot.arenas, [id]: body.arena as Record<string, unknown> },
      };
    }
    return route.fulfill({ json: snapshot });
  });

  await openArenaScreen(page, ".", "Arena Editor");
  await expect(page.locator(".start__warning")).toContainText("Save to Game");
  await page.locator(".row", { hasText: "RAW is WAR" }).locator(".row__name").click();

  // Clicking a game arena on the local dev server opens it with its original id
  await expect(page.getByLabel("Arena ID")).toHaveValue("raw");
  await expect(page.getByRole("button", { name: "Save to Game", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".work__loading")).toHaveCount(0, { timeout: 60_000 });

  // Saving an existing game arena asks Replace or Save as Copy
  await page.getByLabel("Display name").fill("RAW is WAR Remastered");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Replace it, or save as a copy");
  await dialog.getByRole("button", { name: "REPLACE GAME ARENA" }).click();
  await expect(page.locator(".panel__status").first()).toContainText("Saved “RAW is WAR Remastered” to the game");
  expect(snapshot.arenas.raw.displayName).toBe("RAW is WAR Remastered");

  // Disk conflict (409) reports cleanly without losing the draft
  rejectNextWithConflict = true;
  await page.getByLabel("Display name").fill("Conflict Attempt");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.getByRole("button", { name: "REPLACE GAME ARENA" }).click();
  await expect(page.locator(".panel__status").first()).toContainText("Game files changed on disk");
  await expect(page.getByLabel("Display name")).toHaveValue("Conflict Attempt");

  // Switching to Save to My Saves is remembered across a reload
  await page.getByRole("button", { name: "Save to My Saves", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save to My Saves", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await openArenaScreen(page, ".", "Arena Editor");
  await expect(page.getByRole("button", { name: "Save to My Saves", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(errors.filter((e) => !e.includes("status of 409"))).toEqual([]);
});

test("saves wrestler and arena with image to temp project without reloading, survives restart and appears in bundle", async ({
  browser,
}) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "vpg-s3-e2e-"));
  // Seed the temp root with shipped arenas so Arena Editor has stages/arenas to work with
  cpSync(path.join(REPO_ROOT, "data/environments/arenas"), path.join(tempRoot, "data/environments/arenas"), {
    recursive: true,
  });

  let devServer: RunningServer | null = null;
  let bundleServer: RunningServer | null = null;

  try {
    // 1. Start real Vite dev server against the isolated temp root
    devServer = await startTempViteDev(tempRoot);
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = trackErrors(page);

    // 2. Save a Creator 2 wrestler to the game and verify zero page reload
    await page.goto(`${devServer.url}/?unified=male`);
    await expect(page.locator("canvas.stage-canvas")).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
    await page.getByRole("option", { name: /UNIFIED BASE \(MALE\).*BASE/ }).click();
    await page.getByRole("button", { name: /PROFILE & EXPORT/ }).click();
    await expect(page.getByRole("button", { name: /SAVE DESTINATION.*SAVE TO GAME/ })).toBeVisible();

    const nameInput = page.getByLabel("Wrestler name");
    await nameInput.fill("Iron Sentinel");
    await nameInput.press("Enter");

    await page.evaluate(() => {
      (window as unknown as { __noReloadToken?: string }).__noReloadToken = "alive-creator2";
    });
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: /SAVE WRESTLER/ }).click();
    await downloadPromise;
    await expect(page.getByText("SAVED TO GAME AND JSON")).toBeVisible();
    await page.waitForTimeout(1000);
    expect(await page.evaluate(() => (window as unknown as { __noReloadToken?: string }).__noReloadToken)).toBe("alive-creator2");
    expect(existsSync(path.join(tempRoot, "data/creator2/characters/iron_sentinel.json"))).toBe(true);

    // 3. Save a new Arena with an imported PNG to the game and verify zero page reload
    await openArenaScreen(page, devServer.url, "Arena Editor");
    const rawRow = page.locator(".row", { hasText: "RAW is WAR" });
    await rawRow.hover();
    await rawRow.locator(".row__clone").click();
    await expect(page.locator(".work__loading")).toHaveCount(0, { timeout: 60_000 });

    await page.getByLabel("Arena ID").fill("s3_custom_arena");
    await page.getByLabel("Display name").fill("S3 Custom Arena");

    const png = await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(4, 2);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#19a84b";
      ctx.fillRect(0, 0, 4, 2);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      return [...new Uint8Array(await blob.arrayBuffer())];
    });
    const chooser = page.waitForEvent("filechooser");
    await page.locator(".slot", { hasText: "Canvas" }).getByRole("button", { name: "Import image…" }).click();
    await (await chooser).setFiles({ name: "Green Mat.png", mimeType: "image/png", buffer: Buffer.from(png) });
    await expect(page.locator(".panel__status").first()).toContainText("Imported “Green Mat”");
    await expect(page.locator(".work__loading")).toHaveCount(0, { timeout: 60_000 });

    await page.evaluate(() => {
      (window as unknown as { __noReloadToken?: string }).__noReloadToken = "alive-arena";
    });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator(".panel__status").first()).toContainText("Saved “S3 Custom Arena” to the game");
    await page.waitForTimeout(1200);
    expect(await page.evaluate(() => (window as unknown as { __noReloadToken?: string }).__noReloadToken)).toBe("alive-arena");

    const savedArenaPath = path.join(tempRoot, "data/environments/arenas/s3_custom_arena.json");
    expect(existsSync(savedArenaPath)).toBe(true);
    const savedArenaJson = JSON.parse(readFileSync(savedArenaPath, "utf8")) as { ringTextures: { mat_canvas: string } };
    const imageMatch = /^user-image:([a-f0-9]{64})$/.exec(savedArenaJson.ringTextures.mat_canvas);
    expect(imageMatch).not.toBeNull();
    expect(existsSync(path.join(tempRoot, `public/assets/textures/custom/${imageMatch![1]}.png`))).toBe(true);

    expect(errors).toEqual([]);
    await context.close();

    // 4. Restart the dev server and open a brand-new browser context with empty storage
    await devServer.stop();
    devServer = await startTempViteDev(tempRoot);

    const freshContext = await browser.newContext();
    const freshPage = await freshContext.newPage();
    const freshErrors = trackErrors(freshPage);

    await freshPage.goto(`${devServer.url}/?unified=male`);
    await expect(freshPage.locator("canvas.stage-canvas")).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
    await expect(freshPage.getByRole("option", { name: /IRON SENTINEL.*GAME/ })).toBeVisible();

    await openArenaScreen(freshPage, devServer.url, "Arena Viewer");
    const arenaRow = freshPage.locator(".row", { hasText: "S3 Custom Arena" });
    await expect(arenaRow).toBeVisible();
    await arenaRow.click();
    await expect(freshPage.locator(".loading")).toHaveCount(0, { timeout: 60_000 });
    await expect(freshPage.locator(".hud__warning")).toHaveCount(0);
    expect(freshErrors).toEqual([]);
    await freshContext.close();

    await devServer.stop();
    devServer = null;

    // 5. Build a production bundle (copyPublicDir: false) with the temp root and open it with zero saved data
    const distDir = path.join(tempRoot, "dist");
    const previousEnv = process.env.VPG_GAME_SAVES_ROOT;
    process.env.VPG_GAME_SAVES_ROOT = tempRoot;
    try {
      await viteBuild({
        configFile: path.join(REPO_ROOT, "vite.config.ts"),
        logLevel: "silent",
        build: { outDir: distDir, copyPublicDir: false, emptyOutDir: true },
      });
    } finally {
      if (previousEnv === undefined) delete process.env.VPG_GAME_SAVES_ROOT;
      else process.env.VPG_GAME_SAVES_ROOT = previousEnv;
    }

    bundleServer = await startBundleServer(distDir, path.join(tempRoot, "public"));
    const onlineContext = await browser.newContext();
    const onlinePage = await onlineContext.newPage();
    const onlineErrors = trackErrors(onlinePage);

    // Online bundle shows the saved game arena and loads its custom image with zero warnings
    await openArenaScreen(onlinePage, bundleServer.url, "Arena Viewer");
    const bundledArenaRow = onlinePage.locator(".row", { hasText: "S3 Custom Arena" });
    await expect(bundledArenaRow).toBeVisible();
    await expect(bundledArenaRow.locator(".row__tag")).toHaveCount(0);
    await bundledArenaRow.click();
    await expect(onlinePage.locator(".loading")).toHaveCount(0, { timeout: 60_000 });
    await expect(onlinePage.locator(".hud__warning")).toHaveCount(0);

    // Online bundle shows the saved game wrestler, hides Save to Game, and saves edits as the player's own copy
    await onlinePage.goto(`${bundleServer.url}/?unified=male`);
    await expect(onlinePage.locator("canvas.stage-canvas")).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
    const gameWrestlerRow = onlinePage.getByRole("option", { name: /IRON SENTINEL.*GAME/ });
    await expect(gameWrestlerRow).toBeVisible();
    await gameWrestlerRow.click();
    await onlinePage.getByRole("button", { name: /PROFILE & EXPORT/ }).click();
    await expect(onlinePage.getByRole("button", { name: /SAVE DESTINATION/ })).toHaveCount(0);
    await expect(onlinePage.getByRole("button", { name: /DELETE/ })).toHaveCount(0);

    const onlineDownload = onlinePage.waitForEvent("download");
    await onlinePage.getByRole("button", { name: /SAVE WRESTLER/ }).click();
    await onlineDownload;
    await expect(onlinePage.getByText("SAVED TO ROSTER AND JSON")).toBeVisible();
    await expect.poll(async () => (await savedRecords(onlinePage, "creator2")).map((r) => r.value.name)).toEqual([
      "Iron Sentinel",
    ]);

    expect(onlineErrors).toEqual([]);
    await onlineContext.close();
  } finally {
    await devServer?.stop();
    await bundleServer?.stop();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
