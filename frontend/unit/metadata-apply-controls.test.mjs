import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { defaultMetadataViews } from "../src/shared/metadataViews.mjs";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom", esbuild: { jsx: "automatic" },
  plugins: [{ name: "metadata-apply-fixture", enforce: "pre", transform(code, id) {
    if (id.endsWith("/Admin/MetadataEditor.tsx")) return code.replaceAll('from "react"', 'from "virtual:metadata-hooks"');
  }, resolveId(id, importer) {
    if (id === "virtual:metadata-hooks") return "\0metadata-hooks";
    if (importer?.endsWith("/Admin/MetadataEditor.tsx") && id === "./utils") return "\0metadata-api";
    if (importer?.endsWith("/Admin/MetadataEditor.tsx") && id === "../shared/apiCache") return "\0metadata-cache";
  }, load(id) {
    if (id === "\0metadata-hooks") return `export const useState = (...args) => globalThis.__metadataHooks.useState(...args); export const useRef = (...args) => globalThis.__metadataHooks.useRef(...args); export const useEffect = (...args) => globalThis.__metadataHooks.useEffect(...args); export const useMemo = (...args) => globalThis.__metadataHooks.useMemo(...args);`;
    if (id === "\0metadata-api") return `export const api = { get: (...args) => globalThis.__metadataAPI('get', ...args), post: (...args) => globalThis.__metadataAPI('post', ...args) }; export const getToken = () => 'token'; export const isTokenExists = () => true;`;
    if (id === "\0metadata-cache") return `export const clearApiCache = () => globalThis.__metadataClearCache();`;
  } }],
});
after(() => server.close());
const { default: MetadataEditor } = await server.ssrLoadModule("/src/Admin/MetadataEditor.tsx");
const nodes = node => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const text = node => !node || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : Array.isArray(node) ? node.map(text).join("") : text(node.props?.children);
const document = { schema_version: 2, importable: true, sheets: [{ name: "main", source_sheets: ["Main"], columns: [{ name: "id", data_type: "text", example: null, ...defaultMetadataViews() }] }] };
const activeTable = { timestamp: "dataset", name: "Current table", metadata_version: 1 };
const compatible = { can_apply: true, reasons: [], active_table: activeTable };

async function fixture(t) {
  const cells = []; let cursor = 0, effects = [], tree, clears = 0;
  globalThis.window = { setTimeout: fn => setTimeout(fn, 0), clearTimeout, addEventListener() {}, removeEventListener() {} };
  globalThis.__metadataHooks = {
    useState(initial) { const at = cursor++; cells[at] ??= { value: typeof initial === "function" ? initial() : initial }; return [cells[at].value, next => { cells[at].value = typeof next === "function" ? next(cells[at].value) : next; }]; },
    useRef(initial) { const at = cursor++; cells[at] ??= { value: { current: initial } }; return cells[at].value; },
    useMemo(calculate, deps) { const at = cursor++; if (!cells[at] || deps.some((dep, i) => dep !== cells[at].deps[i])) cells[at] = { deps, value: calculate() }; return cells[at].value; },
    useEffect(effect, deps) { const at = cursor++; if (!cells[at] || !deps || deps.some((dep, i) => dep !== cells[at].deps[i])) { const old = cells[at]; cells[at] = { deps }; effects.push(() => { old?.cleanup?.(); cells[at].cleanup = effect(); }); } },
  };
  const calls = [];
  const handlers = {
    validate: async body => ({ valid: true, resolved_document: body.document }),
    check: async () => compatible,
    save: async body => ({ version: 2, document: body.document, published: true, applied: body.apply }),
  };
  globalThis.__metadataClearCache = async () => { clears++; };
  globalThis.__metadataAPI = async (method, path, body, options) => {
    if (method === "get") return { data: [{ version: 1, document, published: true }] };
    calls.push({ path, body, options });
    if (path.endsWith("/validate")) return { data: await handlers.validate(body) };
    if (path.endsWith("/check-apply")) return { data: await handlers.check(body) };
    return { data: await handlers.save(body) };
  };
  const render = () => { cursor = 0; tree = MetadataEditor(); const pending = effects; effects = []; pending.forEach(fn => fn()); };
  const settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(resolve => setTimeout(resolve, 1)); render(); } };
  t.after(() => { cells.forEach(cell => cell.cleanup?.()); delete globalThis.__metadataHooks; delete globalThis.__metadataAPI; delete globalThis.__metadataClearCache; delete globalThis.window; });
  const button = label => nodes(tree).find(node => node.type === "button" && text(node) === label);
  const checkbox = () => nodes(tree).find(node => node.type === "input" && node.props.type === "checkbox" && text(nodes(tree).find(parent => parent.type === "label" && nodes(parent).includes(node))) === "apply updates to current tables");
  const rawChange = value => { button("JSON editor").props.onClick(); render(); nodes(tree).find(node => typeof node.type === "function" && "enabled" in node.props && "value" in node.props).props.onChange(JSON.stringify(value, null, 2)); };
  const rawDocument = () => JSON.parse(nodes(tree).find(node => typeof node.type === "function" && "enabled" in node.props && "value" in node.props).props.value);
  const loadVersion = value => nodes(tree).find(node => node.type === "select").props.onChange({ target: { value } });
  render(); await settle();
  return { calls, handlers, render, settle, button, checkbox, rawChange, rawDocument, loadVersion, tree: () => tree, text: () => text(tree), clears: () => clears };
}

