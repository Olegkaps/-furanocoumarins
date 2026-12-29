import { expect, test } from "@playwright/test";
import { mockSavedSearches } from "./search-request";
import { columnViews } from "./metadata-fixture";

const molecule = "O=c1ccc2cc3occc3cc2o1";
const metadata = [
  { column: "smiles", show_name: "Chemical structure", data_type: "text", domain: "chemical", smiles: true, ...columnViews({ search: true, order: 1 }) },
  { column: "name", show_name: "Chemical name", data_type: "text", domain: "chemical", ...columnViews({ search: true, order: 2 }) },
];
test.beforeEach(async ({ page }) => {
  await mockSavedSearches(page);
  await page.addInitScript(() => {
    for (const name of ["search", "table"]) localStorage.setItem(`fuco-tour:v1:${name}`, "done");
  });
  await page.route("**/metadata", route => route.fulfill({ json: { metadata } }));
  await page.route("**/search*", route => route.request().method() === "POST" ? route.fulfill({ json: { metadata, data: [] } }) : route.fallback());
});

test("home suggestions draw local molecules, preserve failed values, and select by keyboard", async ({ page }) => {
  await page.route("**/autocomplete?*", route => route.fulfill({ json: { suggestions: [
    { column: "smiles", show_name: "Chemical structure", value: molecule },
    { column: "smiles", show_name: "Chemical structure", value: "invalid<svg onload=alert(1)>" },
    { column: "smiles", show_name: "Chemical structure", value: "C".repeat(1025) },
    { column: "name", show_name: "Chemical name", value: "Psoralen" },
  ] } }));
  await page.goto("/search");
  const input = page.getByRole("combobox");
  await input.fill("psor");
  const first = page.getByRole("option").first();
  await expect(first.getByRole("img", { name: `Molecule structure: ${molecule}`, exact: true })).toBeVisible();
  expect(await first.locator("svg path, svg line").count()).toBeGreaterThan(0);
  await expect(first).toContainText("Chemical structure");
  await expect(page.getByRole("option").nth(1)).toContainText("Preview unavailable");
  await expect(page.getByRole("option").nth(2)).toContainText("Preview unavailable");
  await expect(page.getByRole("option").last().locator(".molecule-preview")).toHaveCount(0);
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(page.getByRole("list", { name: "Search conditions" })).toContainText(molecule);
});

test("results autocomplete draws only the selected SMILES column and retains click selection", async ({ page }) => {
  await page.route("**/autocomplete/smiles?*", route => route.fulfill({ json: { values: [molecule] } }));
  await page.goto("/table?query=" + encodeURIComponent("smiles SUBSTRUCTURE 'C1CCCCC1'"));
  const input = page.getByRole("combobox", { name: "Search query", exact: true });
  await input.fill("smiles SUBSTRUCTURE 'C1");
  const option = page.getByRole("option").first();
  await expect(option.getByRole("img")).toBeVisible();
  expect(await option.locator("svg path, svg line").count()).toBeGreaterThan(0);
  await expect(page.getByRole("button", { name: "Draw structure" })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Match bond multiplicity" })).toHaveCount(0);
  await option.click();
  await expect(input).toHaveValue(`smiles SUBSTRUCTURE '${molecule}' `);
});

test("hovering the last chemical at the bottom keeps the row under the pointer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const columns = [
    { column: "cid", show_name: "Chemical ID", data_type: "text", domain: "chemical", primary_key: true, ...columnViews({ results: true }) },
    { column: "names", show_name: "Chemical name", data_type: "text", domain: "chemical", ...columnViews({ results: true, order: 2 }) },
    { column: "smiles", show_name: "Structure", data_type: "text", domain: "chemical", smiles: true, ...columnViews({ results: true, order: 3 }) },
    { column: "species", show_name: "Species", data_type: "text", domain: "species", primary_key: true, ...columnViews({ results: true, order: 4 }) },
    { column: "ref", show_name: "Reference", data_type: "text", reference: true, ...columnViews({ results: true, order: 5 }) },
  ];
  const data = [
    { cid: "611672", names: "Isoangenomalin", smiles: molecule, species: "Smyrnium cordifolium", ref: "sodeifian_response_2014" },
    { cid: "65090", names: "Xanthotoxol", smiles: "C1=CC=CC=C1", species: "Smyrnium perfoliatum", ref: "poli_histological_1995" },
  ];
  await page.route("**/metadata", route => route.fulfill({ json: { metadata: columns } }));
  await page.route("**/search*", route => route.request().method() === "POST" ? route.fulfill({ json: { metadata: columns, data } }) : route.fallback());
  await page.route("**/saved-searches/hover-fixture", route => route.fulfill({ json: { path: "/table", search: "?" + new URLSearchParams({ query: "tribe = 'Smyrnieae'" }), expires_at: "2099-01-01T00:00:00Z" } }));
  await page.goto("/table?s=hover-fixture");
  await expect(page.getByRole("button", { name: "Planar", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /Isoangenomalin/ }).click();
  await expect(page.getByRole("link", { name: "Open substance page" })).toBeVisible();
  await page.getByRole("button", { name: "Back to list" }).first().click();
  await page.mouse.move(10, 10);
  await expect(page.getByRole("button", { name: /Xanthotoxol/ })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const row = page.getByRole("button", { name: /Xanthotoxol/ });
  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.mouse.move(x, y);
  await expect(page.getByRole("img", { name: "Molecule structure: C1=CC=CC=C1" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(height);
  const wheel = page.evaluate(() => new Promise<void>(resolve => {
    window.addEventListener("wheel", () => requestAnimationFrame(() => requestAnimationFrame(() => resolve())), { once: true });
  }));
  await page.mouse.wheel(0, 86);
  await wheel;
  await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.textContent, { x, y })).toContain("Xanthotoxol");
  await page.mouse.click(x, y);
  await expect(page.getByRole("button", { name: "Back to list" }).first()).toBeVisible();
  await expect(page.getByText("Xanthotoxol", { exact: true }).first()).toBeVisible();
});
