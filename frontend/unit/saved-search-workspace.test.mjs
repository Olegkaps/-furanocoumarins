import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: "custom",
  esbuild: { jsx: "automatic" },
  plugins: [{
    name: "saved-search-lifecycle",
    resolveId(id) { if (id.startsWith("virtual:saved-search-")) return id; },
    load(id) {
      if (id === "virtual:saved-search-react") return `
        export * from "react";
        export const effects = [];
        export const updates = [];
        let states = [], refs = [], stateCursor = 0, refCursor = 0;
        export const resetHooks = () => { states = []; refs = []; updates.length = 0; beginRender(); };
        export const beginRender = () => { stateCursor = 0; refCursor = 0; effects.length = 0; };
        export const useState = initial => {
          const index = stateCursor++;
          if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
          return [states[index], value => {
            states[index] = typeof value === "function" ? value(states[index]) : value;
            updates.push({ index, value: states[index] });
          }];
        };
        export const useRef = initial => {
          const index = refCursor++;
          if (!(index in refs)) refs[index] = { current: initial };
          return refs[index];
        };
        export const useEffect = callback => effects.push(callback);
        export const useCallback = callback => callback;
        export const useMemo = callback => callback();
      `;
      if (id === "virtual:saved-search-router") return `
        export * from "react-router-dom";
        export const navigations = [];
        let location, params;
        export const setRoute = (pathname, search, state = null, key = "route") => {
          location = { pathname, search, state, key };
          params = new URLSearchParams(search);
        };
        export const useLocation = () => location;
        export const useSearchParams = () => [params, (next, options) => navigations.push({ to: next, options, searchParams: true })];
        export const useNavigate = () => (to, options) => navigations.push({ to, options });
      `;
      if (id === "virtual:saved-search-api") return `
        export const calls = [];
        export const pending = [];
        export const resetAPI = () => { calls.length = 0; pending.length = 0; };
        export const api = {
          post(path, body) {
            calls.push({ path, body });
            return new Promise((resolve, reject) => pending.push({ resolve, reject }));
          },
          get() { throw new Error("unexpected saved-search GET"); },
        };
      `;
    },
    transform(code, id) {
      if (!id.includes("/SavedSearchWorkspace.tsx?lifecycle-test")) return;
      return code
        .replace('from "react"', 'from "virtual:saved-search-react"')
        .replace('from "react-router-dom"', 'from "virtual:saved-search-router"')
        .replace('from "../shared/api"', 'from "virtual:saved-search-api"');
    },
  }],
});
after(() => server.close());

const saved = await server.ssrLoadModule("/src/SearchApp/SavedSearchWorkspace.tsx");
const { api } = await server.ssrLoadModule("/src/shared/api.ts");
const lifecycle = await server.ssrLoadModule("/src/SearchApp/SavedSearchWorkspace.tsx?lifecycle-test");
const lifecycleHooks = await server.ssrLoadModule("virtual:saved-search-react");
const lifecycleRouter = await server.ssrLoadModule("virtual:saved-search-router");
const lifecycleAPI = await server.ssrLoadModule("virtual:saved-search-api");

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

function renderLifecycle(pathname, search, state = null, key = "route") {
  lifecycleHooks.beginRender();
  lifecycleRouter.setRoute(pathname, search, state, key);
  return lifecycle.SavedSearchWorkspace({ path: pathname, children: "legacy results" });
}

function runLifecycleEffects() {
  return lifecycleHooks.effects.map(effect => effect());
}

test("saved search state round-trips Unicode and every opaque table/tree option except its ID", () => {
  const params = new URLSearchParams();
  params.set("query", "название = 'дягиль лекарственный'");
  params.set("cmp", JSON.stringify(["names = 'Psoralen'", "род = 'Дудник'"]));
  params.set("cmp_hidden", JSON.stringify(["names = 'Psoralen'"]));
  params.set("cmp_minus", JSON.stringify(["род = 'Дудник'"]));
  params.set("tag", "accepted");
  params.set("from", "1");
  params.set("to", "7");
  params.set("count", "articles");
  params.set("chemical_identity", "all");
  params.set("future_option", "opaque value");
  params.set("s", "old-id");

  const restored = new URLSearchParams(saved.serializeSavedSearchParams(params));
  assert.equal(restored.get("s"), null);
  for (const [key, value] of params) {
    if (key !== "s") assert.equal(restored.get(key), value);
  }
});

test("saved search parsing accepts only local table/tree destinations", () => {
  const record = saved.parseSavedSearch({
    id: "AbC_-123",
    path: "/tree",
    search: "?query=род+%3D+%27Дудник%27",
    expires_at: "2026-10-13T00:00:00Z",
  });
  assert.equal(new URLSearchParams(record.search).get("query"), "род = 'Дудник'");
  assert.throws(() => saved.parseSavedSearch({ ...record, path: "https://evil.example/" }), /invalid destination/);
});

