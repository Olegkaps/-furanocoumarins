import { useEffect, useRef, useState } from "react";
import "./MoleculeDepiction.css";

/** Local SmilesDrawer depiction; thumbnail work retains its existing bounds. */
export function MoleculeDepiction({ smiles, width = 300, height = 200, thumbnail = false }: {
  smiles: string; width?: number; height?: number; thumbnail?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [rendered, setRendered] = useState<string>();
  const [failed, setFailed] = useState<string>();
  // Oversized or unsupported molecules retain their selectable SMILES text.
  const bounded = !thumbnail || (smiles.length <= 1024 && (smiles.match(/Cl|Br|[A-Zbcnops]|\*/g)?.length ?? 0) <= 128);
  const ready = rendered === smiles;
  const unavailable = !bounded || failed === smiles;

  useEffect(() => {
    if (!bounded || !host.current || !svg.current) return;

    let cancelled = false;
    const target = svg.current;

    const draw = async () => {
      try {
        const { default: SmilesDrawer } = await import("smiles-drawer");
        if (cancelled) return;

        SmilesDrawer.parse(smiles, tree => {
          if (cancelled) return;
          new SmilesDrawer.SvgDrawer({ width, height, padding: 8, isomeric: true }).draw(tree, target, "light");
          if (!cancelled) setRendered(smiles);
        }, () => { if (!cancelled) setFailed(smiles); });
      } catch {
        if (!cancelled) setFailed(smiles);
      }
    };

    let observer: IntersectionObserver | undefined;
    if (thumbnail) {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer?.disconnect();
          void draw();
        }
      });
      observer.observe(host.current);
    } else {
      void draw();
    }
    return () => { cancelled = true; observer?.disconnect(); target.replaceChildren(); };
  }, [smiles, bounded, thumbnail, width, height]);

  return <div ref={host} className="molecule-depiction" style={{ width }} role={ready ? "img" : undefined}
    aria-label={ready ? `Molecule structure: ${smiles}` : undefined}>
    <svg ref={svg} width={width} height={height} aria-hidden="true" focusable="false" style={{ display: ready ? "block" : "none" }} />
    {!ready && <div className="molecule-depiction__fallback"><span role="status">{unavailable ? "Preview unavailable" : "Molecule preview"}</span>{unavailable && <code>{smiles}</code>}</div>}
  </div>;
}
