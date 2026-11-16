import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: "custom",
  esbuild: { jsx: "automatic" },
  plugins: [{
    name: "comparison-page-fixture",
    enforce: "pre",
    load(id) {
      if (id.endsWith("/FullNavigation.tsx")) return "export default function FullNavigation() { return null; }";
      if (id.endsWith("/PageTour.tsx")) return "export function PageTour() { return null; }";
      if (id.endsWith("/QueryCompareBar.tsx")) return `
        let fixture;
        export function setFixture(value) { fixture = value; }
        export function useCompareSeries() { return fixture; }
        export function QueryCompareBar() { return null; }
      `;
    },
  }],
});
after(() => server.close());
const { setFixture } = await server.ssrLoadModule("/src/SearchApp/QueryCompareBar.tsx");
const { AppResultTable } = await server.ssrLoadModule("/src/SearchApp/ResultTablePage.tsx");
const { AppPhilogeneticTree } = await server.ssrLoadModule("/src/SearchApp/TreePage.tsx");
const { ChemicalAlternativesPanel } = await server.ssrLoadModule("/src/SearchApp/ChemicalAlternatives.tsx");
const { MoleculeDepiction } = await server.ssrLoadModule("/src/shared/ui/MoleculeDepiction.tsx");
const { filterResponse } = await server.ssrLoadModule("/src/SearchApp/searchApi.tsx");

const metadata = [
  { column: "species", name: "Species", data_type: "text", domain: "species", primary_key: true, classification: { level: 0 }, description: "" },
  { column: "accepted", name: "Accepted", data_type: "text", domain: "species", classification: { level: 0, tag: "accepted" }, description: "" },
  { column: "chemical", name: "Chemical", data_type: "text", domain: "chemical", primary_key: true, description: "" },
];
const empty = { metadata, data: [] };
const extra = { metadata, data: [
  { species: "one", accepted: "same", chemical: "x" },
  { species: "two", accepted: "same", chemical: "y" },
] };
function fixture(response = extra) {
  setFixture({
    series: [
      { query: "empty", mode: "plus", color: "red", response: empty },
      { query: "extra", mode: "plus", color: "green", response },
    ],
    colorsByQuery: {}, primaryRaw: empty, hiddenQueries: [], minusQueries: [],
  });
}
const render = (Component, tag = "original") => renderToStaticMarkup(createElement(
  MemoryRouter, { initialEntries: [`/table?query=empty&tag=${tag}`] }, createElement(Component),
));

