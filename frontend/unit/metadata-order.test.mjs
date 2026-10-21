import test from "node:test";
import assert from "node:assert/strict";
import { metadataViewApplies, orderMetadataColumns } from "../src/shared/metadataViews.mjs";

test("each view has its own numeric order and ties preserve source order", () => {
  const columns = [
    { column: "zeta", search: { apply: true, order: 10 }, show_in_results: { apply: true, order: 1 } },
    { column: "alpha", search: { apply: true, order: 2 }, show_in_results: { apply: true, order: 3 } },
    { column: "beta", search: { apply: true, order: 2 }, show_in_results: { apply: true, order: 2 } },
  ];
  const before = structuredClone(columns);
  assert.deepEqual(orderMetadataColumns(columns, "search").map(column => column.column), ["alpha", "beta", "zeta"]);
  assert.deepEqual(orderMetadataColumns(columns, "show_in_results").map(column => column.column), ["zeta", "beta", "alpha"]);
  assert.deepEqual(columns, before);
});

test("hidden overrides enabled views while false hidden retains explicit choices", () => {
  for (const name of ["search", "show_in_results", "show_on_chemical_page", "show_on_species_page"]) {
    assert.equal(metadataViewApplies({ hidden: true, [name]: { apply: true, order: 1 } }, name), false);
    assert.equal(metadataViewApplies({ hidden: false, [name]: { apply: true, order: 1 } }, name), true);
    assert.equal(metadataViewApplies({ [name]: { apply: false, order: 1 } }, name), false);
    assert.equal(metadataViewApplies({ [name]: true }, name), false);
  }
});
