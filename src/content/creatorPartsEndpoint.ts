import type { PartListFile } from "./creatorCatalog";
import type { PartFolders } from "./creatorPartAssets";

export const CREATOR_PARTS_ENDPOINT = "/__vpg/creator-parts";

export interface CreatorPartsSnapshot {
  revision: string;
  folders: { $schema: string; categories: PartFolders };
  lists: Record<string, PartListFile>;
}

export function isCreatorLocalHost(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname);
}
