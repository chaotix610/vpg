import { resolveAsset } from "@/content/assets";
import { resolveProjectImageUrl } from "@/content/customImages";
import { readImages } from "./imageStore";
import { isUserImageRef, userImageId } from "./images";

/**
 * Object URLs for imported images, shared by whatever currently shows them.
 *
 * Blob URLs live only as long as this page and are never stored as an image's
 * identity. A URL is revoked when its last holder releases it, and holders
 * acquire before releasing, so an arena reloaded with the same image keeps
 * the same URL.
 */
const live = new Map<string, { url: string; holders: number }>();

export interface ImageUrls {
  /** A texture value as a URL: bundled paths through the asset index, imported images through their object URL. */
  resolve(value: string): string | null;
  /** Imported images that could not be loaded. */
  warnings: string[];
  release(): void;
}

/** Every texture value an arena's maps name. */
export function textureValues(arena: { arenaTextures?: Record<string, string>; ringTextures?: Record<string, string> }): string[] {
  return [...Object.values(arena.arenaTextures ?? {}), ...Object.values(arena.ringTextures ?? {})];
}

export async function acquireImageUrls(values: Iterable<string>): Promise<ImageUrls> {
  const ids = [...new Set([...values].map(userImageId).filter((id): id is string => id !== null))];
  const warnings: string[] = [];
  const projectUrls = new Map<string, string>();
  const browserIds: string[] = [];
  for (const id of ids) {
    // Check the project's custom textures folder first, then the browser's image library.
    const projectUrl = resolveProjectImageUrl(id);
    if (projectUrl) projectUrls.set(id, projectUrl);
    else browserIds.push(id);
  }
  let blobs = new Map<string, Blob>();
  const unread = browserIds.filter((id) => !live.has(id));
  if (unread.length) {
    try {
      blobs = await readImages(unread);
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error));
    }
  }
  // Another holder may have created a URL while the bytes were read.
  const held: string[] = [];
  for (const id of browserIds) {
    let entry = live.get(id);
    if (!entry) {
      const blob = blobs.get(id);
      if (!blob) {
        warnings.push(`Imported image ${id.slice(0, 8)}… is no longer stored in this browser.`);
        continue;
      }
      entry = { url: URL.createObjectURL(blob), holders: 0 };
      live.set(id, entry);
    }
    entry.holders++;
    held.push(id);
  }
  let released = false;
  return {
    warnings,
    resolve(value) {
      if (!isUserImageRef(value)) return resolveAsset(value);
      const id = userImageId(value);
      if (!id) return null;
      const projectUrl = projectUrls.get(id);
      if (projectUrl) return projectUrl;
      return held.includes(id) ? live.get(id)!.url : null;
    },
    release() {
      if (released) return;
      released = true;
      for (const id of held) {
        const entry = live.get(id)!;
        if (--entry.holders === 0) {
          URL.revokeObjectURL(entry.url);
          live.delete(id);
        }
      }
    },
  };
}
