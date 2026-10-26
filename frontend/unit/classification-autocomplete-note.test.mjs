import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom",
  esbuild: { jsx: "automatic" },
});
after(() => server.close());
const { SearchForm } = await server.ssrLoadModule("/src/SearchApp/SearchApp.tsx");
const { PublicConfigContext } = await server.ssrLoadModule("/src/shared/publicConfig.ts");

test("guided search omits the generated note even when deployment configuration supplies it", () => {
  const configured = renderToStaticMarkup(createElement(PublicConfigContext.Provider,
    { value: { classification_autocomplete_hint: "Configured current-rank note" } },
    createElement(SearchForm, { metadataColumns: [
      { column: "genus", data_type: "text", domain: "species", classification: { level: 1 }, search: { apply: true, order: 1 } }, { column: "species", data_type: "text", domain: "species", classification: { level: 0 }, search: { apply: true, order: 2 } },
    ], fetchSuggestions: async () => [], onSearch() {} })));
  assert.match(configured, /aria-label="species \+ genus"/);
  assert.doesNotMatch(configured, /Configured current-rank note|Generated from the genus and species columns|generated-classification|unified-search__generated-note/);
});
