export function selectTreeTaxonomy<T extends { classification?: { level: number; tag?: string } }>(
  metadata: T[], tag?: string,
): { columns: T[]; tags: string[] };

export function canShowPhylogeneticTree(
  response: { metadata?: Array<{ classification?: { level: number; tag?: string }; column: string }>; data?: Array<Record<string, unknown>> },
  compareSeries?: Array<{ response: { data?: Array<Record<string, unknown>> } }>,
  tag?: string,
): boolean;

/** Canonicalize blank taxonomy cells and the API's NoValue marker to one unnamed node. */
export function normalizeTreeClade(value: unknown): string;
