export type DetailRow = Map<string, string> & { sets?: Map<string, string[]> };

// Existing string-map consumers retain their display values. Detail rendering
// also receives original set members, whose text may itself contain commas.
export function rememberDetailSet(row: DetailRow, name: string, value: unknown): void {
  if (!Array.isArray(value)) return;
  row.sets ??= new Map();
  row.sets.set(name, value.map(String));
}

export function detailSetValues(row: DetailRow, name: string): string[] | undefined {
  return row.sets?.get(name);
}

export function entityDetailRow(source: Record<string, unknown>): DetailRow {
  const row: DetailRow = new Map(Object.entries(source).map(([name, value]) => [name, Array.isArray(value) ? value.join(", ") : String(value ?? "")]));
  for (const [name, value] of Object.entries(source)) rememberDetailSet(row, name, value);
  return row;
}