test("saving and reloading a disabled chemical-page field retains the column and explicit false", async t => {
  const ui = await fixture(t);
  const column = { name: "chemical_id", data_type: "text", primary_key: true, example: null, ...defaultMetadataViews(7), show_in_results: { apply: true, order: 4 } };
  const draft = { ...document, sheets: [...document.sheets, { name: "structures", source_sheets: ["Chemicals"], columns: [column] }] };
  ui.rawChange(draft); await ui.settle();
  ui.button("Save as new version").props.onClick(); await ui.settle();

  const saved = ui.calls.find(call => call.path === "/metadata-versions").body.document;
  assert.deepEqual(saved.sheets[1].columns, [column]);
  assert.deepEqual(saved.sheets[1].columns[0].show_on_chemical_page, { apply: false, order: 7 });
  ui.loadVersion("1"); await ui.settle();
  ui.loadVersion("2"); await ui.settle();
  ui.button("JSON editor").props.onClick(); ui.render();
  assert.deepEqual(ui.rawDocument(), draft);
});

test("saving defaults to future imports only, with explicit false and no cache invalidation", async t => {
  const ui = await fixture(t);
  assert.equal(ui.checkbox().props.checked, false);
  assert.equal(ui.checkbox().props.disabled, false);
  assert.equal(ui.button("Check current table compatibility"), undefined);
  assert.doesNotMatch(ui.text(), /Select to check compatibility|Applying updates metadata|Compatible with current table|Versions are permanent/);
  assert.equal(ui.calls.some(call => call.path.endsWith("/check-apply")), false);
  ui.button("Save as new version").props.onClick(); await ui.settle();
  const save = ui.calls.find(call => call.path === "/metadata-versions");
  assert.equal(save.body.apply, false);
  assert.equal(save.body.apply_target, undefined);
  assert.equal(ui.clears(), 0);
  assert.match(ui.text(), /New imports will pin this version; existing datasets are unchanged/);
});

test("compatibility checks show current-table reasons, recover after errors and send the checked target when applying", async t => {
  const ui = await fixture(t);
  ui.handlers.check = async () => ({ can_apply: false, reasons: ["No active table."] });
  ui.checkbox().props.onChange({ target: { checked: true } }); await ui.settle();
  assert.deepEqual(ui.calls.find(call => call.path.endsWith("/check-apply")).body, { document });
  assert.match(ui.text(), /No active table/);
  assert.equal(ui.checkbox().props.disabled, false);
  ui.handlers.check = async () => { throw { response: { data: { error: "Check unavailable" } } }; };
  ui.checkbox().props.onChange({ target: { checked: true } }); await ui.settle();
  assert.match(ui.text(), /Check unavailable/);
  ui.handlers.check = async () => compatible;
  ui.checkbox().props.onChange({ target: { checked: true } }); await ui.settle();
  assert.equal(ui.checkbox().props.disabled, false);
  assert.equal(ui.checkbox().props.checked, true);
  ui.handlers.save = async () => { throw { response: { status: 409, data: { error: "Active table changed" } } }; };
  ui.button("Save as new version").props.onClick(); await ui.settle();
  assert.match(ui.text(), /Active table changed/);
  assert.doesNotMatch(ui.text(), /and applied it/);
  assert.equal(ui.clears(), 0);
  assert.deepEqual(ui.calls.find(call => call.path === "/metadata-versions").body.document, document);
  ui.handlers.save = async body => ({ version: 2, document: body.document, applied: true });
  ui.button("Save as new version").props.onClick(); await ui.settle();
  const saves = ui.calls.filter(call => call.path === "/metadata-versions");
  assert.deepEqual(saves.map(call => call.body.apply_target), [{ timestamp: "dataset", metadata_version: 1 }, { timestamp: "dataset", metadata_version: 1 }]);
  assert.ok(saves.every(call => call.body.apply === true));
  assert.equal(ui.clears(), 1);
  assert.match(ui.text(), /Published metadata v2 and applied it to the current table/);
  assert.equal(ui.checkbox().props.checked, false);
});

