import DataMeta from "./DataMeta";
import { detailSetValues, entityDetailRow, rememberDetailSet } from "./entityDetailValues";
import type { RuntimeMetadataColumn } from "../shared/runtimeMetadata";
import type { ChemicalAlternatives } from "./ChemicalAlternatives";
import { metadataViewApplies, orderMetadataColumns } from "../shared/metadataViews";

export type Metadata = RuntimeMetadataColumn;
export type MetadataResponse = { metadata: Metadata[]; timestamp: string; metadata_version?: number };
export type SearchResponse = { metadata: Metadata[]; data: Array<Record<string, unknown>>; timestamp: string; chemical_alternatives?: ChemicalAlternatives };
const entityPageFieldLimit = 7;
const entityViews = { chemical: "show_on_chemical_page", species: "show_on_species_page" } as const;

type SpeciesFallback = { target: string; sources: string[] };

export function detailMeta(item: Metadata): DataMeta {
  const classification = item.classification;
  const classificationLevel = classification?.level ?? null;
  const classificationTag = !classification ? null : !classification.tag || classification.tag === "default" ? "original" : classification.tag;
  const rendered = item.link_template ? "link" : classification ? "clas" : item.smiles ? "smiles" : item.reference ? "reference" : "";
  return new DataMeta(rendered, item.column, item.name, item.description, item.link_template ?? "", item.domain === "chemical" ? "chemical" : item.domain === "species" || classification ? "specie" : "ignore", {
    factComment: item.fact_comment,
    isSet: item.data_type === "set", isListName: item.list_name, classificationLevel, classificationTag,
    showOnChemicalPage: metadataViewApplies(item, "show_on_chemical_page"),
    showOnSpeciesPage: metadataViewApplies(item, "show_on_species_page"),
    isPrimary: item.primary_key, isKeyColumn: item.primary_key, hidden: item.hidden,
    entityKind: item.domain === "chemical" ? "chemical" : item.domain === "species" ? "specie" : "",
  });
}

export function entityPageColumns(metadata: Metadata[], kind: "chemical" | "species"): DataMeta[] {
  const view = entityViews[kind];
  return orderMetadataColumns(metadata.filter(column => metadataViewApplies(column, view)), view).map(detailMeta);
}

export type SourceEntityRecord = { kind: "chemicals" | "species"; primary_column: string; columns: Metadata[]; item: Record<string, unknown> };

// Catalog-only records follow the same page settings as joined records.
export function sourceEntityPageDetails(record: SourceEntityRecord, kind: "chemical" | "species"): { meta: DataMeta[]; row: Map<string, string> } | null {
  const view = entityViews[kind];
  const meta = orderMetadataColumns(record.columns.filter(column => metadataViewApplies(column, view)), view).map(detailMeta);
  const row = entityDetailRow(record.item);
  return meta.some(column => {
    const value = row.get(column.name) ?? "";
    return value.trim() !== "" && value.replaceAll(" ", "") !== "NoValue";
  }) ? { meta, row } : null;
}

function isDefaultClassification(item: Metadata): boolean {
  const classification = item.classification;
  return Boolean(classification && (!classification.tag || classification.tag === "default" || classification.tag === "original"));
}

function speciesPageFallbacks(metadata: Metadata[], displayed: DataMeta[]): SpeciesFallback[] {
  const known = new Set(metadata.map(item => item.column));
  return displayed.flatMap(column => {
    const sourceNames: string[] = [];
    const item = metadata.find(candidate => candidate.column === column.name);
    if (!item) return [];
    const explicitDefault = item.default_column;
    if (explicitDefault && known.has(explicitDefault)) sourceNames.push(explicitDefault);
    const level = item.classification?.level;
    if (level !== undefined && !isDefaultClassification(item)) {
      const defaults = metadata.filter(candidate => {
        return candidate.column !== column.name && candidate.classification?.level === level && isDefaultClassification(candidate);
      });
      if (defaults.length === 1) sourceNames.push(defaults[0].column);
    }
    return sourceNames.length ? [{ target: column.name, sources: [...new Set(sourceNames)] }] : [];
  });
}

function entityPagePlan(metadata: Metadata[], kind: "chemical" | "species") {
  const meta = entityPageColumns(metadata, kind);
  const fallbacks = kind === "species" ? speciesPageFallbacks(metadata, meta) : [];
  const supportColumns = [...new Set(fallbacks.flatMap(fallback => fallback.sources))]
    .filter(name => !meta.some(column => column.name === name));
  return { meta, fallbacks, supportColumns };
}

