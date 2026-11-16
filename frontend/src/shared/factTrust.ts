import type { RuntimeMetadataColumn } from "./runtimeMetadata";

type FactValues = Map<string, string> | Record<string, unknown>;

export function factCommentColumns(metadata: Pick<RuntimeMetadataColumn, "column" | "fact_comment">[]): string[] {
  return metadata.filter(column => column.fact_comment).map(column => column.column);
}

export function isCommentedFact(row: FactValues, columns: string[]): boolean {
  return columns.some(column => {
    const value = row instanceof Map ? row.get(column) : row[column];
    return value != null && String(value).trim() !== "";
  });
}

export function trustedFactRows<T extends Record<string, unknown>>(rows: T[] | undefined, columns: string[], trustedOnly: boolean): T[] | undefined {
  return trustedOnly ? rows?.filter(row => !isCommentedFact(row, columns)) : rows;
}
