import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom", esbuild: { jsx: "automatic" },
  plugins: [{ name: "taxon-page-hooks", enforce: "pre", transform(code, id) {
    if (id.endsWith("/TaxonPage/TaxonomyPage.tsx")) return code.replace('from "react"', 'from "virtual:taxon-hooks"').replace('from "react-router-dom"', 'from "virtual:taxon-router"');
  }, resolveId(id, importer) {
    if (id === "virtual:taxon-hooks") return "\0taxon-hooks";
    if (id === "virtual:taxon-router") return "\0taxon-router";
    if (!importer?.endsWith("/TaxonPage/TaxonomyPage.tsx")) return;
    if (id === "../shared/api") return "\0taxon-api";
    if (id === "../shared/searchTransport") return "\0taxon-search";
    if (id === "../shared/apiCache") return "\0taxon-cache";
    if (id.endsWith("/useEditablePage")) return "\0taxon-editable";
    if (["../FullNavigation/FullNavigation", "../features/editable-page/EditablePageContent", "../SearchApp/EntityDetailTable", "./OmicsAvailability"].includes(id)) return "\0taxon-components";
  }, load(id) {
    if (id === "\0taxon-hooks") return `export const useState=(...args)=>globalThis.__taxonHooks.useState(...args); export const useEffect=(...args)=>globalThis.__taxonHooks.useEffect(...args);`;
    if (id === "\0taxon-router") return `export const useParams=()=>globalThis.__taxonRoute; export const useSearchParams=()=>[new URLSearchParams(globalThis.__taxonQuery)]; export const Link=()=>null;`;
    if (id === "\0taxon-api") return `export const api={get:(...args)=>globalThis.__taxonGet(...args)};`;
    if (id === "\0taxon-search") return `export const postSearch=(...args)=>globalThis.__taxonSearch(...args);`;
    if (id === "\0taxon-cache") return `export const cachedTaxon=()=>globalThis.__taxonCached();`;
    if (id === "\0taxon-editable") return `export const useEditablePage=()=>({loading:false,editMode:false});`;
    if (id === "\0taxon-components") return `export default ()=>null; export const EditablePageContent=()=>null; export const EntityDetailTable=()=>null;`;
  } }],
});
after(() => server.close());
const { default: TaxonPage, TaxonPageView } = await server.ssrLoadModule("/src/TaxonPage/TaxonomyPage.tsx");

const column = (name, semantics) => ({ column: name, name, description: "", data_type: "text", ...semantics, show_on_species_page: { apply: true, order: 1 } });
// This order reproduces the preserved catalog: another taxonomy's species
// appears before the original classification and reports a different epithet.
const columns = [
  column("species_pimenov", { domain: "species", classification: { level: 0, tag: "pimenov" } }),
  column("species_original", { domain: "species", classification: { level: 0, tag: "original" } }),
  column("lsid_original", { primary_key: true }),
];
const item = { lsid_original: "839147-1", species_original: "falcatum", species_pimenov: "scorzonerifolium" };
const source = { kind: "species", primary_column: "lsid_original", columns, item };
const taxon = { rank: 0, id: "839147-1", name: "falcatum", title: "Bupleurum falcatum", query_column: "species_original", children: [] };

function nodes(node) {
  return !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
}

async function mount({ id = "839147-1", joined = [item], failSource = false, legacyName = "" } = {}) {
  const cells = [], calls = [], queries = [];
  let cursor = 0, effects = [], tree;
  globalThis.__taxonRoute = { id, rank: "0" };
  globalThis.__taxonQuery = legacyName ? `name=${legacyName}` : "";
  globalThis.__taxonHooks = {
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
  };
  globalThis.__taxonGet = async (url, options) => {
    calls.push({ url, options });
    if (url.startsWith("/catalog/species/")) {
      if (failSource) throw new Error("catalog temporarily unavailable");
      return { data: source };
    }
    return { data: url.startsWith("/taxa/") ? taxon : { timestamp: "dataset", metadata: columns } };
  };
  globalThis.__taxonCached = async () => ({ data: taxon });
  globalThis.__taxonSearch = async query => {
    queries.push(query);
    return { data: { timestamp: "dataset", metadata: columns, data: joined } };
  };
  for (let iteration = 0; iteration < 12; iteration++) {
    cursor = 0;
    tree = TaxonPage();
    const pending = effects;
    effects = [];
    pending.forEach(effect => effect());
    await new Promise(resolve => setImmediate(resolve));
  }
  cells.forEach(cell => cell.cleanup?.());
  return { page: nodes(tree).find(node => node.type === TaxonPageView)?.props, calls, queries };
}

test("species ID details use the source primary key despite disagreeing classification names", async () => {
  const { page, calls, queries } = await mount();
  assert.equal(page?.taxon.title, "Bupleurum falcatum");
  assert.equal(page?.details.row.get("species_original"), "falcatum");
  assert.equal(page?.details.row.get("species_pimenov"), "scorzonerifolium");
  assert.deepEqual(queries, ["lsid_original = '839147-1'"]);
  assert.equal(calls.filter(call => call.url === "/taxa/0").length, 1);
});

test("species absent from observations retain their exact preserved source details", async () => {
  const { page, queries } = await mount({ joined: [] });
  assert.deepEqual(queries, ["lsid_original = '839147-1'"]);
  assert.equal(page?.details.row.get("species_original"), "falcatum");
});

test("a failed source lookup keeps the authoritative species page usable without epithet lookup", async () => {
  const { page, queries } = await mount({ failSource: true });
  assert.equal(page?.taxon.title, "Bupleurum falcatum");
  assert.equal(page?.details, null);
  assert.deepEqual(queries, []);
});

test("legacy full-name routes search with the taxonomy response's matching epithet", async () => {
  const { page, queries } = await mount({ id: null, legacyName: "Bupleurum falcatum" });
  assert.equal(page?.taxon.title, "Bupleurum falcatum");
  assert.deepEqual(queries, ["species_original = 'falcatum'"]);
});
