import type { MetadataViews } from "./metadataViews";

/** The canonical metadata exposed by dataset and autocomplete endpoints. */
export type RuntimeMetadataColumn = Partial<MetadataViews> & {
  column: string;
  name: string;
  description: string;
  data_type: "text" | "set";
  primary_key?: boolean;
  domain?: "chemical" | "species" | "publication";
  reference?: boolean;
  fact_comment?: boolean;
  smiles?: boolean;
  list_name?: boolean;
  classification?: { level: number; tag?: string };
  link_template?: string;
  default_column?: string;
  entity_count_key?: "chemical" | "species";
};

/** Chemical aliases remain an equals-delimited scalar list. */
export function isChemicalNameList(column: Pick<RuntimeMetadataColumn, "column" | "data_type" | "domain">): boolean {
  return column.column === "names" && column.data_type !== "set" && column.domain === "chemical";
}
