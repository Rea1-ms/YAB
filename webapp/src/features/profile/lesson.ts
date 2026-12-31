export function lessonSettings(
  regions: string[],
  levels: string[],
  catalog: unknown,
  times: unknown,
  priorities: unknown,
) {
  const names = Array.isArray(catalog) ? catalog : [];
  const counts = Array.isArray(times) ? times : [];
  const tiers = Array.isArray(priorities) ? priorities : [];
  const validCount = (n: unknown): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 99;
  const validRow = (row: unknown): row is string[] =>
    Array.isArray(row) && row.every((level) => levels.includes(level));
  const review =
    names.length !== regions.length ||
    counts.length !== regions.length ||
    tiers.length !== regions.length ||
    regions.some(
      (region, i) => names[i] !== region || !validCount(counts[i]) || !validRow(tiers[i]),
    );
  return { names, counts, tiers, validCount, validRow, review };
}
