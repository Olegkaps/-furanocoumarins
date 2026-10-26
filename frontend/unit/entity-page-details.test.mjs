import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom",
});
after(() => server.close());
const { entityPageColumns, entityPageProjectionChunks, fetchEntityPageDetails, mergeEntityPageRows, rowFromEntitySearch, sourceEntityPageDetails } = await server.ssrLoadModule("/src/SearchApp/entityPageDetails.ts");
const { EntityDetailTable, classificationRowsForSource } = await server.ssrLoadModule("/src/SearchApp/EntityDetailTable.tsx");
const { ChemicalFamilyPanel } = await server.ssrLoadModule("/src/SubstancePage/SubstancePage.tsx");
const view = (apply = false, order = 1) => ({ apply, order });
const settings = (options = {}) => ({ search: view(), show_in_results: view(), show_on_chemical_page: view(), show_on_species_page: view(), ...options });

test("entity pages honor independent configured order over taxonomy rank and legacy flags", () => {
  const metadata = [
    { column: "family", name: "Family", data_type: "text", domain: "species", classification: { level: 4 }, ...settings({ show_on_species_page: view(true, 3), show_on_chemical_page: view(true, 1) }) },
    { column: "note", name: "Note", data_type: "text", domain: "species", ...settings({ show_on_species_page: view(true, 2), show_on_chemical_page: view(true, 2) }) },
    { column: "genus", name: "Genus", data_type: "text", domain: "species", classification: { level: 1 }, ...settings({ show_on_species_page: view(true, 1), show_on_chemical_page: view(true, 3) }) },
    { column: "species", name: "Species", data_type: "text", domain: "species", classification: { level: 0 }, hidden: false, ...settings({ show_on_species_page: view(true, 2) }) },
    { column: "hidden", name: "Hidden", data_type: "text", domain: "species", hidden: true, ...settings({ show_on_species_page: view(true, 1) }) },
    { column: "disabled", name: "Disabled", data_type: "text", domain: "species", ...settings() },
  ];
  assert.deepEqual(entityPageColumns(metadata, "species").map(column => column.name), ["genus", "note", "species", "family"]);
  assert.deepEqual(entityPageColumns(metadata, "chemical").map(column => column.name), ["family", "note", "genus"]);
});

test("stereoisomer cards show observed coverage, source identities, and counts without raw SMILES", () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(ChemicalFamilyPanel, {
    family: {
      timestamp: "now", primary_column: "pubchemcid", count_column: "planar_pubchemcid", group_value: "150888",
      species_count_column: "accepted_name", publication_columns: ["referenceid"],
      columns: [{ column: "names", name: "Names", data_type: "text", domain: "chemical", ...settings({ search: view(true) }) }, { column: "smiles", name: "SMILES", data_type: "text", domain: "chemical", smiles: true, ...settings() }],
      items: [
        { id: "150888", item: { names: "Columbianetin=Zosimol", smiles: "CO" }, species_count: 4, publication_count: 5, has_observations: true },
        { id: "442104", item: { names: "Columbianetin=Zosimol (-),2'R", smiles: "C@O" }, species_count: 2, publication_count: 0, has_observations: true },
        { id: "blank-evidence", item: { names: "Observed with blank evidence", smiles: "CCO" }, species_count: 0, publication_count: 0, has_observations: true },
        { id: "unjoined", item: {}, species_count: 0, publication_count: 0, has_observations: false },
      ],
    },
  })));
  assert.match(html, /Stereoisomers · Found 3 of 4/);
  assert.match(html, /title="Records with observations \/ stored family records"/);
  assert.doesNotMatch(html, /chemical-family__coverage/);
  assert.match(html, /href="\/chemical\/150888"/);
  assert.match(html, /href="\/chemical\/442104"/);
  assert.match(html, /Source ID: 442104/);
  assert.match(html, /title="Columbianetin=Zosimol \(-\),2&#x27;R"/);
  assert.equal((html.match(/class="chemical-family__card"/g) ?? []).length, 3);
  assert.equal((html.match(/class="molecule-preview molecule-preview--large"/g) ?? []).length, 3);
  assert.doesNotMatch(html, /SMILES:|C@O|accepted_name|info-tip/i);
  assert.match(html, /Species: 4 · Publications: 5/);
  assert.match(html, /Species: 2 · Publications: 0/);
  assert.doesNotMatch(html, /Species: 0 · Publications: 0/);
  assert.equal((html.match(/class="chemical-family__counts"/g) ?? []).length, 2);
  assert.match(html, /href="\/chemical\/blank-evidence"/);
  assert.doesNotMatch(html, /href="\/chemical\/unjoined"/);
});

