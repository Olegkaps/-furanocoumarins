import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Archive, ChevronLeft, ChevronRight, Funnel, Xmark } from "@gravity-ui/icons";
import FullNavigation from "../FullNavigation/FullNavigation";
import { api } from "../shared/api";
import { cachedCatalogCountRequest, catalogPageNumber, catalogQueryKey, normalizeCatalogQuery, recordTitle, rememberCatalogPageNumber } from "./catalogModel";
import { MoleculePreview } from "../SearchApp/MoleculePreview";
import { chemicalPagePath } from "../shared/substanceUrl";
import { ChemicalPageLink } from "../features/editable-page/ChemicalPageLink";
import { speciesPagePath } from "../TaxonPage/taxonPage";
import type { Metadata } from "../SearchApp/entityPageDetails";
import "./CatalogPage.css";

type CatalogKind = "chemicals" | "species";
type CatalogColumn = Metadata;
type CatalogMatch = { value: string; column: string; label: string; rank?: number; tag?: string };
type CatalogResponse = {
  kind: CatalogKind;
  page_size: number;
  primary_column: string;
  previous_cursor?: string;
  next_cursor?: string;
  columns: CatalogColumn[];
  items: Record<string, unknown>[];
  matches?: Record<string, CatalogMatch[]>;
};
type CatalogCount = {
  kind: CatalogKind;
  page_size: number;
  total: number;
  page_count: number;
};

const pageSize = 24;

const kinds: { id: CatalogKind; label: string }[] = [
  { id: "chemicals", label: "Chemicals" },
  { id: "species", label: "Species" },
];

const catalogCountRequests = new Map<string, Promise<CatalogCount>>();

function catalogRetryDelay(error: { response?: { status?: number; headers?: Record<string, unknown> } }, attempts: number): number | null {
  const retryAfter = error.response?.headers?.["retry-after"];
  if (error.response?.status !== 503 || !retryAfter) return null;
  return Math.max(Number(retryAfter) * 1000 || 1000, Math.min(10000, 1000 * 2 ** attempts));
}

function catalogSessionStorage(): Storage | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

function textValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).filter(Boolean).join(", ");
  if (value == null) return "";
  return String(value).trim();
}

function columnValue(columns: CatalogColumn[], item: Record<string, unknown>, matcher: (column: CatalogColumn) => boolean): string {
  const column = columns.find(matcher);
  return column ? textValue(item[column.column]) : "";
}

function SourceCard({ kind, columns, primaryColumn, item, matches = [] }: { kind: CatalogKind; columns: CatalogColumn[]; primaryColumn: string; item: Record<string, unknown>; matches?: CatalogMatch[] }) {
  const title = recordTitle(kind, columns, item);
  const smiles = columnValue(columns, item, (column) => !column.hidden && !!column.smiles);
  const id = textValue(item[primaryColumn]);
  const destination = id ? kind === "chemicals" ? chemicalPagePath(id) : speciesPagePath(id) : undefined;
  return <article className="catalog-card">
    <div className={kind === "chemicals" ? "catalog-card__chemical" : undefined}>
      <div className="catalog-card__main">
        <h2>{destination ? kind === "chemicals" ? <ChemicalPageLink id={id} smiles={smiles}>{title}</ChemicalPageLink> : <Link to={destination}>{title}</Link> : title}</h2>
        {id && <span className="catalog-card__id">{id}</span>}
        {kind === "species" && <p className="catalog-card__note">Species source record</p>}
      </div>
      {kind === "chemicals" && smiles && <ChemicalPageLink className="catalog-card__structure" id={id} smiles={smiles} aria-label={`Open chemical page for ${title}`}><MoleculePreview smiles={smiles} /></ChemicalPageLink>}
    </div>
    {matches.length > 0 && <div className="catalog-card__matches">
      <h3>Match</h3>
      <ul>{matches.slice(0, 1).map((match, index) => <li key={`${match.column}:${match.value}:${index}`}>
        <span>{match.value}</span>
        <small>{[match.label || match.column, match.tag, match.rank == null ? "" : `Rank ${match.rank}`].filter(Boolean).join(" · ")}</small>
      </li>)}</ul>
    </div>}
  </article>;
}

export default function CatalogPage() {
  const [params] = useSearchParams();
  if (params.get("kind") === "publications") {
    return <>
      <FullNavigation pageName="catalog" />
      <main className="catalog-page">
        <h1>Catalog unavailable</h1>
        <p>The publication catalog is not available.</p>
        <Link to="/catalog">Browse chemicals and species</Link>
      </main>
    </>;
  }
  return <SourceCatalogPage key={params.get("kind") || "chemicals"} />;
}

