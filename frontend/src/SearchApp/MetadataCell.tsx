import type { ReactNode } from "react";
import type DataMeta from "./DataMeta";
import { detailSetValues, type DetailRow } from "./entityDetailValues";
import { EntityDetailSet } from "./EntityDetailSet";

// Tables choose their columns and layout; values share one metadata-driven renderer.
// An override decorates comparison references or supplies inert draft examples.
export function MetadataCell({ column, row, renderValue }: {
  column: DataMeta;
  row: DetailRow;
  renderValue?: (value: string) => ReactNode;
}) {
  const items = column.is_set ? detailSetValues(row, column.name) : undefined;
  if (items?.length) {
    return <EntityDetailSet column={column} items={items} renderItem={renderValue} />;
  }
  const value = row.get(column.name) ?? "";
  return renderValue ? renderValue(value) : column.render(value);
}
