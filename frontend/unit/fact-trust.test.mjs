import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom",
  esbuild: { jsx: "automatic" },
});
after(() => server.close());
const trust = await server.ssrLoadModule("/src/shared/factTrust.ts");
const { buildUniquesByClades, countAtPrefix } = await server.ssrLoadModule("/src/SearchApp/PhylogeneticTree.tsx");
const { ResultTableBody, RankedSelectList, mergeValueRowsFromSeries } = await server.ssrLoadModule("/src/SearchApp/ResultTable.tsx");
const { detailMeta } = await server.ssrLoadModule("/src/SearchApp/entityPageDetails.ts");
const { default: ResultTable } = await server.ssrLoadModule("/src/SearchApp/ResultTable.tsx");
const { default: Tree } = await server.ssrLoadModule("/src/SearchApp/PhylogeneticTree.tsx");
const { defaultMetadataViews } = await import("../src/shared/metadataViews.mjs");
const metadata = [
  { column: "species", name: "Species", domain: "species", primary_key: true, classification: { level: 1 } },
  { column: "chemical", name: "Chemical", domain: "chemical", primary_key: true, entity_count_key: "chemical" },
  { column: "ref", name: "Reference", reference: true },
  { column: "comment", name: "Comment", fact_comment: true },
].map(column => ({ ...defaultMetadataViews(), data_type: "text", description: "", ...column }));

const rows = [
  { species: "a", chemical: "x", ref: "shared", comment: "" },
  { species: "a", chemical: "x", ref: "shared", comment: "check" },
  { species: "b", chemical: "y", ref: "other", comment: "check" },
];

test("nonempty selected comments filter facts before distinct aggregation", () => {
  assert.equal(trust.isCommentedFact({ comment: "  " }, ["comment"]), false);
  assert.equal(trust.isCommentedFact({ unrelated: "note" }, ["comment"]), false);
  assert.equal(trust.trustedFactRows(rows, ["comment"], false), rows);
  const filtered = trust.trustedFactRows(rows, ["comment"], true);
  const uniques = buildUniquesByClades(filtered, ["__root__", "species"], ["chemical"], ["ref"]);
  assert.deepEqual(["all", "chemicals", "articles"].map(mode => countAtPrefix(uniques, [], mode, ["chemical"], ["ref"])), [1, 1, 1]);
});

test("display merge preserves different comments on shared references and red marking is row-local", () => {
  const series = [{ rows: [{ specie_val: "a", chemical_val: "x", value_rows: rows.slice(0, 2).map(row => new Map(Object.entries(row))) }] }];
  const merged = mergeValueRowsFromSeries([...series, ...series], ["ref"], ["comment"]);
  assert.equal(merged.length, 2);
  const meta = [
    { column: "ref", name: "Reference", data_type: "text", reference: true },
    { column: "comment", name: "Comment", data_type: "text", fact_comment: true },
  ].map(detailMeta);
  meta.forEach(column => { column.is_ignore = false; });
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ResultTableBody, { rows: merged, meta })));
  assert.equal((html.match(/class="fact-reference--commented"/g) ?? []).length, 1);
});

test("list retains existing article count with trusted facts and proportional comment strip", () => {
  const html = renderToStaticMarkup(createElement(RankedSelectList, {
    options: [{ value: "x", label: "X", count: 7, facts: 10, commented: 2 }], countModeLabel: "articles", onSelect() {},
  }));
  assert.match(html, /articles: 7/);
  assert.match(html, /8 trusted facts · 2\/10 commented/);
  assert.match(html, /class="fact-trust-strip" aria-hidden="true" style="width:20%"/);
});


test("overlapping comparisons retain existing counts but deduplicate trust totals by observation UUID", () => {
  const data = rows.slice(0, 2).map((row, index) => ({ ...row, uuid: `fact-${index}` }));
  const response = { metadata, data };
  const compareSeries = ["red", "blue"].map(color => ({ color, mode: "plus", query: color, response }));
  const html = renderToStaticMarkup(createElement(MemoryRouter, {
    initialEntries: [{ pathname: "/table", state: { resultTable: { currentChemical: "", currentSpecie: "", countMode: "all" } } }],
  }, createElement(ResultTable, { ...response, compareSeries })));
  assert.match(html, /1 trusted facts · 1\/2 commented/);
  assert.doesNotMatch(html, /2 trusted facts · 2\/4 commented/);
  assert.match(html, /ranked-select-list__series-n/);
});

test("tree trusted selector filters comparison facts and retains URL state", () => {
  const response = { metadata, data: [...rows, { species: "c", chemical: "z", ref: "third", comment: "" }] };
  const compareSeries = ["red", "blue"].map(color => ({ color, mode: "plus", query: color, response }));
  const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ["/tree?facts=trusted&count=articles"] },
    createElement(Tree, { response, compareSeries })));
  assert.match(html, /aria-pressed="true">Trusted only/);
  assert.doesNotMatch(html, /tree-branch-label__text">b</);
  assert.match(html, /facts=trusted/);
});
