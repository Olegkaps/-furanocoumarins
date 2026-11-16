import { Link, type LinkProps } from "react-router-dom";
import { chemicalPagePath, substancePagePath } from "../../shared/substanceUrl";
import { useChemicalPageStatus } from "./useChemicalPageStatus";

type ChemicalPageLinkProps = Omit<LinkProps, "to" | "id"> & { id?: string | null; smiles?: string | null };

export function ChemicalPageLink({ id, smiles, style, ...props }: ChemicalPageLinkProps) {
  const exists = useChemicalPageStatus(id, smiles);
  const color = exists === true ? "#2563eb" : exists === false ? "#16803c" : "var(--color-muted)";
  return <Link {...props} to={id ? chemicalPagePath(id) : substancePagePath(smiles ?? "")}
    data-page-status={exists === undefined ? "unknown" : exists ? "saved" : "missing"}
    style={{ ...style, color }} />;
}
