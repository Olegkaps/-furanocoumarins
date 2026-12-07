import { useState, useEffect, useCallback, useRef } from "react";
import { api, getToken } from "../../shared/api";
import { invalidateCachedEditablePage } from "../../shared/apiCache";
import { PAGE_STATUS_CHANGED } from "./pageStatus";

export const MAX_PAGE_CHARS = 10_000;
const MACROS = "site-markdown-macros";

async function readPage(name: string) {
  const response = await api.get(`/pages/${encodeURIComponent(name)}`, { responseType: "text", validateStatus: status => status === 200 || status === 404 });
  const version = response.headers["x-page-saved-at"];
  if (typeof version !== "string" || !version) throw new Error("Missing page version");
  return { version, exists: response.status === 200, text: typeof response.data === "string" ? response.data : "" };
}

export function useEditablePage(pageName: string | null, defaultContent = "", fallbackPageName: string | null = null) {
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [editMode, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [saving, setSaving] = useState(false);
  const versions = useRef<{ page: string; macros: string; fallback?: string } | null>(null);

  const fetchPage = useCallback(async () => {
    if (!pageName) return;
    setLoading(true);
    setError(null);
    try {
      const page = await readPage(pageName);
      const macros = pageName === MACROS ? page : await readPage(MACROS);
      let text = page.exists ? page.text : defaultContent;
      let fallbackVersion: string | undefined;
      if (!page.exists && fallbackPageName) {
        const fallback = await readPage(fallbackPageName);
        fallbackVersion = fallback.version;
        if (fallback.exists) text = fallback.text;
      }
      versions.current = { page: page.version, macros: macros.version, fallback: fallbackVersion };
      setContent(text); setEditText(text); setStale(false);
    } catch { versions.current = null; setError("Failed to load page or shared macros"); }
    finally { setLoading(false); }
  }, [pageName, defaultContent, fallbackPageName]);

  useEffect(() => { if (pageName) void fetchPage(); else setLoading(false); }, [fetchPage, pageName]);

  const checkCurrent = useCallback(async () => {
    if (!pageName || !versions.current) return false;
    try {
      const page = await readPage(pageName);
      const macros = pageName === MACROS ? page : await readPage(MACROS);
      const fallback = versions.current.fallback !== undefined && fallbackPageName ? await readPage(fallbackPageName) : null;
      if (page.version === versions.current.page && macros.version === versions.current.macros && (!fallback || fallback.version === versions.current.fallback)) return true;
    } catch { /* Treat unavailable version checks as unsafe to edit. */ }
    setStale(true);
    return false;
  }, [pageName, fallbackPageName]);

  const setEditMode = useCallback((value: boolean) => {
    if (!value) { setEditing(false); return; }
    void checkCurrent().then(ok => { if (ok) setEditing(true); });
  }, [checkCurrent]);

  useEffect(() => {
    if (!editMode) return;
    const check = () => { void checkCurrent(); };
    window.addEventListener("focus", check);
    window.addEventListener("markdown-macros-changed", check);
    return () => { window.removeEventListener("focus", check); window.removeEventListener("markdown-macros-changed", check); };
  }, [editMode, checkCurrent]);

  const handleSave = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pageName || stale || !versions.current || [...editText].length > MAX_PAGE_CHARS) return;
    setSaving(true);
    try {
      const token = getToken();
      if (!token) { alert("Session expired. Please log in again."); return; }
      const response = await api.put(`/pages/${encodeURIComponent(pageName)}`, editText, { headers: {
        "Content-Type": "text/plain; charset=utf-8", Authorization: `Bearer ${token}`,
        "X-Page-Saved-At": versions.current.page, "X-Macros-Saved-At": versions.current.macros,
        ...(versions.current.fallback !== undefined && fallbackPageName ? { "X-Page-Source-Name": fallbackPageName, "X-Page-Source-Saved-At": versions.current.fallback } : {}),
      } });
      const saved = response.headers["x-page-saved-at"];
      if (typeof saved !== "string" || !saved) throw new Error("Missing saved version");
      versions.current.page = saved;
      if (pageName === MACROS) versions.current.macros = saved;
      await invalidateCachedEditablePage(pageName);
      window.dispatchEvent(new Event(PAGE_STATUS_CHANGED));
      setContent(editText); setEditing(false);
      return true;
    } catch (e: unknown) {
      const status = (e as { response?: { status?: number } })?.response?.status;
      if (status === 409) setStale(true);
      else if (status !== 401) alert("Save failed");
    } finally { setSaving(false); }
  }, [pageName, editText, stale, fallbackPageName]);

  const charCount = [...editText].length;
  return { content, loading, error, stale, editMode, setEditMode, editText, setEditText, saving, fetchPage, checkCurrent, handleSave, charCount, overLimit: charCount > MAX_PAGE_CHARS };
}
