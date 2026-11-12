import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { cloneElement, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { buildMetadataPreview, reorderPreviewColumns } from "../src/Admin/metadataPreviewModel.mjs";

// Transform the actual TSX without opening a browser, socket, or file watcher.
const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom",
  esbuild: { jsx: "automatic" },
  plugins: [{ name: "metadata-order-controls-fixture", transform(code, id) {
    if (id.endsWith("/Admin/MetadataPreview.tsx")) return `${code}\nexport { ColumnOrderControls, ReorderColumnsContext, ColumnDragContext, EditColumnContext, draftSuggestions };`;
  } }],
});
after(() => server.close());
const preview = await server.ssrLoadModule("/src/Admin/MetadataPreview.tsx");
const searchApp = await server.ssrLoadModule("/src/SearchApp/SearchApp.tsx");
const { inspectComparePayloads, inspectSearchPayload } = await server.ssrLoadModule("/src/shared/schemaGuard.ts");

const view = (apply = false, order = 1) => ({ apply, order });
test("search payloads require physical data types and preserve structured semantics", () => {
  const metadata = [{ column: "species", data_type: "text", domain: "species", classification: { level: 0, tag: "original" } }];
  assert.equal(inspectSearchPayload({ metadata, data: [{ species: "archangelica" }] }), null);
  for (const data_type of [undefined, "SMILES", "text search"]) {
    assert.match(inspectSearchPayload({ metadata: [{ ...metadata[0], data_type }], data: [] }), /data type/);
  }
  const response = { timestamp: "dataset-1", metadata };
  for (const change of [
    { data_type: "set" }, { primary_key: true }, { domain: "chemical" },
    { reference: true }, { smiles: true }, { list_name: true },
    { classification: { level: 1, tag: "original" } },
    { classification: { level: 0, tag: "accepted" } },
    { link_template: "/species/%s" }, { default_column: "accepted_species" },
  ]) {
    assert.match(inspectComparePayloads([response, { ...response, metadata: [{ ...metadata[0], ...change }] }]), /different metadata schemas/);
  }
});

test("comparison guards reject different view settings with unchanged physical types", () => {
  const metadata = [{ column: "species", data_type: "text", domain: "species", search: view(true, 1) }];
  const response = { timestamp: "dataset-1", metadata };
  assert.equal(inspectComparePayloads([response, structuredClone(response)]), null);
  assert.match(inspectComparePayloads([response, { ...response, metadata: [{ ...metadata[0], search: view(true, 2) }] }]), /different metadata schemas/);
  assert.match(inspectComparePayloads([response, { ...response, metadata: [{ ...metadata[0], hidden: true }] }]), /different metadata schemas/);
});
const column = (name, options = {}) => ({ name, data_type: "text", search: view(), show_in_results: view(), show_on_chemical_page: view(), show_on_species_page: view(), ...options });
const document = { schema_version: 2, importable: true, sheets: [
  { name: "main", columns: [
    column("chemical_id", { external_sheet: "structures" }),
    column("species_id", { external_sheet: "classification" }),
    column("citation", { reference: true, search: view(true), show_in_results: view(true), example: "paper-1" }),
    column("note", { show_in_results: view(true), example: "<script>unsafe</script>" }),
  ] },
  { name: "structures", columns: [
    column("chemical_id", { primary_key: true }),
    column("chemical", { label: "Chemical", search: view(true), show_in_results: view(true), example: "Ethanol" }),
    column("smiles", { smiles: true, example: "CCO" }),
  ] },
  { name: "classification", columns: [
    column("species_id", { primary_key: true }),
    column("species", { label: "Species", search: view(true), show_in_results: view(true) }),
    column("family", { classification: { level: 10 } }),
    column("genus", { classification: { level: 2, tag: "default" } }),
    column("genus_gbif", { classification: { level: 2, tag: "gbif" } }),
  ] },
] };

test("invalid metadata renders recovery instead of fabricated preview records", () => {
  const html = renderToStaticMarkup(createElement(preview.default, {}));
  assert.match(html, /Preview unavailable/);
  assert.doesNotMatch(html, /<canvas/);
});