test("a resolved record is renderable only while its ID matches the current route", () => {
  const record = saved.parseSavedSearch({
    id: "saved-a",
    path: "/table",
    search: "?query=old",
    expires_at: "2099-01-01T00:00:00Z",
  });
  assert.equal(saved.currentSavedSearch("saved-a", record), record);
  assert.equal(saved.currentSavedSearch("saved-b", record), null, "route B must show loading/error, never A's children");
  assert.equal(saved.currentSavedSearch("", record), null);
});

test("expired or unknown saved searches have a clear 404 recovery message", () => {
  assert.equal(
    saved.savedSearchLoadError({ response: { status: 404, data: { error: "not found" } } }),
    "This saved search does not exist or has expired.",
  );
});

test("persistence failure falls back to the complete executable legacy state with a warning", () => {
  const params = new URLSearchParams();
  params.set("query", "род = 'Борщевик'");
  params.set("cmp", JSON.stringify(["names = 'Psoralen'"]));
  params.set("cmp_hidden", JSON.stringify(["names = 'Psoralen'"]));
  params.set("tag", "accepted");
  params.set("count", "articles");
  params.set("chemical_identity", "all");
  params.set("s", "stale-id");

  const fallback = saved.savedSearchFallback("/table", params, { resultTable: { countMode: "articles" } });
  const restored = new URLSearchParams(fallback.to.search);
  assert.equal(fallback.to.pathname, "/table");
  assert.equal(restored.get("s"), null);
  assert.equal(restored.get("query"), "род = 'Борщевик'");
  assert.equal(restored.get("cmp_hidden"), JSON.stringify(["names = 'Psoralen'"]));
  assert.equal(restored.get("chemical_identity"), "all");
  assert.deepEqual(fallback.state.resultTable, { countMode: "articles" });
  assert.match(fallback.state.savedSearchWarning, /results are available.*short link could not be saved/i);
});

test("creating a guided search posts the complete Unicode query and returns a canonical short snapshot", async () => {
  const originalPost = api.post;
  const calls = [];
  try {
    api.post = async (path, body) => {
      calls.push({ path, body });
      return { status: 201, data: { id: "short_1", expires_at: "2099-01-01T00:00:00Z" } };
    };
    const params = new URLSearchParams({ query: "род = 'Дудник'", cmp_hidden: "[]" });
    const record = await saved.createSavedSearch("/table", params);
    assert.deepEqual(calls, [{ path: "/saved-searches", body: { path: "/table", search: `?${params}` } }]);
    assert.deepEqual(record, { id: "short_1", path: "/table", search: `?${params}`, expires_at: "2099-01-01T00:00:00Z" });
  } finally {
    api.post = originalPost;
  }
});

test("opening a legacy results URL renders immediately and replaces it with one complete short link", async () => {
  lifecycleHooks.resetHooks();
  lifecycleAPI.resetAPI();
  lifecycleRouter.navigations.length = 0;
  const state = { resultTable: { countMode: "articles" }, unrelated: "kept" };
  const search = `?query=${encodeURIComponent("род = 'Дудник'")}&cmp=${encodeURIComponent('["names = \'Psoralen\'"]')}&chemical_identity=all`;
  const canonicalSearch = `?${new URLSearchParams(search)}`;

  const rendered = renderLifecycle("/table", search, state, "legacy-a");
  const cleanups = runLifecycleEffects();
  assert.equal(rendered.props.children.at(-1), "legacy results", "legacy results stay rendered while persistence is pending");
  assert.deepEqual(lifecycleAPI.calls, [{
    path: "/saved-searches",
    body: { path: "/table", search: canonicalSearch },
  }]);

  // React Strict Mode repeats effect setup. It must attach to the same request,
  // not POST the legacy location twice or discard the eventual result.
  cleanups[0]?.();
  runLifecycleEffects();
  assert.equal(lifecycleAPI.calls.length, 1);
  lifecycleAPI.pending[0].resolve({ data: { id: "short-legacy", expires_at: "2099-01-01T00:00:00Z" } });
  await flushPromises();

  assert.equal(lifecycleRouter.navigations.length, 1);
  assert.deepEqual(lifecycleRouter.navigations[0], {
    to: { pathname: "/table", search: "?s=short-legacy" },
    options: {
      replace: true,
      state: {
        ...state,
        savedSearch: {
          id: "short-legacy",
          path: "/table",
          search: canonicalSearch,
          expires_at: "2099-01-01T00:00:00Z",
        },
      },
    },
  });
});

