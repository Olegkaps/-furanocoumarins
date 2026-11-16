import { ChemicalPageLink } from "../features/editable-page/ChemicalPageLink";
import { chemicalListLabel } from "../shared/chemicalDisplay";
import type { RuntimeMetadataColumn } from "../shared/runtimeMetadata";
import { MoleculeDepiction } from "../shared/ui/MoleculeDepiction";
import "./ChemicalAlternatives.css";

export type ChemicalAlternatives = {
  primary_column: string;
  planar_column: string;
  columns: RuntimeMetadataColumn[];
  families: Array<{
    planar_id: string;
    representative?: Record<string, unknown>;
    matched_ids: string[];
    items: Array<Record<string, unknown>>;
  }>;
};

export function ChemicalAlternativesPanel({ alternatives }: { alternatives: ChemicalAlternatives }) {
  const nameColumn = alternatives.columns.find(column => column.list_name)
    ?? alternatives.columns.find(column => column.column === "names" || column.column === "trivial_names");
  const smilesColumn = alternatives.columns.find(column => !column.hidden && column.smiles);
  const value = (row: Record<string, unknown>, column: string | undefined) => column ? String(row[column] ?? "").trim() : "";
  const label = (row: Record<string, unknown>, id: string) => chemicalListLabel(value(row, nameColumn?.column), id);

  return <section className="chemical-alternatives" aria-label="Related chemical variants">
    <p>No matching results. Related variants are available for the same planar structure.</p>
    <p>These alternatives have observations in the dataset and may not match your other filters.</p>
    {alternatives.families.map(family => <div className="chemical-alternatives__family" key={family.planar_id}>
      {family.representative ? <div>
        <ChemicalPageLink id={family.planar_id} smiles={value(family.representative, smilesColumn?.column)}>
          {label(family.representative, family.planar_id)}
        </ChemicalPageLink>
        {value(family.representative, smilesColumn?.column) && <MoleculeDepiction
          smiles={value(family.representative, smilesColumn?.column)} width={240} height={160}
        />}
      </div> : <p>Planar structure: {family.planar_id} · Source representative unavailable.</p>}
      <div>
        <p>Observed variants:</p>
        <ul>{family.items.map(row => {
          const id = value(row, alternatives.primary_column);
          return <li key={id}><ChemicalPageLink id={id} smiles={value(row, smilesColumn?.column)}>
            {label(row, id)}
          </ChemicalPageLink></li>;
        })}</ul>
      </div>
    </div>)}
  </section>;
}