test("raw draft changes invalidate checked apply and stale compatibility responses cannot enable it", async t => {
  const ui = await fixture(t);
  ui.checkbox().props.onChange({ target: { checked: true } }); await ui.settle();
  const changed = { ...document, sheets: document.sheets.map(sheet => ({ ...sheet, source_sheets: ["Renamed"] })) };
  ui.rawChange(changed); await ui.settle();
  assert.equal(ui.checkbox().props.checked, false);
  assert.equal(ui.checkbox().props.disabled, false);
  ui.rawChange(document); await ui.settle();
  assert.equal(ui.checkbox().props.disabled, false);
  ui.rawChange(changed); await ui.settle();
  let finish;
  ui.handlers.check = () => new Promise(resolve => { finish = resolve; });
  ui.checkbox().props.onChange({ target: { checked: true } }); ui.render();
  ui.rawChange(document); await ui.settle();
  finish(compatible); await ui.settle();
  assert.equal(ui.checkbox().props.disabled, false);
  assert.equal(ui.checkbox().props.checked, false);
  ui.button("Save as new version").props.onClick(); await ui.settle();
  assert.equal(ui.calls.find(call => call.path === "/metadata-versions").body.apply, false);
});


test("selecting apply checks automatically, blocks saving while pending and selects only compatible drafts", async t => {
  const ui = await fixture(t);
  let finish;
  ui.handlers.check = () => new Promise(resolve => { finish = resolve; });
  ui.checkbox().props.onChange({ target: { checked: true } }); ui.render();
  assert.equal(ui.checkbox().props.checked, false);
  assert.equal(ui.checkbox().props.disabled, true);
  assert.equal(ui.button("Save as new version").props.disabled, true);
  finish({ can_apply: false, reasons: ["Worksheet mappings changed; reimport required."] }); await ui.settle();
  assert.equal(ui.checkbox().props.checked, false);
  assert.equal(ui.checkbox().props.disabled, false);
  assert.match(ui.text(), /Worksheet mappings changed; reimport required/);
  ui.handlers.check = async () => { throw { response: { data: { error: "Check unavailable" } } }; };
  ui.checkbox().props.onChange({ target: { checked: true } }); await ui.settle();
  assert.equal(ui.checkbox().props.checked, false);
  assert.match(ui.text(), /Check unavailable/);
  ui.handlers.check = async () => compatible;
  ui.checkbox().props.onChange({ target: { checked: true } }); await ui.settle();
  assert.equal(ui.checkbox().props.checked, true);
  assert.equal(ui.button("Save as new version").props.disabled, false);
  ui.button("Save as new version").props.onClick(); await ui.settle();
  const save = ui.calls.find(call => call.path === "/metadata-versions");
  assert.equal(save.body.apply, true);
  assert.deepEqual(save.body.apply_target, { timestamp: "dataset", metadata_version: 1 });
});


test("reselecting apply always checks the current table again", async t => {
  const ui = await fixture(t);
  ui.checkbox().props.onChange({ target: { checked: true } }); await ui.settle();
  assert.equal(ui.checkbox().props.checked, true);
  ui.checkbox().props.onChange({ target: { checked: false } }); ui.render();
  assert.equal(ui.checkbox().props.checked, false);
  ui.handlers.check = async () => ({ can_apply: false, reasons: ["Active table changed."] });
  ui.checkbox().props.onChange({ target: { checked: true } }); await ui.settle();
  assert.equal(ui.calls.filter(call => call.path.endsWith("/check-apply")).length, 2);
  assert.equal(ui.checkbox().props.checked, false);
  assert.match(ui.text(), /Active table changed/);
});


