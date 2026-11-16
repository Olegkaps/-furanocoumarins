import type { RuntimeMetadataColumn } from "../shared/runtimeMetadata";
export type CatalogModelColumn = RuntimeMetadataColumn;
export function classificationColumn(columns: CatalogModelColumn[], rank: number): string | undefined;
export function recordTitle(kind: "chemicals" | "species", columns: CatalogModelColumn[], item: Record<string, unknown>): string;
export function catalogPageNumber(kind: string, cursor: string, before: string, storage?: Pick<Storage, "getItem">): number | null;
export function rememberCatalogPageNumber(kind: string, direction: "cursor" | "before", cursor: string, page: number, storage?: Pick<Storage, "setItem">): void;
export function cachedCatalogCountRequest<K, T>(requests: Map<K, Promise<T>>, kind: K, load: () => Promise<T>): Promise<T>;
export function normalizeCatalogQuery(query: string): string;
export function catalogQueryKey(kind: string, query: string, pageSize: number): string;
