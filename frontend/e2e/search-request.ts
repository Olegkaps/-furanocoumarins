import type { Page, Request, Response } from "@playwright/test";

export function searchRequestQuery(source: Request | Response): string {
  const request = "request" in source ? source.request() : source;
  if (request.method() === "POST") {
    try {
      const body = request.postDataJSON() as { q?: unknown };
      return typeof body?.q === "string" ? body.q : "";
    } catch {
      return "";
    }
  }
  return new URL(request.url()).searchParams.get("q") ?? "";
}

export function isSearchResponse(response: Response, matches: (query: string) => boolean = () => true): boolean {
  return new URL(response.url()).pathname === "/search" && matches(searchRequestQuery(response));
}

export async function mockSavedSearches(page: Page): Promise<void> {
  const records = new Map<string, { path: "/table" | "/tree"; search: string; expires_at: string }>();
  let sequence = 0;
  await page.route("**/saved-searches*", route => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = request.postDataJSON() as { path: "/table" | "/tree"; search: string };
      const id = `test-${++sequence}`;
      const expires_at = "2099-01-01T00:00:00Z";
      records.set(id, { ...body, expires_at });
      return route.fulfill({ status: 201, json: { id, expires_at } });
    }
    const id = new URL(request.url()).pathname.split("/").at(-1) ?? "";
    const record = records.get(id);
    return record
      ? route.fulfill({ json: record })
      : route.fulfill({ status: 404, json: { error: "not found" } });
  });
}