test("live diagnostics count, highlight and reveal the exact collapsed field; edits clear stale errors", async t => {
  const ui = await fixture(t);
  const issue = { path: ["sheets", 0, "columns", 0, "name"], message: "Invalid column name" };
  ui.handlers.validate = async () => { throw { response: { data: { error: "Invalid definition", issues: [issue] } } }; };
  ui.rawChange({ ...document, sheets: [{ ...document.sheets[0], columns: [{ ...document.sheets[0].columns[0], name: "bad name" }] }] });
  await ui.settle();
  assert.match(ui.text(), /1 error/);
  assert.match(ui.text(), /sheets\[0\].columns\[0\].name/);
  ui.button("UI editor").props.onClick(); ui.render();

  class Element {}
  class Details extends Element { open = false; }
  globalThis.HTMLElement = Element;
  globalThis.HTMLDetailsElement = Details;
  globalThis.document = { activeElement: null, createElement: () => ({ remove() {} }) };
  t.after(() => { delete globalThis.HTMLElement; delete globalThis.HTMLDetailsElement; delete globalThis.document; });
  const group = new Details();
  const column = new Details(); column.parentElement = group;
  group.dataset = { path: JSON.stringify(["sheets", 0]) };
  column.dataset = { path: JSON.stringify(["sheets", 0, "columns", 0]) };
  const attributes = {};
  let focused = false;
  const control = {
    dataset: { field: JSON.stringify(["name"]) }, parentElement: column,
    closest: selector => selector === "[data-path]" ? column : { append() {} },
    setAttribute: (key, value) => { attributes[key] = value; },
    removeAttribute: key => { delete attributes[key]; },
    focus: () => { focused = true; }, scrollIntoView() {},
  };
  const section = nodes(ui.tree()).find(node => node.type === "section" && node.props.id === "metadata-side-editor");
  section.props.ref.current = { querySelectorAll: selector => selector === "[data-path]" ? [group, column] : selector === ".metadata-field-error" || selector === ".metadata-column" ? [] : [control] };
  ui.render();
  assert.equal(attributes["aria-invalid"], "true");
  assert.equal(column.dataset.errorCount, "1");
  assert.equal(group.dataset.errorCount, "1");
  nodes(ui.tree()).find(node => node.props?.className === "metadata-issue-link").props.onClick(); ui.render();
  assert.ok(group.open && column.open && focused);
  assert.equal(nodes(ui.tree()).find(node => node.props?.id === "metadata-side-editor").props.hidden, false);

  ui.handlers.validate = async body => ({ valid: true, resolved_document: body.document });
  ui.rawChange(document); ui.render();
  assert.match(ui.text(), /Checking JSON/);
  assert.doesNotMatch(ui.text(), /Invalid column name/);
  assert.equal(attributes["aria-invalid"], undefined);
  assert.equal(column.dataset.errorCount, undefined);
  await ui.settle();
  assert.match(ui.text(), /0 errors/);
});

test("unrenderable JSON reaches server validation and preserves its editable source", async t => {
  const ui = await fixture(t);
  ui.handlers.validate = async () => { throw { response: { data: { error: "Wrong shape", issues: [{ path: ["sheets"], message: "Expected array" }] } } }; };
  const malformed = { ...document, sheets: "not an array" };
  ui.rawChange(malformed); await ui.settle();
  assert.deepEqual(ui.calls.at(-1).body.document, malformed);
  assert.deepEqual(ui.rawDocument(), malformed);
  assert.match(ui.text(), /Expected array/);
  assert.equal(ui.button("Save as new version").props.disabled, true);
});

test("late validation failures cannot restore error locations for a newer draft", async t => {
  const ui = await fixture(t);
  let reject;
  ui.handlers.validate = () => new Promise((_, fail) => { reject = fail; });
  ui.rawChange({ ...document, importable: false }); await ui.settle();
  ui.handlers.validate = async body => ({ valid: true, resolved_document: body.document });
  ui.rawChange(document); await ui.settle();
  reject({ response: { data: { error: "Old failure", issues: [{ path: ["importable"], message: "Old failure" }] } } });
  await ui.settle();
  assert.match(ui.text(), /0 errors/);
  assert.doesNotMatch(ui.text(), /Old failure/);
});
