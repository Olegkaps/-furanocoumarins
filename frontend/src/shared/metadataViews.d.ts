export type MetadataView = "search" | "show_in_results" | "show_on_chemical_page" | "show_on_species_page";
export type MetadataViewSetting = { apply: boolean; order: number };
export type MetadataViews = Record<MetadataView, MetadataViewSetting> & { hidden?: boolean };
export const metadataViews: MetadataView[];
export function metadataViewApplies(column: Partial<MetadataViews>, view: MetadataView): boolean;
export function orderMetadataColumns<T extends Partial<MetadataViews>>(columns: T[], view: MetadataView): T[];
export function defaultMetadataViews(order?: number): MetadataViews;