// The search endpoint accepts at most eight projected columns. Every request
// includes the query identity, leaving seven detail fields per bounded chunk.
export function entityPageProjectionChunks(columns: DataMeta[], identityColumn: string, supportColumns: string[] = []): string[][] {
  const detailColumns = [...new Set([...columns.map(column => column.name), ...supportColumns])].filter(name => name !== identityColumn);
  if (detailColumns.length === 0) return [[identityColumn]];
  const chunks: string[][] = [];
  for (let index = 0; index < detailColumns.length; index += entityPageFieldLimit) {
    chunks.push([identityColumn, ...detailColumns.slice(index, index + entityPageFieldLimit)]);
  }
  return chunks;
}

function isBlank(value: string): boolean {
  return value.trim() === "";
}

function isNoValue(value: string): boolean {
  return value.replaceAll(" ", "") === "NoValue";
}

function applySpeciesFallbacks(row: Map<string, string>, fallbacks: SpeciesFallback[]): void {
  for (const { target, sources } of fallbacks) {
    const current = row.get(target) ?? "";
    if (!isBlank(current) && !isNoValue(current)) continue;
    const fallback = sources.map(source => row.get(source) ?? "").find(value => !isBlank(value) && !isNoValue(value));
    row.set(target, fallback ?? "");
  }
}

// Search projects joined observations, so an entity can legitimately have more
// than one projected row. Keep a field only when the rows agree, treating
// missing and blank values as absent rather than as a conflict.
export function rowFromEntitySearch(response: SearchResponse, identityColumn: string): Map<string, string> | null {
  const merged = new Map<string, string>();
  let identity: string | undefined;
  for (const source of response.data) {
    const row = entityDetailRow(source);
    const nextIdentity = row.get(identityColumn);
    if (nextIdentity === undefined || (identity !== undefined && identity !== nextIdentity)) return null;
    identity = nextIdentity;
    for (const [key, value] of row) {
      const existing = merged.get(key);
      if (existing === undefined || isBlank(existing)) {
        merged.set(key, value);
        rememberDetailSet(merged, key, detailSetValues(row, key));
      } else if (!isBlank(value) && (existing !== value || JSON.stringify(detailSetValues(merged, key)) !== JSON.stringify(detailSetValues(row, key)))) {
        return null;
      }
    }
  }
  return identity === undefined ? null : merged;
}

// Refuse a partial or changing projection: all chunks must resolve one record
// with the same identity before detail values are displayed.
export function mergeEntityPageRows(responses: SearchResponse[], identityColumn: string, expectedTimestamp: string): Map<string, string> | null {
  const merged = new Map<string, string>();
  let identity: string | undefined;
  for (const response of responses) {
    if (response.timestamp !== expectedTimestamp) return null;
    const row = rowFromEntitySearch(response, identityColumn);
    const nextIdentity = row?.get(identityColumn);
    if (!row || nextIdentity === undefined || (identity !== undefined && identity !== nextIdentity)) return null;
    identity = nextIdentity;
    for (const [key, value] of row) {
      const existing = merged.get(key);
      if (existing !== undefined && (existing !== value || JSON.stringify(detailSetValues(merged, key)) !== JSON.stringify(detailSetValues(row, key)))) return null;
      merged.set(key, value);
      rememberDetailSet(merged, key, detailSetValues(row, key));
    }
  }
  return identity === undefined ? null : merged;
}

type SearchChunk = (params: { q: string; columns: string; limit: number }, signal: AbortSignal) => Promise<SearchResponse>;
export async function fetchEntityPageDetails(metadataResponse: MetadataResponse, kind: "chemical" | "species", identityColumn: string, identityValue: string, signal: AbortSignal, fetchChunk: SearchChunk): Promise<{ meta: DataMeta[]; row: Map<string, string> } | null> {
  const { meta, fallbacks, supportColumns } = entityPagePlan(metadataResponse.metadata, kind);
  const identityMeta = metadataResponse.metadata.find(column => column.column === identityColumn);
  if (!identityMeta || meta.length === 0) return null;
  const responses: SearchResponse[] = [];
  for (const columns of entityPageProjectionChunks(meta, identityColumn, supportColumns)) {
    if (signal.aborted) return null;
    const response = await fetchChunk({ q: entityCondition(identityMeta, identityValue), columns: columns.join(","), limit: 2 }, signal);
    if (signal.aborted) return null;
    responses.push(response);
  }
  const row = mergeEntityPageRows(responses, identityColumn, metadataResponse.timestamp);
  if (row && kind === "species") applySpeciesFallbacks(row, fallbacks);
  return row ? { meta, row } : null;
}

export function escapedQueryValue(value: string): string { return value.replaceAll("'", "''"); }

export function entityCondition(column: Metadata, value: string): string {
  return `${column.column}${column.data_type === "set" ? " CONTAINS " : " = "}'${escapedQueryValue(value)}'`;
}
