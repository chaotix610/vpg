/**
 * Kept apart from the rest of the viewer so the menu can check for a viewer
 * bookmark without importing (and bundling) Babylon.
 */

/** Whether the URL hash names a character or clip, i.e. the page was opened from a viewer bookmark. */
export function hasViewerHash(): boolean {
  const p = new URLSearchParams(location.hash.slice(1));
  return p.has("character") || p.has("animation");
}

/**
 * Whether the address asks for a wrestler in HD Character Creator 2: a unified base mesh
 * (`?unified=male`), a unified roster preset (`?preset=2010_Jeff`), a roster row
 * (`?roster=2010_Jeff`) or a neutral calibration fit (`?calibration=2010_Eve`).
 */
export function hasUnifiedQuery(search = location.search): boolean {
  const q = new URLSearchParams(search);
  return /^(male|female)$/.test(q.get("unified") ?? "") || ["preset", "roster", "calibration"].some((k) => Boolean(q.get(k)?.trim()));
}

/** Whether `&legacy=1` asks for the original SvR models of wrestlers that also have a unified preset. */
export function hasLegacyQuery(search = location.search): boolean {
  return /^(1|true)$/.test(new URLSearchParams(search).get("legacy") ?? "");
}
