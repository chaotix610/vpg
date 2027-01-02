import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import type { PartListFile } from "../src/content/creatorCatalog";
import { checkCreatorPngHeader, checkPartMask, creatorMeshNodes } from "../src/content/creatorAssetImport.ts";
import { decodePngRgba, type CharacterManifest, type DecodedRgbaPng } from "../src/content/characterLook.ts";
import { CREATOR_PARTS_ENDPOINT, isCreatorLocalHost, type CreatorPartsSnapshot } from "../src/content/creatorPartsEndpoint.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const partDir = path.join(root, "data/creator/parts");
const folderFile = path.join(root, "data/creator/part-folders.json");
const customDir = "assets/characters/creator/custom";
const uploadPath = new RegExp(`^${customDir}/[a-f0-9-]{36}\\.(?:png|glb)$`);
const maxUpload = 16 * 1024 * 1024;
const maxBody = 48 * 1024 * 1024;

interface SaveRequest extends CreatorPartsSnapshot {
  uploads: Record<string, string>;
}

class RequestError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

async function snapshot(): Promise<CreatorPartsSnapshot> {
  const names = (await readdir(partDir)).filter((file) => /^[a-z-]+\.json$/.test(file)).sort();
  const folders = JSON.parse(await readFile(folderFile, "utf8")) as CreatorPartsSnapshot["folders"];
  const lists = Object.fromEntries(await Promise.all(names.map(async (file) =>
    [file.slice(0, -5), JSON.parse(await readFile(path.join(partDir, file), "utf8")) as PartListFile],
  )));
  const revision = createHash("sha256").update(JSON.stringify({ folders, lists })).digest("hex");
  return { revision, folders, lists };
}

async function requestJson(request: IncomingMessage): Promise<SaveRequest> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBody) throw new RequestError(413, "Save fewer assets at a time.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as SaveRequest;
}

function validateDraft(draft: SaveRequest): Promise<void> {
  return new Promise((resolve, reject) => {
    const validator = execFile(process.execPath, ["scripts/validate-data.mjs", "--creator-draft"], { cwd: root }, (error, _, stderr) => {
      if (error) reject(new RequestError(422, stderr.trim() || error.message));
      else resolve();
    });
    validator.stdin?.on("error", reject);
    validator.stdin?.end(JSON.stringify({ ...draft, uploads: Object.keys(draft.uploads) }));
  });
}

function keepExistingIds(old: CreatorPartsSnapshot, draft: SaveRequest): void {
  for (const [id, list] of Object.entries(old.lists)) {
    const next = new Map(draft.lists[id].items.map((item) => [item.id, item]));
    for (const item of list.items) {
      const update = next.get(item.id);
      if (!update || update.pack !== item.pack || update.custom !== item.custom || update.hd !== item.hd) {
        throw new RequestError(422, `The identity of ${item.id} is permanent. Hide it to remove it from the picker.`);
      }
    }
  }
}

export async function fileInsideRepo(file: string, allowMissing = false, allowedRoot?: string): Promise<void> {
  // Refuse symlinks on either an existing file or the directory used for a new upload.
  const directory = path.dirname(file);
  const actualDir = await realpath(directory);
  if (actualDir !== directory) throw new Error("Catalog paths must stay in the repository.");
  if (allowedRoot) {
    const actualRoot = await realpath(allowedRoot);
    if (actualDir !== actualRoot && !actualDir.startsWith(actualRoot + path.sep)) {
      throw new Error("Catalog paths must stay in the repository.");
    }
  }
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (allowMissing && error.code === "ENOENT") return null;
    throw error;
  });
  if (info && !info.isFile()) throw new Error("Catalog files must be ordinary files.");
}

