import { useMemo } from "react";
import { isEmpty } from "../shared/api";
import FullNavigation from "../FullNavigation/FullNavigation";
import { SearchLine, EmptyResponse, SearchLink } from "./SearchLine";
import { filterResponse } from "./searchApi";
import {
  subtractMinusFromCompareSeries,
  subtractMinusResponses,
} from "./compareMinus";
import ResultTableOrNull from "./ResultTable";
import { useCompareSeries } from "./QueryCompareBar";
import { PageTour } from "../shared/tour/PageTour";
import { canShowPhylogeneticTree } from "./treeTaxonomy";
import { inspectComparePayloads } from "../shared/schemaGuard";
import { useWorkspaceSearchParams } from "./SavedSearchWorkspace";

export function AppResultTable() {
  const [searchParams] = useWorkspaceSearchParams();
  const primaryQuery = searchParams.get("query") ?? "";
  const { series, colorsByQuery, primaryRaw, hiddenQueries, minusQueries, loading } =
    useCompareSeries(primaryQuery, searchParams);
  const compareIssue = inspectComparePayloads(series.map(item => item.response));
  const { minusResponses, plusSeries } = useMemo(
    () => compareIssue ? { minusResponses: [], plusSeries: [] } : subtractMinusFromCompareSeries(series, hiddenQueries),
    [series, hiddenQueries, compareIssue],
  );
  const fallbackResponse = useMemo(
    () =>
      compareIssue || plusSeries.length > 0 || hiddenQueries.includes(primaryQuery.trim()) ||
      minusQueries.includes(primaryQuery.trim())
        ? {}
        : subtractMinusResponses(filterResponse(primaryRaw), minusResponses),
    [
      plusSeries,
      compareIssue,
      primaryRaw,
      hiddenQueries,
      minusQueries,
      minusResponses,
      primaryQuery,
    ],
  );
  const baseResponse = plusSeries[0]?.response ?? fallbackResponse;
  const displayQuery = plusSeries[0]?.query ?? primaryQuery;
  const hasVisibleData = plusSeries.length > 0
    ? plusSeries.some((series) => series.response.data?.length > 0)
    : baseResponse.data?.length > 0;
  const treeAvailable = useMemo(
    () => canShowPhylogeneticTree(baseResponse, plusSeries, searchParams.get("tag") || "original"),
    [baseResponse, plusSeries, searchParams],
  );
  const compareModeActive =
    plusSeries.length > 1 || minusResponses.length > 0 || hiddenQueries.length > 0;
  const showEmptyResponse =
    !compareModeActive && !isEmpty(baseResponse) && baseResponse["data"]?.length === 0;
  const showChemicalHint = showEmptyResponse && (!!baseResponse.chemical_alternatives?.families.length || !!baseResponse.column_alternatives?.length);

  return (
    <>
      <FullNavigation />
      {compareIssue ? <p role="alert" className="empty-state">{compareIssue} Clear the API cache and reload this page.</p> : <>
      <PageTour tourId="table" />
      <div className="page-toolbar">
        <SearchLine tourTarget="table-query" />
        {showEmptyResponse ? (
          <EmptyResponse chemicalAlternatives={baseResponse.chemical_alternatives} columnAlternatives={baseResponse.column_alternatives} />
        ) : hasVisibleData ? (
          <SearchLink path="/tree" text="Phylogenetic Tree" disabled={!treeAvailable} />
        ) : null}
      </div>
      <br />
      {!showChemicalHint && <ResultTableOrNull
        {...baseResponse}
        compareSeries={plusSeries}
        colorsByQuery={colorsByQuery}
        primaryQuery={displayQuery}
        compareBarPrimaryQuery={primaryQuery}
        loading={loading}
      />}
      <br />
      </>}
    </>
  );
}
