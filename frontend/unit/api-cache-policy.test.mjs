import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom",
});
after(() => server.close());
const cache = await server.ssrLoadModule("/src/shared/apiCache.ts");
const { api } = await server.ssrLoadModule("/src/shared/api.ts");

test("structured metadata deployment ignores persisted legacy search and metadata responses", async () => {
  const originalStorage = globalThis.localStorage;
  const originalGet = api.get;
  const originalPost = api.post;
  const legacy = JSON.stringify({
    writtenAt: Date.now(), expiresAt: Date.now() + 60_000,
    data: { metadata: [{ column: "names", data_type: "text", domain: "chemical" }] },
  });
  const stored = new Map([
    ["fuco-api-cache:v2:metadata:66225340", JSON.stringify({ ...JSON.parse(legacy), key: "metadata" })],
    ["fuco-api-cache:v2:s:f212ba4c", JSON.stringify({ ...JSON.parse(legacy), key: "entity-groups-v1:names = 'x'" })],
  ]);
  const fresh = { metadata: [{ column: "names", data_type: "text" }], data: [{ names: "x" }], timestamp: "dataset", metadata_version: 1 };
  let metadataCalls = 0;
  let searchCalls = 0;
  try {
    await cache.clearApiCache();
    globalThis.localStorage = {
      getItem: key => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: key => stored.delete(key),
      key: index => [...stored.keys()][index] ?? null,
      get length() { return stored.size; },
    };
    api.get = async (_url, options) => {
      metadataCalls += 1;
      return options?.headers?.["If-None-Match"] === '"dataset:1"' ? { status: 304 } : { status: 200, data: fresh };
    };
    api.post = async () => { searchCalls += 1; return { status: 200, data: fresh }; };
    assert.deepEqual((await cache.cachedGet("/metadata")).data, fresh);
    assert.deepEqual((await cache.cachedSearch("names = 'x'")).data, fresh);
    await cache.cachedGet("/metadata");
    await cache.cachedSearch("names = 'x'");
    assert.equal(metadataCalls, 4, "metadata is conditionally revalidated before reusing search results");
    assert.equal(searchCalls, 1);
  } finally {
    await cache.clearApiCache();
    globalThis.localStorage = originalStorage;
    api.get = originalGet;
    api.post = originalPost;
  }
});

test("explicit public cache endpoints use exact keys while autocomplete stays memory-only", async () => {
  const originalGet = api.get;
  const calls = [];
  try {
    await cache.clearApiCache();
    api.get = async (url, options) => {
      calls.push([url, options?.params]);
      return { status: 200, data: { url, params: options?.params } };
    };

    await cache.cachedPublicConfig();
    await cache.cachedPublicConfig();
    await cache.cachedTaxon(1, "Angelica", "dataset-v1");
    await cache.cachedTaxon(1, "Angelica", "dataset-v1");
    await cache.cachedTaxon(1, "Angelica", "dataset-v2");
    await cache.cachedAutocomplete("/autocomplete", { value: "an", scope: "search" });
    await cache.cachedAutocomplete("/autocomplete", { scope: "search", value: "an" });
    // Delimiters in values must not collide with another parameter shape.
    await cache.cachedAutocomplete("/autocomplete", { value: "a&scope=other" });
    await cache.cachedAutocomplete("/autocomplete", { value: "a", scope: "other" });

    assert.deepEqual(calls, [
      ["/config", undefined],
      ["/taxa/1", { name: "Angelica" }],
      ["/taxa/1", { name: "Angelica" }],
      ["/autocomplete", { value: "an", scope: "search" }],
      ["/autocomplete", { value: "a&scope=other" }],
      ["/autocomplete", { value: "a", scope: "other" }],
    ]);
    const entries = await cache.listApiCache();
    assert.equal(entries.some(entry => entry.kind === "autocomplete" && entry.sources.includes("idb")), false);
  } finally {
    api.get = originalGet;
    await cache.clearApiCache();
  }
});

