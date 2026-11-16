import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom", esbuild: { jsx: "automatic" },
  plugins: [{ name: "catalog-handlers", enforce: "pre", transform(code, id) {
    if (id.endsWith("/Catalog/CatalogPage.tsx")) return code.replace('from "react"', 'from "virtual:catalog-hooks"').replace('from "react-router-dom"', 'from "virtual:catalog-router"');
  }, resolveId(id, importer) {
    if (id.startsWith("virtual:catalog-")) return `\0${id}`;
    if (!importer?.endsWith("/Catalog/CatalogPage.tsx")) return;
    if (id === "../shared/api") return "\0catalog-api";
    if (["../FullNavigation/FullNavigation", "../SearchApp/MoleculePreview", "../features/editable-page/ChemicalPageLink"].includes(id)) return "\0catalog-components";
  }, load(id) {
    if (id === "\0virtual:catalog-hooks") return `export const useState=(...a)=>globalThis.__catalog.useState(...a); export const useEffect=(...a)=>globalThis.__catalog.useEffect(...a); export const useMemo=f=>f();`;
    if (id === "\0virtual:catalog-router") return `export const useSearchParams=()=>[globalThis.__catalog.params, globalThis.__catalog.navigate]; export const Link=()=>null;`;
    if (id === "\0catalog-api") return `export const api={get:(...a)=>globalThis.__catalog.get(...a)};`;
    if (id === "\0catalog-components") return `export default ()=>null; export const MoleculePreview=()=>null; export const ChemicalPageLink=()=>null;`;
  } }],
});
after(() => server.close());
const { default: CatalogPage } = await server.ssrLoadModule("/src/Catalog/CatalogPage.tsx");

function nodes(node) {
  return !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const page = (id, cursors = {}) => ({ kind: "chemicals", primary_column: "id", columns: [], items: [{ id }], ...cursors });

function mount(query) {
  const cells = [], requests = [], values = new Map();
  let cursor = 0, effects = [], tree;
  const h = {
    params: new URLSearchParams(query),
    navigate(next) { h.params = new URLSearchParams(next); },
    useState(initial) {
      const at = cursor++;
      cells[at] ??= { value: initial };
      return [cells[at].value, value => { cells[at].value = typeof value === "function" ? value(cells[at].value) : value; }];
    },
    useEffect(effect, deps) {
      const at = cursor++, previous = cells[at];
      if (!previous || deps.some((value, index) => value !== previous.deps[index])) {
        cells[at] = { deps };
        effects.push(() => { previous?.cleanup?.(); cells[at].cleanup = effect(); });
      }
    },
    get(url, options) {
      return new Promise((resolve, reject) => { requests.push({ url, options, resolve: data => resolve({ data }), reject }); });
    },
  };
  globalThis.__catalog = h;
  globalThis.window = { sessionStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) } };
  return {
    h, requests,
    render() {
      cursor = 0;
      tree = CatalogPage().type();
      const pending = effects; effects = [];
      pending.forEach(effect => effect());
      return nodes(tree);
    },
    input() { return nodes(tree).find(node => node.type === "input"); },
    button(label) { return nodes(tree).find(node => node.type === "button" && nodes(node).some(child => child.props?.children === label)) ?? nodes(tree).find(node => node.type === "button" && JSON.stringify(node.props.children).includes(label)); },
    dispose() { cells.forEach(cell => cell.cleanup?.()); },
  };
}

test("filter handlers debounce URL state, reset cursors, preserve q in both directions and isolate count caches", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const m = mount("kind=chemicals&cursor=old&q=Initial");
  t.after(() => m.dispose());
  const controls = m.render(); await flush();
  assert.equal(m.input().props.type, "search");
  assert.equal(m.input().props.placeholder, "Filter names…");
  assert.ok(controls.some(node => node.type === "label" && JSON.stringify(node.props.children).includes("Filter names")));
  assert.equal(m.requests[0].options.params.q, "initial");
  assert.equal(m.requests[1].url, "/catalog/chemicals/count");
  assert.equal(m.requests[1].options.params.q, "initial");

  m.input().props.onChange({ target: { value: "Xantho" } }); m.render();
  t.mock.timers.tick(349); assert.equal(m.h.params.get("cursor"), "old");
  t.mock.timers.tick(1); m.render(); m.render(); await flush();
  assert.equal(m.h.params.get("q"), "Xantho");
  assert.equal(m.h.params.has("cursor"), false);
  assert.equal(m.h.params.has("before"), false);
  const filtered = m.requests.find(request => request.url === "/catalog/chemicals" && request.options.params.q === "xantho");
  filtered.resolve(page("new", { next_cursor: "next" })); await flush(); m.render();
  assert.ok(m.render().some(node => node.props?.children === "Page 1"));
  m.button("Next").props.onClick(); m.render(); await flush();
  assert.equal(m.h.params.get("q"), "xantho");
  assert.equal(m.h.params.get("cursor"), "next");
  assert.equal(m.requests.filter(request => request.url.endsWith("/count")).length, 2);
  m.requests.at(-1).resolve(page("later", { previous_cursor: "prev" })); await flush(); m.render();
  m.button("Previous").props.onClick(); m.render(); await flush();
  assert.equal(m.h.params.get("before"), "prev");
  assert.equal(m.h.params.get("q"), "xantho");

  const clear = m.render().find(node => node.props?.["aria-label"] === "Clear name filter");
  clear.props.onClick(); m.render();
  t.mock.timers.tick(350); m.render(); m.render(); await flush();
  assert.equal(m.h.params.has("q"), false);
  assert.equal(m.h.params.has("before"), false);
  assert.equal(m.requests.at(-1).options.params.q, undefined);
  assert.equal(m.requests.filter(request => request.url.endsWith("/count")).length, 3);
});

