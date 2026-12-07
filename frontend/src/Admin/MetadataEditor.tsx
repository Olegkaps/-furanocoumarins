import { useEffect, useMemo, useRef, useState } from "react";
import { api, getToken, isTokenExists } from "./utils";
import { Navigate } from "react-router-dom";
import { Xmark } from "@gravity-ui/icons";
import { clearApiCache } from "../shared/apiCache";
import "./MetadataEditor.css";
import MetadataPreview from "./MetadataPreview";
import MetadataJsonEditor from "./MetadataJsonEditor";
import { issueLocation, issueRange, jsonSourceRanges, pathKey, syntaxIssue, type MetadataIssue } from "./metadataDiagnostics";
import { buildMetadataPreview, columnDomain, copyCommonColumn, generatedSearchOptions, reorderPreviewColumns } from "./metadataPreviewModel";
import type { MetadataColumn as Column, MetadataSheet as Sheet, MetadataDocument as Document, PreviewColumn, GeneratedSearchSetting } from "./metadataPreviewModel";
import { defaultMetadataViews, metadataViews, type MetadataView } from "../shared/metadataViews";
type ApplyTarget = { timestamp: string; name: string; metadata_version: number };
type ApplyCheck = { can_apply: boolean; reasons: string[]; active_table?: ApplyTarget };
type Version = { applied?: boolean; version: number; document: Document; created_at: string; created_by: string; provenance: string; published: boolean };

const blankDocument: Document = { schema_version: 2, importable: true, sheets: [
  { name: "main", source_sheets: ["Main"], columns: [
    { ...defaultMetadataViews(), name: "name", label: "Name", data_type: "text", search: { apply: true, order: 1 }, show_in_results: { apply: true, order: 1 } },
    { ...defaultMetadataViews(2), name: "species_id", label: "Species ID", data_type: "text" },
  ] },
  { name: "classification", source_sheets: ["Species"], columns: [
    { ...defaultMetadataViews(2), name: "species_id", label: "Species ID", data_type: "text", primary_key: true },
    { ...defaultMetadataViews(3), name: "species", label: "Species", data_type: "text", search: { apply: true, order: 3 }, show_in_results: { apply: true, order: 3 } },
  ] },
] };
const format = (value: unknown) => JSON.stringify(value, null, 2);
const headers = () => ({ Authorization: `Bearer ${getToken()}` });
const editableCopy = (document: Document): Document => ({ ...document, schema_version: 2, sheets: document.sheets.map(sheet => ({ ...sheet, columns: sheet.columns.map(column => ({ ...column, example: column.example ?? null })) })) });
export function GeneratedSearchFields({ document, columns, onChange }: { document: Document; columns: Column[]; onChange: (document: Document) => void }) {
  const options = generatedSearchOptions(columns);
  const settings = document.generated_search_columns ?? options.map((option, index) => ({
    classification_tag: option.classification_tag,
    search: { apply: [option.genus_column, option.species_column].every(name => columns.find(column => column.name === name)?.search.apply), order: Math.max(0, ...columns.map(column => column.search.order)) + index + 1 },
  }));
  const settingFor = (tag: string) => settings.find(setting => (["default", "original"].includes(setting.classification_tag) ? "" : setting.classification_tag) === tag);
  const change = (tag: string, search: { apply: boolean; order: number }) => onChange({ ...document,
    generated_search_columns: [...settings.filter(setting => setting !== settingFor(tag)), { ...settingFor(tag), classification_tag: tag, search }],
  });
  return <fieldset className="metadata-generated-fields"><legend>Generated search fields</legend>
    {!options.length && <p>Add one genus (rank 1) and species (rank 0) column with the same classification tag to make a combined field available.</p>}
    {options.map(option => {
      const setting = settingFor(option.classification_tag);
      const search = setting?.search ?? { apply: false, order: Math.max(0, ...columns.map(column => column.search.order), ...settings.map(setting => setting.search.order)) + 1 };
      return <div className="metadata-toolbar" data-path={pathKey(["generated_search_columns", setting ? settings.indexOf(setting) : -1])} key={option.classification_tag}>
        <label><input data-field={pathKey(["search", "apply"])} type="checkbox" checked={search.apply} onChange={event => change(option.classification_tag, { ...search, apply: event.target.checked })} />{option.show_name}</label>
        {search.apply && <label>Search order <input data-field={pathKey(["search", "order"])} type="number" min={1} value={search.order} onChange={event => change(option.classification_tag, { ...search, order: Number(event.target.value) })} /></label>}
      </div>;
    })}
  </fieldset>;
}

function errorMessage(error: unknown): string {
  const response = (error as { response?: { status?: number; data?: { error?: string } } }).response;
  if (response?.status === 409 && response.data?.error) return `${response.data.error} Your draft is preserved. Check compatibility or refresh the latest version before retrying.`;
  if (response?.status === 409) return "Another admin published a version. Your draft is preserved. Refresh the latest version, review the changes, then save again.";
  return response?.data?.error || "Could not save or load metadata. Your draft is preserved; please retry.";
}