function SourceCatalogPage() {
  const [params, setParams] = useSearchParams();
  const rawKind = params.get("kind");
  const kind: CatalogKind = kinds.some((candidate) => candidate.id === rawKind) ? rawKind as CatalogKind : "chemicals";
  const cursor = params.get("cursor") || "";
  const before = params.get("before") || "";
  const q = normalizeCatalogQuery(params.get("q") || "");
  const [filter, setFilter] = useState(params.get("q") || "");
  const [warming, setWarming] = useState(false);
  const filtering = normalizeCatalogQuery(filter) !== q;
  const queryKey = catalogQueryKey(kind, q, pageSize);
  const pageKey = JSON.stringify([queryKey, cursor, before]);
  const [pageResult, setPageResult] = useState<{ key: string; data: CatalogResponse } | null>(null);
  const [countResult, setCountResult] = useState<{ key: string; data: CatalogCount } | null>(null);
  const data = pageResult?.key === pageKey ? pageResult.data : null;
  const count = countResult?.key === queryKey ? countResult.data : null;
  const [error, setError] = useState("");

  useEffect(() => { setFilter(params.get("q") || ""); }, [params]);

  useEffect(() => {
    if (!filtering) return;
    const timer = setTimeout(() => {
      const next = new URLSearchParams({ kind });
      if (filter.trim()) next.set("q", filter.trim());
      setParams(next);
    }, 350);
    return () => clearTimeout(timer);
  }, [filter, filtering, kind, setParams]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    setPageResult(null);
    setError("");
    setWarming(false);
    const load = () => {
      api.get<CatalogResponse>(`/catalog/${kind}`, { params: { q: q || undefined, cursor: cursor || undefined, before: before || undefined, page_size: pageSize }, signal: controller.signal })
        .then((response) => {
          if (controller.signal.aborted) return;
          setWarming(false);
          setPageResult({ key: pageKey, data: response.data });
        }).catch((requestError) => {
          if (controller.signal.aborted) return;
          const delay = catalogRetryDelay(requestError, attempts++);
          if (delay != null) {
            setWarming(true);
            timer = setTimeout(load, delay);
          } else if (requestError?.name !== "CanceledError") {
            setError(requestError?.response?.data?.error || "Could not load the catalog.");
          }
        });
    };
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [kind, q, cursor, before, pageKey]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    setCountResult(null);
    // Counts are shared by filter, independently of cursor navigation.
    const load = () => {
      const request = cachedCatalogCountRequest(catalogCountRequests, queryKey, () =>
        api.get<CatalogCount>(`/catalog/${kind}/count`, { params: { q: q || undefined, page_size: pageSize } })
          .then((response) => response.data)
      );
      request.then((response) => {
        if (active) setCountResult({ key: queryKey, data: response });
      }).catch((requestError) => {
        const delay = catalogRetryDelay(requestError, attempts++);
        if (active && delay != null) timer = setTimeout(load, delay);
      });
    };
    load();
    return () => { active = false; clearTimeout(timer); };
  }, [kind, q, queryKey]);

  const summary = useMemo(() => {
    const shown = data?.items.length ?? 0;
    if (!count) return shown === pageSize ? `Showing ${pageSize} records` : `Showing ${shown} records`;
    return `${count.total} records · ${count.page_count} ${count.page_count === 1 ? "page" : "pages"}`;
  }, [data, count]);
  const currentPage = useMemo(() => catalogPageNumber(queryKey, cursor, before, catalogSessionStorage()), [queryKey, cursor, before]);
  const paginationSummary = useMemo(() => {
    if (count?.page_count === 0) return `${count.total} records · 0 pages`;
    const page = currentPage ? `Page ${currentPage}${count ? ` of ${count.page_count}` : ""}` : "Page number unavailable";
    return count ? `${page} · ${count.total} records` : page;
  }, [count, currentPage]);
  const navigateCursor = (name: "cursor" | "before", value: string) => {
    const destinationPage = currentPage == null ? null : name === "cursor" ? currentPage + 1 : currentPage - 1;
    if (destinationPage && destinationPage > 0) {
      rememberCatalogPageNumber(queryKey, name, value, destinationPage, catalogSessionStorage());
    }
    setParams({ kind, ...(q ? { q } : {}), [name]: value });
  };

  return <>
    <FullNavigation pageName="catalog" />
    <main className="catalog-page">
      <header className="catalog-page__header">
        <h1><Archive width={28} height={28} aria-hidden /> Data catalog</h1>
        <p>Browse every imported source record, including chemicals and species that are not joined to an observation.</p>
      </header>
      <nav className="catalog-tabs" aria-label="Catalog type">
        {kinds.map((candidate) => <Link key={candidate.id} className={candidate.id === kind ? "is-active" : ""} aria-current={candidate.id === kind ? "page" : undefined} to={`/catalog?kind=${candidate.id}`}>{candidate.label}</Link>)}
      </nav>
      <div className="catalog-filter">
        <label htmlFor="catalog-name-filter"><Funnel width={16} height={16} aria-hidden /> Filter names</label>
        <div className="catalog-filter__control">
          <input id="catalog-name-filter" type="search" aria-label={`Filter ${kind}`} placeholder="Filter names…" value={filter} onChange={(event) => setFilter(event.target.value)} />
          {filter && <button type="button" aria-label="Clear name filter" onClick={() => setFilter("")}><Xmark width={16} height={16} aria-hidden /></button>}
        </div>
      </div>
      {(filtering || (!data && !error)) && <p className="catalog-status" aria-live="polite">{warming && !filtering ? "Preparing catalog search… Retrying shortly." : "Loading…"}</p>}
      {!filtering && error && <div className="panel catalog-status is-error" role="alert"><strong>Catalog unavailable</strong><p>{error}</p></div>}
      {!filtering && data && <>
        <div className="catalog-summary">{summary}</div>
        {data.items.length === 0 ? <p className="empty-state">No records.</p> : <div className="catalog-grid">
          {data.items.map((item, index) => <SourceCard key={textValue(item[data.primary_column]) || index} kind={kind} columns={data.columns} primaryColumn={data.primary_column} item={item} matches={data.matches?.[textValue(item[data.primary_column])]} />)}
        </div>}
        <nav className="catalog-pagination" aria-label="Catalog pages">
          <button type="button" className="btn" disabled={!data.previous_cursor} onClick={() => navigateCursor("before", data.previous_cursor!)}><ChevronLeft width={16} height={16} /> Previous</button>
          <span className="catalog-pagination__summary" aria-live="polite">{paginationSummary}</span>
          <button type="button" className="btn" disabled={!data.next_cursor} onClick={() => navigateCursor("cursor", data.next_cursor!)}>Next <ChevronRight width={16} height={16} /></button>
        </nav>
      </>}
    </main>
  </>;
}
