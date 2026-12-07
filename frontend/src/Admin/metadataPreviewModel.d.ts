import type { MetadataView, MetadataViews } from "../shared/metadataViews";
export type MetadataColumn = MetadataViews & {
  name: string; label?: string; description?: string; data_type: "text" | "set";
  primary_key?: boolean; external_sheet?: string; default_column?: string;
  domain?: "chemical" | "species" | "publication"; reference?: boolean; fact_comment?: boolean; smiles?: boolean; list_name?: boolean; hidden?: boolean;
  example?: string | null;
  classification?: { level: number; tag?: string }; link_template?: string;
  set_choices?: string[]; legacy_flags?: string[];
};
export type MetadataSheet = { name: string; source_sheets: string[]; columns: MetadataColumn[]; count_column?: string; column_groups?: { name: string; columns: string[] }[] };
export type GeneratedSearchSetting = { classification_tag: string; label?: string; search: { apply: boolean; order: number } };
export type MetadataDocument = { schema_version: number; importable: boolean; sheets: MetadataSheet[]; legacy_metadata?: string[][]; generated_search_columns?: GeneratedSearchSetting[] | null };
export type PreviewColumn = MetadataColumn & { sheet: string };
export type MetadataPreviewModel = {
  columns: PreviewColumn[]; search: PreviewColumn[]; results: PreviewColumn[];
  chemicals: PreviewColumn[]; species: PreviewColumn[]; chemicalPage: PreviewColumn[]; speciesPage: PreviewColumn[]; structures: PreviewColumn[];
  classification: PreviewColumn[]; sourceOnly: string[]; errors: string[]; warnings: string[];
  countColumns: { species?: string; chemical?: string };
  generatedSearchColumns?: import("../SearchApp/classificationAutocomplete").GeneratedSearchColumn[];
};
export function buildMetadataPreview(document?: MetadataDocument): MetadataPreviewModel;
export function generatedSearchOptions(columns: MetadataColumn[]): { classification_tag: string; genus_column: string; species_column: string; column: string; show_name: string }[];
export function classificationRows(columns: PreviewColumn[]): { level: number; columns: PreviewColumn[]; lanes: { tag: string; columns: PreviewColumn[] }[] }[];
export function previewQuery(columns: PreviewColumn[], values: Record<string, string>): string;
export function previewValue(column: PreviewColumn): string;
export function columnDomain(sheetName: string, column: MetadataColumn): MetadataColumn["domain"];
export function copyCommonColumn(sheetName: string, column: MetadataColumn): MetadataColumn;
export function reorderPreviewColumns(document: MetadataDocument, view: MetadataView, peers: PreviewColumn[], from: number, to: number): MetadataDocument;
