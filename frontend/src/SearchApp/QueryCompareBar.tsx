import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeSlash,
  Minus,
  Plus,
  Xmark,
} from "@gravity-ui/icons";
import config from "../config";
import { NewFeatureHint } from "../shared/ui/NewFeatureHint";
import {
  readCompareQueriesFromParams,
  readHiddenCompareQueriesFromParams,
  readMinusCompareQueriesFromParams,
  sanitizeHiddenCompareQueries,
  syncCompareColors,
  writeHiddenCompareQueriesToParams,
  writeMinusCompareQueriesToParams,
  writeCompareQueriesToParams,
} from "./compareQueries";
import { fetchSearchData, filterResponse } from "./searchApi";
import { isEmpty } from "../shared/api";
import { recordQueryHistory } from "../shared/queryHistory";
import { guardComparePayloads } from "../shared/schemaGuard";
import { QueryInput } from "./QueryInput";
import { MoleculePreview } from "./MoleculePreview";
import { substructureQuerySmiles } from "./StructureOptions";
import { useWorkspaceSearchParams } from "./SavedSearchWorkspace";

export type CompareSeries = {
  query: string;
  mode: "plus" | "minus";
  color: string;
  response: { [index: string]: any };
  /** ISO timestamp when this query’s response was received. */
  fetchedAt: string;
};

type CompareLoadSnapshot = {
  raw: Record<string, { [index: string]: any }>;
  at: Record<string, string>;
};

type CompareLoadListener = (snap: CompareLoadSnapshot, done: boolean) => void;

type CompareLoadEntry = {
  listeners: Set<CompareLoadListener>;
  partial: CompareLoadSnapshot;
  done: boolean;
  promise: Promise<CompareLoadSnapshot>;
};

/**
 * Shared sequential loader keyed by the query list. Survives React Strict Mode
 * remounts so we do not abort after the first request and re-hit the network
 * for the rest (cache stays authoritative for warm reloads).
 */
const compareLoads = new Map<string, CompareLoadEntry>();

function subscribeCompareLoad(
  queries: string[],
  onUpdate: CompareLoadListener,
): () => void {
  const key = queries.join("\u0001");
  let entry = compareLoads.get(key);

  if (!entry) {
    const listeners = new Set<CompareLoadListener>();
    const partial: CompareLoadSnapshot = { raw: {}, at: {} };
    const entryRef: CompareLoadEntry = {
      listeners,
      partial,
      done: false,
      promise: Promise.resolve(partial),
    };

    entryRef.promise = (async () => {
      for (const q of queries) {
        const data = await fetchSearchData(q);
        if (data != null) {
          partial.raw[q] = data;
          partial.at[q] = new Date().toISOString();
          const snap = {
            raw: { ...partial.raw },
            at: { ...partial.at },
          };
          listeners.forEach((l) => l(snap, false));
        }
      }
      const fetched = queries.filter((q) => partial.raw[q] != null);
      if (fetched.length > 0) {
        const lastAt =
          fetched.map((q) => partial.at[q]).filter(Boolean).at(-1) ??
          new Date().toISOString();
        // One history row per load (full group), not a prefix per sequential fetch.
        recordQueryHistory(fetched, lastAt);
      }
      entryRef.done = true;
      const finalSnap = {
        raw: { ...partial.raw },
        at: { ...partial.at },
      };
      listeners.forEach((l) => l(finalSnap, true));
      return finalSnap;
    })();
    // Keep finished loads in the map for the tab lifetime so Strict Mode
    // remounts reuse results without touching the network again.

    compareLoads.set(key, entryRef);
    entry = entryRef;
  }

  entry.listeners.add(onUpdate);
  onUpdate(
    { raw: { ...entry.partial.raw }, at: { ...entry.partial.at } },
    entry.done,
  );

  return () => {
    entry?.listeners.delete(onUpdate);
  };
}

