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
    if (id.endsWith("/Admin/MetadataEditor.tsx")) return `${code}\nexport { ColumnEditor };`;
  } }],
});
after(() => server.close());
const { ColumnEditor } = await server.ssrLoadModule("/src/Admin/MetadataEditor.tsx");
const nodes = node => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];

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
    toggle(render()).props.onChange({ target: { checked: true } });
    tree = render();
    assert.equal(nodes(fieldset(tree)).find(node => node.props.type === "number").props.value, 12);
  });
}
