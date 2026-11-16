import { useState, useEffect, useCallback } from "react";
import { api, getToken } from "../../shared/api";
import { cachedEditablePage, invalidateCachedEditablePage } from "../../shared/apiCache";
import { PAGE_STATUS_CHANGED } from "./pageStatus";

export const MAX_PAGE_CHARS = 10_000;

export function useEditablePage(pageName: string | null, defaultContent = "", fallbackPageName: string | null = null) {
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [editText, setEditText] = useState("");
  const [saving, setSaving] = useState(false);

  const fetchPage = useCallback(async () => {
    if (pageName == null) return;
    setLoading(true);
    setError(null);
    try {
      const res = await cachedEditablePage(pageName, {
        responseType: "text",
      });
      const text = typeof res.data === "string" ? res.data : "";
      setContent(text);
      setEditText(text);
    } catch (e: unknown) {
      const status =
        e && typeof e === "object" && "response" in e
          ? (e as { response?: { status?: number } }).response?.status
          : undefined;
      if (status === 404 && fallbackPageName) {
        try {
          const fallback = await cachedEditablePage(fallbackPageName, { responseType: "text" });
          const text = typeof fallback.data === "string" ? fallback.data : "";
          setContent(text);
          setEditText(text);
          return;
        } catch (fallbackError: unknown) {
          const fallbackStatus = fallbackError && typeof fallbackError === "object" && "response" in fallbackError
            ? (fallbackError as { response?: { status?: number } }).response?.status : undefined;
          if (fallbackStatus !== 404) {
            setError("Failed to load page");
            return;
          }
        }
      }
      const msg = status === 404 ? null : "Failed to load page";
      setError(msg ?? null);
      if (!msg) {
        setContent(defaultContent);
        setEditText(defaultContent);
      }
    } finally {
      setLoading(false);
    }
  }, [pageName, defaultContent, fallbackPageName]);

  useEffect(() => {
    if (pageName == null) {
      setLoading(false);
      return;
    }
    fetchPage();
  }, [fetchPage, pageName]);

  const handleSave = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (pageName == null) return;
      const text = editText;
      if ([...text].length > MAX_PAGE_CHARS) {
        alert(
          `Text must not exceed ${MAX_PAGE_CHARS} characters. Current: ${[...text].length}`
        );
        return;
      }
      setSaving(true);
      try {
        const token = getToken();
        if (!token) {
          alert("Session expired. Please log in again.");
          return;
        }
        await api.put(`/pages/${encodeURIComponent(pageName)}`, text, {
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            Authorization: `Bearer ${token}`,
          },
        });
        await invalidateCachedEditablePage(pageName);
        window.dispatchEvent(new Event(PAGE_STATUS_CHANGED));
        setContent(text);
        setEditMode(false);
        setEditText(text);
        setTimeout(() => fetchPage(), 1000);
      } catch (e: unknown) {
        const status =
          e && typeof e === "object" && "response" in e
            ? (e as { response?: { status?: number } }).response?.status
            : undefined;
        if (status !== 401) {
          alert("Save failed");
        }
      } finally {
        setSaving(false);
      }
    },
    [pageName, editText, fetchPage]
  );

  const charCount = [...editText].length;
  const overLimit = charCount > MAX_PAGE_CHARS;

  return {
    content,
    loading,
    error,
    editMode,
    setEditMode,
    editText,
    setEditText,
    saving,
    fetchPage,
    handleSave,
    charCount,
    overLimit,
  };
}
