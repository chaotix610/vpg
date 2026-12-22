/** Repository paths and per-slot overrides for an authored Creator part. */
export interface PartMesh {
  readonly src: string;
  readonly node: string;
  readonly normalizedUvs?: true;
}

export interface PartTexture {
  readonly src: string;
  readonly inheritRecolour?: true;
  readonly mask?: string;
  /** Mask grayscale indices map to a source shade and its target swatch channel. */
  readonly palette?: Readonly<Record<string, PartShade>>;
}

export interface PartShade {
  readonly channel: "colour1" | "colour2" | "hair" | "skin";
  readonly shade: number;
  readonly source: string;
}

export interface PartAssets {
  readonly meshes?: Readonly<Record<string, PartMesh>>;
  readonly textures?: Readonly<Record<string, PartTexture>>;
}

export interface PartFolder {
  readonly id: string;
  readonly label: string;
}

export type PartFolders = Readonly<Record<string, readonly PartFolder[]>>;

export const UNCATEGORIZED = "";
export const WEAPON_LIST = "weapons";
export const WEAPON_FIELD = "specific_weapon";
export const partAssetKey = (slot: number, original: number): string => `${slot}:${original}`;
