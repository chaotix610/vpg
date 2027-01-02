import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArenaData } from "@/content/arenas";
import { publicAssetUrl } from "@/content/assetPaths";
import { newState } from "@/content/creator2Types";
import { publishCustomImages, resetCustomImages } from "@/content/customImages";
import { GAME_SAVES_ENDPOINT, slugifyCharacterId } from "@/content/gameSavesEndpoint";
import { acquireImageUrls } from "@/save/imageUrls";
import { userImageRef } from "@/save/images";
import { createGameSavesService, gameSaves } from "../../../tools/game-saves";

/** Build a valid minimal RGBA PNG of `width x height` so tests carry no binary fixtures. */
function makePng(width: number, height: number, rgb: [number, number, number] = [200, 30, 30]): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 4, "ascii");
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  row[0] = 0;
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = rgb[0];
    row[2 + x * 3] = rgb[1];
    row[3 + x * 3] = rgb[2];
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

function sampleArena(id = "test_arena", extra: Partial<ArenaData> = {}): ArenaData {
  return {
    id,
    displayName: "Test Arena",
    stage: "raw_is_war",
    floor: "standard_floor",
    barricade: "standard_barricade",
    outer: "standard_outer",
    ...extra,
  };
}

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(path.join(os.tmpdir(), "vpg-game-saves-"));
});

