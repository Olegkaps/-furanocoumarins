import { isChemicalNameList, type RuntimeMetadataColumn } from "../shared/runtimeMetadata";
import { searchLiteral } from "./compareQueries";
import { metadataViewApplies } from "../shared/metadataViews";

export const classificationColumn = "__classification_name";
export type GeneratedSearchColumn = { column: string; genus_column: string; species_column: string; show_name: string; classification_tag: string; search: { apply: boolean; order: number } };
export type SearchColumn = Omit<RuntimeMetadataColumn, "name" | "description"> & { name?: string; show_name?: string; genus_column?: string; species_column?: string };
export type ClassificationCondition = { column: string; data_type: "text" | "set"; value: string };
export const isClassificationColumn = (column: SearchColumn) => column.column === classificationColumn || !!(column.genus_column && column.species_column);
const classificationTag = (tag = "") => ["default", "original"].includes(tag) ? "" : tag;

export function classificationRanks(columns: SearchColumn[]): SearchColumn[][] {
  if (columns.some(c => c.column === classificationColumn)) return [];
  const tags = new Map<string, SearchColumn[][]>();
  for (const column of columns) {
    if (!metadataViewApplies(column, "search")) continue;
    const classification = column.classification;
    if (!classification || classification.level > 1) continue;
    const tag = classificationTag(classification.tag);
    const ranks = tags.get(tag) ?? [[], []];
    ranks[classification.level].push(column);
    tags.set(tag, ranks);
  }
  return [...tags.values()].filter(ranks => ranks.every(rank => rank.length === 1))
    .map(ranks => ranks.map(rank => rank[0]));
}

export function withClassificationColumn(columns: SearchColumn[], displayName?: string, generated?: GeneratedSearchColumn[] | null): SearchColumn[] {
  if (generated != null) return [...columns, ...generated.map(column => ({ ...column, data_type: "text" as const, domain: "species" as const }))];
  const ranks = classificationRanks(columns);
  return ranks.length
    ? [...columns, {
      column: classificationColumn,
      show_name: displayName || ranks[0].map(column => column.show_name || column.name || column.column).join(" + "),
      data_type: "text",
      domain: "species",
      search: { apply: true, order: Math.max(0, ...columns.map(column => column.search?.order ?? 0)) + 1 },
    }]
    : columns;
}

export function valueCondition(column: SearchColumn, value: string): string {
  const operator = column.data_type === "set" || isChemicalNameList(column) ? "CONTAINS" : "=";
  return `${column.column} ${operator} ${searchLiteral(value)}`;
}

function selectedRanks(columns: SearchColumn[], generated?: SearchColumn): SearchColumn[][] {
  if (generated?.genus_column && generated.species_column) {
    const pair = [generated.species_column, generated.genus_column].map(name => columns.find(column => column.column === name));
    return pair.every((column): column is SearchColumn => !!column && !column.hidden) ? [pair] : [];
  }
  return classificationRanks(columns.filter(c => !isClassificationColumn(c)));
}

export function classificationSelection(conditions: ClassificationCondition[] | undefined, columns: SearchColumn[], generated?: SearchColumn): string {
  const ranks = selectedRanks(columns, generated);
  if (conditions?.length !== 2) return "";
  const pair = ranks.find(pair => conditions.every(condition => pair.some(c => c.column === condition.column)));
  if (!pair || !conditions.some(condition => condition.column === pair[1].column)) return "";
  const used = new Set<string>();
  const expressions: string[] = [];
  for (const condition of conditions) {
    const column = pair.find(c => c.column === condition.column);
    if (!column || used.has(column.column) || typeof condition.value !== "string" || !condition.value.trim()) return "";
    used.add(column.column);
    expressions.push(valueCondition(column, condition.value));
  }
  return `(${expressions.join(" AND ")})`;
}

// Typed searches use the existing physical columns; the virtual name never
// enters the public query grammar.
export function classificationTyped(value: string, columns: SearchColumn[], generated?: SearchColumn): string {
  const pairs = selectedRanks(columns, generated);
  const expressions = pairs.map(([species, genus]) => {
    const expressions = [valueCondition(genus, value), valueCondition(species, value)];
    const boundary = value.search(/\s/);
    if (boundary > 0) {
      expressions.push(`(${valueCondition(genus, value.slice(0, boundary))} AND ${valueCondition(species, value.slice(boundary).trim())})`);
    }
    return `(${expressions.join(" OR ")})`;
  }).join(" OR ");
  return expressions ? `(${expressions})` : "";
}