test("late page and count responses cannot replace the current query or back navigation", async t => {
  const m = mount("kind=species&q=first-stale");
  t.after(() => m.dispose());
  m.render(); await flush();
  const old = [...m.requests];
  m.h.navigate("kind=species&q=second-stale"); m.render(); m.render(); await flush();
  m.requests[2].resolve(page("current"));
  m.requests[3].resolve({ total: 2, page_count: 1 }); await flush(); m.render();
  old[0].resolve(page("outdated")); old[1].resolve({ total: 999, page_count: 42 }); await flush();
  const result = m.render();
  assert.ok(result.some(node => node.props?.item?.id === "current"));
  assert.ok(result.some(node => node.props?.children === "2 records · 1 page"));
  assert.equal(result.some(node => node.props?.item?.id === "outdated"), false);
  m.h.navigate("kind=species&q=first-stale");
  const navigating = m.render();
  assert.equal(navigating.some(node => node.props?.item?.id === "current"), false);
  assert.equal(navigating.some(node => node.props?.children === "2 records · 1 page"), false);
  m.render(); await flush();
  assert.equal(m.input().props.value, "first-stale");
  assert.equal(m.requests.at(-1).options.params.q, "first-stale");
});

test("warming responses show retry status, back off and cancel retries when the query changes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const m = mount("kind=species&q=warming");
  t.after(() => m.dispose());
  m.render(); await flush();
  const busy = { response: { status: 503, headers: { "retry-after": "1" } } };
  m.requests.forEach(request => request.reject(busy)); await flush();
  const result = m.render();
  assert.ok(result.some(node => node.props?.children === "Preparing catalog search… Retrying shortly."));
  assert.equal(result.some(node => node.props?.children === "No records."), false);
  t.mock.timers.tick(999); assert.equal(m.requests.length, 2);
  t.mock.timers.tick(1); await flush(); assert.equal(m.requests.length, 4);
  m.requests.slice(2).forEach(request => request.reject(busy)); await flush();
  m.h.navigate("kind=species&q=after-warming"); m.render(); m.render(); await flush();
  const calls = m.requests.length;
  t.mock.timers.tick(10000); await flush(); assert.equal(m.requests.length, calls);
});

test("cards retain titles and show only the first matching alias or species source", async t => {
  const m = mount("kind=chemicals&q=matched-variants");
  t.after(() => m.dispose());
  m.render(); await flush();
  const chemicalMatches = [
    { value: "Methoxsalen", column: "names", label: "Chemical names" },
    { value: "8-Methoxypsoralen", column: "names", label: "Chemical names" },
  ];
  const speciesMatches = [
    { value: "Angelica archangelica", column: "species_original", label: "Original species", tag: "original", rank: 0 },
    { value: "Angelica officinalis", column: "species_powo", label: "POWO species", tag: "powo", rank: 0 },
  ];
  m.requests[0].resolve({ ...page("chemical"), matches: { chemical: chemicalMatches } });
  await flush();
  const chemical = m.render().find(node => node.props?.item?.id === "chemical");
  const renderedChemical = nodes(chemical.type({ ...chemical.props, columns: [{ column: "id", primary_key: true }, { column: "names", name: "Name" }], item: { id: "chemical", names: "Xanthotoxin=Methoxsalen" } }));
  assert.ok(renderedChemical.some(node => node.props?.children === "Xanthotoxin"));
  assert.ok(renderedChemical.some(node => node.props?.children === chemicalMatches[0].value));
  assert.ok(!renderedChemical.some(node => node.props?.children === chemicalMatches[1].value));

  const renderedSpecies = nodes(chemical.type({ ...chemical.props, kind: "species", matches: speciesMatches }));
  for (const match of speciesMatches.slice(0, 1)) {
    assert.ok(renderedSpecies.some(node => node.props?.children === match.value));
    assert.ok(renderedSpecies.some(node => node.props?.children === `${match.label} · ${match.tag} · Rank 0`));
  }
  assert.ok(!renderedSpecies.some(node => node.props?.children === speciesMatches[1].value));
});