export function useCompareSeries(primaryQuery: string, workspaceParams?: URLSearchParams): {
  series: CompareSeries[];
  colorsByQuery: Record<string, string>;
  extraQueries: string[];
  /** Raw (unfiltered) primary response for page chrome / empty states. */
  primaryRaw: { [index: string]: any };
  hiddenQueries: string[];
  minusQueries: string[];
  loading: boolean;
} {
  const [routerParams] = useSearchParams();
  const searchParams = workspaceParams ?? routerParams;
  const extraQueries = useMemo(
    () => readCompareQueriesFromParams(searchParams),
    [searchParams],
  );
  const allQueries = useMemo(() => {
    const list: string[] = [];
    const primary = primaryQuery.trim();
    if (primary !== "") list.push(primary);
    extraQueries.forEach((q) => {
      if (!list.includes(q)) list.push(q);
    });
    return list.slice(0, config["MAX_COMPARE_QUERIES"]);
  }, [primaryQuery, extraQueries]);

  const queriesKey = allQueries.join("\u0001");
  const minusQueries = useMemo(() => {
    const active = new Set(allQueries);
    return readMinusCompareQueriesFromParams(searchParams).filter((q) =>
      active.has(q),
    );
  }, [searchParams, queriesKey]);
  const hiddenQueries = useMemo(() => {
    return sanitizeHiddenCompareQueries(
      allQueries,
      readHiddenCompareQueriesFromParams(searchParams),
      minusQueries,
    );
  }, [searchParams, queriesKey, minusQueries]);

  const [colorsByQuery, setColorsByQuery] = useState<Record<string, string>>(
    {},
  );
  const [rawByQuery, setRawByQuery] = useState<
    Record<string, { [index: string]: any }>
  >({});
  const [fetchedAtByQuery, setFetchedAtByQuery] = useState<
    Record<string, string>
  >({});
  const [loading, setLoading] = useState(false);
  const [loadedQueriesKey, setLoadedQueriesKey] = useState("");
  const prevQueriesRef = useRef<string[]>([]);

  useEffect(() => {
    const prevOrdered = prevQueriesRef.current;
    setColorsByQuery((prev) =>
      syncCompareColors(allQueries, prev, prevOrdered),
    );
    prevQueriesRef.current = allQueries;
  }, [queriesKey]);

  useEffect(() => {
    if (allQueries.length === 0) {
      setRawByQuery({});
      setFetchedAtByQuery({});
      setLoading(false);
      setLoadedQueriesKey(queriesKey);
      return;
    }

    setLoading(true);
    return subscribeCompareLoad(allQueries, (snap, done) => {
      setRawByQuery(snap.raw);
      setFetchedAtByQuery(snap.at);
      if (done) {
        setLoading(false);
        setLoadedQueriesKey(queriesKey);
      }
    });
  }, [queriesKey]);

  const primary = primaryQuery.trim();
  const primaryRaw =
    primary !== "" && rawByQuery[primary] ? rawByQuery[primary] : {};

  useEffect(() => {
    const loadedRaws = allQueries
      .map((q) => rawByQuery[q])
      .filter((r) => r != null && !isEmpty(r));
    if (loadedRaws.length > 1) {
      guardComparePayloads(loadedRaws);
    }
  }, [queriesKey, rawByQuery]);

  const filteredByQuery = useMemo(
    () => Object.fromEntries(Object.entries(rawByQuery).map(([q, raw]) => [q, filterResponse(raw)])),
    [rawByQuery],
  );
  const series = useMemo(
    () =>
      allQueries
        .map((q) => {
          const raw = rawByQuery[q];
          const color = colorsByQuery[q];
          const fetchedAt = fetchedAtByQuery[q];
          if (!raw || !color || !fetchedAt || isEmpty(raw)) return null;
          return {
            query: q,
            mode: minusQueries.includes(q) ? "minus" : "plus",
            color,
            response: filteredByQuery[q],
            fetchedAt,
          };
        })
        .filter((s): s is CompareSeries => s != null),
    [queriesKey, rawByQuery, filteredByQuery, colorsByQuery, fetchedAtByQuery, minusQueries],
  );

  return {
    series,
    colorsByQuery,
    extraQueries,
    primaryRaw,
    hiddenQueries,
    minusQueries,
    loading: loading || loadedQueriesKey !== queriesKey,
  };
}

