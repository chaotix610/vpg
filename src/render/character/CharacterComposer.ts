import {
  composeHdSlots,
  decodeIndexedPng,
  decodePngRgba,
  filesForPlan,
  paletteBytes,
  pictureOf,
  tileRgba,
  type DecodedRgbaPng,
  type CharacterManifest,
  type ComposedTile,
  type CostumePlan,
  type HdPicturePayload,
  type PicturePayload,
} from "@/content/characterLook";
import { creatorAssetUrl } from "@/content/characterCatalog";
import type { PartTexture } from "@/content/creatorPartAssets";

/**
 * Browser-side slot tile composer for modular characters.
 *
 * Fetches and caches palettes.json, 1x indexed PNG masks, and 4x HD PNG layers
 * from `public/assets/characters/creator/`, then delegates composition to the
 * pure functions in `src/content/characterLook.ts`.
 */

export interface ComposedSlotResult {
  tiles: Record<number, ComposedTile & { rgba: Uint8ClampedArray }>;
  problems: string[];
}

export type CreatorByteLoader = (src: string) => Promise<Uint8Array>;

async function fetchCreatorBytes(src: string): Promise<Uint8Array> {
  const response = await fetch(creatorAssetUrl(src));
  if (!response.ok) throw new Error(`${src} could not be loaded (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

export class CharacterComposer {
  private readonly pictures = new Map<number, Promise<PicturePayload>>();
  private readonly hdPictures = new Map<number, Promise<HdPicturePayload | undefined>>();
  private readonly partPictures = new Map<string, Promise<DecodedRgbaPng>>();
  private palettesPromise: Promise<Map<number, Uint8Array>> | null = null;

  constructor(
    private readonly manifest: CharacterManifest,
    private readonly loadBytes: CreatorByteLoader = fetchCreatorBytes,
  ) {}

  private loadPalettes(): Promise<Map<number, Uint8Array>> {
    this.palettesPromise ??= (async () => {
      const bytes = await this.loadBytes(this.manifest.palettes);
      const json = JSON.parse(new TextDecoder().decode(bytes)) as { palettes: Record<string, string> };
      return new Map(Object.entries(json.palettes).map(([id, hex]) => [Number(id), paletteBytes(hex)]));
    })().catch((err) => {
      this.palettesPromise = null;
      throw err;
    });
    return this.palettesPromise;
  }

  private loadPicture(id: number): Promise<PicturePayload> {
    let pending = this.pictures.get(id);
    if (!pending) {
      const entry = this.manifest.pictures[String(id)];
      pending = (async () => {
        if (!entry) throw new Error(`picture ${id} is not in the manifest`);
        const bytes = await this.loadBytes(entry.src);
        return pictureOf(entry, await decodeIndexedPng(bytes));
      })().catch((err) => {
        this.pictures.delete(id);
        throw err;
      });
      this.pictures.set(id, pending);
    }
    return pending;
  }

  private loadHdPicture(id: number): Promise<HdPicturePayload | undefined> {
    const entry = this.manifest.pictures[String(id)];
    const hdMeta = entry?.hd;
    if (!hdMeta) return Promise.resolve(undefined);
    let pending = this.hdPictures.get(id);
    if (!pending) {
      pending = (async () => {
        const bytes = await this.loadBytes(hdMeta.src);
        const decoded = await decodePngRgba(bytes);
        return {
          width: decoded.width,
          height: decoded.height,
          rgba: decoded.rgba,
          baseSkin: hdMeta.baseSkin,
          baseHair: hdMeta.baseHair,
          baseColours: hdMeta.baseColours,
        };
      })().catch((err) => {
        this.hdPictures.delete(id);
        throw err;
      });
      this.hdPictures.set(id, pending);
    }
    return pending;
  }

  loadPartPicture(src: string): Promise<DecodedRgbaPng> {
    let pending = this.partPictures.get(src);
    if (!pending) {
      pending = this.loadBytes(src).then(decodePngRgba).catch((error) => {
        this.partPictures.delete(src);
        throw error;
      });
      // The developer preview uses a fresh object URL for each uploaded draft.
      if (!src.startsWith("blob:")) this.partPictures.set(src, pending);
    }
    return pending;
  }

  async propTile(texture?: PartTexture): Promise<ComposedTile & { rgba: Uint8ClampedArray }> {
    const picture = texture ? await this.loadPartPicture(texture.src) : null;
    const width = picture?.width ?? 1;
    const height = picture?.height ?? 1;
    const rgba = picture?.rgba ?? new Uint8ClampedArray([255, 255, 255, 255]);
    return { width, height, rgba, source: 0, indices: new Uint8Array(), colours: new Uint16Array() };
  }

  /** A picture as a tile of its own, at full size. */
  async pictureTile(src: string, paint: (picture: DecodedRgbaPng) => Uint8ClampedArray): Promise<ComposedTile & { rgba: Uint8ClampedArray }> {
    const picture = await this.loadPartPicture(src);
    const { width, height } = picture;
    return { width, height, rgba: paint(picture), source: 0, indices: new Uint8Array(), colours: new Uint16Array() };
  }

  /** Composes every active slot tile of a costume plan into 4x HD RGBA pixel buffers. */
  async compose(plan: CostumePlan): Promise<ComposedSlotResult> {
    const needed = filesForPlan(this.manifest, plan);
    const problems: string[] = [];
    const loaded = new Map<number, PicturePayload>();
    const hdLoaded = new Map<number, HdPicturePayload>();
    const partLoaded = new Map<string, DecodedRgbaPng>();
    const partPaths = new Set(Object.values(plan.assets ?? {}).flatMap((assets) =>
      Object.values(assets.textures ?? {}).flatMap((entry) => entry.mask ? [entry.src, entry.mask] : [entry.src]),
    ));

    const [palettes] = await Promise.all([
      this.loadPalettes(),
      Promise.all(
        needed.pictures.map(async (id) => {
          const [picRes, hdRes] = await Promise.allSettled([this.loadPicture(id), this.loadHdPicture(id)]);
          if (picRes.status === "fulfilled") loaded.set(id, picRes.value);
          else problems.push(picRes.reason instanceof Error ? picRes.reason.message : String(picRes.reason));
          if (hdRes.status === "fulfilled" && hdRes.value) hdLoaded.set(id, hdRes.value);
          else if (hdRes.status === "rejected") problems.push(hdRes.reason instanceof Error ? hdRes.reason.message : String(hdRes.reason));
        }),
      ),
      Promise.all([...partPaths].map(async (src) => {
        try {
          partLoaded.set(src, await this.loadPartPicture(src));
        } catch (error) {
          problems.push(`${src}: ${error instanceof Error ? error.message : String(error)}`);
        }
      })),
    ]);

    const empty: PicturePayload = { width: 0, height: 0, eightBit: true, payload: new Uint8Array(0) };
    const tiles = composeHdSlots(
      this.manifest,
      plan,
      {
        picture: (id) => loaded.get(id) ?? empty,
        tryPalette: (id) => palettes.get(id),
        palette: (id) => {
          const found = palettes.get(id);
          if (found) return found;
          problems.push(`palette ${id} is not in ${this.manifest.palettes}`);
          return new Uint8Array(0);
        },
      },
      { hdPicture: (id) => hdLoaded.get(id), partTexture: (src) => partLoaded.get(src) },
    );

    const out: Record<number, ComposedTile & { rgba: Uint8ClampedArray }> = {};
    for (const [slotKey, tile] of Object.entries(tiles)) {
      out[Number(slotKey)] = { ...tile, rgba: tile.rgba ?? tileRgba(tile) };
    }
    return { tiles: out, problems: [...new Set(problems)] };
  }
}
