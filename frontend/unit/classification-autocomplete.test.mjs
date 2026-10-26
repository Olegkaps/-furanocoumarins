import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom",
});
after(() => server.close());
const { classificationRanks, classificationSelection, classificationTyped, withClassificationColumn } =
  await server.ssrLoadModule("/src/SearchApp/classificationAutocomplete.ts");
const views = order => ({
  search: { apply: true, order },
  show_in_results: { apply: false, order },
  show_on_chemical_page: { apply: false, order },
  show_on_species_page: { apply: false, order },
});
const pair = [
  { column: "epithet", data_type: "text", domain: "species", classification: { level: 0 }, ...views(1) },
  { column: "taxon_parent", data_type: "text", domain: "species", classification: { level: 1 }, ...views(2) },
];
test("classification uses ranks and matching tags, respecting search and ambiguity", () => {
  assert.equal(withClassificationColumn(pair).at(-1).column, "__classification_name");
  assert.equal(withClassificationColumn(pair).at(-1).show_name, "epithet + taxon_parent");
  assert.equal(withClassificationColumn(pair, "Configured parent + child").at(-1).show_name, "Configured parent + child");
  assert.deepEqual(classificationRanks([pair[0]]), []);
  assert.deepEqual(classificationRanks([pair[0], { ...pair[1], search: { apply: false, order: 2 } }]), []);
  assert.deepEqual(classificationRanks([pair[0], { ...pair[1], hidden: true }]), []);
  assert.deepEqual(classificationRanks([pair[0], { ...pair[1], data_type: "text", domain: "species", classification: { level: 1, tag: "other" } }]), []);
  assert.deepEqual(classificationRanks([...pair, { ...pair[0], column: "duplicate" }]), []);
  const other = pair.map(c => ({ ...c, column: c.column + "_other", classification: { ...c.classification, tag: "other" } }));
  assert.equal(classificationRanks([...pair, ...other]).length, 2);
});

test("legacy original tag aliases share pairs and ambiguity exactly as the backend", () => {
  for (const tag of ["default", "original"]) {
    const mixed = [pair[0], { ...pair[1], classification: { level: 1, tag } }];
    assert.equal(withClassificationColumn(mixed).at(-1).column, "__classification_name");
    assert.match(classificationTyped("Angelica archangelica", mixed), /taxon_parent = 'Angelica' AND epithet = 'archangelica'/);
    const duplicate = pair.map(c => ({ ...c, column: `${c.column}_alias`, classification: { ...c.classification, tag } }));
    assert.deepEqual(classificationRanks([...pair, ...duplicate]), []);
    assert.deepEqual(withClassificationColumn([...pair, ...duplicate]), [...pair, ...duplicate]);
  }
});
test("selected pair preserves raw exact values, quoting and metadata set semantics", () => {
  const columns = [pair[0], { ...pair[1], data_type: "set", domain: "species", classification: { level: 1 } }];
  assert.equal(classificationSelection([
    { column: "epithet", value: "o'brienii" },
    { column: "taxon_parent", value: " O'Brien " },
  ], columns), "(epithet = 'o''brienii' AND taxon_parent CONTAINS ' O''Brien ')");
  assert.equal(classificationSelection([{ column: "hidden", value: "x" }], pair), "");
  assert.equal(classificationSelection([{ column: "epithet", value: "x" }], pair), "");
  assert.equal(classificationSelection([{ column: "taxon_parent", value: "x" }, { column: "taxon_parent", value: "y" }], pair), "");
});
test("typed full names and infra ranks become existing physical expressions", () => {
  const query = classificationTyped("Angelica archangelica subsp. litoralis", pair);
  assert.ok(query.includes("(taxon_parent = 'Angelica' AND epithet = 'archangelica subsp. litoralis')"));
  assert.ok(query.includes("epithet = 'Angelica archangelica subsp. litoralis'"));
  assert.ok(!query.includes("__classification_name"));
});

test("configured generated columns keep their own pair when physical search is disabled", () => {
  const physical = [...pair, ...pair.map(c => ({ ...c, column: `${c.column}_powo`, classification: { ...c.classification, tag: "powo" } }))]
    .map(c => ({ ...c, search: { apply: false, order: 1 } }));
  const configured = { column: "__classification_name_706f776f", classification_tag: "powo", genus_column: "taxon_parent_powo", species_column: "epithet_powo", show_name: "genus + species (powo)", search: { apply: true, order: 1 } };
  const catalog = withClassificationColumn(physical, undefined, [configured]);
  assert.equal(catalog.at(-1).column, configured.column);
  const typed = classificationTyped("Angelica archangelica", catalog, catalog.at(-1));
  assert.match(typed, /taxon_parent_powo = 'Angelica' AND epithet_powo = 'archangelica'/);
  assert.doesNotMatch(typed, /__classification_name|taxon_parent =/);
  assert.equal(classificationSelection([
    { column: "taxon_parent_powo", value: "Angelica" }, { column: "epithet_powo", value: "archangelica" },
  ], catalog, catalog.at(-1)), "(taxon_parent_powo = 'Angelica' AND epithet_powo = 'archangelica')");
  assert.equal(classificationSelection([
    { column: "taxon_parent", value: "Angelica" }, { column: "epithet", value: "archangelica" },
  ], catalog, catalog.at(-1)), "");
  assert.deepEqual(withClassificationColumn(pair, undefined, []), pair);
});