test("large Unicode comparison searches use POST with the query only in JSON", async () => {
  const originalPost = api.post;
  const originalGet = api.get;
  const calls = [];
  const query = `название = 'дягиль' AND ${"(names = 'x') OR ".repeat(2000)}names = 'y'`;
  try {
    await cache.clearApiCache();
    api.get = async () => ({ status: 200, data: { timestamp: "dataset", metadata_version: 1, metadata: [{ column: "names", data_type: "text" }] } });
    api.post = async (url, body, options) => {
      calls.push({ url, body, options });
      return { status: 200, data: { metadata: [], data: [{ id: "hit" }] } };
    };
    await cache.cachedSearch(query);
    await cache.cachedSearch(query);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/search");
    assert.deepEqual(calls[0].body, { q: query });
    assert.deepEqual(calls[0].options, {});
  } finally {
    api.post = originalPost;
    api.get = originalGet;
    await cache.clearApiCache();
  }
});

test("aborting one public-cache consumer never shares its request with another", async () => {
  const originalGet = api.get;
  const first = new AbortController();
  const second = new AbortController();
  const signals = [];
  let resolveSecond;
  try {
    await cache.clearApiCache();
    api.get = (_url, options) => new Promise((resolve, reject) => {
      signals.push(options?.signal);
      if (options?.signal === first.signal) {
        first.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      } else {
        resolveSecond = () => resolve({ status: 200, data: {} });
      }
    });
    const aborted = cache.cachedPublicConfig({ signal: first.signal });
    const live = cache.cachedPublicConfig({ signal: second.signal });
    for (let attempt = 0; signals.length < 2 && attempt < 10; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.deepEqual(signals, [first.signal, second.signal]);
    first.abort();
    resolveSecond();
    await assert.rejects(aborted, /aborted/);
    await live;
  } finally {
    api.get = originalGet;
    await cache.clearApiCache();
  }
});

test("taxon cache keys cannot outlive a changed active metadata timestamp", async () => {
  const originalGet = api.get;
  let calls = 0;
  try {
    await cache.clearApiCache();
    api.get = async () => ({ status: 200, data: { request: ++calls } });
    await cache.cachedTaxon(0, "cordifolium", "active-before");
    await cache.cachedTaxon(0, "cordifolium", "active-before");
    await cache.cachedTaxon(0, "cordifolium", "active-after");
    assert.equal(calls, 2);
  } finally {
    api.get = originalGet;
    await cache.clearApiCache();
  }
});

test("TaxonPage obtains its dataset identity fresh before reading a cached taxon", async () => {
  const page = await readFile(new URL("../src/TaxonPage/TaxonomyPage.tsx", import.meta.url), "utf8");
  assert.match(page, /api\.get<MetadataResponse>\("\/metadata", \{ params: \{ taxon_cache_key: Date\.now\(\) \} \}\)/);
  assert.match(page, /cachedTaxon\(rank, name, `\$\{data\.timestamp\}:\$\{data\.metadata_version \?\? 0\}`\)/);
});

test("metadata ETags preserve cached searches until another admin changes the active pin", async () => {
  const originalGet = api.get;
  const originalPost = api.post;
  let pin = 1;
  let searches = 0;
  const conditions = [];
  try {
    await cache.clearApiCache();
    api.get = async (_url, options) => {
      conditions.push(options?.headers?.["If-None-Match"]);
      return options?.headers?.["If-None-Match"] === `"dataset:${pin}"`
        ? { status: 304 }
        : { status: 200, data: { timestamp: "dataset", metadata_version: pin, metadata: [{ column: "names", data_type: "text" }] } };
    };
    api.post = async () => ({ status: 200, data: { data: [{ revision: pin, request: ++searches }] } });
    assert.equal((await cache.cachedSearch("same query")).data.data[0].revision, 1);
    await cache.cachedSearch("same query");
    assert.equal(searches, 1);
    pin = 2;
    assert.equal((await cache.cachedSearch("same query")).data.data[0].revision, 2);
    await cache.cachedSearch("same query");
    assert.equal(searches, 2);
    assert.deepEqual(conditions, [undefined, '"dataset:1"', '"dataset:1"', '"dataset:2"']);
  } finally {
    api.get = originalGet;
    api.post = originalPost;
    await cache.clearApiCache();
  }
});

test("clearing caches fences old searches without deleting a newer in-flight request", async () => {
  const originalGet = api.get;
  const originalPost = api.post;
  const pending = [];
  const settle = async count => {
    for (let attempt = 0; pending.length < count && attempt < 20; attempt++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(pending.length, count);
  };
  try {
    await cache.clearApiCache();
    api.get = async () => ({ status: 200, data: { timestamp: "dataset", metadata_version: 1, metadata: [{ column: "names", data_type: "text" }] } });
    api.post = () => new Promise(resolve => pending.push(resolve));
    const old = cache.cachedSearch("same query");
    await settle(1);
    await cache.clearApiCache();
    const fresh = cache.cachedSearch("same query");
    await settle(2);
    pending[0]({ status: 200, data: { data: [{ value: "old" }] } });
    await old;
    const coalesced = cache.cachedSearch("same query");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pending.length, 2);
    pending[1]({ status: 200, data: { data: [{ value: "new" }] } });
    assert.equal((await fresh).data.data[0].value, "new");
    assert.equal((await coalesced).data.data[0].value, "new");
    assert.equal((await cache.cachedSearch("same query")).data.data[0].value, "new");
  } finally {
    api.get = originalGet;
    api.post = originalPost;
    await cache.clearApiCache();
  }
});

test("a metadata 304 without a cached document retries without a conditional header", async () => {
  const originalGet = api.get;
  let calls = 0;
  const fresh = { timestamp: "dataset", metadata_version: 2, metadata: [{ column: "names", data_type: "text" }] };
  try {
    await cache.clearApiCache();
    api.get = async (_url, options) => {
      assert.equal(options?.headers?.["If-None-Match"], undefined);
      return ++calls === 1 ? { status: 304 } : { status: 200, data: fresh };
    };
    assert.deepEqual((await cache.cachedGet("/metadata")).data, fresh);
    assert.equal(calls, 2);
  } finally {
    api.get = originalGet;
    await cache.clearApiCache();
  }
});

test("page and About invalidation remove only their exact public resource", async () => {
  const originalGet = api.get;
  let calls = 0;
  try {
    await cache.clearApiCache();
    api.get = async (url) => ({ status: 200, data: `${url}:${++calls}` });
    await cache.cachedEditablePage("about");
    await cache.cachedEditablePage("about");
    await cache.invalidateCachedEditablePage("about");
    await cache.cachedEditablePage("about");
    await cache.cachedAboutPages();
    await cache.invalidateCachedAboutPages();
    await cache.cachedAboutPages();
    assert.equal(calls, 4);
  } finally {
    api.get = originalGet;
    await cache.clearApiCache();
  }
});

test("empty searches fetch optional chemical alternatives without persisting stale empty results", async () => {
  const originalGet = api.get;
  const originalPost = api.post;
  let calls = 0;
  const response = { metadata: [], data: [], chemical_alternatives: { families: [{ planar_id: "fuco0179" }] } };
  try {
    await cache.clearApiCache();
    api.get = async () => ({ status: 200, data: { timestamp: "dataset", metadata_version: 1, metadata: [] } });
    api.post = async () => { calls += 1; return { status: 200, data: response }; };
    assert.deepEqual((await cache.cachedSearch("CAS = '2430018-74-7'")).data, response);
    assert.deepEqual((await cache.cachedSearch("CAS = '2430018-74-7'")).data, response);
    assert.equal(calls, 2);
  } finally {
    api.get = originalGet;
    api.post = originalPost;
    await cache.clearApiCache();
  }
});
