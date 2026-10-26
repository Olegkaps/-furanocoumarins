import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { cachedAutocomplete, cachedGet } from "../shared/apiCache";
import { guardMetadataCatalog } from "../shared/schemaGuard";
import FullNavigation from "../FullNavigation/FullNavigation";
import { PageTour } from "../shared/tour/PageTour";
import { searchLiteral } from "./compareQueries";
import { isClassificationColumn, classificationSelection, classificationTyped, withClassificationColumn, valueCondition, type ClassificationCondition, type GeneratedSearchColumn, type SearchColumn } from "./classificationAutocomplete";
import { completionKey } from "./queryCompletion";
import {
  StructureOptions,
  defaultStructureOptions,
  structureOperator,
  type StructureSearchOptions,
} from "./StructureOptions";
import "./UnifiedSearch.css";

import { StructureDrawer } from "./StructureDrawer";
import { MoleculePreview } from "./MoleculePreview";
import { usePublicConfig } from "../shared/publicConfig";
import { metadataViewApplies, orderMetadataColumns } from "../shared/metadataViews";
import { createSavedSearch, savedSearchFallback } from "./SavedSearchWorkspace";
export type { SearchColumn } from "./classificationAutocomplete";
export type SearchSuggestion = {
  column: string;
  show_name: string;
  value: string;
  text?: string;
  conditions?: ClassificationCondition[];
};
export type SearchSuggestionRequest = {
  value: string;
  columns: SearchColumn[];
  filter: string[] | null;
  structure: boolean;
  options: StructureSearchOptions;
  signal: AbortSignal;
};
export type SearchSuggestionProvider = (request: SearchSuggestionRequest) => Promise<SearchSuggestion[]>;
export type SearchFormProps = {
  metadataColumns: SearchColumn[];
  fetchSuggestions: SearchSuggestionProvider;
  onSearch: (query: string) => void;
  classificationLabel?: string;
  generatedSearchColumns?: GeneratedSearchColumn[] | null;
  columnLabel?: (column: SearchColumn, label: string, groupColumns: SearchColumn[]) => React.ReactNode;
  columnAction?: (column: SearchColumn) => React.ReactNode;
  externalError?: string;
  submitting?: boolean;
};
const suggestionKey = (s: SearchSuggestion) => JSON.stringify([s.column, s.value, s.conditions]);
const searchGroups = ["Species", "Chemicals", "Publications", "Other columns"] as const;
const label = (column: SearchColumn) =>
  column.show_name || column.name || column.column;
function group(column: SearchColumn) {
  if (
    column.domain === "species" || column.classification
  )
    return "Species";
  if (
    column.domain === "chemical" || column.smiles
  )
    return "Chemicals";
  if (
    column.domain === "publication" || column.reference
  )
    return "Publications";
  return "Other columns";
}

export function searchableMetadataColumns(metadataColumns: SearchColumn[]) {
  return orderMetadataColumns(metadataColumns.filter(column => !column.hidden && (metadataViewApplies(column, "search") || column.smiles)), "search");
}

