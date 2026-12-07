import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { defaultMetadataViews } from "../src/shared/metadataViews.mjs";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom",
  esbuild: { jsx: "automatic" },
  plugins: [{ name: "metadata-column-fixture", transform(code, id) {
    if (id.endsWith("/Admin/MetadataEditor.tsx")) return `${code}\nexport { ColumnEditor, parseDraft };`;
  } }],
});
after(() => server.close());
const { ColumnEditor, ColumnGroups, GeneratedSearchFields, parseDraft } = await server.ssrLoadModule("/src/Admin/MetadataEditor.tsx");
const nodes = node => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];

test("generated field controls edit the canonical document independently of physical search", () => {
  const columns = ["original", "powo", "pimenov", "custom source"].flatMap(tag => [0, 1].map(level => ({
    name: `${tag}_${level}`, data_type: "text", ...defaultMetadataViews(7), classification: { level, tag },
  })));
  let document = { schema_version: 2, importable: true, sheets: [], generated_search_columns: [] };
  const render = () => GeneratedSearchFields({ document, columns, onChange: next => { document = next; } });
  assert.match(renderToStaticMarkup(render()), /genus \+ species \(custom source\)/);
  assert.equal(nodes(render()).filter(node => node.props?.type === "number").length, 0);
  nodes(render()).filter(node => node.props?.type === "checkbox")[1].props.onChange({ target: { checked: true } });
  let order = nodes(render()).find(node => node.props?.type === "number");
  order.props.onChange({ target: { value: "3" } });
  assert.deepEqual(JSON.parse(JSON.stringify(document)).generated_search_columns, [{ classification_tag: "powo", search: { apply: true, order: 3 } }]);
  nodes(render()).filter(node => node.props?.type === "checkbox")[1].props.onChange({ target: { checked: false } });
  assert.equal(nodes(render()).filter(node => node.props?.type === "number").length, 0);
  nodes(render()).filter(node => node.props?.type === "checkbox")[1].props.onChange({ target: { checked: true } });
  order = nodes(render()).find(node => node.props?.type === "number");
  assert.equal(order.props.value, 3);
  nodes(render()).filter(node => node.props?.type === "checkbox")[2].props.onChange({ target: { checked: true } });
  assert.deepEqual(document.generated_search_columns.map(setting => setting.search.order), [3, 8]);
  assert.ok(columns.every(column => !column.search.apply));
});

test("enabling successive fields from an empty explicit configuration assigns separate orders", () => {
  const columns = ["powo", "pimenov"].flatMap(tag => [0, 1].map(level => ({
    name: `${tag}_${level}`, data_type: "text", ...defaultMetadataViews(2), classification: { level, tag },
  })));
  let document = { schema_version: 2, importable: true, sheets: [], generated_search_columns: [] };
  const render = () => GeneratedSearchFields({ document, columns, onChange: next => { document = next; } });
  for (const index of [0, 1]) nodes(render()).filter(node => node.props?.type === "checkbox")[index].props.onChange({ target: { checked: true } });
  assert.deepEqual(document.generated_search_columns.map(setting => setting.search.order), [3, 4]);
});

test("malformed generated JSON cannot enter the structured editor and omitted versus empty survives parsing", () => {
  const document = { schema_version: 2, importable: true, sheets: [] };
  for (const generated_search_columns of [{}, [null], [{ classification_tag: "powo" }], [{ classification_tag: "powo", search: true }]]) {
    assert.throws(() => parseDraft(JSON.stringify({ ...document, generated_search_columns })));
  }
  assert.equal(parseDraft(JSON.stringify(document)).generated_search_columns, undefined);
  assert.deepEqual(parseDraft(JSON.stringify({ ...document, generated_search_columns: [] })).generated_search_columns, []);
});