afterEach(() => {
  resetCustomImages();
  vi.restoreAllMocks();
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("createGameSavesService", () => {
  it("saves a wrestler and an arena with a custom image to an isolated root and reloads them cleanly", async () => {
    const service = createGameSavesService({ root: tmpDir });
    const initial = await service.snapshot();
    expect(initial.arenas).toEqual({});
    expect(initial.characters).toEqual({});
    expect(initial.customImages).toEqual({});

    // Save a Creator 2 wrestler
    const wrestler = { ...newState(), id: "iron_volt", name: "Iron Volt" };
    const afterChar = await service.apply({
      kind: "character",
      revision: initial.revision,
      id: "iron_volt",
      character: wrestler,
      images: [],
    });
    expect(afterChar.revision).not.toBe(initial.revision);
    expect(Object.keys(afterChar.characters)).toEqual(["iron_volt"]);
    const savedCharDisk = JSON.parse(readFileSync(path.join(tmpDir, "data/creator2/characters/iron_volt.json"), "utf8"));
    expect(savedCharDisk.$schema).toBe("../../../schemas/creator2-character.schema.json");
    expect(savedCharDisk.id).toBe("iron_volt");
    expect(savedCharDisk.name).toBe("Iron Volt");

    // Save an arena with a PNG image
    const png = makePng(8, 4);
    const imgId = sha256(png);
    const arena = sampleArena("custom_raw", {
      displayName: "Custom RAW",
      ringTextures: { mat_canvas: userImageRef(imgId) },
    });
    const afterArena = await service.apply({
      kind: "arena",
      revision: afterChar.revision,
      id: "custom_raw",
      arena,
      images: [{ id: imgId, data: png.toString("base64") }],
    });
    expect(afterArena.arenas.custom_raw?.displayName).toBe("Custom RAW");
    expect(afterArena.customImages[imgId]).toBe("png");
    expect(existsSync(path.join(tmpDir, `public/assets/textures/custom/${imgId}.png`))).toBe(true);
    const savedArenaDisk = JSON.parse(readFileSync(path.join(tmpDir, "data/environments/arenas/custom_raw.json"), "utf8"));
    expect(savedArenaDisk.$schema).toBe("../../../schemas/arenas.schema.json");
    expect(savedArenaDisk.ringTextures.mat_canvas).toBe(userImageRef(imgId));

    // A second arena reusing the already-saved image needs no re-upload
    const afterSecond = await service.apply({
      kind: "arena",
      revision: afterArena.revision,
      id: "custom_raw_two",
      arena: sampleArena("custom_raw_two", { ringTextures: { mat_apron: userImageRef(imgId) } }),
      images: [],
    });
    expect(Object.keys(afterSecond.arenas).sort()).toEqual(["custom_raw", "custom_raw_two"]);

    // Fresh service instance ("restart") reads everything back
    const restarted = createGameSavesService({ root: tmpDir });
    const reloaded = await restarted.snapshot();
    expect(reloaded.revision).toBe(afterSecond.revision);
    expect(reloaded.characters.iron_volt).toMatchObject({ id: "iron_volt", name: "Iron Volt" });
    expect(reloaded.arenas.custom_raw).toMatchObject({ id: "custom_raw", displayName: "Custom RAW" });
    expect(reloaded.customImages[imgId]).toBe("png");

    // Delete game wrestler
    const afterDelete = await restarted.apply({
      kind: "delete-character",
      revision: reloaded.revision,
      id: "iron_volt",
    });
    expect(afterDelete.characters).toEqual({});
    expect(existsSync(path.join(tmpDir, "data/creator2/characters/iron_volt.json"))).toBe(false);
  });

  it("rejects stale revisions when a file changes on disk without overwriting it", async () => {
    const service = createGameSavesService({ root: tmpDir });
    const snap1 = await service.snapshot();
    const snap2 = await service.apply({
      kind: "arena",
      revision: snap1.revision,
      id: "raw",
      arena: sampleArena("raw", { displayName: "First Version" }),
      images: [],
    });

    // External edit on disk
    const arenaFile = path.join(tmpDir, "data/environments/arenas/raw.json");
    const edited = JSON.parse(readFileSync(arenaFile, "utf8"));
    edited.displayName = "Edited Externally";
    writeFileSync(arenaFile, `${JSON.stringify(edited, null, 2)}\n`);

    await expect(
      service.apply({
        kind: "arena",
        revision: snap2.revision,
        id: "raw",
        arena: sampleArena("raw", { displayName: "Stale Overwrite" }),
        images: [],
      }),
    ).rejects.toThrow(/changed on disk/i);

    expect(JSON.parse(readFileSync(arenaFile, "utf8")).displayName).toBe("Edited Externally");
  });

  it("validates ids, hashes, dimensions, schemas and references, leaving no partial files on error", async () => {
    const service = createGameSavesService({ root: tmpDir });
    const { revision } = await service.snapshot();
    const png = makePng(4, 4);
    const imgId = sha256(png);

    // Unsafe traversal id
    await expect(
      service.apply({ kind: "arena", revision, id: "../escape", arena: sampleArena("../escape"), images: [] }),
    ).rejects.toThrow(/Invalid arena id/);
    await expect(
      service.apply({ kind: "character", revision, id: "../escape", character: newState(), images: [] }),
    ).rejects.toThrow(/Invalid character id/);

    // Mismatched hash
    await expect(
      service.apply({
        kind: "arena",
        revision,
        id: "bad_hash",
        arena: sampleArena("bad_hash", { ringTextures: { mat_canvas: userImageRef("a".repeat(64)) } }),
        images: [{ id: "a".repeat(64), data: png.toString("base64") }],
      }),
    ).rejects.toThrow(/hash does not match/i);

    // Non-PNG/JPEG bytes
    const garbage = Buffer.from("not an image at all");
    const garbageId = sha256(garbage);
    await expect(
      service.apply({
        kind: "arena",
        revision,
        id: "bad_bytes",
        arena: sampleArena("bad_bytes", { ringTextures: { mat_canvas: userImageRef(garbageId) } }),
        images: [{ id: garbageId, data: garbage.toString("base64") }],
      }),
    ).rejects.toThrow(/Only PNG and JPEG/);

    // Oversized image dimensions (> 2048px)
    const hugeHeader = makePng(4, 4);
    hugeHeader.writeUInt32BE(3000, 16);
    const hugeId = sha256(hugeHeader);
    await expect(
      service.apply({
        kind: "arena",
        revision,
        id: "too_wide",
        arena: sampleArena("too_wide", { ringTextures: { mat_canvas: userImageRef(hugeId) } }),
        images: [{ id: hugeId, data: hugeHeader.toString("base64") }],
      }),
    ).rejects.toThrow(/2048/);

    // Unused uploaded image
    await expect(
      service.apply({
        kind: "arena",
        revision,
        id: "unused_img",
        arena: sampleArena("unused_img"),
        images: [{ id: imgId, data: png.toString("base64") }],
      }),
    ).rejects.toThrow(/not referenced/);

    // Missing referenced image
    await expect(
      service.apply({
        kind: "arena",
        revision,
        id: "missing_img",
        arena: sampleArena("missing_img", { ringTextures: { mat_canvas: userImageRef(imgId) } }),
        images: [],
      }),
    ).rejects.toThrow(/missing from both/);

    // Incompatible stage/piece
    await expect(
      service.apply({
        kind: "arena",
        revision,
        id: "bad_piece",
        arena: sampleArena("bad_piece", { stage: "raw_is_war", floor: "royal_rumble_floor" }),
        images: [],
      }),
    ).rejects.toThrow(/does not fit stage/);

    // Nothing was written
    expect(existsSync(path.join(tmpDir, "data/environments/arenas"))).toBe(false);
    expect(existsSync(path.join(tmpDir, "public/assets/textures/custom"))).toBe(false);
  });

  it("rolls back all staged files and restores originals if a multi-file commit fails mid-way", async () => {
    const png = makePng(4, 2);
    const imgId = sha256(png);
    const initialService = createGameSavesService({ root: tmpDir });
    const snap0 = await initialService.snapshot();
    const snap1 = await initialService.apply({
      kind: "arena",
      revision: snap0.revision,
      id: "existing",
      arena: sampleArena("existing", { displayName: "Original Name" }),
      images: [],
    });

    // Fail on the second file commit (after the image is committed, before the arena JSON commits)
    let commits = 0;
    const failing = createGameSavesService({
      root: tmpDir,
      beforeCommit() {
        commits += 1;
        if (commits === 2) throw new Error("Simulated disk failure");
      },
    });

    await expect(
      failing.apply({
        kind: "arena",
        revision: snap1.revision,
        id: "existing",
        arena: sampleArena("existing", {
          displayName: "Should Roll Back",
          ringTextures: { mat_canvas: userImageRef(imgId) },
        }),
        images: [{ id: imgId, data: png.toString("base64") }],
      }),
    ).rejects.toThrow("Simulated disk failure");

    // Image must be removed, existing arena untouched, and zero .tmp files left behind
    expect(existsSync(path.join(tmpDir, `public/assets/textures/custom/${imgId}.png`))).toBe(false);
    expect(JSON.parse(readFileSync(path.join(tmpDir, "data/environments/arenas/existing.json"), "utf8")).displayName).toBe(
      "Original Name",
    );
    const leftoverArenaFiles = readdirSync(path.join(tmpDir, "data/environments/arenas")).filter((f) => f.endsWith(".tmp"));
    const leftoverImageFiles = readdirSync(path.join(tmpDir, "public/assets/textures/custom")).filter((f) => f.endsWith(".tmp"));
    expect(leftoverArenaFiles).toEqual([]);
    expect(leftoverImageFiles).toEqual([]);
  });
});

describe("gameSaves Vite middleware security", () => {
  it("enforces localhost, origin and content-type checks over HTTP", async () => {
    const plugin = gameSaves({ root: tmpDir });
    const handlers: ((req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void)[] = [];
    const configure = typeof plugin.configureServer === "function" ? plugin.configureServer : plugin.configureServer?.handler;
    configure?.call(
      {} as never,
      {
        middlewares: { use: (fn: (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void) => handlers.push(fn) },
      } as never,
    );

    const server = http.createServer((req, res) => {
      handlers[0](req, res, () => {
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const base = `http://127.0.0.1:${port}`;
    try {
      const getRes = await fetch(`${base}${GAME_SAVES_ENDPOINT}`);
      expect(getRes.status).toBe(200);
      const snap = (await getRes.json()) as { revision: string };
      expect(snap.revision).toMatch(/^[a-f0-9]{64}$/);

      // Reject cross-origin POST
      const badOrigin = await fetch(`${base}${GAME_SAVES_ENDPOINT}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
        body: JSON.stringify({ kind: "arena", revision: snap.revision, id: "a", arena: sampleArena("a"), images: [] }),
      });
      expect(badOrigin.status).toBe(403);

      // Accept valid same-origin POST
      const okPost = await fetch(`${base}${GAME_SAVES_ENDPOINT}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify({ kind: "arena", revision: snap.revision, id: "live_raw", arena: sampleArena("live_raw"), images: [] }),
      });
      expect(okPost.status).toBe(200);
      expect(existsSync(path.join(tmpDir, "data/environments/arenas/live_raw.json"))).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("acquireImageUrls project-first resolution", () => {
  it("resolves project custom images before consulting IndexedDB with zero warnings", async () => {
    const id = "c".repeat(64);
    publishCustomImages({ [id]: "png" });
    const lease = await acquireImageUrls([userImageRef(id)]);
    try {
      expect(lease.warnings).toEqual([]);
      expect(lease.resolve(userImageRef(id))).toBe(publicAssetUrl(`assets/textures/custom/${id}.png`));
    } finally {
      lease.release();
    }
  });
});

describe("slugifyCharacterId", () => {
  it("produces filesystem-safe lowercase ids and increments on collision", () => {
    expect(slugifyCharacterId("Stone Cold!", [])).toBe("stone_cold");
    expect(slugifyCharacterId("Stone Cold!", ["stone_cold"])).toBe("stone_cold_2");
    expect(slugifyCharacterId("!!!", [])).toBe("wrestler");
  });
});
