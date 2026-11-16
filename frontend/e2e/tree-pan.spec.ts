import { expect, test, type Locator, type Page } from "@playwright/test";
import { columnViews } from "./metadata-fixture";
import { mockSavedSearches } from "./search-request";

const metadata = [
  { column: "family", name: "Family", classification: { level: 2 } },
  { column: "genus", name: "Genus", classification: { level: 1 } },
  { column: "species", name: "Species", classification: { level: 0 } },
].map(column => ({ ...column, data_type: "text", domain: "species", ...columnViews({ search: true }) }));

test.beforeEach(async ({ page }) => {
  await mockSavedSearches(page);
  await page.addInitScript(() => {
    localStorage.setItem("fuco-tour:v1:tree", "done");
  });

  await page.route("**/metadata", route => route.fulfill({ json: { metadata } }));
  await page.route("**/search*", route => route.request().method() === "POST"
    ? route.fulfill({ json: { metadata, data: [
      { family: "Apiaceae", genus: "Angelica", species: "archangelica" },
      { family: "Apiaceae", genus: "Angelica", species: "sylvestris" },
    ] } })
    : route.fallback());

  await page.goto("/tree?query=" + encodeURIComponent("family = 'Apiaceae'") + "&from=0&to=2");
  await expect(page.locator(".tree-viewport")).toBeVisible();
});

async function drag(page: Page, target: Locator, x = 0.5, y = 0.5) {
  const rect = await target.boundingBox();
  if (!rect) throw new Error("Drag target is missing");
  const start = { x: rect.x + rect.width * x, y: rect.y + rect.height * y };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 55, start.y + 30, { steps: 8 });
  await page.mouse.up();
}

test("tree panning does not select labels, counts or hidden-branch text", async ({ page }) => {
  const viewport = page.locator(".tree-viewport");
  const canvas = page.locator(".tree-viewport__canvas");
  const before = await canvas.getAttribute("style");
  await drag(page, page.locator(".tree-branch-label").first());
  await expect(canvas).not.toHaveAttribute("style", before!);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await expect(viewport).not.toHaveClass(/is-panning/);

  const afterLabel = await canvas.getAttribute("style");
  await drag(page, viewport, 0.8, 0.8);
  await expect(canvas).not.toHaveAttribute("style", afterLabel!);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");

  await drag(page, page.locator(".tree-count-chip__num").first());
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await page.getByRole("button", { name: "Collapse subtree", exact: true }).first().click();
  const hint = page.locator(".tree-subtree-hidden-hint").first();
  await expect(hint).toBeVisible();
  await drag(page, hint);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await page.getByRole("button", { name: "Expand subtree", exact: true }).first().click();
  await expect(hint).toHaveCount(0);
});

test("tree links and selection in controls outside the canvas remain usable", async ({ page }) => {
  await page.keyboard.press("ControlOrMeta+f");
  const input = page.getByRole("textbox", { name: "Find clade", exact: true });
  await input.fill("Angelica");
  await input.press("ControlOrMeta+a");
  expect(await input.evaluate(element => {
    const field = element as HTMLInputElement;
    return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0);
  })).toBe("Angelica");

  const link = page.locator(".tree-branch-count a").first();
  await expect(link).toBeVisible();
  const pan = await page.locator(".tree-viewport__canvas").getAttribute("style");
  await link.dispatchEvent("pointerdown", { button: 0, pointerId: 1 });
  await expect(page.locator(".tree-viewport__canvas")).toHaveAttribute("style", pan!);
  await expect(page.locator(".tree-viewport")).not.toHaveClass(/is-panning/);
  await link.click();
  await expect(page.getByRole("combobox", { name: "Search query", exact: true })).toHaveValue(/AND/);
});