function CompareQueryContent({ query }: { query: string }) {
  const smiles = substructureQuerySmiles(query);
  return <div className="query-compare-bar__content">
    <span className="query-compare-bar__text" title={query}>{query}</span>
    {smiles.length > 0 && <div className="query-compare-bar__molecules">
      {smiles.map(value => <MoleculePreview key={value} smiles={value} />)}
    </div>}
  </div>;
}

export function CompareQueriesDisplay({
  queries,
  colorsByQuery,
  hiddenQueries = [],
  minusQueries = [],
  onToggleHidden,
  onToggleMinus,
  onRemove,
}: {
  /** Primary first, then extras. */
  queries: string[];
  colorsByQuery: Record<string, string>;
  hiddenQueries?: string[];
  minusQueries?: string[];
  onToggleHidden?: (query: string) => void;
  onToggleMinus?: (query: string) => void;
  /** When set, extras (not primary) show a remove control. */
  onRemove?: (query: string) => void;
}) {
  if (queries.length === 0) return null;
  const [primary, ...extras] = queries;
  const hidden = new Set(hiddenQueries);
  const minus = new Set(minusQueries);
  const visiblePlusCount = queries.filter(
    (q) => !hidden.has(q) && !minus.has(q),
  ).length;
  const HiddenButton = ({ query }: { query: string }) => {
    if (!onToggleHidden) return null;
    const isHidden = hidden.has(query);
    const isMinus = minus.has(query);
    const disabled =
      isMinus || (!isHidden && !isMinus && visiblePlusCount <= 1);
    const Icon = isHidden ? EyeSlash : Eye;
    return (
      <button
        type="button"
        className="query-compare-bar__icon"
        title={
          isHidden
            ? "Show query"
            : isMinus
              ? "Minus queries cannot be hidden"
            : disabled
              ? "At least one plus query must stay visible"
              : "Hide query"
        }
        aria-label={isHidden ? `Show ${query}` : `Hide ${query}`}
        aria-pressed={isHidden}
        disabled={disabled}
        onClick={() => onToggleHidden(query)}
      >
        <Icon width={14} height={14} />
      </button>
    );
  };
  const RoleButton = ({ query }: { query: string }) => {
    if (!onToggleMinus) return null;
    const isMinus = minus.has(query);
    const isHidden = hidden.has(query);
    const disabled = isHidden || (!isMinus && visiblePlusCount <= 1);
    const Icon = isMinus ? Minus : Plus;
    return (
      <button
        type="button"
        className={`query-compare-bar__role${isMinus ? " is-minus" : " is-plus"}`}
        title={
          isMinus
            ? "Use as plus query"
            : isHidden
              ? "Hidden queries cannot be minus"
            : disabled
              ? "At least one plus query is required"
              : "Use as minus query"
        }
        aria-label={isMinus ? `Use ${query} as plus` : `Use ${query} as minus`}
        aria-pressed={isMinus}
        disabled={disabled}
        onClick={() => onToggleMinus(query)}
      >
        <Icon width={13} height={13} />
        <span>{isMinus ? "minus" : "plus"}</span>
      </button>
    );
  };

  return (
    <ul className="query-compare-bar__list">
      {primary !== "" && (
        <li
          className={`query-compare-bar__item${hidden.has(primary) ? " is-hidden" : ""}`}
        >
          <span
            className="query-compare-bar__swatch"
            style={{ background: colorsByQuery[primary] }}
          />
          <CompareQueryContent query={primary} />
          <span className="query-compare-bar__tag">primary</span>
          <RoleButton query={primary} />
          <HiddenButton query={primary} />
        </li>
      )}
      {extras.map((q) => (
        <li
          key={q}
          className={`query-compare-bar__item${hidden.has(q) ? " is-hidden" : ""}`}
        >
          <span
            className="query-compare-bar__swatch"
            style={{ background: colorsByQuery[q] }}
          />
          <CompareQueryContent query={q} />
          <RoleButton query={q} />
          <HiddenButton query={q} />
          {onRemove && (
            <button
              type="button"
              className="query-compare-bar__icon"
              title="Remove query"
              aria-label={`Remove ${q}`}
              onClick={() => onRemove(q)}
            >
              <Xmark width={14} height={14} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function QueryCompareBar({
  primaryQuery,
  colorsByQuery,
}: {
  primaryQuery: string;
  colorsByQuery: Record<string, string>;
}) {
  const [searchParams, setSearchParams] = useWorkspaceSearchParams();
  const { state } = useLocation();
  const extras = readCompareQueriesFromParams(searchParams);
  const hiddenQueries = readHiddenCompareQueriesFromParams(searchParams);
  const minusQueries = readMinusCompareQueriesFromParams(searchParams);
  const [draft, setDraft] = useState("");
  const [expanded, setExpanded] = useState(false);
  const maxExtra = Math.max(0, config["MAX_COMPARE_QUERIES"] - 1);
  const primary = primaryQuery.trim();
  const canAdd =
    primary !== "" && extras.length < maxExtra && draft.trim() !== "";

  const add = () => {
    const q = draft.trim();
    if (!q || !canAdd) return;
    if (q === primary || extras.includes(q)) {
      setDraft("");
      return;
    }
    setSearchParams((prev) => writeCompareQueriesToParams(prev, [...extras, q]), { state });
    setDraft("");
  };

  const remove = (q: string) => {
    setSearchParams((prev) =>
      writeCompareQueriesToParams(
        prev,
        extras.filter((x) => x !== q),
      ),
      { state },
    );
  };

  const toggleHidden = (q: string) => {
    setSearchParams(
      (prev) => {
        const current = readHiddenCompareQueriesFromParams(prev);
        const nextHidden = current.includes(q)
          ? current.filter((x) => x !== q)
          : [...current, q];
        return writeHiddenCompareQueriesToParams(prev, nextHidden);
      },
      { replace: true, state },
    );
  };
  const toggleMinus = (q: string) => {
    setSearchParams(
      (prev) => {
        const current = readMinusCompareQueriesFromParams(prev);
        const nextMinus = current.includes(q)
          ? current.filter((x) => x !== q)
          : [...current, q];
        return writeMinusCompareQueriesToParams(prev, nextMinus);
      },
      { replace: true, state },
    );
  };

  if (primary === "" && extras.length === 0) {
    return null;
  }

  const listQueries = primary !== "" ? [primary, ...extras] : extras;
  const activeMinus = minusQueries.filter((q) => listQueries.includes(q));
  const activeHidden = sanitizeHiddenCompareQueries(
    listQueries,
    hiddenQueries,
    activeMinus,
  );
  const plusCount = listQueries.length - activeMinus.length;

  return (
    <NewFeatureHint
      label="New"
      tip="Compare several search queries — counts are colored per query; zeros are hidden."
    >
      <div className="query-compare-bar">
        <button
          type="button"
          className="query-compare-bar__toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? (
            <ChevronDown width={16} height={16} aria-hidden />
          ) : (
            <ChevronRight width={16} height={16} aria-hidden />
          )}
          <span className="query-compare-bar__title">Compare queries</span>
          <span className="query-compare-bar__summary">
            {plusCount} plus
            {activeMinus.length > 0 ? `, ${activeMinus.length} minus` : ""}
          </span>
        </button>
        {expanded && (
          <>
            <p className="query-compare-bar__hint">
              Up to {config["MAX_COMPARE_QUERIES"]} queries.
            </p>
            {extras.length < maxExtra && (
              <div className="query-compare-bar__add">
                <QueryInput
                  type="text"
                  value={draft}
                  onChange={setDraft}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      add();
                    }
                  }}
                  placeholder="Add query to compare"
                  aria-label="Add query to compare"
                  disabled={primary === ""}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={!canAdd}
                  onClick={add}
                  title="Add query"
                >
                  <Plus width={16} height={16} />
                  Add
                </button>
              </div>
            )}
            <CompareQueriesDisplay
              queries={listQueries}
              colorsByQuery={colorsByQuery}
              hiddenQueries={activeHidden}
              minusQueries={minusQueries}
              onToggleHidden={toggleHidden}
              onToggleMinus={toggleMinus}
              onRemove={remove}
            />
          </>
        )}
      </div>
    </NewFeatureHint>
  );
}