test("pages retain navigation when empty primary has nonempty later plus results", () => {
  fixture();
  assert.match(render(AppResultTable), /href="\/tree\?/);
  assert.match(render(AppPhilogeneticTree), /href="\/table\?/);
});

test("table page disables tree navigation for the selected single-taxon projection", () => {
  fixture();
  const html = render(AppResultTable, "accepted");
  assert.match(html, /role="link" aria-disabled="true"/);
  assert.doesNotMatch(html, /href="\/tree\?/);
});

test("pages omit result navigation when every visible plus response is empty", () => {
  fixture(empty);
  const table = render(AppResultTable);
  assert.doesNotMatch(table, /href="\/tree\?/);
  assert.match(table, /Rows in selection/);
  assert.doesNotMatch(render(AppPhilogeneticTree), /href="\/table\?/);
});

test("table page blocks mixed dataset compare snapshots before minus subtraction", () => {
  setFixture({
    series: [
      { query: "first", mode: "plus", color: "red", response: { ...extra, timestamp: "dataset-a" } },
      { query: "minus", mode: "minus", color: "blue", response: { ...extra, timestamp: "dataset-b" } },
    ],
    colorsByQuery: {}, primaryRaw: extra, hiddenQueries: [], minusQueries: ["minus"], loading: false,
  });
  const html = render(AppResultTable);
  assert.match(html, /role="alert"/);
  assert.match(html, /different dataset versions/);
  assert.doesNotMatch(html, /Rows in selection|ranked-select-list/);
  const tree = render(AppPhilogeneticTree);
  assert.match(tree, /different dataset versions/);
  assert.doesNotMatch(tree, /phylogenetic-tree|href="\/table/);
});

const alternatives = {
  primary_column: "chemical", planar_column: "planar", columns: [
    { column: "chemical", data_type: "text", primary_key: true, domain: "chemical" },
    { column: "names", data_type: "text", list_name: true, domain: "chemical" },
    { column: "structure", data_type: "text", smiles: true, domain: "chemical" },
  ],
  families: [{
    planar_id: "fuco0179", matched_ids: ["fuco0180"],
    representative: { chemical: "fuco0179", names: "Planar name=Other alias", structure: "CCO" },
    items: [{ chemical: "fuco0034", names: "Observed variant=Second alias", structure: "C[C@H](O)N" }],
  }],
};

function singleFixture(response, rest = {}) {
  setFixture({
    series: [{ query: "empty", mode: "plus", color: "red", response }],
    colorsByQuery: {}, primaryRaw: response, hiddenQueries: [], minusQueries: [], ...rest,
  });
}

test("table and tree show global related variants while keeping original results empty", () => {
  const response = { ...empty, chemical_alternatives: alternatives };
  singleFixture(response);
  for (const Component of [AppResultTable, AppPhilogeneticTree]) {
    const html = render(Component);
    assert.match(html, /No matching results\. Related variants are available for the same planar structure/);
    assert.match(html, /may not match your other filters/);
    assert.doesNotMatch(html, /Analyze|Download results|Rows in selection/);
    assert.match(html, /href="\/chemical\/fuco0179"/);
    assert.match(html, /href="\/chemical\/fuco0034"/);
    assert.match(html, /Planar name|Observed variant/);
    assert.doesNotMatch(html, /Second alias|Other alias|fuco0180|<code>/);
  }
  const filtered = filterResponse(response);
  assert.deepEqual(filtered.data, []);
  assert.equal(filtered.chemical_alternatives, alternatives);
  assert.deepEqual(response.data, []);
});

const nodes = node => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];

test("the planar depiction uses only its stored representative and never borrows a variant", () => {
  const depicted = nodes(ChemicalAlternativesPanel({ alternatives })).filter(node => node.type === MoleculeDepiction);
  assert.deepEqual(depicted.map(node => node.props.smiles), ["CCO"]);
  const missing = { ...alternatives, families: alternatives.families.map(({ representative: _representative, ...family }) => family) };
  const tree = ChemicalAlternativesPanel({ alternatives: missing });
  assert.equal(nodes(tree).some(node => node.type === MoleculeDepiction), false);
  const html = renderToStaticMarkup(createElement(MemoryRouter, {}, tree));
  assert.match(html, /Source representative unavailable/);
  assert.match(html, /href="\/chemical\/fuco0034"/);
  assert.doesNotMatch(html, /href="\/chemical\/fuco0179"/);
});

test("ordinary empty results, successful searches and minus comparisons do not acquire hints", () => {
  for (const Component of [AppResultTable, AppPhilogeneticTree]) {
    singleFixture(empty);
    assert.match(render(Component), /No data for given request/);
    singleFixture({ ...extra, chemical_alternatives: alternatives });
    assert.doesNotMatch(render(Component), /Related variants|Observed variants/);
    singleFixture({ ...empty, chemical_alternatives: alternatives }, { minusQueries: ["minus"], series: [
      { query: "empty", mode: "plus", response: { ...extra, chemical_alternatives: alternatives } },
      { query: "minus", mode: "minus", response: extra },
    ] });
    assert.doesNotMatch(render(Component), /Related variants|Observed variants/);
  }
});

test("plain empty and populated results retain their existing analysis controls", () => {
  for (const response of [empty, { ...empty, chemical_alternatives: { ...alternatives, families: [] } }, extra]) {
    singleFixture(response);
    assert.match(render(AppResultTable), /Download results|Rows in selection/);
  }
});