// This is a renderability check, not a replacement for server-side semantic validation.
function parseDraft(raw: string): Document {
  const doc = JSON.parse(raw);
  if (!doc || ![1, 2].includes(doc.schema_version) || typeof doc.importable !== "boolean" ||
    (doc.generated_search_columns != null && (!Array.isArray(doc.generated_search_columns) || !doc.generated_search_columns.every((entry: GeneratedSearchSetting) => entry && typeof entry.classification_tag === "string" && entry.search && typeof entry.search.apply === "boolean" && typeof entry.search.order === "number" && (entry.label === undefined || typeof entry.label === "string")))) ||
    !Array.isArray(doc.sheets) || !doc.sheets.every((s: Sheet) =>
    s && typeof s.name === "string" && (s.count_column === undefined || typeof s.count_column === "string") &&
    (s.column_groups == null || Array.isArray(s.column_groups) && s.column_groups.every(group => group && typeof group.name === "string" && Array.isArray(group.columns) && group.columns.every(name => typeof name === "string"))) &&
    Array.isArray(s.source_sheets) && s.source_sheets.every(v => typeof v === "string") &&
    Array.isArray(s.columns) && s.columns.every(c => c && typeof c.name === "string" && ["text", "set"].includes(c.data_type) &&
      (["label", "description", "external_sheet", "default_column", "domain", "link_template"] as const).every(key => c[key] === undefined || typeof c[key] === "string") &&
      (["primary_key", "reference", "fact_comment", "smiles", "list_name", "hidden"] as const).every(key => c[key] === undefined || typeof c[key] === "boolean") &&
      metadataViews.every(key => c[key] && typeof c[key].apply === "boolean" && typeof c[key].order === "number") &&
      !("result_order" in c) &&
      (c.example == null || typeof c.example === "string") &&
      (c.legacy_flags === undefined || Array.isArray(c.legacy_flags) && c.legacy_flags.every(v => typeof v === "string")) &&
      (c.set_choices === undefined || Array.isArray(c.set_choices) && c.set_choices.every(v => typeof v === "string")) &&
      (c.classification === undefined || c.classification && typeof c.classification.level === "number" && (c.classification.tag === undefined || typeof c.classification.tag === "string"))))) {
    throw new Error("Expected sheets groups with names, source_sheets, and typed columns. Each search/display setting requires {apply: boolean, order: integer starting at 1}; result_order is replaced by show_in_results.order. Examples must be text or null. Correct the JSON before opening the UI editor.");
  }
  return doc;
}