test("a failed automatic legacy save warns once and does not retry that fallback URL", async () => {
  lifecycleHooks.resetHooks();
  lifecycleAPI.resetAPI();
  lifecycleRouter.navigations.length = 0;
  const search = "?query=names+%3D+%27Psoralen%27&count=articles";

  renderLifecycle("/tree", search, { tree: { expanded: true } }, "legacy-failure");
  runLifecycleEffects();
  lifecycleAPI.pending[0].reject(new Error("capacity unavailable"));
  await flushPromises();

  const fallback = lifecycleRouter.navigations[0];
  assert.deepEqual(fallback.to, { pathname: "/tree", search });
  assert.equal(fallback.options.replace, true);
  assert.match(fallback.options.state.savedSearchWarning, /durable short link could not be saved/i);

  renderLifecycle("/tree", search, fallback.options.state, "legacy-failure-warning");
  runLifecycleEffects();
  assert.equal(lifecycleAPI.calls.length, 1, "the warning marks this legacy fallback as already attempted");
});

test("a pending automatic conversion cannot overwrite an edit or later navigation", async () => {
  lifecycleHooks.resetHooks();
  lifecycleAPI.resetAPI();
  lifecycleRouter.navigations.length = 0;

  renderLifecycle("/table", "?query=old", null, "legacy-old");
  const cleanups = runLifecycleEffects();
  cleanups[0]?.();
  renderLifecycle("/table", "?query=new&cmp=%5B%22second%22%5D", { edited: true }, "legacy-new");
  runLifecycleEffects();
  assert.equal(lifecycleAPI.calls.length, 2);

  lifecycleAPI.pending[0].resolve({ data: { id: "stale", expires_at: "2099-01-01T00:00:00Z" } });
  await flushPromises();
  assert.equal(lifecycleRouter.navigations.length, 0, "the old request cannot replace the edited URL");

  lifecycleAPI.pending[1].resolve({ data: { id: "current", expires_at: "2099-01-01T00:00:00Z" } });
  await flushPromises();
  assert.equal(lifecycleRouter.navigations.length, 1);
  assert.equal(lifecycleRouter.navigations[0].to.search, "?s=current");
  assert.equal(lifecycleRouter.navigations[0].options.state.edited, true);

  lifecycleRouter.navigations.length = 0;
  lifecycleHooks.resetHooks();
  lifecycleAPI.resetAPI();
  renderLifecycle("/table", "?query=back", null, "legacy-back");
  const unmount = runLifecycleEffects()[0];
  unmount?.();
  lifecycleAPI.pending[0].resolve({ data: { id: "after-back", expires_at: "2099-01-01T00:00:00Z" } });
  await flushPromises();
  assert.equal(lifecycleRouter.navigations.length, 0, "unmounting for Back/new navigation invalidates the request");
});

test("automatic conversion skips empty workspaces, absent queries, existing IDs, and warned fallbacks", () => {
  assert.equal(lifecycle.shouldSaveLegacySearch("", new URLSearchParams("query=ok"), ""), true);
  assert.equal(lifecycle.shouldSaveLegacySearch("", new URLSearchParams(), ""), false);
  assert.equal(lifecycle.shouldSaveLegacySearch("", new URLSearchParams("query=+++"), ""), false);
  assert.equal(lifecycle.shouldSaveLegacySearch("already-saved", new URLSearchParams("query=ok"), ""), false);
  assert.equal(lifecycle.shouldSaveLegacySearch("", new URLSearchParams("query=ok"), "previous failure"), false);
});

test("following an alternative from a resolved short search preserves options and navigates to the new saved query", async () => {
  lifecycleHooks.resetHooks();
  lifecycleAPI.resetAPI();
  lifecycleRouter.navigations.length = 0;
  const previous = { id: "old", path: "/table", search: "?query=cid%3D%27111%27&tag=accepted&chemical_identity=all", expires_at: "2099-01-01T00:00:00Z" };
  const rendered = renderLifecycle("/table", "?s=old", { savedSearch: previous }, "saved-old");
  runLifecycleEffects();
  const alternative = new URLSearchParams(rendered.props.value.params);
  alternative.set("query", "planar = '111'");
  rendered.props.value.navigate("/table", alternative);
  const body = lifecycleAPI.calls[0].body;
  const params = new URLSearchParams(body.search);
  assert.equal(params.get("query"), "planar = '111'");
  assert.equal(params.get("tag"), "accepted");
  assert.equal(params.get("chemical_identity"), "all");
  renderLifecycle("/table", "?s=old", { savedSearch: previous }, "saved-old");
  runLifecycleEffects();
  lifecycleAPI.pending[0].resolve({ data: { id: "new", expires_at: "2099-01-01T00:00:00Z" } });
  await flushPromises();
  assert.equal(lifecycleRouter.navigations[0]?.to.search, "?s=new");
  const updated = renderLifecycle("/table", "?s=new", null, "saved-new");
  runLifecycleEffects();
  assert.equal(updated.props.value.params.get("query"), "planar = '111'");
  assert.equal(updated.props.value.params.get("tag"), "accepted");
  assert.equal(updated.props.value.params.get("chemical_identity"), "all");
});
