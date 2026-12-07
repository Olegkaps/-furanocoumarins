import { useEffect, useState } from "react";
import { MACROS_CHANGED, MACROS_PAGE } from "../features/editable-page/MarkdownContent";
import { parseMarkdownMacros } from "../features/editable-page/markdownMacros.mjs";
import { useEditablePage } from "../features/editable-page/useEditablePage";

export default function MarkdownMacros({ onDraft }: { onDraft?: (value: string) => void }) {
  const page = useEditablePage(MACROS_PAGE);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!page.loading) onDraft?.(page.editText); }, [page.loading, page.editText, onDraft]);
  const { checkCurrent } = page;
  useEffect(() => {
    const check = () => { void checkCurrent(); };
    window.addEventListener("focus", check);
    window.addEventListener(MACROS_CHANGED, check);
    return () => { window.removeEventListener("focus", check); window.removeEventListener(MACROS_CHANGED, check); };
  }, [checkCurrent]);
  if (page.loading) return <p>Loading…</p>;
  return <section>
    {page.error && <p role="alert">{page.error}</p>}
    {page.stale && <p role="alert">Shared macros changed. Reloading replaces your draft. <button type="button" className="btn" onClick={() => void page.fetchPage()}>Reload latest</button></p>}
    <div>
    <button type="button" className="btn btn-primary" disabled={page.saving || page.overLimit || !!page.error || page.stale} onClick={async (event) => {
      event.preventDefault();
      try { parseMarkdownMacros(page.editText); setError(null); }
      catch (e) { setError(e instanceof Error ? e.message : "Invalid definitions"); return; }
      if (await page.handleSave(event as unknown as React.FormEvent)) window.dispatchEvent(new Event(MACROS_CHANGED));
    }}>{page.saving ? "Saving…" : "Save definitions"}</button>
      <label>Definitions<textarea disabled={page.stale || !!page.error} value={page.editText} onChange={(event) => setPageText(event.target.value)} rows={16} style={{ display: "block", width: "100%", fontFamily: "monospace" }} /></label>
      <p>Characters: {page.charCount} / 10000</p>
      {error && <p role="alert">{error}</p>}
    </div>
  </section>;
  function setPageText(value: string) { page.setEditText(value); setError(null); }
}