export default function MetadataEditor() {
  const [versions, setVersions] = useState<Version[]>([]);
  const [baseVersion, setBaseVersion] = useState(0);
  const [raw, setRaw] = useState(format(blankDocument));
  const [mode, setMode] = useState<"ui" | "json">("ui");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [apply, setApply] = useState(false);
  const [applyCheck, setApplyCheck] = useState<{ raw: string; result?: ApplyCheck; error?: string }>();
  const [checkingApply, setCheckingApply] = useState(false);
  const applyRequest = useRef<AbortController | null>(null);
  const currentRaw = useRef(raw);
  currentRaw.current = raw;
  const [selected, setSelected] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [columnRequest, setColumnRequest] = useState<Pick<PreviewColumn, "sheet" | "name"> | null>(null);
  const [reorderedPreview, setReorderedPreview] = useState<{ raw: string; document: Document }>();
  const editor = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [validation, setValidation] = useState<{ raw: string; valid: boolean; message: string; issues?: MetadataIssue[]; resolved?: Document }>({ raw: "", valid: false, message: "Loading definition…" });

  const [issueRequest, setIssueRequest] = useState<{ issue: MetadataIssue; raw: string }>();

  const openEditor = (column?: PreviewColumn) => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (column) setMode("ui");
    setColumnRequest(column ? { sheet: column.sheet, name: column.name } : null);
    setEditorOpen(true);
  };
  const closeEditor = () => {
    setEditorOpen(false);
    restorePreviewFocus();
  };
  const restorePreviewFocus = () => {
    const target = returnFocus.current?.isConnected ? returnFocus.current : editor.current?.parentElement?.querySelector<HTMLButtonElement>(".metadata-preview-expand");
    target?.focus();
  };
  useEffect(() => {
    if (!editorOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        setEditorOpen(false);
        restorePreviewFocus();
      }
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [editorOpen]);
  useEffect(() => {
    if (!editorOpen) return;
    const target = columnRequest && [...(editor.current?.querySelectorAll<HTMLDetailsElement>(".metadata-column") ?? [])]
      .find(element => element.dataset.sheet === columnRequest.sheet && element.dataset.column === columnRequest.name);
    if (target) {
      const sheet = target.closest<HTMLDetailsElement>(".metadata-sheet");
      if (sheet) sheet.open = true;
      target.open = true;
      target.querySelector("summary")?.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center", behavior: "instant" });
    } else closeButton.current?.focus();
  }, [editorOpen, columnRequest]);

  useEffect(() => {
    const controller = new AbortController();
    void api.get<Version[]>("/metadata-versions", { headers: headers(), signal: controller.signal }).then(({ data }) => {
      setVersions(data);
      const latest = data.filter(v => v.published).sort((a, b) => b.version - a.version)[0];
      setBaseVersion(latest?.version ?? 0);
      if (latest) {
        const draft = editableCopy(latest.document);
        setRaw(format(draft)); setSelected(String(latest.version));
        setDirty(format(draft) !== format(latest.document));
      }
      else setNotice("No published metadata yet. Complete a definition and save it before importing.");
    }).catch(error => { if (!controller.signal.aborted) setNotice(errorMessage(error)); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    try { JSON.parse(raw); } catch (error) {
      setValidation({ raw, valid: false, message: "Invalid JSON", issues: [syntaxIssue(raw, error)] });
      return;
    }
    setValidation({ raw, valid: false, message: "Checking JSON and group rules…" });
    const timer = window.setTimeout(() => {
      void api.post<{ valid: boolean; resolved_document: Document }>("/metadata-versions/validate", { document: JSON.parse(raw) }, { headers: headers(), signal: controller.signal })
        .then(({ data }) => { if (!controller.signal.aborted && currentRaw.current === raw) setValidation({ raw, valid: data.valid, resolved: data.resolved_document, message: data.valid ? "Valid JSON and group configuration." : "Invalid metadata definition." }); })
        .catch(error => { if (!controller.signal.aborted && currentRaw.current === raw) setValidation({ raw, valid: false, message: error.response?.data?.error || "Validation unavailable. Retry after the backend is reachable.", issues: error.response?.data?.issues }); });
    }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [raw, busy]);

  useEffect(() => {
    setApply(false);
    setApplyCheck(undefined);
    applyRequest.current?.abort();
    setCheckingApply(false);
    return () => applyRequest.current?.abort();
  }, [raw]);

  let doc: Document | undefined;
  try { doc = parseDraft(raw); } catch { /* Raw JSON remains editable even when invalid. */ }
  const validated = validation.raw === raw && validation.valid;
  const currentApplyCheck = applyCheck?.raw === raw ? applyCheck : undefined;
  const canApply = validated && currentApplyCheck?.result?.can_apply === true && !!currentApplyCheck.result.active_table;
  const previewValidating = !!doc && !validated && (validation.raw !== raw || validation.message === "Checking JSON and group rules…");
  const resolved = validated ? validation.resolved : previewValidating && reorderedPreview?.raw === raw ? reorderedPreview.document : undefined;
  const update = (value: Document) => { setRaw(format(value)); setDirty(true); setNotice(""); };
  const reorderColumns = (view: MetadataView, peers: PreviewColumn[], from: number, to: number) => {
    if (!doc || !resolved || busy) return;
    const next = reorderPreviewColumns(doc, view, peers, from, to);
    // Ordering cannot change resolved joins. Keep this local projection mounted
    // while the backend checks the draft, preserving keyboard focus and tabs.
    setReorderedPreview({ raw: format(next), document: reorderPreviewColumns(resolved, view, peers, from, to) });
    update(next);
  };
  const updateSheet = (index: number, sheet: Sheet) => {
    if (doc) update({ ...doc, sheets: doc.sheets.map((item, i) => i === index ? sheet : item) });
  };
  const changeMode = (next: "ui" | "json") => {
    if (next === "ui") {
      try { parseDraft(raw); } catch (error) { setNotice((error as Error).message); return; }
    }
    setMode(next); setNotice("");
  };
  const loadVersion = (id: string) => {
    if (dirty && !window.confirm("Replace your unsaved metadata draft?")) return;
    const version = versions.find(v => String(v.version) === id);
    const draft = editableCopy(version?.document ?? blankDocument);
    setApply(false); setApplyCheck(undefined);
    setSelected(id); setRaw(format(draft)); setDirty(format(draft) !== format(version?.document ?? blankDocument)); setNotice("");
    setMode(version?.document.importable === false ? "json" : "ui");
  };
  const refreshLatest = async () => {
    setBusy(true);
    try {
      const { data } = await api.get<Version[]>("/metadata-versions", { headers: headers() });
      setVersions(data);
      const latest = data.filter(v => v.published).sort((a, b) => b.version - a.version)[0];
      setBaseVersion(latest?.version ?? 0);
      setNotice(`Latest is ${latest ? `v${latest.version}` : "not published"}. Your draft is unchanged. Select that version to compare it before saving.`);
    } catch (error) { setNotice(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const checkApply = async () => {
    const checkedRaw = raw;
    const controller = new AbortController();
    applyRequest.current?.abort();
    applyRequest.current = controller;
    setCheckingApply(true); setApply(false); setApplyCheck(undefined);
    try {
      const { data } = await api.post<ApplyCheck>("/metadata-versions/check-apply", { document: parseDraft(checkedRaw) }, { headers: headers(), signal: controller.signal });
      if (!controller.signal.aborted && currentRaw.current === checkedRaw) {
        setApplyCheck({ raw: checkedRaw, result: data });
        setApply(data.can_apply && !!data.active_table);
      }
    } catch (error) {
      if (!controller.signal.aborted && currentRaw.current === checkedRaw) setApplyCheck({ raw: checkedRaw, error: errorMessage(error) });
    } finally {
      if (applyRequest.current === controller && !controller.signal.aborted) setCheckingApply(false);
    }
  };
  const save = async () => {
    setBusy(true); setNotice("");
    try {
      const document = parseDraft(raw);
      const target = apply && canApply ? currentApplyCheck?.result?.active_table : undefined;
      const { data } = await api.post<Version>("/metadata-versions", { base_version: baseVersion, document, apply: !!target, ...(target ? { apply_target: { timestamp: target.timestamp, metadata_version: target.metadata_version } } : {}) }, { headers: headers() });
      setVersions(previous => [data, ...previous]); setBaseVersion(data.version);
      setRaw(format(data.document)); setSelected(String(data.version)); setDirty(false);
      setApply(false); setApplyCheck(undefined);
      if (data.applied) {
        await clearApiCache();
        setNotice(`Published metadata v${data.version} and applied it to the current table. New imports will also pin this version.`);
      } else setNotice(`Published metadata v${data.version}. New imports will pin this version; existing datasets are unchanged.`);
    } catch (error) { setNotice(error instanceof Error && !("response" in error) ? error.message : errorMessage(error)); }
    finally { setBusy(false); }
  };

  const issues = validation.raw === raw ? validation.issues ?? [] : [];
  const sourceRanges = useMemo(() => jsonSourceRanges(raw), [raw]);
  const issueControl = (issue: MetadataIssue) => [...(editor.current?.querySelectorAll<HTMLElement>("[data-field]") ?? [])].find(element => {
    const scope = element.closest<HTMLElement>("[data-path]");
    return scope && pathKey([...JSON.parse(scope.dataset.path!), ...JSON.parse(element.dataset.field!)]) === pathKey(issue.path);
  });
  const navigateIssue = (issue: MetadataIssue) => {
    openEditor();
    setMode(doc && mode === "ui" && issueControl(issue) ? "ui" : "json");
    setIssueRequest({ issue, raw });
  };
  useEffect(() => {
    const root = editor.current;
    if (!root) return;
    root.querySelectorAll(".metadata-field-error").forEach(element => element.remove());
    root.querySelectorAll("[aria-invalid]").forEach(element => { element.removeAttribute("aria-invalid"); element.removeAttribute("title"); });

    root.querySelectorAll<HTMLElement>("[data-path]").forEach(element => {
      const path = JSON.parse(element.dataset.path!) as (string | number)[];
      const count = issues.filter(issue => path.every((part, index) => issue.path[index] === part)).length;
      if (count) element.dataset.errorCount = String(count);
      else delete element.dataset.errorCount;
    });

    for (const issue of issues) {
      const control = issueControl(issue);
      control?.setAttribute("aria-invalid", "true");
      control?.setAttribute("title", issue.message);
      if (control) {
        const message = document.createElement("small");
        message.className = "metadata-field-error";
        message.textContent = issue.message;
        control.closest("label")?.append(message);
      }
    }
  });
  useEffect(() => {
    if (!editorOpen || mode !== "ui" || !issueRequest || issueRequest.raw !== currentRaw.current) return;
    const control = issueControl(issueRequest.issue);
    if (!control) return;
    for (let parent = control.parentElement; parent; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) parent.open = true;
    }
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: "center" });
  }, [issueRequest, editorOpen, mode]);

  if (!isTokenExists()) return <Navigate to="/login" />;
  return <><div className={`metadata-validation${validated ? " is-valid" : ""}`} role="status">
      <strong>{validation.raw === raw ? validation.message : "Checking JSON and group rules…"}</strong>{validated && <p>0 errors</p>}
      {issues.length > 0 && <><p>{issues.length} {issues.length === 1 ? "error" : "errors"}</p><ul>{issues.map((issue, index) => {
        const range = issueRange(raw, issue, sourceRanges);
        return <li key={index}><button type="button" className="metadata-issue-link" onClick={() => navigateIssue(issue)}>{issueLocation(issue.path) || "Document"} · line {range.line}, column {range.column}: {issue.message}</button></li>;
      })}</ul></>}
    </div><div className={`metadata-workbench${editorOpen ? " metadata-workbench--editing" : ""}`}>
    <MetadataPreview document={resolved} validating={previewValidating} onEditColumn={openEditor} onReorderColumns={busy ? undefined : reorderColumns} onOpenEditor={() => openEditor()} editorOpen={editorOpen} />
    <section ref={editor} id="metadata-side-editor" className="metadata-editor" hidden={!editorOpen} aria-labelledby="metadata-title">
    <div className="metadata-panel-heading"><h2 id="metadata-title">Import metadata</h2><button ref={closeButton} className="btn" type="button" onClick={closeEditor}>Close editor</button></div>
    <fieldset className="metadata-body" disabled={busy}>
    <div className="metadata-toolbar">
      <span>Latest: {baseVersion ? `v${baseVersion}` : "none"}{dirty ? " · Unsaved draft" : ""}</span>
      <button className="btn" type="button" disabled={busy} onClick={() => void refreshLatest()}>Refresh latest</button>
    </div>
    <p>A sheets group shares one column specification across its workbook sheets. The <code>main</code> group is always the root. Matching primary-key columns connect other groups automatically.</p>
    <p>Editing uses JSON format 2; existing published versions remain unchanged until you save a new version.</p>
    <div className="metadata-toolbar">
      <label>Load definition <select value={selected} disabled={busy} onChange={e => loadVersion(e.target.value)}>
        <option value="">New definition</option>
        {versions.map(v => <option key={v.version} value={v.version}>v{v.version}{v.document.importable ? v.published ? "" : " · historical" : " · incomplete"} · {v.created_at}</option>)}
      </select></label>
      <div role="group" aria-label="Metadata editing mode">
        <button className="btn" type="button" aria-pressed={mode === "ui"} onClick={() => changeMode("ui")}>UI editor</button>
        <button className="btn" type="button" aria-pressed={mode === "json"} onClick={() => changeMode("json")}>JSON editor</button>
      </div>
    </div>
    {selected && <p className="metadata-provenance">{versions.find(v => String(v.version) === selected)?.provenance}</p>}
    {resolved && <JoinSummary document={resolved} />}
    {doc?.importable === false && <p role="alert">This historical snapshot is incomplete and cannot be used for imports. Its original declarations are retained in JSON. Supply the worksheet mappings and column definitions, then set importable to true before publishing.</p>}
    {mode === "json" ? <MetadataJsonEditor issues={issues} request={issueRequest} value={raw} enabled={editorOpen && !busy} onChange={value => { setRaw(value); setDirty(true); }} /> : doc && <div>
      <GeneratedSearchFields document={doc} columns={buildMetadataPreview(resolved ?? doc).columns} onChange={update} />
      {doc.sheets.map((sheet, si) => <details className="metadata-sheet" data-path={pathKey(["sheets", si])} key={si} open={doc.sheets.length === 1 ? true : undefined}>
        <summary>{sheet.name || "Unnamed sheets group"} <span>· {sheet.columns.length} columns · {sheet.source_sheets.join(", ")}</span></summary>
        <div className="metadata-fields">
          <label>Sheets group name <input data-field={pathKey(["name"])} value={sheet.name} disabled={sheet.name === "main"} onChange={e => updateSheet(si, { ...sheet, name: e.target.value })} /></label>
          <label>Group primary key<select data-field={pathKey(["columns"])} value={sheet.columns.findIndex(c => c.primary_key) < 0 ? "" : String(sheet.columns.findIndex(c => c.primary_key))} onChange={e => updateSheet(si, { ...sheet, columns: sheet.columns.map((c, i) => ({ ...c, primary_key: e.target.value !== "" && i === Number(e.target.value) })) })}>
            <option value="" disabled={sheet.name !== "main"}>{sheet.name === "main" ? "Generated row key (no workbook key)" : "Select one primary key"}</option>
            {sheet.columns.map((c, i) => <option key={i} value={i} disabled={c.data_type !== "text" || !c.name}>{c.name || "Unnamed column"}</option>)}
          </select></label>
          {["classification", "structures"].includes(sheet.name) && <label>Count {sheet.name === "classification" ? "species" : "chemicals"} by<select data-field={pathKey(["count_column"])} value={sheet.count_column || ""} onChange={e => updateSheet(si, { ...sheet, count_column: e.target.value || undefined })}>
            <option value="">Primary key (default{sheet.columns.find(c => c.primary_key)?.name ? `: ${sheet.columns.find(c => c.primary_key)?.name}` : ""})</option>
            {sheet.columns.filter(c => c.name && c.data_type === "text").map(c => <option key={c.name} value={c.name}>{c.label ? `${c.label} (${c.name})` : c.name}</option>)}
          </select><small>Count distinct non-empty values in tree and results entity-count modes. Page links and record identities stay unchanged.</small></label>}
        </div>
        <SheetNames names={sheet.source_sheets} onChange={names => updateSheet(si, { ...sheet, source_sheets: names })} />
        <ColumnGroups sheet={sheet} sheetIndex={si} onChange={next => updateSheet(si, next)} />
        <p>One specification applies to every worksheet above. Use <code>structures</code> for chemicals, <code>classification</code> for species, and <code>publications</code> for future publication data.</p>
        <CommonColumns sheet={sheet} sheets={doc.sheets} onChange={columns => updateSheet(si, { ...sheet, columns })} />
        {sheet.columns.map((column, ci) => <ColumnEditor path={["sheets", si, "columns", ci]} key={ci} column={column} sheet={sheet} sheets={doc.sheets}
          resolvedColumn={resolved?.sheets.find(s => s.name === sheet.name)?.columns.find(c => c.name === column.name)}
          onChange={next => updateSheet(si, { ...sheet, columns: sheet.columns.map((c, i) => i === ci ? next : c) })}
          onRemove={() => { if (window.confirm(`Remove column ${column.name || ci + 1} from this draft?`)) updateSheet(si, { ...sheet, columns: sheet.columns.filter((_, i) => i !== ci) }); }} />)}
        <div className="metadata-toolbar">
          <button type="button" className="btn" onClick={() => updateSheet(si, { ...sheet, columns: [...sheet.columns, { ...defaultMetadataViews(Math.max(0, ...doc.sheets.flatMap(s => s.columns.flatMap(c => metadataViews.map(view => c[view].order)))) + 1), name: "", data_type: "text", example: null }] })}>Add column</button>
          {sheet.name !== "main" && <button type="button" className="btn btn-danger" onClick={() => { if (window.confirm(`Remove sheets group ${sheet.name} from this draft?`)) update({ ...doc, sheets: doc.sheets.filter((_, i) => i !== si) }); }}>Remove group</button>}
        </div>
      </details>)}
      <button type="button" className="btn" onClick={() => update({ ...doc, sheets: [...doc.sheets, { name: "", source_sheets: [""], columns: [] }] })}>Add sheets group</button>
    </div>}
    {notice && <p role="status" className="metadata-notice">{notice}</p>}
    <div className={`metadata-apply${apply && canApply ? " is-selected" : ""}`} aria-busy={checkingApply}>
      <label className="metadata-apply-toggle"><input type="checkbox" checked={apply && canApply} disabled={busy || !validated || doc?.importable === false || checkingApply} aria-describedby={currentApplyCheck?.error || currentApplyCheck?.result?.can_apply === false ? "metadata-apply-status" : undefined} onChange={event => {
        if (!event.target.checked) setApply(false);
        else void checkApply();
      }} />apply updates to current tables</label>
      {(currentApplyCheck?.error || currentApplyCheck?.result?.can_apply === false) && <p id="metadata-apply-status" role="status">{currentApplyCheck.error || "This draft cannot be applied to the current table."}</p>}
      {!!currentApplyCheck?.result?.reasons.length && <ul>{currentApplyCheck.result.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>}
    </div>
    <div className="metadata-toolbar metadata-footer">
      <button type="button" className="btn btn-primary" disabled={busy || checkingApply || !validated || doc?.importable === false} onClick={() => void save()}>{busy ? "Please wait…" : "Save as new version"}</button>
    </div>
    </fieldset>
  </section></div></>;
}

function ColumnEditor({ path, column: c, resolvedColumn, sheet, sheets, onChange, onRemove }: { path: (string | number)[]; column: Column; resolvedColumn?: Column; sheet: Sheet; sheets: Sheet[]; onChange: (column: Column) => void; onRemove: () => void }) {
  const target = resolvedColumn?.external_sheet || c.external_sheet;
  const inferredDomain = columnDomain(sheet.name, { ...c, external_sheet: target, domain: undefined });
  const domain = inferredDomain || c.domain;
  const text = (key: "name" | "label" | "description" | "link_template", label: string) => <label>{label}<input data-field={pathKey([key])} value={c[key] ?? ""} onChange={e => onChange({ ...c, [key]: e.target.value })} /></label>;
  const views: [MetadataView, string][] = [["search", "Use in search"], ["show_in_results", "Show in results table"], ["show_on_chemical_page", "Show on chemical page"], ["show_on_species_page", "Show on species page"]];
  const flags: ["smiles" | "list_name" | "reference" | "fact_comment" | "hidden", string][] = [...(domain === "chemical" ? [["smiles", "SMILES structure"] as ["smiles", string], ["list_name", "Use as chemical list name"] as ["list_name", string]] : []), ["reference", "Publication references"], ...(sheet.name === "main" ? [["fact_comment", "Fact comment (non-empty marks the observation untrusted)"] as ["fact_comment", string]] : []), ["hidden", "Hide from all views (overrides display)"]];
  const title = `${c.name || "New column"}${c.primary_key ? " · Primary key" : ""}`;
  return <details className="metadata-column" data-path={pathKey(path)} data-sheet={sheet.name} data-column={c.name}>
    <summary>{title}</summary>
    <fieldset className="metadata-column-body" aria-label={title}>
    <p className="metadata-column-shared">Common to: {sheets.filter(s => s.columns.some(other => other.name === c.name)).map(s => s.name || "Unnamed group").join(", ")}. {target ? `Joins ${sheet.name}.${c.name} to ${target}.${c.name}.` : "No join on this column."}</p>
    <div className="metadata-fields">
      {text("name", "Column name")}{text("label", "Display label")}{text("description", "Description")}
      <label>Data type<select data-field={pathKey(["data_type"])} value={c.data_type} onChange={e => onChange({ ...c, data_type: e.target.value as Column["data_type"], set_choices: undefined })}><option value="text">Text</option><option value="set" disabled={c.primary_key || Boolean(target)}>Set of text values</option></select></label>
      <label>Entity<select data-field={pathKey(["domain"])} value={c.domain ?? ""} onChange={e => { const next = e.target.value || undefined; const effective = inferredDomain || next; onChange({ ...c, domain: next as Column["domain"], classification: effective === "species" ? c.classification : undefined, smiles: effective === "chemical" ? c.smiles : undefined, list_name: effective === "chemical" ? c.list_name : undefined }); }}><option value="">{inferredDomain ? `Automatic (${inferredDomain})` : "General"}</option>{(["chemical", "species", "publication"] as const).map(entity => <option key={entity} value={entity} disabled={Boolean(inferredDomain) && inferredDomain !== entity}>{entity === "publication" ? "Publication (future use)" : entity === "chemical" ? "Chemical" : "Species"}</option>)}</select></label>
      <label>Example (optional)<input data-field={pathKey(["example"])} value={c.example ?? ""} placeholder={`value from column ${c.name || "X"}`} onChange={e => onChange({ ...c, example: e.target.value === "" ? null : e.target.value })} /><small>Empty is stored as null. It never prevents a preview.</small></label>
    </div>
    <div className="metadata-view-settings">{views.map(([key, label]) => <fieldset key={key} aria-label={label}><label><input data-field={pathKey([key, "apply"])} type="checkbox" checked={c[key].apply} onChange={e => onChange({ ...c, [key]: { ...c[key], apply: e.target.checked } })} />{label}</label>{c[key].apply && <label className="metadata-view-order">Order<input data-field={pathKey([key, "order"])} aria-label={`${label} order (starts at 1)`} type="number" min="1" step="1" value={c[key].order || ""} onChange={e => onChange({ ...c, [key]: { ...c[key], order: Number(e.target.value) } })} /></label>}</fieldset>)}</div>
    <div className="metadata-flags">{flags.map(([key, label]) => <label key={key}><input data-field={pathKey([key])} type="checkbox" checked={Boolean(c[key])} onChange={e => onChange({ ...c, [key]: e.target.checked })} />{label}</label>)}</div>
    {c.data_type === "set" && <small>Available values come from imported data.</small>}
    {c.smiles && domain !== "chemical" && <p role="alert">SMILES is only allowed for chemicals. <button type="button" className="btn" onClick={() => onChange({ ...c, smiles: undefined })}>Remove SMILES setting</button></p>}
    {c.list_name && domain !== "chemical" && <p role="alert">Chemical list names are only allowed for chemicals. <button type="button" className="btn" onClick={() => onChange({ ...c, list_name: undefined })}>Remove list-name setting</button></p>}
    {c.classification && domain !== "species" && <p role="alert">Classification is only allowed for species. <button type="button" className="btn" onClick={() => onChange({ ...c, classification: undefined })}>Remove classification setting</button></p>}
    <details><summary>Defaults, links{domain === "species" ? " and classification" : ""}</summary>
      {c.legacy_flags && c.legacy_flags.length > 0 && <p>Preserved legacy flags: {c.legacy_flags.join(", ")}. Edit these in JSON if needed.</p>}
      <div className="metadata-fields">
        <label>Default from column<select data-field={pathKey(["default_column"])} value={c.default_column ?? ""} onChange={e => onChange({ ...c, default_column: e.target.value || undefined })}><option value="">No default</option>{sheet.columns.filter(other => other.name !== c.name).map((other, i) => <option key={i} value={other.name}>{other.name}</option>)}</select></label>
        {text("link_template", "Link template (HTTPS path with %s)")}
        {domain === "species" && <label>Classification level (optional)<input data-field={pathKey(["classification", "level"])} type="number" min="0" step="1" value={c.classification?.level ?? ""} onChange={e => onChange({ ...c, classification: e.target.value === "" ? undefined : { ...c.classification, level: Number(e.target.value) } })} /></label>}
        {domain === "species" && c.classification && <label>Classification source tag<input data-field={pathKey(["classification", "tag"])} value={c.classification.tag ?? ""} onChange={e => onChange({ ...c, classification: { level: c.classification!.level, tag: e.target.value } })} /></label>}
      </div>
    </details>
    <button className="btn btn-danger" type="button" onClick={onRemove}>Remove column</button>
    </fieldset>
  </details>;
}

export function ColumnGroups({ sheet, sheetIndex, onChange }: { sheet: Sheet; sheetIndex: number; onChange: (sheet: Sheet) => void }) {
  const groups = sheet.column_groups ?? [];
  const changeGroup = (index: number, group: NonNullable<Sheet["column_groups"]>[number]) =>
    onChange({ ...sheet, column_groups: groups.map((item, i) => i === index ? group : item) });
  return <fieldset className="metadata-column-groups"><legend>Related search columns</legend>
    <p>When a search has no results, offer another column from the same group while keeping the other conditions.</p>
    {groups.map((group, index) => {
      const local = sheet.columns.map(column => column.name).filter(Boolean);
      const names = [...new Set([...local, ...group.columns])];
      return <fieldset className="metadata-column-group" data-path={pathKey(["sheets", sheetIndex, "column_groups", index])} key={index}>
        <legend>Related columns {index + 1}</legend>
        <label>Group name<input data-field={pathKey(["name"])} value={group.name} onChange={event => changeGroup(index, { ...group, name: event.target.value })} /></label>
        <div className="metadata-column-group__choices">{names.map(name => {
          const memberIndex = group.columns.indexOf(name);
          return <label key={name}><input type="checkbox" checked={memberIndex >= 0}
            data-field={memberIndex >= 0 ? pathKey(["columns", memberIndex]) : undefined}
            onChange={event => changeGroup(index, { ...group, columns: event.target.checked ? [...group.columns, name] : group.columns.filter(value => value !== name) })} />
            <span>{name}{!local.includes(name) ? " (column missing)" : ""}</span></label>;
        })}</div>
        <button type="button" className="btn btn-danger" aria-label={`Remove related columns group ${index + 1}`} onClick={() => onChange({ ...sheet, column_groups: groups.filter((_, i) => i !== index) })}><Xmark aria-hidden /> Remove group</button>
      </fieldset>;
    })}
    <button type="button" className="btn" onClick={() => onChange({ ...sheet, column_groups: [...groups, { name: "", columns: [] }] })}>Add related columns group</button>
  </fieldset>;
}

function SheetNames({ names, onChange }: { names: string[]; onChange: (names: string[]) => void }) {
  const move = (index: number, delta: number) => { const next = [...names]; [next[index], next[index + delta]] = [next[index + delta], next[index]]; onChange(next); };
  return <fieldset className="metadata-sheet-names"><legend>Workbook sheets</legend>
    <ol>{names.map((name, index) => <li key={index}>
      <input data-field={pathKey(["source_sheets", index])} aria-label={`Workbook sheet ${index + 1}`} value={name} onChange={e => onChange(names.map((value, i) => i === index ? e.target.value : value))} />
      <button className="btn" type="button" aria-label={`Move sheet ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
      <button className="btn" type="button" aria-label={`Move sheet ${index + 1} down`} disabled={index === names.length - 1} onClick={() => move(index, 1)}>↓</button>
      <button className="btn" type="button" aria-label={`Remove sheet ${index + 1}`} onClick={() => onChange(names.filter((_, i) => i !== index))}>Remove</button>
    </li>)}</ol>
    <button className="btn" type="button" onClick={() => onChange([...names, ""])}>Add workbook sheet</button>
  </fieldset>;
}

function CommonColumns({ sheet, sheets, onChange }: { sheet: Sheet; sheets: Sheet[]; onChange: (columns: Column[]) => void }) {
  const candidates = new Map<string, { column: Column; groups: string[]; primary: boolean }>();
  for (const other of sheets) {
    if (other === sheet) continue;
    for (const column of other.columns) {
      if (!column.name) continue;
      const existing = candidates.get(column.name);
      if (existing) { existing.groups.push(other.name); existing.primary ||= Boolean(column.primary_key); }
      else candidates.set(column.name, { column: copyCommonColumn(other.name, column), groups: [other.name], primary: Boolean(column.primary_key) });
    }
  }
  return <details className="metadata-common"><summary>Common columns with other groups</summary>
    <p>Select columns present in this group’s worksheets. A shared column matching another group’s primary key creates its join automatically. Non-key shared columns do not create joins.</p>
    <p>Shared columns must have matching settings. If a column uses a default, also include its default column.</p>
    {candidates.size === 0 ? <p>Add another group to share columns.</p> : <ul>{[...candidates].map(([name, { column, groups, primary }]) => {
      const current = sheet.columns.find(c => c.name === name);
      return <li key={name}><label><input type="checkbox" checked={Boolean(current)} disabled={current?.primary_key} onChange={e => {
        if (e.target.checked) onChange([...sheet.columns, column]);
        else if (window.confirm(`Remove ${name} from group ${sheet.name}? Other groups keep it.`)) onChange(sheet.columns.filter(c => c.name !== name));
      }} /><span><strong>{name}</strong> · {groups.join(", ")}{primary ? " · target primary key" : ""}</span></label></li>;
    })}</ul>}
  </details>;
}

function JoinSummary({ document }: { document: Document }) {
  const visited = new Set<string>();
  const joins: { source: string; target: string; column: string }[] = [];
  const visit = (name: string) => {
    if (visited.has(name)) return;
    visited.add(name);
    for (const column of document.sheets.find(s => s.name === name)?.columns ?? []) {
      if (!column.external_sheet) continue;
      joins.push({ source: name, target: column.external_sheet, column: column.name }); visit(column.external_sheet);
    }
  };
  visit("main");
  return <section className="metadata-joins" aria-label="Group joins"><h3>Group joins</h3><p><strong>main</strong> is the root.</p>
    {joins.length > 0 ? <ul>{joins.map((join, i) => <li key={i}><strong>{join.source}</strong> → <strong>{join.target}</strong> on <code>{join.column}</code></li>)}</ul> : <p>No joined groups yet. Select a shared primary-key column to connect a group.</p>}
    {document.sheets.filter(s => !visited.has(s.name)).map(s => <p key={s.name}>{s.name}: preserved separately, not joined to main.</p>)}
  </section>;
}
