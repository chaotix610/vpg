import { shallowRef } from "vue";
import { publicAssetUrl } from "./assetPaths";
import { knownAssetPaths } from "./assets";
import type { CustomImageMap } from "./gameSavesEndpoint";

/**
 * Custom images saved in `public/assets/textures/custom/<sha256>.(png|jpg)`.
 *
 * Production builds discover them from `virtual:public-assets` via `knownAssetPaths()`.
 * The local dev server refreshes the map live from `/__vpg/game-saves` so newly
 * written graphics work immediately without reloading the page.
 */
const CUSTOM_PATH = /^assets\/textures\/custom\/([a-f0-9]{64})\.(png|jpg)$/;

function initialCustomImages(): Map<string, "png" | "jpg"> {
  const out = new Map<string, "png" | "jpg">();
  for (const path of knownAssetPaths()) {
    const match = CUSTOM_PATH.exec(path);
    if (match) out.set(match[1], match[2] as "png" | "jpg");
  }
  return out;
}

const projectImages = shallowRef<ReadonlyMap<string, "png" | "jpg">>(initialCustomImages());

/** Replace the known project custom images (called when `/__vpg/game-saves` responds). */
export function publishCustomImages(map: CustomImageMap): void {
  const next = new Map<string, "png" | "jpg">();
  for (const [id, ext] of Object.entries(map)) {
    if (/^[a-f0-9]{64}$/.test(id) && (ext === "png" || ext === "jpg")) next.set(id, ext);
  }
  projectImages.value = next;
}

/** Restore the build-time custom image index. For tests. */
export function resetCustomImages(): void {
  projectImages.value = initialCustomImages();
}

/** Resolve a `user-image:<sha256>` id to its project texture URL if saved in the game, else null. */
export function resolveProjectImageUrl(id: string): string | null {
  const ext = projectImages.value.get(id);
  return ext ? publicAssetUrl(`assets/textures/custom/${id}.${ext}`) : null;
}

/** Every custom image SHA-256 present in `public/assets/textures/custom/`. */
export function projectImageIds(): Set<string> {
  return new Set(projectImages.value.keys());
}