async function validateUploads(draft: SaveRequest): Promise<Map<string, Buffer>> {
  const paths = new Map<string, Buffer>();
  for (const [src, data] of Object.entries(draft.uploads)) {
    if (!uploadPath.test(src) || typeof data !== "string") throw new RequestError(422, "Invalid creator upload.");
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || bytes.length > maxUpload) throw new RequestError(413, "Each upload must be 16 MiB or smaller.");
    paths.set(src, bytes);
  }
  const referenced = new Set<string>();
  const decoded = new Map<string, DecodedRgbaPng>();
  const meshNodes = new Map<string, string[]>();
  const manifest = JSON.parse(await readFile(path.join(root, "public/assets/characters/creator/manifest.json"), "utf8")) as CharacterManifest;
  const readAsset = async (file: string) => {
    const upload = paths.get(file);
    if (upload) return upload;
    const creator = path.join(root, "public", "assets", "characters", "creator");
    const actual = await realpath(path.resolve(root, "public", file));
    if (!actual.startsWith(creator + path.sep)) throw new Error("Creator assets must stay in the creator directory.");
    return readFile(actual);
  };
  const png = async (src: string) => {
    const cached = decoded.get(src);
    if (cached) return cached;
    const bytes = await readAsset(src);
    checkCreatorPngHeader(bytes);
    const image = await decodePngRgba(bytes);
    decoded.set(src, image);
    return image;
  };
  for (const list of Object.values(draft.lists)) {
    for (const part of list.items) {
      for (const mesh of Object.values(part.assets?.meshes ?? {})) {
        referenced.add(mesh.src);
        const names = meshNodes.get(mesh.src) ?? creatorMeshNodes(await readAsset(mesh.src));
        meshNodes.set(mesh.src, names);
        if (!names.includes(mesh.node)) throw new Error(`${mesh.src} has no usable node ${mesh.node}.`);
      }
      for (const [target, texture] of Object.entries(part.assets?.textures ?? {})) {
        referenced.add(texture.src);
        const art = await png(texture.src);
        if (texture.inheritRecolour) {
          const original = manifest.pictures[target.split(":")[1]];
          const scale = manifest.hd?.scale ?? 4;
          if (!original || art.width !== original.width * scale || art.height !== original.height * scale) {
            throw new Error(`${texture.src} must match the template's HD dimensions to use its recolour mapping.`);
          }
        }
        if (!texture.mask || !texture.palette) continue;
        referenced.add(texture.mask);
        checkPartMask(art, await png(texture.mask), texture.palette);
      }
    }
  }
  for (const src of paths.keys()) {
    if (!referenced.has(src)) throw new RequestError(422, `Upload is unused: ${src}`);
  }
  return paths;
}

export interface AtomicWriteOptions {
  /** Files permitted to be created if they do not exist yet. */
  allowCreate?: ReadonlySet<string>;
  /** Files that must not already exist on disk (throws 409 if present). */
  mustNotExist?: ReadonlySet<string>;
  /** Existing files to delete as part of the same atomic batch. */
  deletes?: Iterable<string>;
  /** Optional root directory that every touched path must remain inside. */
  allowedRoot?: string;
  /** Internal test hook invoked before each rename/delete in the commit phase. */
  beforeCommit?: (file: string) => void;
}

/** Stage every file first. Roll back committed renames and deletes if any write fails. */
export async function writeFilesAtomically(
  files: ReadonlyMap<string, string | Buffer>,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const allowCreate = options.allowCreate ?? new Set<string>();
  const mustNotExist = options.mustNotExist ?? new Set<string>();
  const deleteList = [...(options.deletes ?? [])];
  const pending: { file: string; temp: string | null; original: Buffer | null; remove?: boolean }[] = [];
  const applied: typeof pending = [];
  try {
    for (const [file, bytes] of files) {
      const canCreate = allowCreate.has(file) || mustNotExist.has(file);
      await fileInsideRepo(file, canCreate, options.allowedRoot);
      const exists = await lstat(file).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      });
      if (mustNotExist.has(file) && exists) throw new RequestError(409, "An upload path is already in use.");
      const original = exists ? await readFile(file) : null;
      const temp = `${file}.${randomUUID()}.tmp`;
      pending.push({ file, temp, original });
      await writeFile(temp, bytes, { flag: "wx" });
    }
    for (const file of deleteList) {
      await fileInsideRepo(file, false, options.allowedRoot);
      const original = await readFile(file);
      pending.push({ file, temp: null, original, remove: true });
    }
    for (const entry of pending) {
      options.beforeCommit?.(entry.file);
      if (entry.remove) {
        await rm(entry.file);
      } else if (entry.temp) {
        await rename(entry.temp, entry.file);
      }
      applied.push(entry);
    }
  } catch (error) {
    for (const { file, original } of applied.reverse()) {
      if (original) {
        const temporary = `${file}.${randomUUID()}.tmp`;
        await writeFile(temporary, original, { flag: "wx" });
        await rename(temporary, file);
      } else await rm(file, { force: true });
    }
    throw error;
  } finally {
    await Promise.all(pending.filter((entry) => entry.temp).map(({ temp }) => rm(temp!, { force: true })));
  }
}

