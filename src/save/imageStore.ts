import { shallowRef } from "vue";
import { browserCodec } from "./imageCodec";
import { IMAGE_LIMITS, libraryName, prepareImport, referencedImages, type LibraryImage } from "./images";
import { isRecord, type PlayerRecord } from "./legacySaves";
import { announceChange, database, done, onPlayerData, request, storageError } from "./playerData";

/**
 * The player's image library, in the save database beside what uses it.
 *
 * An image's id is the SHA-256 of its stored bytes, which is also how saves
 * name it (`user-image:<sha256>`), so importing the same picture twice shares
 * one record. Nothing is deleted automatically: only the Image Library screen
 * deletes, and never an image that a save names.
 */

/** Work kept outside the database that may name images: Creator 2's unfinished wrestler. */
export const UNFINISHED_CREATOR2_KEY = "vpg.creator2.unfinished";

interface StoredImage extends LibraryImage {
  blob: Blob;
}

/** Library metadata, without the bytes. Empty until `loadImageLibrary` resolves. */
export const imageLibrary = shallowRef<readonly LibraryImage[]>([]);

function metadata({ blob: _blob, ...image }: StoredImage): LibraryImage {
  return image;
}

/** Reads the library list. Failure leaves it empty: imports are optional. */
export async function loadImageLibrary(): Promise<void> {
  try {
    const images: StoredImage[] = await request(database().transaction("images").objectStore("images").getAll());
    imageLibrary.value = images.map(metadata).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    imageLibrary.value = [];
  }
}

/** Keep the list current while a screen shows it. Returns the way to stop. */
export function watchImageLibrary(): () => void {
  return onPlayerData(() => void loadImageLibrary());
}

/** Ids of every stored image, for validating arena references. */
export function libraryIds(): Set<string> {
  return new Set(imageLibrary.value.map((image) => image.id));
}

/**
 * Decodes, re-encodes and stores a chosen file.
 *
 * Every import is decoded and re-encoded (see `prepareImport`), which drops
 * metadata and shrinks oversize art rather than refusing it.
 */
export async function importImageFile(file: File): Promise<{ image: LibraryImage; duplicate: boolean }> {
  const prepared = await prepareImport(file, browserCodec);
  await loadImageLibrary();
  const library = imageLibrary.value;
  const existing = library.find((image) => image.id === prepared.info.id);
  if (existing) return { image: existing, duplicate: true };
  if (library.length >= IMAGE_LIMITS.images) {
    throw new Error(`The image library is full (${IMAGE_LIMITS.images} images). Delete unused ones in Options → Image Library.`);
  }
  const used = library.reduce((total, image) => total + image.byteLength, 0);
  if (used + prepared.info.byteLength > IMAGE_LIMITS.libraryBytes) {
    throw new Error("The image library is full (256 MiB). Delete unused images in Options → Image Library.");
  }

  const record: StoredImage = {
    ...prepared.info,
    name: libraryName(file.name),
    importedAt: new Date().toISOString(),
    blob: prepared.blob,
  };
  try {
    const tx = database().transaction("images", "readwrite");
    const finished = done(tx);
    tx.objectStore("images").put(record);
    await finished;
  } catch (error) {
    throw storageError(error);
  }
  announceChange();
  await loadImageLibrary();
  return { image: metadata(record), duplicate: false };
}

/** The bytes for each requested id that exists. */
export async function readImages(ids: readonly string[]): Promise<Map<string, Blob>> {
  const out = new Map<string, Blob>();
  if (!ids.length) return out;
  const store = database().transaction("images").objectStore("images");
  const found = await Promise.all(ids.map((id) => request<StoredImage | undefined>(store.get(id))));
  for (const record of found) if (record) out.set(record.id, record.blob);
  return out;
}

/** What to call a save that uses an image. */
function usedBy({ collection, id, value }: PlayerRecord): string {
  if (collection === "drafts") return "Unfinished arena";
  const v = isRecord(value) ? value : {};
  const profile = isRecord(v.profile) ? v.profile.fullName : undefined;
  return [v.displayName, v.name, profile].find((n): n is string => typeof n === "string" && n !== "") ?? id;
}

function usage(records: readonly PlayerRecord[]): Map<string, string[]> {
  const uses = new Map<string, string[]>();
  const add = (source: unknown, name: string) => {
    for (const id of referencedImages(source)) uses.set(id, [...(uses.get(id) ?? []), name]);
  };
  for (const record of records) add(record.value, usedBy(record));
  try {
    add(localStorage.getItem(UNFINISHED_CREATOR2_KEY) ?? "", "Unfinished wrestler");
  } catch {
    // Without storage there is no unfinished work to protect
  }
  return uses;
}

/** The saves that name each image, including saves this version cannot open. */
export async function imageUsage(): Promise<Map<string, string[]>> {
  return usage(await request(database().transaction("records").objectStore("records").getAll()));
}

/** Deletes an image, unless a save in any tab names it by then. */
export async function deleteImage(id: string): Promise<void> {
  const tx = database().transaction(["records", "images"], "readwrite");
  const finished = done(tx);
  let users: string[] | undefined;
  const all = tx.objectStore("records").getAll();
  all.onsuccess = () => {
    users = usage(all.result).get(id);
    if (!users) tx.objectStore("images").delete(id);
  };
  await finished;
  if (users) throw new Error(`This image is used by ${users.join(", ")}.`);
  announceChange();
  await loadImageLibrary();
}
