import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom", esbuild: { jsx: "automatic" },
  plugins: [{ name: "chemical-family-hooks", enforce: "pre",
    transform(code, id) {
      if (id.endsWith("/SubstancePage/SubstancePage.tsx")) return code.replaceAll('from "react"', 'from "virtual:chemical-family-hooks"');
    },
    resolveId(id) { if (id === "virtual:chemical-family-hooks") return "\0chemical-family-hooks"; },
    load(id) {
      if (id === "\0chemical-family-hooks") return `export const useState = initial => globalThis.__chemicalFamilyHooks.useState(initial); export const useEffect = () => {};`;
    },
  }],
});
after(() => { delete globalThis.__chemicalFamilyHooks; return server.close(); });
const { ChemicalFamilyPanel } = await server.ssrLoadModule("/src/SubstancePage/SubstancePage.tsx");
const nodes = node => !node || typeof node !== "object" ? [] : Array.isArray(node)
  ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const family = {
  timestamp: "dataset-1", primary_column: "id", count_column: "planar", group_value: "parent", columns: [],
  items: [
    { id: "found", item: {}, species_count: 0, publication_count: 0, has_observations: true },
    { id: "unobserved", item: {}, species_count: 0, publication_count: 0, has_observations: false },
  ],
};

function panel(initialProps) {
  let props = initialProps, key, cells = [], tree;
  const render = () => {
    const child = ChemicalFamilyPanel(props);
    if (key !== child.key) { cells = []; key = child.key; }
    let cursor = 0;
    globalThis.__chemicalFamilyHooks = { useState(initial) {
      const at = cursor++;
      cells[at] ??= { value: initial };
      return [cells[at].value, next => { cells[at].value = typeof next === "function" ? next(cells[at].value) : next; }];
    } };
    tree = child.type(child.props);
  };
  render();
  return {
    get button() { return nodes(tree).find(node => node.type === "button"); },
    get ids() { return nodes(tree).filter(node => node.type === "li").map(node => node.key); },
    get summary() { return nodes(tree).find(node => node.type === "summary").props.children.join(""); },
    get counts() { return nodes(tree).filter(node => node.props?.className === "chemical-family__counts"); },
    toggle() { this.button.props.onClick(); render(); },
    update(nextProps) { props = nextProps; render(); },
  };
}

test("stored unobserved variants appear only on request and do not change actual found coverage", () => {
  const view = panel({ family, chemicalId: "found" });
  assert.deepEqual(view.ids, ["found"]);
  assert.equal(view.button.props.children, "Show unobserved variants (1)");
  assert.equal(view.button.props.type, "button");
  assert.equal(view.button.props["aria-pressed"], false);
  view.toggle();
  assert.deepEqual(view.ids, ["found", "unobserved"]);
  assert.equal(view.button.props.children, "Hide unobserved variants");
  assert.equal(view.button.props["aria-pressed"], true);
  assert.equal(view.summary, "Stereoisomers · Found 1 of 2");
  assert.equal(view.counts.length, 0);
  view.toggle();
  assert.deepEqual(view.ids, ["found"]);
  assert.deepEqual(family.items.map(member => member.id), ["found", "unobserved"]);
});

test("chemical navigation, family changes and dataset changes reset the optional view", () => {
  const view = panel({ family, chemicalId: "found" });
  for (const props of [
    { family, chemicalId: "unobserved" },
    { family: { ...family, group_value: "other-family" }, chemicalId: "unobserved" },
    { family: { ...family, timestamp: "dataset-2", group_value: "other-family" }, chemicalId: "unobserved" },
  ]) {
    view.toggle();
    assert.deepEqual(view.ids, ["found", "unobserved"]);
    view.update(props);
    assert.deepEqual(view.ids, ["found"]);
    assert.equal(view.button.props["aria-pressed"], false);
  }
});

test("families without unobserved records do not offer a toggle", () => {
  const view = panel({ family: { ...family, items: family.items.slice(0, 1) } });
  assert.equal(view.button, undefined);
  view.update({ family: { ...family, items: [] } });
  assert.equal(view.button, undefined);
  assert.equal(view.summary, "Stereoisomers · Found 0 of 0");
});
