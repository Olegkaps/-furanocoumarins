import test from "node:test";
import assert from "node:assert/strict";
import { selectTreeTaxonomy, canShowPhylogeneticTree } from "../src/SearchApp/treeTaxonomy.mjs";

const column = (name, options) => ({ column: name, name, data_type: "text", domain: "species", ...options });
const names = result => result.columns.map(item => item.column);

test("tree availability counts distinct paths across visible responses and selected taxonomy", () => {
  const metadata = [column("species", { classification: { level: 0 } }), column("accepted", { classification: { level: 0, tag: "accepted" } })];
  const first = { metadata, data: [{ species: "a", accepted: "same" }] };
  const second = { metadata, data: [{ species: "b", accepted: "same" }] };
  const series = [{ response: first }, { response: second }];
  assert.equal(canShowPhylogeneticTree(first), false);
  assert.equal(canShowPhylogeneticTree(first, series), true);
  assert.equal(canShowPhylogeneticTree(first, series, "accepted"), false);
  assert.equal(canShowPhylogeneticTree({ metadata, data: [] }, series), true);
  assert.equal(canShowPhylogeneticTree(first, [{ response: first }, { response: first }]), false);
  assert.equal(canShowPhylogeneticTree({}), false);
  assert.equal(canShowPhylogeneticTree({ metadata: [], data: [{ a: 1 }, { a: 2 }] }), false);
  assert.equal(canShowPhylogeneticTree({ metadata, data: [{}, { species: "" }] }), false);
  assert.equal(
    canShowPhylogeneticTree({ metadata, data: [{ species: "\t " }, { species: "\u00a0" }] }),
    false,
    "whitespace-only ranks are the same unnamed clade",
  );
  assert.equal(
    canShowPhylogeneticTree({ metadata, data: [{ species: "NoValue" }, { species: " " }] }),
    false,
    "the API missing-value marker is the same unnamed clade",
  );
});

test("tree ranks run broadest to narrowest independently of metadata column order", () => {
  const metadata = [
    column("species", { classification: { level: 0 } }),
    column("tribe", { classification: { level: 3 } }),
    column("family", { classification: { level: 10 } }),
    column("genus", { classification: { level: 1 } }),
    column("subfamily", { classification: { level: 6 }, default_column: "family" }),
  ];
  const before = structuredClone(metadata);
  assert.deepEqual(names(selectTreeTaxonomy(metadata)), ["family", "subfamily", "tribe", "genus", "species"]);
  assert.deepEqual(names(selectTreeTaxonomy([...metadata].reverse())), ["family", "subfamily", "tribe", "genus", "species"]);
  assert.deepEqual(metadata, before, "must not reorder shared response metadata");
});

test("selected taxonomy overrides exactly its rank regardless of input adjacency", () => {
  const metadata = [
    column("accepted_genus", { classification: { level: 1, tag: "accepted" } }),
    column("original_species", { classification: { level: 0 } }),
    column("pimenov_tribe", { classification: { level: 3, tag: "pimenov" } }),
    column("family", { classification: { level: 7 } }),
    column("original_genus", { classification: { level: 1 } }),
    column("accepted_species", { classification: { level: 0, tag: "accepted" } }),
  ];
  for (const input of [metadata, [...metadata].reverse()]) {
    assert.deepEqual(names(selectTreeTaxonomy(input, "accepted")), ["family", "accepted_genus", "accepted_species"]);
    assert.deepEqual(names(selectTreeTaxonomy(input)), ["family", "original_genus", "original_species"]);
    assert.deepEqual(names(selectTreeTaxonomy(input, "pimenov")), ["family", "pimenov_tribe", "original_genus", "original_species"]);
  }
  assert.deepEqual(selectTreeTaxonomy(metadata).tags, ["accepted", "original", "pimenov"]);
});

test("missing source falls back to original and ignores unrelated columns", () => {
  const metadata = [
    column("species", { classification: { level: 0, tag: "original" } }),
    column("not_taxonomy", { link_template: "https://example.test/clas[8]/%s" }),
    column("chemical", { domain: "chemical", smiles: true }),
  ];
  assert.deepEqual(names(selectTreeTaxonomy(metadata, "missing")), ["species"]);
  assert.deepEqual(selectTreeTaxonomy([], "missing"), { columns: [], tags: ["missing", "original"] });
});
