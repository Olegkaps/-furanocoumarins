import { useEffect, useState } from "react";
import { ChevronRight } from "@gravity-ui/icons";
import { compactStructureQuery } from "./StructureOptions";
import { QueryInput } from "./QueryInput";
import { useWorkspaceSearchParams, WorkspaceLink, type SearchWorkspacePath } from "./SavedSearchWorkspace";
import { ChemicalAlternativesPanel, type ChemicalAlternatives } from "./ChemicalAlternatives";

/** Search form that only updates the URL; data loading is owned by useCompareSeries. */
export function SearchLine({
  tourTarget = "table-query",
}: {
  /** data-tour id for the page tour (table vs tree). */
  tourTarget?: string;
}) {
  const [searchParams, setSearchParams] = useWorkspaceSearchParams();
  const query = searchParams.get("query") ?? "";
  const [request, setRequest] = useState(() => compactStructureQuery(query));

  useEffect(() => {
    setRequest(compactStructureQuery(query));
  }, [query]);

  return (
    <div className="card" data-tour={tourTarget}>
      <form
        className="main_form"
        onSubmit={(e) => {
          e.preventDefault();
          setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            if (request.trim() === "") {
              next.delete("query");
            } else {
              next.set("query", request);
            }
            return next;
          });
        }}
      >
        <QueryInput
          type="text"
          className="search-teaxtarea"
          onChange={setRequest}
          value={request}
          aria-label="Search query"
        />
        <div className="search-submit" title="Search">
          <ChevronRight width={22} height={22} />
          <input
            type="submit"
            value=""
            id="search-button"
            aria-label="Submit search"
          />
        </div>
      </form>
    </div>
  );
}

export function EmptyResponse({ chemicalAlternatives }: { chemicalAlternatives?: ChemicalAlternatives }) {
  if (chemicalAlternatives?.families.length) return <ChemicalAlternativesPanel alternatives={chemicalAlternatives} />;
  return <p className="empty-state">No data for given request</p>;
}

export function SearchLink({ path, text, disabled = false }: { path: SearchWorkspacePath; text: string; disabled?: boolean }) {
  const [searchParams] = useWorkspaceSearchParams();
  const tourTarget =
    path === "/tree"
      ? "table-goto-tree"
      : path === "/table"
        ? "tree-goto-table"
        : undefined;
  return (
    <div className="goto-chip" data-tour={tourTarget}>
      <p>Go to:</p>
      {disabled ? (
        <span role="link" aria-disabled="true" style={{ opacity: 0.5, cursor: "not-allowed" }} title="Phylogenetic tree requires at least two taxa">
          {text}
        </span>
      ) : <WorkspaceLink path={path} params={searchParams}>
        {text}
        <ChevronRight />
      </WorkspaceLink>}
    </div>
  );
}
