import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, readdir, realpath } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import type { Plugin } from "vite";
import type { ArenaData } from "../src/content/arenas.ts";
import { isCreatorLocalHost } from "../src/content/creatorPartsEndpoint.ts";
import {
  ARENA_ID_PATTERN,
  CHARACTER_ID_PATTERN,
  CUSTOM_IMAGE_ID_PATTERN,
  GAME_SAVES_ENDPOINT,
  type CustomImageMap,
  type GameSaveRequest,
  type GameSavesSnapshot,
  type UploadedCustomImage,
} from "../src/content/gameSavesEndpoint.ts";
import { IMAGE_LIMITS, referencedImages, sniffImage } from "../src/save/images.ts";
import { writeFilesAtomically } from "./creator-parts.ts";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const GAME_DATA_ID = "virtual:game-data";
const MAX_BODY_BYTES = 48 * 1024 * 1024;
const ARENA_SCHEMA_REF = "../../../schemas/arenas.schema.json";
const CHARACTER_SCHEMA_REF = "../../../schemas/creator2-character.schema.json";

export interface GameSavesOptions {
  /** Project root where data/ and public/assets/textures/custom/ are read and written. Defaults to repo root. */
  root?: string;
  /** Internal test hook invoked before each atomic rename/delete during commit. */
  beforeCommit?: (file: string) => void;
}

class RequestError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

function readJsonDirSync(dir: string): Record<string, Record<string, unknown>> {
  if (!existsSync(dir)) return {};
  const out: Record<string, Record<string, unknown>> = {};
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort();
  for (const name of files) {
    const id = name.slice(0, -5);
    const parsed = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as Record<string, unknown>;
    const { $schema: _schema, ...rest } = parsed;
    out[id] = { ...rest, id };
  }
  return out;
}

/**
 * Bundles data/environments/arenas/*.json and data/creator2/characters/*.json
 * through a virtual module rather than `import.meta.glob`, so writing or adding
 * game files on the dev server never triggers a Vite full-page reload.
 */
export function bundledGameData(options: { root?: string } = {}): Plugin {
  const root = path.resolve(options.root ?? REPO_ROOT);
  const arenasDir = path.join(root, "data/environments/arenas");
  const charactersDir = path.join(root, "data/creator2/characters");

  return {
    name: "vpg-bundled-game-data",
    resolveId(id) {
      if (id === GAME_DATA_ID) return `\0${GAME_DATA_ID}`;
    },
    load(id) {
      if (id !== `\0${GAME_DATA_ID}`) return;
      // If a custom root has no arenas yet, fall back to the repo's shipped arenas only when the directory is absent.
      const effectiveArenasDir = existsSync(arenasDir) ? arenasDir : path.join(REPO_ROOT, "data/environments/arenas");
      const arenas = readJsonDirSync(effectiveArenasDir);
      const characters = readJsonDirSync(charactersDir);
      return [
        `export const bundledArenas = ${JSON.stringify(arenas)};`,
        `export const bundledCreator2Characters = ${JSON.stringify(characters)};`,
      ].join("\n");
    },
  };
}

interface StageSpec {
  id: string;
  floors: string[];
  barricades: string[];
  outers: string[];
}

interface ArenaPieceSpec {
  id: string;
  kind: "floor" | "barricade" | "outer";
}

function createValidators() {
  const ajv = new Ajv2020({ allErrors: true });
  const arenaSchema = JSON.parse(readFileSync(path.join(REPO_ROOT, "schemas/arenas.schema.json"), "utf8"));
  const characterSchema = JSON.parse(readFileSync(path.join(REPO_ROOT, "schemas/creator2-character.schema.json"), "utf8"));
  return {
    ajv,
    validateArenaSchema: ajv.compile(arenaSchema),
    validateCharacterSchema: ajv.compile(characterSchema),
  };
}