export function SearchForm({ metadataColumns, fetchSuggestions, onSearch, classificationLabel, generatedSearchColumns, columnLabel, columnAction, externalError = "", submitting = false }: SearchFormProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const catalog = useMemo(
    () => withClassificationColumn(orderMetadataColumns(metadataColumns, "search"), classificationLabel, generatedSearchColumns),
    [metadataColumns, classificationLabel, generatedSearchColumns],
  );
  const columns = useMemo(() => searchableMetadataColumns(catalog), [catalog]);
  const [value, setValue] = useState("");
  const [filter, setFilter] = useState<string[] | null>(null);
  const [structure, setStructure] = useState(false);
  const [options, setOptions] = useState(defaultStructureOptions);
  const [sketch, setSketch] = useState(false);
  const [conditions, setConditions] = useState<SearchSuggestion[]>([]);
  const [combination, setCombination] = useState<"OR" | "AND">("OR");
  const [remote, setRemote] = useState<{
    key: string;
    suggestions: SearchSuggestion[];
    error?: string;
  }>();
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);
  const [error, setError] = useState("");
  const textColumns = useMemo(
    () => columns.filter(c => !c.smiles),
    [columns],
  );
  const selectedColumns = useMemo(
    () =>
      columns.filter(
        (c) =>
          (filter === null || filter.includes(c.column)) &&
          (structure
            ? c.smiles
            : !c.smiles),
      ),
    [columns, filter, structure],
  );
  const selectedTextColumnNames = useMemo(
    () => new Set(selectedColumns.map(column => column.column)),
    [selectedColumns],
  );
  const setTextColumnSelection = (selected: Set<string>) => {
    setFilter(selected.size === textColumns.length ? null : [...selected]);
  };
  const requestKey = JSON.stringify([
    value.trim(),
    selectedColumns.map((c) => c.column),
    filter === null,
    structure,
    options,
  ]);
  const suggestions = remote?.key === requestKey ? remote.suggestions : [];
  const open = focused && !dismissed && suggestions.length > 0;
  const selected = open && active < suggestions.length ? active : -1;
  useEffect(() => {
    if (!value.trim() || !selectedColumns.length || !focused || dismissed)
      return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const received = await fetchSuggestions({ value: value.trim(), columns: selectedColumns, filter, structure, options, signal: controller.signal });
        if (!controller.signal.aborted)
          setRemote({
            key: requestKey,
            suggestions: received
              .filter(
                (s: SearchSuggestion) =>
                  selectedColumns.some((c) => c.column === s.column) &&
                  typeof s.value === "string" &&
                  (!isClassificationColumn(selectedColumns.find(c => c.column === s.column)!) || Boolean(classificationSelection(s.conditions, catalog, selectedColumns.find(c => c.column === s.column)))),
              )
              .slice(0, 30),
          });
      } catch (err) {
        if (!controller.signal.aborted)
          setRemote({
            key: requestKey,
            suggestions: [],
            error:
              (err as { response?: { data?: { error?: string } } }).response
                ?.data?.error || "Suggestions unavailable. Please try again.",
          });
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    requestKey,
    focused,
    dismissed,
    value,
    selectedColumns,
    catalog,
    filter,
    structure,
    options, fetchSuggestions,
  ]);
  useEffect(() => {
    if (selected >= 0)
      document
        .getElementById(`${id}-${selected}`)
        ?.scrollIntoView({ block: "nearest" });
  }, [selected, id]);
  function choose(suggestion: SearchSuggestion) {
    setConditions((previous) =>
      previous.some(
        (s) => suggestionKey(s) === suggestionKey(suggestion),
      )
        ? previous
        : [...previous, suggestion],
    );
    setValue("");
    setActive(-1);
    setError("");
    input.current?.focus();
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    if ((!value.trim() && !conditions.length) || (value.trim() && !selectedColumns.length)) {
      setError("Enter a value and select at least one search column.");
      input.current?.focus();
      return;
    }
    const exact = conditions
      .flatMap(s => {
        const column = columns.find(c => c.column === s.column);
        return column ? [isClassificationColumn(column)
          ? classificationSelection(s.conditions, catalog, column)
          : valueCondition(column, s.value)] : [];
      })
      .join(` ${combination} `);
    const typed = value.trim() ? selectedColumns.map((c) => isClassificationColumn(c)
      ? classificationTyped(value.trim(), catalog, c)
      : structure ? `${c.column} ${structureOperator(options)} ${searchLiteral(value.trim())}` : valueCondition(c, value.trim())).join(" OR ") : "";
    const query = [exact, typed ? `(${typed})` : ""].filter(Boolean).join(` ${combination} `);
    onSearch(query);
  }
  return (
      <form
        onSubmit={submit}
        className="search-form unified-search"
        data-tour="search-form"
      >
        <h2>Search</h2>
        <p>
          Search species, chemicals and publications. Choose a suggestion, or enter a value and search your selected columns.
        </p>
        <div className="unified-search__modes" data-tour="search-structure">
          <button
            type="button"
            aria-pressed={!structure}
            onClick={() => {
              setStructure(false);
              setActive(-1);
            }}
          >
            Text
          </button>
          <button
            type="button"
            aria-pressed={structure}
            disabled={
              !columns.some((c) => c.smiles)
            }
            onClick={() => {
              setStructure(true);
              setFilter(null);
              setValue("");
              setActive(-1);
            }}
          >
            SMILES substructure
          </button>
        </div>
        <label htmlFor={id}>
          {structure ? "SMILES substructure" : "Search all values"}
        </label>
        <div className="unified-search__input" data-tour="search-autocomplete">
          <input
            id={id}
            ref={input}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? `${id}-list` : undefined}
            aria-activedescendant={
              selected >= 0 ? `${id}-${selected}` : undefined
            }
            autoComplete="off"
            value={value}
            maxLength={4096}
            placeholder={
              structure
                ? "Paste SMILES or draw a structure"
                : "Type a name, value, or publication text"
            }
            onChange={(e) => {
              setValue(e.target.value);
              setDismissed(false);
              setActive(-1);
              setError("");
            }}
            onFocus={() => {
              setFocused(true);
              setDismissed(false);
            }}
            onBlur={() => {
              setFocused(false);
              setActive(-1);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                setDismissed(true);
                setActive(-1);
                e.preventDefault();
                return;
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp")
                setDismissed(false);
              const action = completionKey(
                e.key,
                selected,
                open ? suggestions.length : 0,
              );
              if (action.handled) {
                e.preventDefault();
                if (action.choose) choose(suggestions[selected]);
                else setActive(action.active);
              }
            }}
          />
        <button
          type="submit"
          className="btn btn-primary"
          data-tour="search-submit"
          disabled={submitting}
        >
          {submitting ? "Saving…" : "Search"}
        </button>
          {open && (
            <ul
              id={`${id}-list`}
              role="listbox"
              aria-label="Matching database values"
            >
              {suggestions.map((s, i) => (
                <li
                  key={suggestionKey(s)}
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={i === selected}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(s)}
                >
                  {columns.some(c => c.column === s.column && c.smiles) && <MoleculePreview smiles={s.value} />}
                  <div className="molecule-suggestion__text">
                  <strong>{s.value}</strong>
                  <small>
                    {s.show_name ||
                      label(columns.find((c) => c.column === s.column)!)}
                  </small>
                  {s.text && <span>{s.text}</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        {columns.length > 0 && selectedColumns.length === 0 && (
          <p role="status">Select at least one column to see suggestions.</p>
        )}
        {remote?.key === requestKey && remote.error && (
          <p role="alert">{remote.error}</p>
        )}
        {value.trim() &&
          remote?.key === requestKey &&
          !remote.error &&
          !suggestions.length && <p role="status">No matching values.</p>}
        {structure && (
          <>
            <StructureOptions value={options} onChange={setOptions} />
            <button type="button" onClick={() => setSketch(true)} aria-haspopup="dialog">Draw structure</button>
            {sketch && <StructureDrawer initialSmiles={value} onClose={() => setSketch(false)} onUse={(smiles) => {
              setValue(smiles); setSketch(false); setDismissed(false); requestAnimationFrame(() => input.current?.focus());
            }} />}
          </>
        )}
        {conditions.length > 0 && (
          <>
            <fieldset className="unified-search__combination">
              <legend>Match selected values</legend>
              {(["OR", "AND"] as const).map((operator) => (
                <label key={operator}>
                  <input
                    type="radio"
                    name={`${id}-combination`}
                    value={operator}
                    checked={combination === operator}
                    onChange={() => setCombination(operator)}
                  />
                  {operator === "OR" ? "Any (OR)" : "All (AND)"}
                </label>
              ))}
            </fieldset>
            <ul
              className="unified-search__conditions"
              aria-label="Search conditions"
            >
              {conditions.map((s, i) => (
                <li key={suggestionKey(s)}>
                  {i > 0 && <strong>{combination} </strong>}
                  {s.show_name || s.column}: {s.value}{" "}
                  <button
                    type="button"
                    aria-label={`Remove ${s.value}`}
                    onClick={() =>
                      setConditions(conditions.filter((_, index) => index !== i))
                    }
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {!structure && <details data-tour="search-section-species">
          <summary>Choose columns ({selectedColumns.length})</summary>
          <label className="unified-search__all-columns">
            <input
              type="checkbox"
              checked={selectedTextColumnNames.size === textColumns.length}
              ref={element => {
                if (element) element.indeterminate = selectedTextColumnNames.size > 0 && selectedTextColumnNames.size < textColumns.length;
              }}
              onChange={event => setFilter(event.target.checked ? null : [])}
            />
            All
          </label>
          {searchGroups.map(
            (name, groupIndex) => {
              const members = textColumns.filter(c => group(c) === name);
              const selectedMemberCount = members.filter(c => selectedTextColumnNames.has(c.column)).length;
              return (
                members.length > 0 && (
                  <details className="unified-search__group" key={name}>
                    <summary>
                      <input
                        type="checkbox"
                        aria-label={`${name} columns`}
                        checked={selectedMemberCount === members.length}
                        ref={element => {
                          if (element) element.indeterminate = selectedMemberCount > 0 && selectedMemberCount < members.length;
                        }}
                        onClick={event => event.stopPropagation()}
                        onChange={event => {
                          const next = new Set(selectedTextColumnNames);
                          for (const member of members) {
                            if (event.target.checked) next.add(member.column);
                            else next.delete(member.column);
                          }
                          setTextColumnSelection(next);
                        }}
                      />
                      <span>{name} <small>{selectedMemberCount}/{members.length}</small></span>
                    </summary>
                    <div className="unified-search__column-grid">
                    {members.map((c, index) => {
                      const controlId = `${id}-column-${groupIndex}-${index}`;
                      const columnName = label(c);
                      return <div key={c.column}>
                        <input
                          id={controlId}
                          type="checkbox"
                          aria-label={columnName}
                          checked={selectedTextColumnNames.has(c.column)}
                          onChange={event => {
                            const next = new Set(selectedTextColumnNames);
                            if (event.target.checked) next.add(c.column);
                            else next.delete(c.column);
                            setTextColumnSelection(next);
                          }}
                        />
                        {columnLabel
                          ? <span>{columnLabel(c, columnName, members)}</span>
                          : <label htmlFor={controlId}><span>{columnName}</span></label>}
                        {columnAction?.(c)}
                      </div>;
                    })}
                    </div>
                  </details>
                )
              );
            },
          )}
        </details>}
        {(externalError || error) && <p role="alert">{externalError || error}</p>}

      </form>
  );
}
function SearchApp() {
  const navigate = useNavigate();
  const publicConfig = usePublicConfig();
  const [metadataColumns, setMetadataColumns] = useState<SearchColumn[]>([]);
  const [generatedSearchColumns, setGeneratedSearchColumns] = useState<GeneratedSearchColumn[] | null>();
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submission = useRef(0);
  useEffect(() => () => { submission.current++; }, []);
  useEffect(() => {
    let live = true;
    cachedGet("/metadata").then(response => {
      if (!live) return;
      guardMetadataCatalog(response.data?.metadata, response.data);
      setMetadataColumns(response.data.metadata ?? []);
      setGeneratedSearchColumns(response.data.generated_search_columns);
    }).catch(() => { if (live) setError("Could not load search columns. Reload to try again."); });
    return () => { live = false; };
  }, []);
  const fetchSuggestions: SearchSuggestionProvider = async request => {
    const response = await cachedAutocomplete("/autocomplete", {
      value: request.value, scope: "search",
      ...(request.filter === null ? {} : { columns: request.columns.map(column => column.column).join(",") }),
      ...(request.structure ? { mode: "structure", ...request.options } : {}),
    }, { signal: request.signal });
    return response.data?.suggestions ?? [];
  };
  const startSearch = (query: string) => {
    const current = ++submission.current;
    const params = new URLSearchParams({ query });
    setSubmitting(true);
    setError("");
    void createSavedSearch("/table", params).then(saved => {
      if (submission.current !== current) return;
      navigate(`/table?s=${encodeURIComponent(saved.id)}`, { state: { savedSearch: saved } });
    }).catch(() => {
      if (submission.current !== current) return;
      const fallback = savedSearchFallback("/table", params);
      navigate(fallback.to, { state: fallback.state });
    }).finally(() => {
      if (submission.current === current) setSubmitting(false);
    });
  };
  return <><FullNavigation pageName="home" /><PageTour tourId="search" />
    <SearchForm metadataColumns={metadataColumns} generatedSearchColumns={generatedSearchColumns} fetchSuggestions={fetchSuggestions} onSearch={startSearch} submitting={submitting} classificationLabel={publicConfig.classification_autocomplete_label} externalError={error} />
  </>;
}
export default SearchApp;
export { AppResultTable } from "./ResultTablePage";
export { AppPhilogeneticTree } from "./TreePage";