test("search preview renders the public search form with safe local examples", () => {
  const html = renderToStaticMarkup(createElement(preview.default, { document }));
  assert.match(html, /class="search-form unified-search"/);
  assert.match(html, /data-tour="search-form"/);
  assert.match(html, /Choose columns \(3\)/);
  assert.match(html, /SMILES substructure/);
  assert.match(html, /data-tour="search-submit"/);
  assert.match(html, /type="checkbox" aria-label="Species columns"/);
  assert.match(html, /type="checkbox" aria-label="Chemicals columns"/);
  assert.match(html, /type="checkbox" aria-label="Publications columns"/);
  assert.match(html, /type="checkbox" aria-label="Chemical"/);
  assert.match(html, /type="checkbox" aria-label="citation"/);
  assert.doesNotMatch(html, /type="checkbox" aria-label="smiles"/);
  assert.match(html, /SMILES substructure/);
  assert.doesNotMatch(html, /<a\b/);
  assert.doesNotMatch(html, />Entity details<\/button>/);
  assert.match(html, />Results table<\/button>/);
});

test("the live search catalog keeps reference types and places them in Publications", () => {
  const catalog = searchApp.searchableMetadataColumns([
    { column: "title", data_type: "text", domain: "publication", search: view(true) },
    { column: "reference_id", data_type: "set", domain: "publication", reference: true, search: view(true) },
    { column: "hidden_note", data_type: "text", search: view(false) },
  ]);
  assert.deepEqual(catalog.map(column => [column.column, column.data_type, column.domain, column.reference]), [
    ["title", "text", "publication", undefined], ["reference_id", "set", "publication", true],
  ]);
  const html = renderToStaticMarkup(createElement(preview.SearchPreview, { columns: [column("reference_id", { sheet: "main", reference: true, search: view(true), example: "paper-1" })] }));
  assert.match(html, /Publications/);
  assert.match(html, /aria-label="reference_id"/);
});

test("search preview includes reachable publication fields in the public publications group", () => {
  const draft = structuredClone(document);
  draft.sheets[0].columns.push(column("publication_id", { external_sheet: "publications" }));
  draft.sheets.push({ name: "publications", columns: [
    column("publication_id", { primary_key: true }),
    column("publication_title", { label: "Publication title", search: view(true), example: "Example paper" }),
  ] });
  const html = renderToStaticMarkup(createElement(preview.default, { document: draft }));
  assert.match(html, /Publications/);
  assert.match(html, /aria-label="Publication title"/);
});

test("general draft search fields retain the public Other columns group", () => {
  const html = renderToStaticMarkup(createElement(preview.SearchPreview, { columns: [column("note", { sheet: "main", search: view(true) })] }));
  assert.match(html, /aria-label="Other columns columns"/);
  assert.doesNotMatch(html, /aria-label="Chemicals columns"/);
});

test("live search preserves explicit interleaved taxonomy order and source ties", () => {
  const catalog = searchApp.searchableMetadataColumns([
    { column: "family", data_type: "text", domain: "species", classification: { level: 4 }, ...column("family", { search: view(true, 3) }) },
    { column: "plain", data_type: "text", domain: "species", ...column("plain", { search: view(true, 2) }) },
    { column: "genus", data_type: "text", domain: "species", classification: { level: 1 }, ...column("genus", { search: view(true, 1) }) },
    { column: "species", data_type: "text", domain: "species", classification: { level: 0 }, ...column("species", { search: view(true, 2), hidden: false }) },
    { column: "hidden", data_type: "text", domain: "species", ...column("hidden", { search: view(true, 1), hidden: true }) },
    { column: "disabled", data_type: "text", domain: "species", ...column("disabled") },
    { column: "structure", data_type: "text", domain: "chemical", smiles: true, ...column("structure") },
    { column: "hidden_structure", data_type: "text", domain: "chemical", smiles: true, ...column("hidden_structure", { hidden: true }) },
  ]);
  assert.deepEqual(catalog.map(item => item.column), ["genus", "structure", "plain", "species", "family"]);
});