function collectAssetPaths(value: unknown, out: string[]): void {
  if (typeof value === "string" && value.startsWith("assets/")) {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const child of value) collectAssetPaths(child, out);
  } else if (value && typeof value === "object") {
    for (const child of Object.values(value)) collectAssetPaths(child, out);
  }
}

export interface GameSavesService {
  readonly root: string;
  readonly arenasDir: string;
  readonly charactersDir: string;
  readonly customImagesDir: string;
  snapshot(): Promise<GameSavesSnapshot>;
  apply(payload: GameSaveRequest): Promise<GameSavesSnapshot>;
}

/** Core filesystem operations for Save to Game, parameterized by root so tests stay isolated. */
export function createGameSavesService(options: GameSavesOptions = {}): GameSavesService {
  const root = path.resolve(options.root ?? REPO_ROOT);
  const arenasDir = path.join(root, "data/environments/arenas");
  const charactersDir = path.join(root, "data/creator2/characters");
  const customImagesDir = path.join(root, "public/assets/textures/custom");
  const { ajv, validateArenaSchema, validateCharacterSchema } = createValidators();

  const readDirSorted = async (dir: string): Promise<string[]> => {
    try {
      return (await readdir(dir, { withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  };

  async function snapshot(): Promise<GameSavesSnapshot> {
    const hash = createHash("sha256");
    const arenas: Record<string, ArenaData> = {};
    const characters: Record<string, unknown> = {};
    const customImages: CustomImageMap = {};

    const arenaFiles = (await readDirSorted(arenasDir)).filter((name) => name.endsWith(".json"));
    for (const name of arenaFiles) {
      const raw = await readFile(path.join(arenasDir, name), "utf8");
      hash.update(`arena:${name}\0`).update(raw).update("\0");
      const id = name.slice(0, -5);
      const parsed = JSON.parse(raw) as ArenaData & { $schema?: string };
      const { $schema: _schema, ...rest } = parsed;
      arenas[id] = { ...rest, id };
    }

    const characterFiles = (await readDirSorted(charactersDir)).filter((name) => name.endsWith(".json"));
    for (const name of characterFiles) {
      const raw = await readFile(path.join(charactersDir, name), "utf8");
      hash.update(`character:${name}\0`).update(raw).update("\0");
      const id = name.slice(0, -5);
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const { $schema: _schema, ...rest } = parsed;
      characters[id] = { ...rest, id };
    }

    const imageFiles = await readDirSorted(customImagesDir);
    for (const name of imageFiles) {
      const match = /^([a-f0-9]{64})\.(png|jpg)$/.exec(name);
      if (!match) continue;
      customImages[match[1]] = match[2] as "png" | "jpg";
      hash.update(`image:${name}\0`);
    }

    return { revision: hash.digest("hex"), arenas, characters, customImages };
  }

  function loadStagesAndPieces(): { stages: Map<string, StageSpec>; pieces: Map<string, ArenaPieceSpec> } {
    const stagesPath = existsSync(path.join(root, "data/environments/stages.json"))
      ? path.join(root, "data/environments/stages.json")
      : path.join(REPO_ROOT, "data/environments/stages.json");
    const stagesJson = JSON.parse(readFileSync(stagesPath, "utf8")) as { stages: StageSpec[] };
    const stages = new Map(stagesJson.stages.map((stage) => [stage.id, stage]));

    const partsDir = existsSync(path.join(root, "data/environments/arena-parts"))
      ? path.join(root, "data/environments/arena-parts")
      : path.join(REPO_ROOT, "data/environments/arena-parts");
    const pieces = new Map<string, ArenaPieceSpec>();
    if (existsSync(partsDir)) {
      for (const entry of readdirSync(partsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
        const piece = JSON.parse(readFileSync(path.join(partsDir, entry.name), "utf8")) as ArenaPieceSpec;
        pieces.set(piece.id, piece);
      }
    }
    return { stages, pieces };
  }

  function assetExists(assetPath: string): boolean {
    for (const baseRoot of root === REPO_ROOT ? [REPO_ROOT] : [root, REPO_ROOT]) {
      const assetRoot = path.join(baseRoot, "public", "assets");
      const full = path.resolve(baseRoot, "public", assetPath);
      if (full.startsWith(assetRoot + path.sep) && existsSync(full)) return true;
    }
    return false;
  }

  async function validateAndPrepareImages(
    uploads: UploadedCustomImage[] | undefined,
    payload: unknown,
    existingImages: CustomImageMap,
  ): Promise<Map<string, Buffer>> {
    const referenced = referencedImages(payload);
    const list = Array.isArray(uploads) ? uploads : [];
    const prepared = new Map<string, { ext: "png" | "jpg"; bytes: Buffer }>();

    for (const upload of list) {
      if (!upload || typeof upload !== "object" || !CUSTOM_IMAGE_ID_PATTERN.test(upload.id) || typeof upload.data !== "string") {
        throw new RequestError(422, "Invalid custom image upload.");
      }
      if (!referenced.has(upload.id)) {
        throw new RequestError(422, `Uploaded image ${upload.id.slice(0, 8)} is not referenced by this save.`);
      }
      const bytes = Buffer.from(upload.data, "base64");
      if (!bytes.length || bytes.length > IMAGE_LIMITS.imageBytes) {
        throw new RequestError(413, "Each image must be 4 MiB or smaller.");
      }
      const header = sniffImage(bytes);
      if (!header) throw new RequestError(422, "Only PNG and JPEG images can be saved to the game.");
      if (
        header.width > IMAGE_LIMITS.imageSide ||
        header.height > IMAGE_LIMITS.imageSide ||
        header.width * header.height > IMAGE_LIMITS.imagePixels
      ) {
        throw new RequestError(422, "Each image must be at most 2048×2048 pixels.");
      }
      const actualHash = createHash("sha256").update(bytes).digest("hex");
      if (actualHash !== upload.id) {
        throw new RequestError(422, "Uploaded image hash does not match its bytes.");
      }
      const ext: "png" | "jpg" = header.mime === "image/png" ? "png" : "jpg";
      prepared.set(upload.id, { ext, bytes });
    }

    for (const id of referenced) {
      if (!existingImages[id] && !prepared.has(id)) {
        throw new RequestError(422, `Referenced image ${id.slice(0, 8)} is missing from both the project and the upload.`);
      }
    }

    const filesToWrite = new Map<string, Buffer>();
    for (const [id, { ext, bytes }] of prepared) {
      const existingExt = existingImages[id];
      if (existingExt) {
        const existingPath = path.join(customImagesDir, `${id}.${existingExt}`);
        const diskBytes = await readFile(existingPath);
        const diskHash = createHash("sha256").update(diskBytes).digest("hex");
        if (diskHash === id) continue;
      }
      filesToWrite.set(path.join(customImagesDir, `${id}.${ext}`), bytes);
    }
    return filesToWrite;
  }

  async function ensureDirInsideRoot(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true });
    const actualRoot = await realpath(root);
    const actualDir = await realpath(dir);
    if (actualDir !== dir) throw new RequestError(422, "Save paths must stay inside the repository.");
    if (actualDir !== actualRoot && !actualDir.startsWith(actualRoot + path.sep)) {
      throw new RequestError(422, "Save paths must stay inside the repository.");
    }
  }

  async function apply(payload: GameSaveRequest): Promise<GameSavesSnapshot> {
    if (!payload || typeof payload !== "object") throw new RequestError(422, "Invalid save request.");
    const current = await snapshot();
    if (payload.revision !== current.revision) {
      throw new RequestError(409, "Game files changed on disk. Reload before saving.");
    }

    if (payload.kind === "arena") {
      if (typeof payload.id !== "string" || !ARENA_ID_PATTERN.test(payload.id)) {
        throw new RequestError(422, "Invalid arena id.");
      }
      if (!payload.arena || typeof payload.arena !== "object" || Array.isArray(payload.arena)) {
        throw new RequestError(422, "Invalid arena payload.");
      }
      const { $schema: _ignored, ...arenaBody } = payload.arena as ArenaData & { $schema?: string };
      if (arenaBody.id !== payload.id) {
        throw new RequestError(422, "Arena id must match the requested filename.");
      }
      const document = { $schema: ARENA_SCHEMA_REF, ...arenaBody };
      if (!validateArenaSchema(document)) {
        throw new RequestError(422, `Arena failed schema validation: ${ajv.errorsText(validateArenaSchema.errors, { separator: "; " })}`);
      }
      if (!arenaBody.stage) throw new RequestError(422, "An arena must name a stage.");
      const { stages, pieces } = loadStagesAndPieces();
      const stage = stages.get(arenaBody.stage);
      if (!stage) throw new RequestError(422, `Unknown stage: ${arenaBody.stage}`);
      const pieceLists = { floor: "floors", barricade: "barricades", outer: "outers" } as const;
      for (const [kind, listKey] of Object.entries(pieceLists) as [keyof typeof pieceLists, "floors" | "barricades" | "outers"][]) {
        const pieceId = arenaBody[kind];
        if (pieceId === undefined) continue;
        if (pieces.get(pieceId)?.kind !== kind) throw new RequestError(422, `Unknown ${kind} part: ${pieceId}`);
        if (!stage[listKey].includes(pieceId)) throw new RequestError(422, `${kind} part ${pieceId} does not fit stage ${arenaBody.stage}`);
      }
      const assetRefs: string[] = [];
      collectAssetPaths(document, assetRefs);
      for (const ref of assetRefs) {
        if (!assetExists(ref)) throw new RequestError(422, `Missing runtime asset: ${ref}`);
      }

      const imageFiles = await validateAndPrepareImages(payload.images, document, current.customImages);
      await ensureDirInsideRoot(arenasDir);
      if (imageFiles.size) await ensureDirInsideRoot(customImagesDir);

      const arenaFile = path.join(arenasDir, `${payload.id}.json`);
      const files = new Map<string, string | Buffer>([...imageFiles, [arenaFile, `${JSON.stringify(document, null, 2)}\n`]]);
      if ((await snapshot()).revision !== current.revision) {
        throw new RequestError(409, "Game files changed on disk while validating.");
      }
      await writeFilesAtomically(files, {
        allowCreate: new Set(files.keys()),
        allowedRoot: root,
        beforeCommit: options.beforeCommit,
      });
      return snapshot();
    }

    if (payload.kind === "character") {
      if (typeof payload.id !== "string" || !CHARACTER_ID_PATTERN.test(payload.id)) {
        throw new RequestError(422, "Invalid character id.");
      }
      if (!payload.character || typeof payload.character !== "object" || Array.isArray(payload.character)) {
        throw new RequestError(422, "Invalid character payload.");
      }
      const { $schema: _ignored, ...charBody } = payload.character as Record<string, unknown>;
      const document = { $schema: CHARACTER_SCHEMA_REF, ...charBody, id: payload.id };
      if (!validateCharacterSchema(document)) {
        throw new RequestError(
          422,
          `Wrestler failed schema validation: ${ajv.errorsText(validateCharacterSchema.errors, { separator: "; " })}`,
        );
      }

      const imageFiles = await validateAndPrepareImages(payload.images, document, current.customImages);
      await ensureDirInsideRoot(charactersDir);
      if (imageFiles.size) await ensureDirInsideRoot(customImagesDir);

      const charFile = path.join(charactersDir, `${payload.id}.json`);
      const files = new Map<string, string | Buffer>([...imageFiles, [charFile, `${JSON.stringify(document, null, 2)}\n`]]);
      if ((await snapshot()).revision !== current.revision) {
        throw new RequestError(409, "Game files changed on disk while validating.");
      }
      await writeFilesAtomically(files, {
        allowCreate: new Set(files.keys()),
        allowedRoot: root,
        beforeCommit: options.beforeCommit,
      });
      return snapshot();
    }

    if (payload.kind === "delete-character") {
      if (typeof payload.id !== "string" || !CHARACTER_ID_PATTERN.test(payload.id)) {
        throw new RequestError(422, "Invalid character id.");
      }
      if (!(payload.id in current.characters)) {
        throw new RequestError(404, `No game wrestler "${payload.id}".`);
      }
      const charFile = path.join(charactersDir, `${payload.id}.json`);
      if ((await snapshot()).revision !== current.revision) {
        throw new RequestError(409, "Game files changed on disk while validating.");
      }
      await writeFilesAtomically(new Map(), {
        deletes: [charFile],
        allowedRoot: root,
        beforeCommit: options.beforeCommit,
      });
      return snapshot();
    }

    throw new RequestError(422, "Unsupported save kind.");
  }

  return { root, arenasDir, charactersDir, customImagesDir, snapshot, apply };
}

async function readJsonBody(request: IncomingMessage): Promise<GameSaveRequest> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new RequestError(413, "Payload too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as GameSaveRequest;
  } catch {
    throw new RequestError(400, "Request body must be valid JSON.");
  }
}

function sendJson(response: ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
}

function isInsideDir(file: string, dir: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== "" && !rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel);
}

/**
 * Serve-only Vite middleware for saving Creator 2 wrestlers, arenas and their
 * custom images into the local project directory.
 */
export function gameSaves(options: GameSavesOptions = {}): Plugin {
  const service = createGameSavesService(options);
  let writes = Promise.resolve();

  return {
    name: "vpg-game-saves",
    apply: "serve",
    handleHotUpdate({ file }) {
      if (
        isInsideDir(file, service.arenasDir) ||
        isInsideDir(file, service.charactersDir) ||
        isInsideDir(file, service.customImagesDir)
      ) {
        return [];
      }
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = request.url?.split("?")[0] ?? "";

        // When a custom root is configured (e.g. isolated tests), serve saved custom textures from that root.
        if (request.method === "GET" && service.root !== REPO_ROOT) {
          const customMatch = /\/assets\/textures\/custom\/([a-f0-9]{64})\.(png|jpg)$/.exec(pathname);
          if (customMatch) {
            const filePath = path.join(service.customImagesDir, `${customMatch[1]}.${customMatch[2]}`);
            void readFile(filePath).then(
              (bytes) => {
                response.writeHead(200, {
                  "Content-Type": customMatch[2] === "png" ? "image/png" : "image/jpeg",
                  "Cache-Control": "no-store",
                });
                response.end(bytes);
              },
              () => next(),
            );
            return;
          }
        }

        if (pathname !== GAME_SAVES_ENDPOINT) return next();

        const host = request.headers.host ?? "";
        const origin = `http://${host || "invalid"}`;
        const url = URL.canParse(origin) ? new URL(origin) : null;
        const socket = (request.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
        if (!url || !isCreatorLocalHost(url.hostname) || !isCreatorLocalHost(socket)) {
          sendJson(response, 403, { error: "Save to Game is available on the localhost dev server." });
          return;
        }

        if (request.method === "GET") {
          void writes
            .then(() => service.snapshot())
            .then(
              (snap) => sendJson(response, 200, snap),
              (err: Error) => sendJson(response, 500, { error: err.message }),
            );
          return;
        }

        const protocol = "encrypted" in request.socket && request.socket.encrypted ? "https" : "http";
        const contentType = (request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        if (request.method !== "POST" || request.headers.origin !== `${protocol}://${host}` || contentType !== "application/json") {
          sendJson(response, 403, { error: "Send saves from the local editor." });
          return;
        }

        void readJsonBody(request)
          .then((payload) => {
            const job = writes.then(() => service.apply(payload));
            writes = job.then(() => undefined, () => undefined);
            return job;
          })
          .then(
            (snap) => sendJson(response, 200, snap),
            (err: Error) => sendJson(response, err instanceof RequestError ? err.statusCode : 500, { error: err.message }),
          );
      });
    },
  };
}
