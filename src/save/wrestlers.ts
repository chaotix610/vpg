import { loadBundledWrestler } from "@/content/characterCatalog";
import type { WrestlerDocument, WrestlerSummary } from "@/content/characterLook";
import { savedBundledEdit, savedCreatedById, savedCreatedWrestlers, summaryFromDocument } from "./characterStore";

/** The roster as the player has it: bundled wrestlers with their saved edits, then the ones they created. */
export function rosterWithSaves(bundled: readonly WrestlerSummary[]): WrestlerSummary[] {
  const roster = bundled.map((base): WrestlerSummary => {
    const edit = savedBundledEdit(base.id);
    if (!edit) return base;
    return {
      ...base,
      fullName: edit.profile.fullName || base.fullName,
      shortName: edit.profile.shortName ?? base.shortName,
      ringName: edit.profile.ringName ?? base.ringName,
      heightRaw: Number(edit.profile.heightRaw ?? base.heightRaw),
      weightRaw: Number(edit.profile.weightRaw ?? base.weightRaw),
      costumeCount: edit.look.costumes.length,
      edited: true,
    };
  });
  return [...roster, ...savedCreatedWrestlers().map((doc) => summaryFromDocument(doc, { custom: true }))];
}

/** A copy of a created wrestler, or of a bundled one with its saved edits. Safe to change. */
export async function loadWrestler(id: string): Promise<WrestlerDocument> {
  const created = savedCreatedById(id);
  if (created) return created;
  const doc = JSON.parse(JSON.stringify(await loadBundledWrestler(id))) as WrestlerDocument;
  const edit = savedBundledEdit(id);
  return edit ? { ...doc, profile: edit.profile, look: edit.look } : doc;
}
