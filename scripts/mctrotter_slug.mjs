// A McTrotter's name as it appears in an attempt's address:
// mctrot.nyc/<slug>/<date>, e.g. "Zach Rose" → zach-rose. Lowercase,
// accents dropped (é → e), anything else that isn't a letter or digit
// dropped ("O'Brien" → obrien), and the words joined with hyphens.
// Tested in mctrotter_slug.test.mjs (node --test scripts/).
export function mctrotterSlug(name) {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean)
    .join("-");
  if (!slug) throw new Error(`No address can be made from the name ${JSON.stringify(name)}`);
  return slug;
}
