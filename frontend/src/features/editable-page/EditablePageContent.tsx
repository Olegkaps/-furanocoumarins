import { useState } from "react";
import MarkdownMacros from "../../Admin/MarkdownMacros";
import { MarkdownContent } from "./MarkdownContent";
import { getToken } from "../../shared/api";
import { MAX_PAGE_CHARS } from "./useEditablePage";

type EditablePageContentProps = {
  content: string;
  error: string | null;
  stale?: boolean;
  fetchPage?: () => Promise<void>;
  editMode: boolean;
  setEditMode: (v: boolean) => void;
  editText: string;
  setEditText: (v: string) => void;
  saving: boolean;
  handleSave: (e: React.FormEvent) => void;
  charCount: number;
  overLimit: boolean;
  showEditButton?: boolean;
};

export function ReadOnlyPageContent({ content, error }: Pick<EditablePageContentProps, "content" | "error">) {
  if (error) return <p style={{ color: "var(--color-danger)" }}>{error}</p>;
  if (content === "") return null;
  return <div className="about-markdown" style={{ lineHeight: 1.6 }}><MarkdownContent content={content} /></div>;
}

export function EditablePageContent({
  content,
  error,
  stale = false,
  fetchPage,
  editMode,
  setEditMode,
  editText,
  setEditText,
  saving,
  handleSave,
  charCount,
  overLimit,
  showEditButton = true,
}: EditablePageContentProps) {
  const [macroDraft, setMacroDraft] = useState<string | undefined>();
  const canEdit = showEditButton && (getToken() ?? "") !== "" && !editMode;

  return (
    <>
      {canEdit && (
        <button
          type="button"
          onClick={() => setEditMode(true)}
          className="btn btn-primary"
          style={{
            position: "absolute",
            top: "16px",
            right: "16px",
          }}
        >
          Edit
        </button>
      )}
      {stale && <p role="alert">This page or shared macros changed. Reloading replaces your draft. {fetchPage && <button type="button" className="btn" onClick={() => void fetchPage()}>Reload latest</button>}</p>}
      {editMode ? (
        <form onSubmit={handleSave}>
          <div
            style={{
              marginBottom: "8px",
              color: overLimit ? "var(--color-danger)" : undefined,
            }}
          >
            Characters: {charCount} / {MAX_PAGE_CHARS}
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "16px",
              alignItems: "stretch",
            }}
          >
            <div style={{ minWidth: 0, height: "calc(68vh + 28px)", display: "flex", flexDirection: "column" }}>
              <details style={{ marginBottom: "8px", maxHeight: "50%", overflowY: "auto", flexShrink: 0 }}><summary>Shared Markdown macros</summary><MarkdownMacros onDraft={setMacroDraft} /></details>
              <div style={{ marginBottom: "6px", fontWeight: 600, color: "var(--color-muted)" }}>
                Markdown input
              </div>
              <textarea
                disabled={stale}
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                maxLength={MAX_PAGE_CHARS + 100}
                style={{
                  width: "100%",
                  minHeight: 0,
                  flex: 1,
                  padding: "12px",
                  fontFamily: "inherit",
                  fontSize: "14px",
                  resize: "vertical",
                }}
                placeholder="Text in Markdown format…"
              />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ marginBottom: "6px", fontWeight: 600, color: "var(--color-muted)" }}>
                Preview
              </div>
              <div
                className="about-markdown editable-markdown-preview"
                style={{
                  width: "100%",
                  minWidth: 0,
                  height: "68vh",
                  maxHeight: "68vh",
                  padding: "12px",
                  border: "1px solid var(--color-border)",
                  borderRadius: "var(--radius)",
                  backgroundColor: "var(--color-surface)",
                  overflowX: "auto",
                  overflowY: "auto",
                  lineHeight: 1.6,
                }}
              >
                <MarkdownContent content={editText} draft={macroDraft} />
              </div>
            </div>
          </div>
          <div style={{ marginTop: "12px", display: "flex", gap: "8px" }}>
            <button
              type="submit"
              disabled={saving || overLimit || stale}
              className="btn btn-primary"
              style={{
                opacity: overLimit || saving ? 0.6 : 1,
                cursor: overLimit || saving ? "not-allowed" : "pointer",
              }}
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setEditMode(false);
                setEditText(content);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <ReadOnlyPageContent content={content} error={error} />
      )}
    </>
  );
}
