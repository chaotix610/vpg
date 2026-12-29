import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import type { Creator2PartsCatalogFile } from "../src/content/creator2Catalog";
import { CREATOR2_PARTS_ENDPOINT, type Creator2PartsSnapshot } from "../src/content/creator2PartsEndpoint.ts";
import { isCreatorLocalHost } from "../src/content/creatorPartsEndpoint.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const catalogFile = path.join(root, "data/creator2/parts-catalog.json");
const maxBody = 16 * 1024 * 1024;

class RequestError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

async function readSnapshot(): Promise<Creator2PartsSnapshot> {
  const raw = await readFile(catalogFile, "utf8");
  const catalog = JSON.parse(raw) as Creator2PartsCatalogFile;
  const revision = createHash("sha256").update(raw).digest("hex");
  return { revision, catalog };
}

async function readJsonBody(request: IncomingMessage): Promise<Creator2PartsSnapshot> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBody) throw new RequestError(413, "Payload too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Creator2PartsSnapshot;
}

function validateCatalog(catalog: Creator2PartsCatalogFile): void {
  if (!catalog || typeof catalog !== "object" || !Array.isArray(catalog.items) || typeof catalog.folders !== "object") {
    throw new RequestError(422, "Invalid Creator Parts 2 catalog payload.");
  }
  const seen = new Set<string>();
  for (const item of catalog.items) {
    if (!item.id || typeof item.id !== "string") throw new RequestError(422, "Every part must have an id.");
    if (seen.has(item.id)) throw new RequestError(422, `Duplicate part id: ${item.id}`);
    seen.add(item.id);
    if (!item.label || typeof item.label !== "string" || item.label.trim().length === 0) {
      throw new RequestError(422, `Part ${item.id} requires a non-empty label.`);
    }
    if (!item.category || typeof item.category !== "string") {
      throw new RequestError(422, `Part ${item.id} requires a category.`);
    }
  }
}

async function saveSnapshot(draft: Creator2PartsSnapshot): Promise<Creator2PartsSnapshot> {
  const old = await readSnapshot();
  if (draft.revision !== old.revision) {
    throw new RequestError(409, "Creator Parts 2 catalog changed on disk. Reload before saving.");
  }
  validateCatalog(draft.catalog);

  // Preserve permanent part identities (IDs/kinds/kits/refs cannot be dropped)
  const nextById = new Map(draft.catalog.items.map((item) => [item.id, item]));
  for (const prev of old.catalog.items) {
    const upd = nextById.get(prev.id);
    if (!upd || upd.kind !== prev.kind || upd.kit !== prev.kit) {
      throw new RequestError(422, `The identity of ${prev.id} is permanent. Hide it instead of removing it.`);
    }
  }

  const dir = path.dirname(catalogFile);
  await mkdir(dir, { recursive: true });
  if ((await realpath(dir)) !== dir) throw new Error("Catalog directory must stay in the repository.");
  const info = await lstat(catalogFile).catch(() => null);
  if (info && !info.isFile()) throw new Error("Catalog file must be an ordinary file.");

  const serialized = `${JSON.stringify(draft.catalog, null, 2)}\n`;
  const temp = `${catalogFile}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, serialized, { flag: "wx" });
    await rename(temp, catalogFile);
  } finally {
    await rm(temp, { force: true });
  }
  return readSnapshot();
}

function sendJson(response: ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
}

export function creator2Parts(): Plugin {
  let writes = Promise.resolve();
  return {
    name: "vpg-creator2-parts",
    apply: "serve",
    handleHotUpdate({ file }) {
      if (file === catalogFile) return [];
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] !== CREATOR2_PARTS_ENDPOINT) return next();
        const host = request.headers.host ?? "";
        const origin = `http://${host || "invalid"}`;
        const url = URL.canParse(origin) ? new URL(origin) : null;
        const socket = (request.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
        if (!url || !isCreatorLocalHost(url.hostname) || !isCreatorLocalHost(socket)) {
          sendJson(response, 403, { error: "Creator Parts 2 is available on the localhost dev server." });
          return;
        }
        if (request.method === "GET") {
          void writes
            .then(readSnapshot)
            .then((snap) => sendJson(response, 200, snap), (err: Error) => sendJson(response, 500, { error: err.message }));
          return;
        }
        const protocol = "encrypted" in request.socket && request.socket.encrypted ? "https" : "http";
        if (
          request.method !== "POST" ||
          request.headers.origin !== `${protocol}://${host}` ||
          request.headers["content-type"] !== "application/json"
        ) {
          sendJson(response, 403, { error: "Send saves from the local Creator Parts 2 screen." });
          return;
        }
        const job = writes.then(() => readJsonBody(request)).then(saveSnapshot);
        writes = job.then(() => undefined, () => undefined);
        void job.then(
          (snap) => sendJson(response, 200, snap),
          (err: Error) => sendJson(response, err instanceof RequestError ? err.statusCode : 500, { error: err.message }),
        );
      });
    },
  };
}
