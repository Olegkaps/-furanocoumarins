import { expect, test } from "@playwright/test";
import { isSearchResponse, mockSavedSearches } from "./search-request";
import { columnViews } from "./metadata-fixture";
const metadata = [{ column: "names", name: "Chemical names", data_type: "text", domain: "chemical", ...columnViews({ search: true, results: true, order: 2 }) }];
test("chemical alias selection uses list membership on home and results pages", async ({ page }) => {
 await mockSavedSearches(page);
 await page.addInitScript(() => { for (const p of ["search", "table"]) localStorage.setItem(`fuco-tour:v1:${p}`, "done"); });
 await page.route("**/metadata", route => route.fulfill({json:{metadata}}));
 await page.route("**/search*", route => route.request().method() === "POST" ? route.fulfill({json:{metadata,data:[]}}) : route.fallback());
 await page.route("**/autocomplete?*", route => route.fulfill({json:{suggestions:[{column:"names",show_name:"Chemical names",value:"Skimmetine"}]}}));
 await page.route("**/autocomplete/names?*", route => route.fulfill({json:{values:["Skimmetine"]}}));
 await page.goto("/search");
 await page.getByRole("combobox").fill("skimmetne");
 await expect(page.getByRole("option")).toHaveText("SkimmetineChemical names");
 await page.getByRole("option").click();
 await page.getByRole("button",{name:"Search",exact:true}).click();
 await expect(page).toHaveURL(/\/table\?s=test-1$/);
 const input = page.getByRole("combobox", { name: "Search query", exact: true });
 await expect(input).toBeVisible();
 await input.fill("names ");
 await page.getByRole("option",{name:"CONTAINS",exact:true}).click();
 await input.pressSequentially("skimmetne");
 await page.getByRole("option",{name:"Skimmetine",exact:true}).click();
 await expect(input).toHaveValue("names CONTAINS 'Skimmetine' ");
 await input.fill("names = 'skimmetne");
 await page.getByRole("option",{name:"Skimmetine",exact:true}).click();
 await expect(input).toHaveValue("names CONTAINS 'Skimmetine' ");
});

test("live chemical alias selection returns workbook observations", async ({ page }) => {
 test.skip(process.env.AUTOCOMPLETE_WORKBOOK_LIVE !== "1", "Requires local workbook backend");
 await page.addInitScript(() => { for (const p of ["search", "table"]) localStorage.setItem(`fuco-tour:v1:${p}`, "done"); });
 await page.goto("/search");
 await page.getByRole("combobox").fill("SKIMMETNE");
 const option = page.getByRole("option").filter({hasText:"Skimmetine"});
 await expect(option).toHaveCount(1);
 await option.click();
 const response = page.waitForResponse(r => isSearchResponse(r));
 await page.getByRole("button",{name:"Search",exact:true}).click();
 const result = await response;
 expect(result.ok()).toBe(true);
 const body = await result.json();
 expect(body.data.length).toBeGreaterThan(0);
 expect(body.data.every((row: { names: string }) => row.names.split("=").map(name => name.trim()).includes("Skimmetine"))).toBe(true);
 await expect(page.getByRole("combobox", { name: "Search query", exact: true })).toHaveValue("names CONTAINS 'Skimmetine'");
});

test("saved-search outage keeps a guided search executable on a warned legacy URL", async ({ page }) => {
 await page.addInitScript(() => { for (const p of ["search", "table"]) localStorage.setItem(`fuco-tour:v1:${p}`, "done"); });
 await page.route("**/metadata", route => route.fulfill({ json: { metadata } }));
 await page.route("**/saved-searches", route => route.fulfill({ status: 503, json: { error: "capacity unavailable" } }));
 let executed = "";
 await page.route("**/search*", route => {
  if (route.request().method() !== "POST") return route.fallback();
  executed = route.request().postDataJSON().q;
  return route.fulfill({ json: { metadata, data: [] } });
 });

 await page.goto("/search");
 await page.getByRole("combobox").fill("борщевик");
 await page.getByRole("button", { name: "Search", exact: true }).click();

 await expect(page).toHaveURL(url => url.pathname === "/table" && !url.searchParams.has("s") && url.searchParams.get("query") === "names = 'борщевик'");
 await expect(page.getByRole("alert")).toContainText("durable short link could not be saved");
 await expect(page.getByText("No data for given request", { exact: true })).toBeVisible();
 await expect.poll(() => executed).toBe("names = 'борщевик'");
});

