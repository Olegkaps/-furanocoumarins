import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom",
  esbuild: { jsx: "automatic" },
});
after(() => server.close());
const { createPageStatusLoader, chemicalPageNames, hasSavedChemicalPage } = await server.ssrLoadModule("/src/features/editable-page/pageStatus.ts");
const { ChemicalPageLink } = await server.ssrLoadModule("/src/features/editable-page/ChemicalPageLink.tsx");

test("mounted links share one status request with original case-sensitive SMILES", async () => {
  const requests = [];
  const load = createPageStatusLoader(async (names) => {
    requests.push(names);
    return { "chemical:42": true, "C/C=C\\C": false };
  });
  const [first, second] = await Promise.all([
    load(chemicalPageNames("42", "C/C=C\\C")),
    load(chemicalPageNames("42", "C/C=C\\C")),
  ]);
  assert.deepEqual(requests, [["chemical:42", "C/C=C\\C"]]);
  assert.equal(first, second);
  assert.equal(hasSavedChemicalPage(first, "42", "C/C=C\\C"), true);
});

test("legacy page fallback and missing mappings match chemical editable pages", () => {
  assert.equal(hasSavedChemicalPage({ "chemical:42": false, CCC: true }, "42", "CCC"), true);
  assert.equal(hasSavedChemicalPage({ "chemical:42": true, CCC: false }, "42", "CCC"), true);
  assert.equal(hasSavedChemicalPage({ "chemical:42": false, CCC: false }, "42", "CCC"), false);
  assert.equal(hasSavedChemicalPage({ CCC: true }, null, "CCC"), true);
});

test("failed status batches reject without poisoning later requests", async () => {
  let fail = true;
  const load = createPageStatusLoader(async () => {
    if (fail) throw new Error("database unavailable");
    return { "chemical:42": false };
  });
  const failed = await Promise.allSettled([load(["chemical:42"]), load(["CCC"])]);
  assert.deepEqual(failed.map((result) => result.status), ["rejected", "rejected"]);
  fail = false;
  assert.deepEqual(await load(["chemical:42"]), { "chemical:42": false });
});

test("chemical links remain navigable while status is unknown", () => {
  for (const [props, href] of [
    [{ id: "42", smiles: "CCC" }, "/chemical/42"],
    [{ smiles: "C/C=C\\C" }, "/page?smiles=C%2FC%3DC%5CC"],
  ]) {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ChemicalPageLink, props, "Chemical")));
    assert.ok(html.includes(`href="${href}"`));
    assert.ok(html.includes('data-page-status="unknown"'));
  }
});
