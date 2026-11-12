import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom", esbuild: { jsx: "automatic" },
  plugins: [{ name: "molecule-lifecycle", enforce: "pre", transform(code, id) {
    if (id.endsWith("/shared/ui/MoleculeDepiction.tsx")) return code.replace('from "react"', 'from "virtual:molecule-hooks"').replace('import("smiles-drawer")', 'Promise.resolve({ default: globalThis.__moleculeRenderer })');
  }, resolveId(id) {
    if (id === "virtual:molecule-hooks") return "\0molecule-hooks";
  }, load(id) {
    if (id === "\0molecule-hooks") return `export const useState=(...a)=>globalThis.__moleculeHooks.useState(...a); export const useEffect=(...a)=>globalThis.__moleculeHooks.useEffect(...a); export const useRef=(...a)=>globalThis.__moleculeHooks.useRef(...a);`;
  } }],
});
after(() => server.close());
const { MoleculeDepiction } = await server.ssrLoadModule("/src/shared/ui/MoleculeDepiction.tsx");
const tick = () => new Promise(resolve => setImmediate(resolve));
const nodes = node => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];

function mount(initial) {
  const cells = [], draws = [], parsed = [], observers = [], pending = [];
  let cursor = 0, effects = [], tree, props = initial;
  const target = { replaceChildren() { draws.length = 0; } };
  const previousObserver = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
    reveal() { this.callback([{ isIntersecting: true }]); }
  };
  globalThis.__moleculeHooks = {
    useState(initial) {
      const at = cursor++;
      cells[at] ??= { value: initial };
      return [cells[at].value, value => { cells[at].value = value; }];
    },
    useRef() { const at = cursor++; cells[at] ??= { current: target }; return cells[at]; },
    useEffect(effect, deps) {
      const at = cursor++, previous = cells[at];
      if (!previous || deps.some((value, index) => value !== previous.deps[index])) {
        cells[at] = { deps };
        effects.push(() => { previous?.cleanup?.(); cells[at].cleanup = effect(); });
      }
    },
  };
  const renderer = globalThis.__moleculeRenderer = {
    parse(smiles, success, failure) { parsed.push(smiles); pending.push({ smiles, success, failure }); },
    draw(options, smiles) { draws.push({ options, smiles }); },
    SvgDrawer: class {
      constructor(options) { this.options = options; }
      draw(...args) { globalThis.__moleculeRenderer.draw(this.options, ...args); }
    },
  };
  const render = (next = props) => {
    props = next; cursor = 0; tree = MoleculeDepiction(props);
    const queued = effects; effects = []; queued.forEach(effect => effect());
    return tree;
  };
  render();
  return {
    render, parsed, pending, draws, observers, renderer,
    text: () => nodes(tree).filter(node => node.type === "code").map(node => node.props.children),
    close() { cells.forEach(cell => cell.cleanup?.()); globalThis.IntersectionObserver = previousObserver; },
  };
}

test("full views redraw exact stereochemical SMILES on navigation and ignore stale parse callbacks", async () => {
  const first = "N[C@@H](C)C(=O)O", second = "C/C=C\\C";
  const view = mount({ smiles: first });
  try {
    await tick();
    const stale = view.pending.shift();
    view.render({ smiles: second });
    await tick();
    stale.success(first);
    stale.failure();
    assert.deepEqual(view.draws, []);
    view.pending.shift().success(second);
    const tree = view.render();
    assert.equal(tree.props.role, "img");
    assert.deepEqual(view.parsed, [first, second]);
    assert.equal(view.draws[0].smiles, second);
    assert.equal(view.draws[0].options.isomeric, true);
    assert.equal(view.observers.length, 0);
    view.render();
    await tick();
    assert.equal(view.draws.length, 1);
  } finally { view.close(); }
});

test("thumbnail drawing is lazy, bounded, and retains exact oversized SMILES", async () => {
  const view = mount({ smiles: "CCO", thumbnail: true });
  try {
    await tick();
    assert.deepEqual(view.parsed, []);
    view.observers[0].reveal();
    await tick();
    assert.deepEqual(view.parsed, ["CCO"]);
    const oversized = "C".repeat(129);
    view.render({ smiles: oversized, thumbnail: true });
    await tick();
    assert.deepEqual(view.text(), [oversized]);
    assert.equal(view.observers.length, 1);
    assert.ok(view.observers[0].disconnected);
    const tooLong = "[13C]".repeat(210);
    view.render({ smiles: tooLong, thumbnail: true });
    assert.deepEqual(view.text(), [tooLong]);
    assert.equal(view.parsed.length, 1);
  } finally { view.close(); }
});

test("full large molecules reach the renderer, and drawing failure preserves exact raw text", async () => {
  const smiles = "C".repeat(1100);
  const view = mount({ smiles });
  try {
    view.renderer.parse = (value, success) => { view.parsed.push(value); success(value); };
    view.renderer.draw = () => { throw new Error("layout failed"); };
    await tick();
    view.render();
    assert.deepEqual(view.parsed, [smiles]);
    assert.deepEqual(view.text(), [smiles]);
    assert.equal(view.render().props.role, undefined);
    assert.ok(nodes(view.render()).some(node => node.props?.children === "Preview unavailable"));
  } finally { view.close(); }
});

test("unmount prevents a pending parse from drawing", async () => {
  const view = mount({ smiles: "CC" });
  await tick();
  const pending = view.pending.shift();
  view.close();
  pending.success("CC");
  assert.deepEqual(view.draws, []);
});

test("all depiction views use the shared local renderer without a CDN or polling", () => {
  const source = path => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.doesNotMatch(source("../index.html"), /smiles-drawer|setTimeout|drawSMILES/);
  for (const path of ["../src/SearchApp/DataMeta.tsx", "../src/SubstancePage/SubstancePage.tsx", "../src/Admin/MetadataPreview.tsx", "../src/SearchApp/MoleculePreview.tsx"]) {
    assert.match(source(path), /MoleculeDepiction/);
    assert.doesNotMatch(source(path), /<canvas|window.*SmilesDrawer/);
  }
});


test("result copy control passes the original stereochemical SMILES to the clipboard", async () => {
  const { default: DataMeta } = await server.ssrLoadModule("/src/SearchApp/DataMeta.tsx");
  const smiles = "N[C@@H](C)C(=O)O.C/C=C\\C";
  const cell = new DataMeta("smiles", "smiles", "SMILES", "", "", "chemical").render_smiles(smiles);
  const block = cell.type(cell.props);
  const button = nodes(block).find(node => node.type === "button");
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const copied = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async value => { copied.push(value); } } } });
  try {
    let prevented = false, stopped = false;
    button.props.onClick({ preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
    await tick();
    assert.deepEqual(copied, [smiles]);
    assert.ok(prevented && stopped);
    assert.ok(nodes(block).some(node => node.props?.smiles === smiles));
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  }
});