test("an empty stored chemical family reports zero observed records", () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(ChemicalFamilyPanel, {
    family: { timestamp: "now", primary_column: "id", count_column: "id", group_value: "missing", columns: [], items: [] },
  })));
  assert.match(html, /Found 0 of 0/);
});

test("hidden family structures do not render depictions while source identity stays available", () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(ChemicalFamilyPanel, {
    family: { timestamp: "now", primary_column: "id", count_column: "id", group_value: "42",
      columns: [{ column: "smiles", name: "SMILES", data_type: "text", domain: "chemical", smiles: true, hidden: true, ...settings() }],
      items: [{ id: "42", item: { smiles: "CCO" }, species_count: 0, publication_count: 0, has_observations: true }],
    },
  })));
  assert.match(html, /href="\/chemical\/42"/);
  assert.match(html, /Structure unavailable/);
  assert.doesNotMatch(html, /molecule-preview/);
});

test("entity page projections reject missing and ambiguous records", () => {
  const metadata = [{ column: "name", name: "Name", description: "", data_type: "text", domain: "chemical", ...settings({ show_on_chemical_page: view(true) }) }];
  assert.equal(rowFromEntitySearch({ metadata, data: [] }, "name"), null);
  assert.equal(rowFromEntitySearch({ metadata, data: [{ name: "one" }, { name: "two" }] }, "name"), null);
  assert.deepEqual([...rowFromEntitySearch({ metadata, data: [{ name: "one", aliases: ["a", "b"] }] }, "name")], [["name", "one"], ["aliases", "a, b"]]);
  assert.deepEqual([...rowFromEntitySearch({ metadata, data: [
    { name: "one", cas: "", aliases: ["a"] },
    { name: "one", cas: "12-34-5", aliases: ["a"] },
  ] }, "name")], [["name", "one"], ["cas", "12-34-5"], ["aliases", "a"]]);
  assert.equal(rowFromEntitySearch({ metadata, data: [
    { name: "one", cas: "12-34-5" },
    { name: "one", cas: "99-99-9" },
  ] }, "name"), null);
});

test("catalog-only page details exclude primary and search fields with disabled page settings", () => {
  const detail = sourceEntityPageDetails({
    kind: "chemicals",
    columns: [
      { column: "smiles", name: "SMILES", description: "", data_type: "text", domain: "chemical", smiles: true, ...settings({ show_on_chemical_page: view(true) }) },
      { column: "id", name: "ID", description: "", data_type: "text", domain: "chemical", primary_key: true, ...settings({ search: view(true) }) },
      { column: "names", name: "Names", description: "", data_type: "text", domain: "chemical", ...settings({ search: view(true) }) },
      { column: "hidden", name: "Hidden", description: "", data_type: "text", domain: "chemical", hidden: true, ...settings({ show_on_chemical_page: view(true) }) },
    ],
    item: { smiles: "CCO", id: "42", names: "Source-only compound", hidden: "no" },
  }, "chemical");
  assert.deepEqual(detail?.meta.map(column => column.name), ["smiles"]);
  assert.equal(detail?.row.get("names"), "Source-only compound");
  assert.equal(sourceEntityPageDetails({ kind: "chemicals", columns: [{ column: "id", name: "ID", description: "", data_type: "text", domain: "chemical", primary_key: true, ...settings({ search: view(true) }) }], item: { id: "42" } }, "chemical"), null);
});

