import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)), configFile: false,
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom",
  esbuild: { jsx: "automatic" },
});
after(() => server.close());
const { ReadOnlyPageContent } = await server.ssrLoadModule("/src/features/editable-page/EditablePageContent.tsx");

const render = (props) => renderToStaticMarkup(createElement(ReadOnlyPageContent, props));

test("empty editable-page content is omitted while errors and real markdown remain visible", () => {
  assert.equal(render({ content: "", error: null }), "");
  assert.match(render({ content: "", error: "Could not load page." }), /Could not load page\./);
  assert.match(render({ content: "## Page details", error: null }), /<h2>Page details<\/h2>/);
});

test("draft macros render as Markdown and the shared editor is available only in edit mode", async () => {
  const { MarkdownContent } = await server.ssrLoadModule("/src/features/editable-page/MarkdownContent.tsx");
  const { EditablePageContent } = await server.ssrLoadModule("/src/features/editable-page/EditablePageContent.tsx");
  const markdown = renderToStaticMarkup(createElement(MarkdownContent, { content: String.raw`\species{Heracleum}`, draft: String.raw`\newcommand{\species}[1]{*#1*}` }));
  assert.match(markdown, /<em>Heracleum<\/em>/);
  const props = { content: "text", error: null, editMode: false, setEditMode() {}, editText: "text", setEditText() {}, saving: false, handleSave() {}, charCount: 4, overLimit: false, showEditButton: false };
  assert.doesNotMatch(renderToStaticMarkup(createElement(EditablePageContent, props)), /Shared Markdown macros/);
  const editing = renderToStaticMarkup(createElement(EditablePageContent, { ...props, editMode: true }));
  assert.match(editing, /<details[^>]*><summary>Shared Markdown macros<\/summary>/);
  assert.match(editing, />Save<\/button>/);
});

test("stale pages display an alarm and disable editing and saving", async () => {
  const { EditablePageContent } = await server.ssrLoadModule("/src/features/editable-page/EditablePageContent.tsx");
  const props = { content: "text", error: null, stale: true, fetchPage: async () => {}, editMode: true, setEditMode() {}, editText: "text", setEditText() {}, saving: false, handleSave() {}, charCount: 4, overLimit: false, showEditButton: false };
  const html = renderToStaticMarkup(createElement(EditablePageContent, props));
  assert.match(html, /role="alert"/);
  assert.match(html, />Reload latest<\/button>/);
  assert.match(html, /<textarea[^>]*disabled/);
  assert.match(html, /<button[^>]*type="submit"[^>]*disabled/);
});
