import { MoleculeDepiction } from "../shared/ui/MoleculeDepiction";
import "./MoleculePreview.css";

/** Local depictions; only visible molecules incur parsing/layout work. */
export function MoleculePreview({ smiles, size = "small" }: { smiles: string; size?: "small" | "large" }) {
  return <div className={`molecule-preview${size === "large" ? " molecule-preview--large" : ""}`}>
    <MoleculeDepiction smiles={smiles} width={size === "large" ? 320 : 160} height={size === "large" ? 224 : 104} thumbnail />
  </div>;
}