for (const [view, group] of [["search", "structures"], ["show_in_results", "structures"], ["show_on_chemical_page", "structures"], ["show_on_species_page", "classification"]]) {
  test(`${view} shows order only while applied and preserves the saved order across toggles`, () => {
    let column = { name: "detail", data_type: "text", ...defaultMetadataViews(7) };
    const sheet = { name: group, source_sheets: ["Source"], columns: [column] };
    const render = () => ColumnEditor({ column, sheet, sheets: [sheet], onChange: next => { column = next; }, onRemove() {} });
    const fieldset = tree => nodes(tree).find(node => node.type === "fieldset" && node.key === view);
    const toggle = tree => nodes(fieldset(tree)).find(node => node.type === "input" && node.props.type === "checkbox");
    const markup = () => renderToStaticMarkup(createElement(ColumnEditor, { column, sheet, sheets: [sheet], onChange() {}, onRemove() {} }));

    assert.doesNotMatch(markup(), /order \(starts at 1\)/);
    toggle(render()).props.onChange({ target: { checked: true } });
    let tree = render();
    assert.equal(nodes(fieldset(tree)).find(node => node.props.type === "number").props.value, 7);
    assert.equal((markup().match(/order \(starts at 1\)/g) ?? []).length, 1);
    assert.match(markup(), /class="metadata-view-settings"/);
    assert.doesNotMatch(markup(), /<legend>|>Apply</);

    nodes(fieldset(tree)).find(node => node.props.type === "number").props.onChange({ target: { value: "12" } });
    toggle(render()).props.onChange({ target: { checked: false } });
    assert.doesNotMatch(markup(), /order \(starts at 1\)/);
    assert.deepEqual(column[view], { apply: false, order: 12 });

    const saved = parseDraft(JSON.stringify({ schema_version: 2, importable: true, sheets: [{ ...sheet, columns: [column] }] }));
    assert.equal(saved.sheets[0].columns.length, 1);
    assert.deepEqual(saved.sheets[0].columns[0][view], { apply: false, order: 12 });
    assert.equal(saved.sheets[0].columns[0].name, "detail");

    toggle(render()).props.onChange({ target: { checked: true } });
    tree = render();
    assert.equal(nodes(fieldset(tree)).find(node => node.props.type === "number").props.value, 12);
  });
}

test("main fact comment control preserves the flag through JSON and hidden settings", () => {
  let column = { name: "observation_note", data_type: "text", hidden: true, ...defaultMetadataViews(1) };
  const sheet = { name: "main", source_sheets: ["Observations"], columns: [column] };
  const render = () => ColumnEditor({ column, sheet, sheets: [sheet], onChange: next => { column = next; }, onRemove() {} });
  const flag = tree => nodes(tree).find(node => node.type === "label" && node.key === "fact_comment");

  assert.ok(flag(render()));
  nodes(flag(render())).find(node => node.type === "input").props.onChange({ target: { checked: true } });
  assert.equal(column.fact_comment, true);
  assert.equal(column.hidden, true);

  const saved = parseDraft(JSON.stringify({ schema_version: 2, importable: true, sheets: [{ ...sheet, columns: [column] }] }));
  assert.equal(saved.sheets[0].columns[0].fact_comment, true);
  assert.equal(saved.sheets[0].columns[0].hidden, true);
  const chemicalSheet = { ...sheet, name: "structures" };
  assert.equal(flag(ColumnEditor({ column, sheet: chemicalSheet, sheets: [chemicalSheet], onChange() {}, onRemove() {} })), undefined);
});


test("related search column controls edit canonical groups and retain missing members for repair", () => {
  let sheet = { name: "structures", source_sheets: ["Chemicals"], columns: [
    { name: "cid", data_type: "text", ...defaultMetadataViews(1) },
    { name: "planar", data_type: "text", ...defaultMetadataViews(2) },
  ] };
  const render = () => ColumnGroups({ sheet, sheetIndex: 2, onChange: next => { sheet = next; } });
  const button = text => nodes(render()).find(node => node.type === "button" && node.props.children === text);
  button("Add related columns group").props.onClick();
  nodes(render()).find(node => node.type === "input" && node.props.type !== "checkbox").props.onChange({ target: { value: "IDs" } });
  for (const index of [0, 1]) nodes(render()).filter(node => node.props.type === "checkbox")[index].props.onChange({ target: { checked: true } });
  assert.deepEqual(JSON.parse(JSON.stringify(sheet.column_groups)), [{ name: "IDs", columns: ["cid", "planar"] }]);
  const document = { schema_version: 2, importable: true, sheets: [sheet] };
  assert.deepEqual(parseDraft(JSON.stringify(document)).sheets[0].column_groups, sheet.column_groups);
  sheet = { ...sheet, columns: [sheet.columns[0]] };
  assert.match(renderToStaticMarkup(render()), /planar \(column missing\)/);
  nodes(render()).filter(node => node.props.type === "checkbox")[1].props.onChange({ target: { checked: false } });
  assert.deepEqual(sheet.column_groups[0].columns, ["cid"]);
  nodes(render()).find(node => node.props?.["aria-label"] === "Remove related columns group 1").props.onClick();
  assert.deepEqual(sheet.column_groups, []);
});