test("entity page detail projections stay within the search column limit and merge only one identity", () => {
  const columns = ["smiles", ...Array.from({ length: 25 }, (_, index) => `detail_${index}`)].map(name => ({ name }));
  assert.deepEqual(entityPageProjectionChunks(columns, "smiles"), [
    ["smiles", "detail_0", "detail_1", "detail_2", "detail_3", "detail_4", "detail_5", "detail_6"],
    ["smiles", "detail_7", "detail_8", "detail_9", "detail_10", "detail_11", "detail_12", "detail_13"],
    ["smiles", "detail_14", "detail_15", "detail_16", "detail_17", "detail_18", "detail_19", "detail_20"],
    ["smiles", "detail_21", "detail_22", "detail_23", "detail_24"],
  ]);
  assert.deepEqual(entityPageProjectionChunks([{ name: "smiles" }], "smiles"), [["smiles"]]);
  const response = data => ({ metadata: [], data, timestamp: "2026-09-18T12:00:00Z" });
  const merged = mergeEntityPageRows([
    response([{ smiles: "CCO", detail_0: "first" }]),
    response([{ smiles: "CCO", detail_7: "second" }]),
  ], "smiles", "2026-09-18T12:00:00Z");
  assert.deepEqual([...merged], [["smiles", "CCO"], ["detail_0", "first"], ["detail_7", "second"]]);
  assert.equal(mergeEntityPageRows([response([{ smiles: "CCO" }]), response([{ smiles: "CCC" }])], "smiles", "2026-09-18T12:00:00Z"), null);
  assert.deepEqual([...mergeEntityPageRows([response([{ smiles: "CCO" }]), response([{ smiles: "CCO" }, { smiles: "CCO" }])], "smiles", "2026-09-18T12:00:00Z")], [["smiles", "CCO"]]);
  assert.equal(mergeEntityPageRows([{ ...response([{ smiles: "CCO" }]), timestamp: "2026-09-18T12:01:00Z" }], "smiles", "2026-09-18T12:00:00Z"), null);
});

test("chemical and species detail loading is sequential, bounded, and cancellable", async () => {
  const metadata = kind => ({ timestamp: "2026-09-18T12:00:00Z", metadata: [
    { column: "identity", name: "Identity", description: "", data_type: "text", domain: kind, smiles: kind === "chemical", ...settings() },
    ...Array.from({ length: 25 }, (_, index) => ({ column: `detail_${index}`, name: `Detail ${index}`, description: "", data_type: "text", domain: kind, ...settings({ [kind === "chemical" ? "show_on_chemical_page" : "show_on_species_page"]: view(true, index + 1) }) })),
  ] });
  const chemicalMetadata = metadata("chemical");
  const controller = new AbortController();
  const requests = [];
  let active = 0;
  const detail = await fetchEntityPageDetails(chemicalMetadata, "chemical", "identity", "CCO", controller.signal, async (params, signal) => {
    assert.equal(signal, controller.signal);
    assert.ok(params.columns.split(",").length <= 8);
    assert.equal(active, 0);
    active++;
    requests.push(params);
    active--;
    return { metadata: [], timestamp: chemicalMetadata.timestamp, data: [{ identity: "CCO", [params.columns.split(",").at(-1)]: "value" }] };
  });
  assert.equal(requests.length, 4);
  assert.equal(detail?.row.get("detail_24"), "value");
  const speciesMetadata = metadata("species");
  const species = await fetchEntityPageDetails(speciesMetadata, "species", "identity", "Cordifolium", new AbortController().signal, async params => ({ metadata: [], timestamp: speciesMetadata.timestamp, data: [{ identity: "Cordifolium", [params.columns.split(",").at(-1)]: "value" }] }));
  assert.equal(species?.row.get("detail_24"), "value");
  const aborted = new AbortController();
  let abortedRequests = 0;
  assert.equal(await fetchEntityPageDetails(chemicalMetadata, "chemical", "identity", "CCO", aborted.signal, async params => {
    abortedRequests++;
    if (abortedRequests === 2) aborted.abort();
    return { metadata: [], timestamp: chemicalMetadata.timestamp, data: [{ identity: "CCO", [params.columns.split(",").at(-1)]: "late" }] };
  }), null);
  assert.equal(abortedRequests, 2);
});