test("search preview supports the public generated genus and species control", () => {
  const draft = structuredClone(document);
  const classification = draft.sheets.find(sheet => sheet.name === "classification").columns;
  classification.push(
    column("genus_rank", { label: "Genus", search: view(true), classification: { level: 1, tag: "default" }, example: "Heracleum" }),
    column("species_rank", { label: "Species rank", search: view(true), classification: { level: 0, tag: "default" }, example: "sphondylium" }),
  );
  const html = renderToStaticMarkup(createElement(preview.default, { document: draft, onEditColumn() {} }));
  assert.match(html, /aria-label="Species rank \+ Genus"/);
  assert.doesNotMatch(html, /Edit undefined\./);
});

test("configured preview renders only enabled generated tags while keeping physical columns disabled", () => {
  const draft = structuredClone(document);
  draft.generated_search_columns = [{ classification_tag: "powo", search: view(true, 1) }];
  draft.sheets[2].columns.push(...["powo", "pimenov"].flatMap(tag => [
    column(`genus_${tag}`, { classification: { level: 1, tag }, example: "Heracleum" }),
    column(`species_${tag}`, { classification: { level: 0, tag }, example: "sphondylium" }),
  ]));
  let html = renderToStaticMarkup(createElement(preview.default, { document: draft }));
  assert.match(html, /aria-label="genus \+ species \(powo\)"/);
  assert.doesNotMatch(html, /aria-label="(?:genus_powo|species_powo|genus \+ species \(pimenov\))"/);
  assert.doesNotMatch(html, /Generated from genus|generated-classification|unified-search__generated-note/);
  draft.generated_search_columns = [];
  html = renderToStaticMarkup(createElement(preview.default, { document: draft }));
  assert.doesNotMatch(html, /aria-label="genus \+ species/);
});

test("generated preview suggestions use same-tag local examples and physical query conditions", async () => {
  const physical = [
    column("genus_powo", { classification: { level: 1, tag: "powo" }, example: "Heracleum" }),
    column("species_powo", { classification: { level: 0, tag: "powo" }, example: "sphondylium" }),
    column("genus_other", { classification: { level: 1, tag: "other" }, example: "Angelica" }),
  ];
  const generated = { column: "__classification_name_706f776f", genus_column: "genus_powo", species_column: "species_powo", show_name: "genus + species (powo)", search: view(true) };
  const suggestions = preview.draftSuggestions(physical, "Herac", [generated]);
  assert.deepEqual(suggestions.map(suggestion => suggestion.value), ["Heracleum sphondylium"]);
  const { classificationSelection } = await server.ssrLoadModule("/src/SearchApp/classificationAutocomplete.ts");
  assert.equal(classificationSelection(suggestions[0].conditions, physical.map(c => ({ ...c, column: c.name, data_type: "text", domain: "species" })), generated), "(genus_powo = 'Heracleum' AND species_powo = 'sphondylium')");
  assert.deepEqual(preview.draftSuggestions(physical, "Angelica", [generated]), []);
  physical[0].example = " heracleum ";
  physical[1].example = " Heracleum sphondylium ";
  const fullName = preview.draftSuggestions(physical, "Herac", [generated]);
  assert.equal(fullName[0].value, "Heracleum sphondylium");
  assert.deepEqual(fullName[0].conditions.map(condition => condition.value), [" heracleum ", " Heracleum sphondylium "]);
  physical[1].example = "HERACLEUM";
  assert.deepEqual(preview.draftSuggestions(physical, "Herac", [generated]), []);
});

test("results preview includes both selection states, entities, references and SMILES", () => {
  const html = renderToStaticMarkup(createElement(preview.ResultsPreview, { model: buildMetadataPreview(document) }));
  assert.match(html, /aria-label="Before selection"/);
  assert.match(html, /aria-label="After selection"/);
  assert.equal((html.match(/class="side-panel__header"/g) ?? []).length, 4);
  assert.match(html, /Hover or select a chemical/);
  assert.match(html, /Select species or chemical/);
  assert.match(html, /References/);
  assert.match(html, /paper-1/);
  assert.match(html, /class="molecule-depiction"/);
  assert.match(html, /<svg[^>]+aria-hidden="true"/);
  assert.match(html, /CCO/);
  assert.match(html, /value from column species/);
  assert.match(html, /&lt;script&gt;unsafe&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script\b|<a\b|<iframe\b|class="smiles"/);
});

test("entity page previews use public page frames with Markdown and non-navigating taxonomy", () => {
  const draft = structuredClone(document);
  draft.sheets[1].columns.find(c => c.name === "chemical").show_on_chemical_page = view(true);
  draft.sheets[1].columns.push(column("external_record", { label: "External record", show_on_chemical_page: view(true), link_template: "https://example.test/%s", example: "record-1" }));
  draft.sheets[2].columns.find(c => c.name === "species").show_on_species_page = view(true);
  const model = buildMetadataPreview(draft);
  const chemical = renderToStaticMarkup(createElement(preview.EntityPagePreview, { kind: "chemical", columns: model.chemicalPage }));
  assert.match(chemical, /aria-label="Chemical page preview"/);
  assert.match(chemical, /SMILES: CCO/);
  assert.match(chemical, /Example chemical description/);
  assert.match(chemical, /Ethanol/);
  assert.match(chemical, /record-1/);
  assert.doesNotMatch(chemical, /href=/);
  assert.doesNotMatch(chemical, /unsafe/);
  const species = renderToStaticMarkup(createElement(preview.EntityPagePreview, { kind: "species", columns: model.speciesPage }));
  assert.match(species, /aria-label="Species page preview"/);
  assert.match(species, /value from column species/);
  assert.match(species, /Classification rank 0/);
  assert.match(species, /Parent taxon/);
  assert.match(species, /Children/);
  assert.match(species, /Example species description/);
  assert.doesNotMatch(species, /<a\b|>Edit</);
});

test("preview reports checking rather than an invalid definition while the editor validates a parseable draft", () => {
  const html = renderToStaticMarkup(createElement(preview.default, { validating: true }));
  assert.match(html, /Checking draft preview/);
  assert.doesNotMatch(html, /Complete a valid, importable JSON definition/);
});

test("preview preserves explicit disabled page settings instead of deriving them from other views", () => {
  const draft = structuredClone(document);
  const structures = draft.sheets[1].columns;
  const classification = draft.sheets[2].columns;
  structures.push(column("results_only", { show_in_results: view(true) }), column("search_only", { search: view(true) }), column("both", { search: view(true), show_in_results: view(true), show_on_chemical_page: view(true, 7) }), column("hidden", { hidden: true }));
  classification.push(column("species_note", { show_on_species_page: view(false, 5) }));
  const before = structuredClone(draft);
  const model = buildMetadataPreview(draft);
  assert.deepEqual(model.chemicalPage.map(c => c.name), ["both"]);
  assert.ok(!model.speciesPage.some(c => c.name === "species_note"));
  assert.deepEqual(draft, before);
});

test("missing examples keep every panel usable without drawing placeholder molecules", () => {
  const draft = structuredClone(document);
  for (const sheet of draft.sheets) for (const c of sheet.columns) c.example = null;
  const html = renderToStaticMarkup(createElement(preview.ResultsPreview, { model: buildMetadataPreview(draft) }));
  assert.match(html, /value from column smiles/);
  assert.match(html, /value from column citation/);
  assert.match(html, /After selection/);
  assert.doesNotMatch(html, /<canvas|Preview unavailable/);
});

test("classification renders descending rows with all equal-level columns together", () => {
  const html = renderToStaticMarkup(createElement(preview.ClassificationPreview, { columns: buildMetadataPreview(document).classification }));
  assert.ok(html.indexOf('data-classification-level="10"') < html.indexOf('data-classification-level="2"'));
  assert.equal((html.match(/data-classification-level="2"/g) ?? []).length, 1);
  const lowerRow = html.slice(html.indexOf('data-classification-level="2"'));
  assert.match(lowerRow, />genus</);
  assert.match(lowerRow, />genus_gbif</);
  assert.match(lowerRow, /Down to level 2/);
});

test("classification centers sparse levels without reserving empty source lanes", () => {
  const html = renderToStaticMarkup(createElement(preview.ClassificationPreview, { columns: buildMetadataPreview(document).classification }));
  const upperStart = html.indexOf('data-classification-level="10"');
  const lowerStart = html.indexOf('data-classification-level="2"');
  const tags = fragment => [...fragment.matchAll(/data-classification-tag="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(tags(html.slice(upperStart, lowerStart)), ["default"]);
  assert.deepEqual(tags(html.slice(lowerStart)), ["default", "gbif"]);
});

test("preview provides sheet-qualified editor targets and a collapsed editor toggle", () => {
  const html = renderToStaticMarkup(createElement(preview.default, { document, onEditColumn() {}, onOpenEditor() {} }));
  assert.match(html, /aria-expanded="false" aria-controls="metadata-side-editor"/);
  assert.match(html, /data-preview-sheet="structures" data-preview-column="chemical" aria-label="Edit structures.chemical"/);
  assert.match(html, /data-preview-sheet="classification" data-preview-column="species" aria-label="Edit classification.species"/);
  assert.doesNotMatch(html, />Edit<\/button>/);
  assert.doesNotMatch(html, /<label[^>]*>(?:(?!<\/label>).)*<button/);
});

const dragController = () => {
  const controller = { session: { current: null }, update(value) { controller.session.current = value; } };
  return controller;
};
const dragEvent = () => ({
  preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; },
  dataTransfer: { setData() {}, getData() { throw new Error("External drag data must not be read"); } },
});
const grip = tree => tree.props.children[1];
const withReordering = child => createElement(preview.ReorderColumnsContext.Provider, { value() {} }, createElement(preview.ColumnDragContext.Provider, { value: dragController() }, child));

test("results have icon-only side grips beside rows and the observation table, without repeated labels", () => {
  const draft = structuredClone(document);
  draft.sheets[1].columns.push(column("formula", { show_in_results: view(true, 2) }));
  const html = renderToStaticMarkup(withReordering(createElement(preview.ResultsPreview, { model: buildMetadataPreview(draft) })));
  assert.doesNotMatch(html, /Arrange fields|metadata-order-strip/);
  assert.match(html, /Drag formula to reorder in Results table/);
  assert.match(html, /Drag note to reorder in Results table/);
  assert.match(html, /title="note: drag to reorder\./);
  assert.match(html, /title="citation: drag to reorder\./);
  const entityTable = html.match(/<table class="metadata-entity-table">[\s\S]*?<\/table>/)?.[0];
  assert.match(entityTable, /<td>[^]*metadata-column-order[^]*Drag formula/);
  assert.equal((entityTable.match(/>formula</g) ?? []).length, 1);
  assert.match(html, /class="metadata-observation-table"><div class="metadata-order-rail"[^]*?<\/div><div class="table metadata-preview-scroll"><table/);
  for (const rail of html.matchAll(/<div class="metadata-order-rail"[\s\S]*?<\/div>/g)) {
    assert.equal((rail[0].match(/class="metadata-order-handle"/g) ?? []).length, 2);
    assert.doesNotMatch(rail[0], />citation<|>note<|<small/);
    for (const button of rail[0].matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) assert.equal(button[1], '<span aria-hidden="true">⠿</span>');
  }
  const publicHtml = renderToStaticMarkup(createElement(preview.ResultsPreview, { model: buildMetadataPreview(draft) }));
  assert.doesNotMatch(publicHtml, /metadata-order-rail|metadata-order-handle/);
});

test("side grips are positioned outside the rendered row or table without a separate panel", () => {
  const css = readFileSync(new URL("../src/Admin/MetadataEditor.css", import.meta.url), "utf8");
  assert.match(css, /td:has\(> \.metadata-column-order\) \{ position: relative;/);
  assert.match(css, /table:has\(td > \.metadata-column-order\)[^}]*margin-left: 2rem/);
  assert.match(css, /button\.metadata-order-handle \{ position: absolute; left: -2rem; top: 50%; transform: translateY\(-50%\)/);
  assert.match(css, /\.unified-search button\.metadata-order-handle \{ left: auto; right: -2rem/);
  assert.match(css, /\.metadata-observation-table \{ display: flex; align-items: flex-start/);
  assert.match(css, /\.metadata-order-rail \{ display: flex; flex-direction: column/);
  assert.doesNotMatch(css, /metadata-order-strip/);
});

test("grip dragging onto a field label reorders only on drop and can be repeated", () => {
  const columns = [column("first", { sheet: "main", search: view(true, 1) }), column("second", { sheet: "main", search: view(true, 2) })];
  const calls = [];
  const props = { column: columns[0], columns, view: "search", horizontal: false, onReorder: (...args) => calls.push(args), controller: dragController(), children: "First label" };
  const tree = preview.ColumnOrderControls(props);
  assert.equal(grip(tree).props.draggable, true);
  assert.equal(grip(tree).props["aria-label"], "Drag first to reorder in Search");
  const last = preview.ColumnOrderControls({ ...props, column: columns[1] });
  for (let attempt = 0; attempt < 2; attempt++) {
    grip(tree).props.onDragStart(dragEvent());
    assert.equal(preview.ColumnOrderControls(props).props["data-dragging"], true);
    const over = dragEvent();
    last.props.onDragOver(over);
    assert.equal(over.prevented, true);
    assert.equal(over.dataTransfer.dropEffect, "move");
    assert.equal(preview.ColumnOrderControls({ ...props, column: columns[1] }).props["data-drop-edge"], "after");
    assert.equal(calls.length, attempt);
    last.props.onDrop(dragEvent());
    assert.equal(props.controller.session.current, null);
  }
  assert.deepEqual(calls, [["search", columns, 0, 1], ["search", columns, 0, 1]]);
  const click = dragEvent();
  grip(tree).props.onClick(click);
  assert.equal(click.stopped, true);
  assert.equal(click.prevented, true);
  assert.equal(preview.ColumnOrderControls({ ...props, onReorder: undefined }).props.children, "First label");
  assert.equal(preview.ColumnOrderControls({ ...props, columns: [columns[0]] }).props.children, "First label");
  assert.equal(preview.ColumnOrderControls({ ...props, columns: [] }).props.children, "First label");
});

test("drag cancellation, outside drops, external drags and cross-group or cross-view drops do not reorder", () => {
  const fields = [column("first", { sheet: "main", search: view(true), show_in_results: view(true) }), column("second", { sheet: "main", search: view(true), show_in_results: view(true) })];
  const calls = [];
  const props = { columns: fields, view: "search", horizontal: false, onReorder: (...args) => calls.push(args), controller: dragController() };
  const source = preview.ColumnOrderControls({ ...props, column: fields[0] });
  const target = preview.ColumnOrderControls({ ...props, column: fields[1] });
  target.props.onDrop(dragEvent());
  grip(source).props.onDragStart(dragEvent());
  const group = fields.map(c => ({ ...c, sheet: "different" }));
  for (const invalid of [preview.ColumnOrderControls({ ...props, column: group[1], columns: group }), preview.ColumnOrderControls({ ...props, column: fields[1], view: "show_in_results" })]) {
    const over = dragEvent();
    invalid.props.onDragOver(over);
    assert.equal(over.prevented, undefined);
    invalid.props.onDrop(dragEvent());
  }
  target.props.onDragOver(dragEvent());
  target.props.onDragLeave({ currentTarget: { contains: () => false }, relatedTarget: null });
  assert.equal(props.controller.session.current.to, null);
  grip(source).props.onDragEnd();
  target.props.onDrop(dragEvent());
  grip(source).props.onDragStart(dragEvent());
  source.props.onDrop(dragEvent());
  assert.deepEqual(calls, []);
});

test("keyboard grip pickup previews a bounded position, drops once, and cancels without edits", () => {
  const columns = [column("first", { sheet: "main", search: view(true) }), column("second", { sheet: "main", search: view(true) }), column("third", { sheet: "main", search: view(true) })];
  const calls = [];
  const controller = dragController();
  const tree = preview.ColumnOrderControls({ column: columns[0], columns, view: "search", horizontal: false, onReorder: (...args) => calls.push(args), controller });
  const key = value => grip(tree).props.onKeyDown({ ...dragEvent(), key: value });
  key(" "); key("ArrowUp");
  assert.equal(controller.session.current.to, 0);
  key("ArrowRight"); key("ArrowDown"); key("ArrowDown");
  assert.equal(controller.session.current.to, 2);
  assert.deepEqual(calls, []);
  key("Enter");
  assert.deepEqual(calls, [["search", columns, 0, 2]]);
  key(" "); key("ArrowDown"); key("Escape");
  assert.equal(controller.session.current, null);
  key(" "); key("ArrowDown"); grip(tree).props.onBlur();
  assert.equal(controller.session.current, null);
  assert.equal(calls.length, 1);
});

test("search labels show sibling order controls without nesting buttons or ordering generated fields", () => {
  const draft = structuredClone(document);
  draft.sheets[1].columns.push(column("other_chemical", { label: "Other chemical", search: view(true, 2) }));
  const classification = draft.sheets[2].columns;
  classification.push(
    column("genus_rank", { search: view(true), classification: { level: 1 } }),
    column("species_rank", { search: view(true), classification: { level: 0 } }),
  );
  const html = renderToStaticMarkup(createElement(preview.default, { document: draft, onEditColumn() {}, onReorderColumns() {} }));
  assert.match(html, /Drag Chemical to reorder in Search/);
  assert.match(html, /Drag Other chemical to reorder in Search/);
  assert.doesNotMatch(html, /Drag species_rank \+ genus_rank/);
  assert.doesNotMatch(html, /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*<button\b/);
  assert.doesNotMatch(html, /Drag smiles/);
  assert.doesNotMatch(html, /metadata-order-button|Use the arrows|[←→↑]/);
});

test("mixed reference and entity search fields reorder within the public form's actual groups", () => {
  const draft = structuredClone(document);
  draft.sheets[1].columns.push(column("chemical_ref", { reference: true, search: view(true, 2) }));
  draft.sheets[2].columns.push(column("species_ref", { reference: true, search: view(true, 2) }));
  const model = buildMetadataPreview(draft);
  const html = renderToStaticMarkup(createElement(preview.default, { document: draft, onReorderColumns() {} }));
  assert.match(html, /Drag Chemical to reorder in Search/);
  assert.match(html, /Drag chemical_ref to reorder in Search/);
  assert.match(html, /Drag Species to reorder in Search/);
  assert.match(html, /Drag species_ref to reorder in Search/);
  assert.doesNotMatch(html, /Drag citation/);
  // Exercise the callback passed to the actual public form, using its members.
  const search = renderToStaticMarkup(createElement(searchApp.SearchForm, {
    metadataColumns: model.search.map(c => ({ ...c, column: c.name })),
    fetchSuggestions: async () => [], onSearch() {},
    columnLabel(c, label, members) {
      if (c.column === "chemical_ref") assert.deepEqual(members.map(member => member.column), ["chemical", "chemical_ref"]);
      if (c.column === "species_ref") assert.deepEqual(members.map(member => member.column), ["species", "species_ref"]);
      return label;
    },
  }));
  assert.match(search, /chemical_ref/);
});

for (const kind of ["chemical", "species"]) {
  test(`${kind} page drags move to the next actually rendered detail`, () => {
    const viewName = kind === "chemical" ? "show_on_chemical_page" : "show_on_species_page";
    const sheetName = kind === "chemical" ? "structures" : "classification";
    const field = (name, order, extra = {}) => column(name, { sheet: sheetName, domain: kind, [viewName]: view(true, order), ...extra });
    const fields = kind === "chemical"
      ? [field("name", 1), field("smiles", 2, { smiles: true, example: "CCO" }), field("formula", 3)]
      : [field("name", 1), field("genus_gbif", 2, { classification: { level: 1, tag: "gbif" } }), field("genus_original", 3, { classification: { level: 1, tag: "default" } })];
    const section = preview.EntityPagePreview({ kind, columns: fields });
    const page = section.props.children.find(child => child?.props?.renderDetailLabel);
    let peers;
    const html = renderToStaticMarkup(withReordering(cloneElement(page, { renderDetailLabel: (column, visible) => {
      const orderedLabel = page.props.renderDetailLabel(column, visible);
      peers = orderedLabel.props.columns;
      return orderedLabel;
    } })));
    const expected = kind === "chemical" ? ["name", "formula"] : ["name", "genus_original"];
    assert.deepEqual(peers.map(c => c.name), expected);
    assert.doesNotMatch(html, /Arrange fields|metadata-order-strip|metadata-order-rail/);
    const table = html.match(/<table\b[\s\S]*?<\/table>/)?.[0];
    assert.match(table, /<td[^>]*>[^]*metadata-column-order[^]*metadata-order-handle/);
    assert.equal((table.match(/>name</g) ?? []).length, 1);
    const draft = { schema_version: 2, importable: true, sheets: [{ name: sheetName, source_sheets: ["Source"], columns: fields }] };
    let updated;
    const props = { horizontal: false, controller: dragController(), onReorder: (...args) => { updated = reorderPreviewColumns(draft, ...args); } };
    const controls = preview.ColumnOrderControls({ column: peers[0], columns: peers, view: viewName, ...props });
    grip(controls).props.onDragStart(dragEvent());
    const target = preview.ColumnOrderControls({ column: peers[1], columns: peers, view: viewName, ...props });
    target.props.onDrop(dragEvent());
    const result = updated.sheets[0].columns.filter(c => expected.includes(c.name)).sort((a, b) => a[viewName].order - b[viewName].order);
    assert.deepEqual(result.map(c => c.name), [...expected].reverse());
    const singleSection = preview.EntityPagePreview({ kind, columns: fields.slice(0, 2) });
    const singlePage = singleSection.props.children.find(child => child?.props?.renderDetailLabel);
    if (kind === "chemical") assert.doesNotMatch(renderToStaticMarkup(withReordering(singlePage)), /metadata-order-handle|metadata-order-rail/);
  });
}

test("entity page previews show set examples as complete popover items", () => {
  const example = `Radical, ${"long example ".repeat(12)}`;
  for (const kind of ["chemical", "species"]) {
    const html = renderToStaticMarkup(createElement(preview.EntityPagePreview, { kind, columns: [column("radicals", { data_type: "set", example, link_template: "https://example.org/%s" })] }));
    assert.match(html, />1 item<\/button>/);
    assert.ok(html.includes(`<li>${example}</li>`));
    assert.doesNotMatch(html, /href="https:\/\/example.org|Show full value/);
  }
});


test("result preview set popovers use inert full examples outside editor buttons", () => {
  const draft = structuredClone(document);
  draft.sheets[0].columns.push(column("custom_set", {
    data_type: "set", reference: true, example: "unpublished-paper", show_in_results: view(true),
  }));
  draft.sheets[0].columns.push(column("custom_link_set", {
    data_type: "set", link_template: "https://example.org/%s", example: "one, two", show_in_results: view(true),
  }));
  const results = renderToStaticMarkup(createElement(preview.EditColumnContext.Provider, { value() {} }, createElement(preview.ResultsPreview, { model: buildMetadataPreview(draft) })));
  assert.match(results, /popover="auto" role="dialog" aria-label="custom_set values"/);
  assert.match(results, /<li><span class="citation-ref-list">/);
  assert.match(results, /unpublished-paper/);
  assert.match(results, /title="https:\/\/example.org\/one%2C%20two"/);
  assert.doesNotMatch(results, /href=|class="citation-popover__trigger"/);
  assert.doesNotMatch(results, /<button[^>]*metadata-column-target[^>]*><button/);
});


test("entity page draft references stay inert for scalar and set values", () => {
  for (const kind of ["chemical", "species"]) {
    const html = renderToStaticMarkup(createElement(preview.EntityPagePreview, { kind, columns: [
      column("scalar_citation", { reference: true, example: "unpublished-scalar" }),
      column("set_citation", { data_type: "set", reference: true, example: "unpublished-set" }),
    ] }));
    assert.match(html, /unpublished-scalar/);
    assert.match(html, /<li>unpublished-set<\/li>/);
    assert.match(html, /popover="auto" role="dialog" aria-label="set_citation values"/);
    assert.doesNotMatch(html, /citation-popover__trigger|href=/);
  }
});
