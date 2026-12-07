import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom",
});
after(() => server.close());
const { alternativeQueryParts } = await server.ssrLoadModule("/src/SearchApp/columnAlternativeHighlight.ts");

test("highlights only replaced column occurrences in compound queries, not literals or preexisting targets", () => {
  const original = "(cid = 'planar' OR planar = 'cid') AND cid = 'O''planar'";
  const query = "((planar = 'planar' OR planar = 'cid') AND planar = 'O''planar')";
  const parts = alternativeQueryParts(original, query, "cid", "planar");
  assert.equal(parts.map(part => part.text).join(""), query);
  assert.deepEqual(parts.filter(part => part.changed).map(part => part.text), ["planar", "planar"]);
  assert.deepEqual(parts.map(part => [part.text, part.changed]), [
    ["((", false], ["planar", true], [" = 'planar' OR planar = 'cid') AND ", false],
    ["planar", true], [" = 'O''planar')", false],
  ]);
});

test("ignores structure flags and preserves operators and quoted apostrophes", () => {
  const original = "cid SUBSTRUCTURE[bond_multiplicity=true,hetero_atoms=false,stereochemistry=false] 'C' OR note = 'cid''x'";
  const query = "(planar SUBSTRUCTURE[bonds] 'C' OR note = 'cid''x')";
  const parts = alternativeQueryParts(original, query, "cid", "planar");
  assert.deepEqual(parts.filter(part => part.changed).map(part => part.text), ["planar"]);
  assert.equal(parts.map(part => part.text).join(""), query);
});
