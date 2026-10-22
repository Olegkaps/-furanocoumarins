import test from "node:test";
import assert from "node:assert/strict";
import { metadataViewApplies, orderMetadataColumns } from "../src/shared/metadataViews.mjs";
import { buildMetadataPreview, reorderPreviewColumns } from "../src/Admin/metadataPreviewModel.mjs";
import { defaultMetadataViews } from "../src/shared/metadataViews.mjs";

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

for (const view of ["search", "show_in_results", "show_on_chemical_page", "show_on_species_page"]) {
  test(`preview reorder updates ${view} independently and keeps shared columns consistent`, () => {
    const column = (name, order, extra = {}) => ({ name, data_type: "text", ...defaultMetadataViews(9), [view]: { apply: true, order }, ...extra });
    const shared = column("shared", 2, { domain: "chemical" });
    const draft = { schema_version: 2, importable: true, sheets: [
      { name: "main", source_sheets: ["Main"], columns: [column("first", 1), shared, column("disabled", 18, { [view]: { apply: false, order: 18 } }), column("hidden", 3, { hidden: true }), column("last", 5)] },
      { name: "structures", source_sheets: ["Chemicals"], columns: [{ ...shared, primary_key: true }, column("other", 4)] },
      { name: "unrelated", source_sheets: ["Unrelated"], columns: [column("unrelated_first", 6), column("unrelated_last", 7)] },
    ] };
    const before = structuredClone(draft);
    const peers = [draft.sheets[0].columns[0], shared, draft.sheets[0].columns[4]];
    const next = reorderPreviewColumns(draft, view, peers, 2, 0);
    const ordered = sheet => orderMetadataColumns(sheet.columns.filter(c => c[view].apply), view).map(c => c.name);
    assert.deepEqual(ordered(next.sheets[0]), ["last", "first", "hidden", "shared"]);
    assert.deepEqual(ordered(next.sheets[1]), ["other", "shared"]);
    assert.deepEqual(ordered(next.sheets[2]), ordered(before.sheets[2]));
    assert.deepEqual(next.sheets[0].columns[1][view], next.sheets[1].columns[0][view]);
    assert.deepEqual(next.sheets[0].columns[2], before.sheets[0].columns[2]);
    assert.equal(next.sheets[0].columns[3].hidden, true);
    for (let si = 0; si < next.sheets.length; si++) for (let ci = 0; ci < next.sheets[si].columns.length; ci++) {
      const { [view]: changed, ...rest } = next.sheets[si].columns[ci];
      const { [view]: original, ...originalRest } = before.sheets[si].columns[ci];
      assert.equal(changed.apply, original.apply);
      assert.deepEqual(rest, originalRest);
    }
    const all = [...new Map(next.sheets.flatMap(s => s.columns).filter(c => c[view].apply).map(c => [c.name, c[view].order])).values()].sort((a, b) => a - b);
    assert.deepEqual(all, [1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(draft, before);
    const restored = reorderPreviewColumns(next, view, [peers[2], peers[0], peers[1]], 0, 2);
    assert.deepEqual(ordered(restored.sheets[0]), ordered(before.sheets[0]));
  });
}

test("reordering a reachable shared column keeps the resolved preview usable", () => {
  const common = { name: "chemical_id", data_type: "text", domain: "chemical", ...defaultMetadataViews(), search: { apply: true, order: 1 } };
  const draft = { schema_version: 2, importable: true, sheets: [
    { name: "main", source_sheets: ["Main"], columns: [{ ...common, external_sheet: "structures" }] },
    { name: "structures", source_sheets: ["Structures"], columns: [{ ...common, primary_key: true }, { ...common, name: "chemical", primary_key: false, search: { apply: true, order: 2 } }] },
  ] };
  const model = buildMetadataPreview(draft);
  const reordered = reorderPreviewColumns(draft, "search", model.search, 1, 0);
  assert.deepEqual(buildMetadataPreview(reordered).errors, []);
  assert.deepEqual(buildMetadataPreview(reordered).search.map(c => c.name), ["chemical", "chemical_id"]);
});