test("species details use explicit and same-rank default classifications without displaying support columns", async () => {
  const metadata = { timestamp: "2026-09-18T12:00:00Z", metadata: [
    { column: "species_original", name: "Species", description: "", data_type: "text", domain: "species", classification: { level: 0 }, ...settings() },
    { column: "genus_original", name: "Genus", description: "", data_type: "text", domain: "species", classification: { level: 1, tag: "original" }, ...settings() },
    { column: "genus_powo", name: "POWO genus", description: "", data_type: "text", domain: "species", classification: { level: 1, tag: "powo" }, ...settings({ show_on_species_page: view(true, 3) }) },
    { column: "family_original", name: "Family", description: "", data_type: "text", domain: "species", classification: { level: 4, tag: "original" }, ...settings() },
    { column: "family_powo", name: "POWO family", description: "", data_type: "text", domain: "species", classification: { level: 4, tag: "powo" }, ...settings({ show_on_species_page: view(true, 1) }) },
    { column: "tribe_pimenov", name: "Pimenov tribe", description: "", data_type: "text", domain: "species", classification: { level: 3, tag: "pimenov" }, default_column: "tribe_original", ...settings({ show_on_species_page: view(true, 2) }) },
    { column: "tribe_original", name: "Tribe", description: "", data_type: "text", domain: "species", classification: { level: 3 }, ...settings() },
  ] };
  assert.deepEqual(entityPageColumns(metadata.metadata, "species").map(column => column.name), ["family_powo", "tribe_pimenov", "genus_powo"]);
  const requests = [];
  const detail = await fetchEntityPageDetails(metadata, "species", "species_original", "cordifolium", new AbortController().signal, async params => {
    requests.push(params.columns.split(","));
    return {
      metadata: [], timestamp: metadata.timestamp, data: [{
        species_original: "cordifolium",
        genus_original: "Angelica",
        genus_powo: "NoValue",
        family_original: "Apiaceae",
        family_powo: "",
        tribe_original: "Selineae",
        tribe_pimenov: "Pimpinelleae",
      }],
    };
  });
  assert.ok(requests.flat().includes("genus_original"));
  assert.ok(requests.flat().includes("family_original"));
  assert.ok(requests.flat().includes("tribe_original"));
  assert.deepEqual(detail?.meta.map(column => column.name), ["family_powo", "tribe_pimenov", "genus_powo"]);
  assert.equal(detail?.row.get("family_powo"), "Apiaceae");
  assert.equal(detail?.row.get("genus_powo"), "Angelica");
  assert.equal(detail?.row.get("tribe_pimenov"), "Pimpinelleae");
});

test("species details use one global classification source with original fallbacks", () => {
  const metadata = [
    { column: "family_original", name: "Family", description: "", data_type: "text", domain: "species", classification: { level: 4 }, ...settings({ show_on_species_page: view(true, 1) }) },
    { column: "family_powo", name: "POWO family", description: "", data_type: "text", domain: "species", classification: { level: 4, tag: "powo" }, ...settings({ show_on_species_page: view(true, 1) }) },
    { column: "tribe_original", name: "Tribe", description: "", data_type: "text", domain: "species", classification: { level: 3, tag: "original" }, ...settings({ show_on_species_page: view(true, 2) }) },
    { column: "tribe_pimenov", name: "Pimenov tribe", description: "", data_type: "text", domain: "species", classification: { level: 3, tag: "pimenov" }, ...settings({ show_on_species_page: view(true, 2) }) },
    { column: "author", name: "Author", description: "", data_type: "text", domain: "species", ...settings({ show_on_species_page: view(true, 3) }) },
  ];
  const html = renderToStaticMarkup(createElement(EntityDetailTable, {
    meta: entityPageColumns(metadata, "species"),
    row: new Map(Object.entries({ family_original: "Apiaceae", family_powo: "POWO Apiaceae", tribe_original: "Selineae", tribe_pimenov: "Pimpinelleae", author: "L." })),
    hideEmpty: true,
  }));
  assert.equal((html.match(/aria-label="Classification source"/g) ?? []).length, 1);
  assert.match(html, /<option value="original" selected="">Original<\/option>/);
  assert.match(html, /<option value="powo">powo<\/option>/);
  assert.match(html, /<option value="pimenov">pimenov<\/option>/);
  assert.match(html, />Apiaceae</);
  assert.match(html, />Selineae</);
  assert.match(html, />L\.</);
  assert.doesNotMatch(html, />POWO Apiaceae</);
  assert.doesNotMatch(html, />Pimpinelleae</);
  assert.deepEqual(classificationRowsForSource(entityPageColumns(metadata, "species"), "powo").map(column => column.name), ["family_powo", "tribe_original"]);
  assert.deepEqual(classificationRowsForSource(entityPageColumns(metadata, "species"), "pimenov").map(column => column.name), ["family_original", "tribe_pimenov"]);
});