async function writeCatalog(files: Map<string, string | Buffer>, uploads: Set<string>): Promise<void> {
  await writeFilesAtomically(files, { mustNotExist: uploads });
}

function formatList(list: PartListFile): string {
  const { items, ...metadata } = list;
  const header = JSON.stringify(metadata, null, 2).slice(0, -2);
  const rows = items.map((item) => {
    if (item.assets) return JSON.stringify(item, null, 2).split("\n").map((line) => `    ${line}`).join("\n");
    const entries = Object.entries(item).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
    return `    { ${entries.join(", ")} }`;
  });
  return `${header},\n  "items": [\n${rows.join(",\n")}\n  ]\n}\n`;
}

async function save(draft: SaveRequest): Promise<CreatorPartsSnapshot> {
  const old = await snapshot();
  if (draft?.revision !== old.revision) throw new RequestError(409, "The catalog changed on disk. Reload Creator Parts before saving.");
  if (!draft.lists || !draft.folders || !draft.uploads || Object.keys(draft.lists).sort().join() !== Object.keys(old.lists).sort().join()) {
    throw new RequestError(422, "The save must contain the existing catalog files.");
  }
  await validateDraft(draft);
  keepExistingIds(old, draft);
  const assets = await validateUploads(draft);
  if (assets.size) {
    const directory = path.join(root, "public", customDir);
    await mkdir(directory, { recursive: true });
    if (await realpath(directory) !== directory) throw new Error("Creator uploads must stay in the repository.");
  }
  const files = new Map<string, Buffer | string>([...assets].map(([src, bytes]) => [path.join(root, "public", src), bytes]));
  const staged = new Set(files.keys());
  for (const [id, list] of Object.entries(draft.lists)) {
    if (JSON.stringify(list) !== JSON.stringify(old.lists[id])) files.set(path.join(partDir, `${id}.json`), formatList(list));
  }
  if (JSON.stringify(draft.folders) !== JSON.stringify(old.folders)) {
    files.set(folderFile, `${JSON.stringify(draft.folders, null, 2)}\n`);
  }
  if ((await snapshot()).revision !== old.revision) throw new RequestError(409, "The catalog changed while the save was being validated.");
  await writeCatalog(files, staged);
  return snapshot();
}

function json(response: ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
}

export function creatorParts(): Plugin {
  let writes = Promise.resolve();
  return {
    name: "vpg-creator-parts",
    apply: "serve",
    handleHotUpdate({ file }) {
      // Local runtime readers fetch the catalog snapshot when a tool opens.
      // Avoid a full-page reload while its author is saving or reviewing drafts.
      if (file === folderFile || path.dirname(file) === partDir) return [];
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] !== CREATOR_PARTS_ENDPOINT) return next();
        const host = request.headers.host ?? "";
        const origin = `http://${host || "invalid"}`;
        const url = URL.canParse(origin) ? new URL(origin) : null;
        const socket = (request.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
        if (!url || !isCreatorLocalHost(url.hostname) || !isCreatorLocalHost(socket)) {
          json(response, 403, { error: "Creator Parts is available on the localhost dev server." });
          return;
        }
        if (request.method === "GET") {
          void writes.then(snapshot).then((state) => json(response, 200, state), (error: Error) => json(response, 500, { error: error.message }));
          return;
        }
        const protocol = "encrypted" in request.socket && request.socket.encrypted ? "https" : "http";
        if (request.method !== "POST" || request.headers.origin !== `${protocol}://${host}` ||
          request.headers["content-type"] !== "application/json") {
          json(response, 403, { error: "Send saves from the local Creator Parts screen." });
          return;
        }
        void requestJson(request).then((draft) => {
          const task = writes.then(() => save(draft));
          writes = task.then(() => undefined, () => undefined);
          return task;
        }).then((state) => json(response, 200, state), (error: Error) =>
          json(response, error instanceof RequestError ? error.statusCode : 422, { error: error.message }));
      });
    },
  };
}
