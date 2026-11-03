import { useState, type ReactNode } from "react";
import DataMeta from "./DataMeta";
import type { DetailRow } from "./entityDetailValues";
import { InfoTip } from "../shared/ui/InfoTip";
import { MetadataCell } from "./MetadataCell";

export function classificationRowsForSource(columns: DataMeta[], source: string): DataMeta[] {
  const ranks = [...new Set(columns.map(column => column.classification_level).filter((rank): rank is number => rank !== null))];
  const selectedNames = new Set(ranks.flatMap(rank => {
    const variants = columns.filter(column => column.classification_level === rank);
    const selected = variants.filter(column => (column.classification_tag ?? "original") === source);
    if (selected.length) return selected.map(column => column.name);
    const original = variants.filter(column => (column.classification_tag ?? "original") === "original");
    if (original.length) return original.map(column => column.name);
    return variants.filter(column => (column.classification_tag ?? "original") === variants[0]?.classification_tag).map(column => column.name);
  }));
  return columns.filter(column => selectedNames.has(column.name));
}

export function EntityDetailTable({ meta, row, hideEmpty = false, renderLabel }: { meta: DataMeta[]; row: DetailRow; hideEmpty?: boolean; renderLabel?: (column: DataMeta, visibleColumns: DataMeta[]) => ReactNode }) {
  let markedInfo = false;
  let visible = meta;
  if (hideEmpty) visible = meta.filter(column => column.classification_level !== null || (row.get(column.name) ?? "").trim() !== "");
  const classification = visible.filter(column => column.classification_level !== null);
  const sources = [...new Set(classification.map(column => column.classification_tag ?? "original"))];
  const [classificationSource, setClassificationSource] = useState(sources.includes("original") ? "original" : sources[0] ?? "original");
  const effectiveSource = sources.includes(classificationSource) ? classificationSource : sources.includes("original") ? "original" : sources[0] ?? "original";
  const selectedClassification = classificationRowsForSource(classification, effectiveSource);
  const selectedNames = new Set(selectedClassification.map(column => column.name));
  const visibleColumns = visible.filter(column => column.classification_level === null || selectedNames.has(column.name));
  const renderRow = (column: DataMeta) => {
    const tipTour = !markedInfo && column.description?.trim() ? ((markedInfo = true), "table-detail-info") : undefined;
    return <tr key={column.name}><td style={{ width: "42%", wordBreak: "break-word" }}><InfoTip text={column.description} dataTour={tipTour} />&nbsp;{renderLabel ? renderLabel(column, visibleColumns) : column.show_name}</td><td style={{ width: "58%", wordBreak: "break-word" }}><MetadataCell column={column} row={row} /></td></tr>;
  };
  const rows = visibleColumns.map(column => renderRow(column));
  return <>{sources.length > 1 && <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "8px 10px", marginBottom: 10, border: "1px solid var(--color-border)", borderRadius: "var(--radius)", background: "var(--color-surface-alt)", fontSize: "0.9rem" }}><span style={{ fontWeight: 600 }}>Classification source</span><select aria-label="Classification source" value={effectiveSource} onChange={event => setClassificationSource(event.target.value)} style={{ minWidth: 112, borderRadius: 6, border: "1px solid var(--color-border)", background: "var(--color-surface)", color: "var(--color-ink)", padding: "4px 6px" }}>
    {sources.map(source => <option key={source} value={source}>{source === "original" ? "Original" : source}</option>)}
  </select></label>}<table style={{ width: "100%", tableLayout: "fixed" }}><tbody>{rows}</tbody></table></>;
}