test("failed saved-state edit moves the optimistic query to a matching warned legacy URL", async ({ page }) => {
 await page.addInitScript(() => { for (const p of ["search", "table"]) localStorage.setItem(`fuco-tour:v1:${p}`, "done"); });
 await page.route("**/metadata", route => route.fulfill({ json: { metadata } }));
 let saves = 0;
 const first = { path: "/table" as const, search: "?query=names+%3D+%27initial%27", expires_at: "2099-01-01T00:00:00Z" };
 await page.route("**/saved-searches*", route => {
  if (route.request().method() === "GET") return route.fulfill({ json: first });
  saves++;
  return saves === 1
   ? route.fulfill({ status: 201, json: { id: "initial-id", expires_at: first.expires_at } })
   : route.fulfill({ status: 503, json: { error: "capacity unavailable" } });
 });
 const executed: string[] = [];
 await page.route("**/search*", route => {
  if (route.request().method() !== "POST") return route.fallback();
  executed.push(route.request().postDataJSON().q);
  return route.fulfill({ json: { metadata, data: [] } });
 });

 await page.goto("/search");
 await page.getByRole("combobox").fill("initial");
 await page.getByRole("button", { name: "Search", exact: true }).click();
 await expect(page).toHaveURL(/\/table\?s=initial-id$/);
 const query = page.getByRole("combobox", { name: "Search query", exact: true });
 await query.fill("names = 'Псорален'");
 await query.press("Enter");

 await expect(page).toHaveURL(url => url.pathname === "/table" && !url.searchParams.has("s") && url.searchParams.get("query") === "names = 'Псорален'");
 await expect(page.getByRole("alert")).toContainText("durable short link could not be saved");
 await expect(query).toHaveValue("names = 'Псорален'");
 await expect.poll(() => executed.at(-1)).toBe("names = 'Псорален'");
});

test("history navigation from a valid short ID hides stale results while the next ID loads and fails", async ({ page }) => {
 await page.addInitScript(() => { localStorage.setItem("fuco-tour:v1:table", "done"); });
 await page.route("**/metadata", route => route.fulfill({ json: { metadata } }));
 await page.route("**/search*", route => route.request().method() === "POST" ? route.fulfill({ json: { metadata, data: [] } }) : route.fallback());
 let releaseMissing!: () => void;
 const missing = new Promise<void>(resolve => { releaseMissing = resolve; });
 await page.route("**/saved-searches/*", async route => {
  const id = new URL(route.request().url()).pathname.split("/").at(-1);
  if (id === "saved-a") return route.fulfill({ json: { path: "/table", search: "?query=names+%3D+%27old%27", expires_at: "2099-01-01T00:00:00Z" } });
  await missing;
  return route.fulfill({ status: 404, json: { error: "not found" } });
 });

 await page.goto("/table?s=saved-a");
 await expect(page.getByRole("combobox", { name: "Search query", exact: true })).toHaveValue("names = 'old'");
 await page.evaluate(() => {
  history.pushState({}, "", "/table?s=missing-b");
  window.dispatchEvent(new PopStateEvent("popstate"));
 });

 await expect(page.getByText("Opening saved search…", { exact: true })).toBeVisible();
 await expect(page.getByRole("combobox", { name: "Search query", exact: true })).toHaveCount(0);
 releaseMissing();
 await expect(page.getByRole("alert")).toHaveText("This saved search does not exist or has expired.");
 await expect(page.getByRole("combobox", { name: "Search query", exact: true })).toHaveCount(0);
 await expect(page).toHaveURL(/\/table\?s=missing-b$/);
});

test("a pending saved edit cannot navigate over Back", async ({ page }) => {
 await page.addInitScript(() => { for (const p of ["search", "table"]) localStorage.setItem(`fuco-tour:v1:${p}`, "done"); });
 await page.route("**/metadata", route => route.fulfill({ json: { metadata } }));
 await page.route("**/search*", route => route.request().method() === "POST" ? route.fulfill({ json: { metadata, data: [] } }) : route.fallback());
 let releaseSave!: () => void;
 const delayedSave = new Promise<void>(resolve => { releaseSave = resolve; });
 let saveStarted = false;
 await page.route("**/saved-searches*", async route => {
  if (route.request().method() === "GET") return route.fulfill({ json: { path: "/table", search: "?query=names+%3D+%27old%27", expires_at: "2099-01-01T00:00:00Z" } });
  saveStarted = true;
  await delayedSave;
  return route.fulfill({ status: 201, json: { id: "too-late", expires_at: "2099-01-01T00:00:00Z" } });
 });

 await page.goto("/search");
 await page.evaluate(() => {
  history.pushState({}, "", "/table?s=saved-a");
  window.dispatchEvent(new PopStateEvent("popstate"));
 });
 const query = page.getByRole("combobox", { name: "Search query", exact: true });
 await expect(query).toHaveValue("names = 'old'");
 await query.fill("names = 'new'");
 await query.press("Enter");
 await expect.poll(() => saveStarted).toBe(true);

 await page.goBack();
 await expect(page).toHaveURL(/\/search$/);
 releaseSave();
 await page.waitForTimeout(50);
 await expect(page).toHaveURL(/\/search$/);
});
