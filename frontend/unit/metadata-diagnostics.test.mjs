import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom" });
after(() => server.close());
const { jsonSourceRanges, issueRange, syntaxIssue } = await server.ssrLoadModule("/src/Admin/metadataDiagnostics.ts");

test("JSON paths map escaped keys, Cyrillic strings, arrays and numeric values to exact source ranges", () => {
  const raw = '{\n  "a\\u0062": [{"name": "вид \\"цитата\\"", "rank": -1.2e3}],\n  "empty": []\n}';
  const ranges = jsonSourceRanges(raw);
  const name = issueRange(raw, { path: ["ab", 0, "name"] }, ranges);
  assert.equal(JSON.parse(raw.slice(name.start, name.end)), 'вид "цитата"');
  assert.equal(name.line, 2);
  assert.equal(name.column, raw.split("\n")[1].indexOf('"вид') + 1);
  const rank = issueRange(raw, { path: ["ab", 0, "rank"] }, ranges);
  assert.equal(raw.slice(rank.start, rank.end), "-1.2e3");
  const absent = issueRange(raw, { path: ["ab", 0, "missing"] }, ranges);
  assert.equal(JSON.parse(raw.slice(absent.start, absent.end)).name, 'вид "цитата"');
});

test("syntax diagnostics preserve invalid text and point to the JSON parser's failing character", () => {
  const raw = '{"sheets": [}';
  let issue;
  try { JSON.parse(raw); } catch (error) { issue = syntaxIssue(raw, error); }
  const range = issueRange(raw, issue);
  assert.equal(raw.slice(range.start, range.end), "}");
  assert.equal(jsonSourceRanges(raw).size, 0);
});
