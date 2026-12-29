import type { Creator2PartsCatalogFile } from "./creator2Catalog";

export const CREATOR2_PARTS_ENDPOINT = "/__vpg/creator2-parts";

export interface Creator2PartsSnapshot {
  revision: string;
  catalog: Creator2PartsCatalogFile;
}
