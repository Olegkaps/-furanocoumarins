import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BookOpen, BranchesRight, Molecule } from "@gravity-ui/icons";
import { buildMetadataPreview, classificationRows, previewValue, type MetadataDocument, type MetadataPreviewModel, type PreviewColumn } from "./metadataPreviewModel";
import { safeMetadataLink } from "../shared/metadataType";
import { SearchForm, type SearchColumn } from "../SearchApp/SearchApp";
import DataMeta from "../SearchApp/DataMeta";
import { entityDetailRow } from "../SearchApp/entityDetailValues";
import { MetadataCell } from "../SearchApp/MetadataCell";
import { Container } from "../shared/ui";
import { InfoTip } from "../shared/ui/InfoTip";
import { ChemicalPageView } from "../SubstancePage/SubstancePage";
import { TaxonPageView } from "../TaxonPage/TaxonomyPage";
import { ReadOnlyPageContent } from "../features/editable-page/EditablePageContent";
import type { MetadataView } from "../shared/metadataViews";
import type { GeneratedSearchColumn } from "../SearchApp/classificationAutocomplete";

const views = ["Search", "Results table", "Chemical page", "Species page", "Classification"] as const;
type EditColumn = (column: PreviewColumn) => void;
const EditColumnContext = createContext<EditColumn | undefined>(undefined);
type ReorderColumns = (view: MetadataView, columns: PreviewColumn[], from: number, to: number) => void;
const ReorderColumnsContext = createContext<ReorderColumns | undefined>(undefined);
type ColumnDrag = { view: MetadataView; keys: string[]; from: number; to: number | null; keyboard: boolean };
type DragController = { session: { current: ColumnDrag | null }; update: (drag: ColumnDrag | null) => void };
const ColumnDragContext = createContext<DragController | undefined>(undefined);
const viewLabels = { search: "Search", show_in_results: "Results table", show_on_chemical_page: "Chemical page", show_on_species_page: "Species page" };
function ColumnOrder({ column, columns, view, children }: { column: PreviewColumn; columns: PreviewColumn[]; view: MetadataView; children?: ReactNode }) {
  const onReorder = useContext(ReorderColumnsContext);
  const controller = useContext(ColumnDragContext);
  return <ColumnOrderControls column={column} columns={columns} view={view} onReorder={onReorder} controller={controller}>{children}</ColumnOrderControls>;
}
function ColumnOrderRail({ columns, view }: { columns: PreviewColumn[]; view: MetadataView }) {
  const onReorder = useContext(ReorderColumnsContext);
  const peers = columns.filter(column => column[view].apply);
  if (!onReorder || peers.length < 2) return null;
  return <div className="metadata-order-rail" role="group" aria-label={`${viewLabels[view]} field order`}>
    {peers.map(column => <ColumnOrder key={`${column.sheet}.${column.name}`} column={column} columns={peers} view={view} />)}
  </div>;
}
function ColumnOrderControls({ column, columns, view, onReorder, controller, children }: { column: PreviewColumn; columns: PreviewColumn[]; view: MetadataView; onReorder?: ReorderColumns; controller?: DragController; children?: ReactNode }) {
  const peers = columns.filter(candidate => candidate[view].apply);
  const keys = peers.map(candidate => `${candidate.sheet}.${candidate.name}`);
  const index = keys.indexOf(`${column.sheet}.${column.name}`);
  if (!onReorder || !controller || peers.length < 2 || index < 0) return <>{children}</>;
  const matchingDrag = () => {
    const drag = controller.session.current;
    return drag?.view === view && drag.keys.length === keys.length && drag.keys.every((key, i) => key === keys[i]) ? drag : null;
  };
  const drag = matchingDrag();
  const finish = (target: number) => {
    const active = matchingDrag();
    controller.update(null);
    if (active && active.from !== target) onReorder(view, peers, active.from, target);
  };
  return <span className="metadata-column-order" data-dragging={drag?.from === index || undefined}
    data-drop-edge={drag?.to === index && drag.from !== index ? drag.from < index ? "after" : "before" : undefined}
    onDragOver={event => {
      const active = matchingDrag();
      if (!active || active.keyboard) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      if (active.to !== index) controller.update({ ...active, to: index });
    }}
    onDragLeave={event => {
      const active = matchingDrag();
      if (active?.to === index && !event.currentTarget.contains(event.relatedTarget as Node | null)) controller.update({ ...active, to: null });
    }}
    onDrop={event => {
      const active = matchingDrag();
      if (!active || active.keyboard) return;
      event.preventDefault();
      event.stopPropagation();
      finish(index);
    }}>
    {children}
    <button type="button" className="metadata-order-handle" draggable aria-label={`Drag ${column.label || column.name} to reorder in ${viewLabels[view]}`}
      aria-pressed={drag?.from === index} title={`${column.label || column.name}: drag to reorder. Or press Space, use direction keys, then Space to drop; Escape cancels.`}
      onClick={event => { event.preventDefault(); event.stopPropagation(); }}
      onDragStart={event => {
        event.stopPropagation();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-furano-metadata-column", column.name);
        controller.update({ view, keys, from: index, to: index, keyboard: false });
      }}
      onDragEnd={() => controller.update(null)}
      onBlur={() => { if (matchingDrag()?.keyboard) controller.update(null); }}
      onKeyDown={event => {
        const active = matchingDrag();
        if (event.key === "Escape") { event.preventDefault(); controller.update(null); }
        else if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          if (active?.keyboard && active.from === index) finish(active.to ?? index);
          else controller.update({ view, keys, from: index, to: index, keyboard: true });
        } else if (active?.keyboard && active.from === index && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
          event.preventDefault();
          const direction = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
          controller.update({ ...active, to: Math.max(0, Math.min(peers.length - 1, (active.to ?? index) + direction)) });
        }
      }}><span aria-hidden>⠿</span></button>
  </span>;
}
function ColumnTarget({ column, children }: { column: PreviewColumn; children: ReactNode }) {
  const onEditColumn = useContext(EditColumnContext);
  return onEditColumn ? <button type="button" className="metadata-column-target" data-preview-sheet={column.sheet} data-preview-column={column.name}
    aria-label={`Edit ${column.sheet}.${column.name}`} onClick={() => onEditColumn(column)}>{children}</button> : <>{children}</>;
}

export default function MetadataPreview({ document, validating = false, onEditColumn, onReorderColumns, onOpenEditor, editorOpen = false }: { document?: MetadataDocument; validating?: boolean; onEditColumn?: EditColumn; onReorderColumns?: ReorderColumns; onOpenEditor?: () => void; editorOpen?: boolean }) {
  const [view, setView] = useState<typeof views[number]>("Search");
  const session = useRef<ColumnDrag | null>(null);
  const [drag, setDrag] = useState<ColumnDrag | null>(null);
  const controller = { session, update: (next: ColumnDrag | null) => { session.current = next; setDrag(next); } };
  const model = buildMetadataPreview(document);
  return <EditColumnContext.Provider value={onEditColumn}><ReorderColumnsContext.Provider value={onReorderColumns}><ColumnDragContext.Provider value={controller}><aside className="metadata-preview" aria-labelledby="preview-title">
    <h2 id="preview-title">Draft preview</h2>
    {onOpenEditor && <button type="button" className="btn metadata-preview-expand" aria-expanded={editorOpen} aria-controls="metadata-side-editor" onClick={onOpenEditor}>Open editor</button>}
    <p>Column examples, not dataset records. These public-view previews never save, search, or open sample links.</p>
    {onEditColumn && <p>Click a field label or example to edit its column in the side panel.</p>}
    {onReorderColumns && <p>Drag a side grip onto another field’s grip to reorder this view within its group. Keyboard: focus the grip, press Space, use direction keys, then Space to drop or Escape to cancel. Each view has its own draft order.</p>}
    <span className="metadata-order-status" role="status">{drag?.keyboard ? `Moving ${drag.keys[drag.from]} to position ${(drag.to ?? drag.from) + 1} of ${drag.keys.length}.` : ""}</span>
    <div className="metadata-preview-tabs" role="group" aria-label="Preview view">
      {views.map(name => <button key={name} className="btn" type="button" aria-pressed={view === name} onClick={() => { controller.update(null); setView(name); }}>{name}</button>)}
    </div>
    {validating && !document ? <div role="status"><h3>Checking draft preview…</h3><p>Validating JSON and join rules.</p></div> : model.errors.length > 0 ? <div role="status"><h3>Preview unavailable</h3><ul>{model.errors.map((error, index) => <li key={index}>{error}</li>)}</ul></div> : <>
      {view === "Search" && <SearchPreview columns={model.columns} generatedSearchColumns={model.generatedSearchColumns} />}
      {view === "Results table" && <ResultsPreview model={model} />}
      {view === "Chemical page" && <EntityPagePreview kind="chemical" columns={model.chemicalPage} smilesColumn={model.structures[0]} />}
      {view === "Species page" && <EntityPagePreview kind="species" columns={model.speciesPage} />}
      {view === "Classification" && <ClassificationPreview columns={model.classification} />}
      {(view === "Results table" || view === "Classification") && <p>Count by: species — {model.countColumns.species || "primary key"}; chemicals — {model.countColumns.chemical || "primary key"}. Equal count values form one result-list entry; its source row supplies the displayed details. Counts here use synthetic examples, not live records.</p>}
      {model.warnings.length > 0 && <ul className="metadata-preview-warnings">{model.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
      {model.sourceOnly.length > 0 && <p>Preserved source-only sheets (not joined into public views): {model.sourceOnly.join(", ")}.</p>}
    </>}
  </aside></ColumnDragContext.Provider></ReorderColumnsContext.Provider></EditColumnContext.Provider>;
}

export function SearchPreview({ columns, generatedSearchColumns }: { columns: PreviewColumn[]; generatedSearchColumns?: GeneratedSearchColumn[] }) {
  const [submitted, setSubmitted] = useState(false);
  const [query, setQuery] = useState("");
  const searchColumns = columns.map(previewSearchColumn);
  return <section aria-label="Search preview">
    <div className="metadata-preview-scroll" role="region" aria-label="Public search form" tabIndex={0}>
      <SearchForm metadataColumns={searchColumns} generatedSearchColumns={generatedSearchColumns} fetchSuggestions={async request => draftSuggestions(columns, request.value, request.columns)} onSearch={value => { setQuery(value); setSubmitted(true); }}
        columnLabel={(column, label, members) => {
          const source = columns.find(candidate => candidate.name === column.column);
          const peers = members.flatMap(member => columns.filter(candidate => candidate.name === member.column));
          return source ? <ColumnOrder column={source} columns={peers} view="search"><ColumnTarget column={source}>{label}</ColumnTarget></ColumnOrder> : label;
        }} />
    </div>
    <h3>Sample query</h3><output className="metadata-preview-query">{query || (submitted ? "Enter at least one parameter." : "Enter a value above to see the query.")}</output>
    <small>Suggestions use only the draft’s examples and set choices. Search displays this query without requesting data.</small>
  </section>;
}

function previewSearchColumn(column: PreviewColumn): SearchColumn {
  return { ...column, column: column.name, name: column.name, show_name: column.label || column.name };
}

function previewClassificationTag(column: PreviewColumn) {
  const tag = column.classification?.tag;
  return !tag || tag === "default" ? "original" : tag;
}

function draftSuggestions(columns: PreviewColumn[], value: string, selected: SearchColumn[]) {
  const needle = value.toLowerCase();
  return selected.flatMap(column => {
    if (column.genus_column && column.species_column) {
      const genus = columns.find(candidate => candidate.name === column.genus_column)?.example;
      const species = columns.find(candidate => candidate.name === column.species_column)?.example;
      const g = genus?.trim() || "", s = species?.trim() || "";
      const fullName = !g || !s || s.toLowerCase() === g.toLowerCase() ? ""
        : s.toLowerCase().startsWith(`${g.toLowerCase()} `) ? s : `${g} ${s}`;
      return fullName.toLowerCase().includes(needle) && fullName ? [{ column: column.column, show_name: column.show_name || column.column, value: fullName, conditions: [
        { column: column.genus_column, data_type: "text" as const, value: genus! }, { column: column.species_column, data_type: "text" as const, value: species! },
      ] }] : [];
    }
    const source = columns.find(candidate => candidate.name === column.column);
    if (!source) return [];
    return (source.set_choices?.length ? source.set_choices : source.example ? [source.example] : []).filter(candidate => candidate.toLowerCase().includes(needle)).map(candidate => ({ column: column.column, show_name: column.show_name || column.column, value: candidate }));
  });
}

export function ResultsPreview({ model }: { model: MetadataPreviewModel }) {
  return <section aria-label="Results table preview">
    <p>Both states are shown below: the lists before selection, then the panels after selecting a chemical and a species. Counts illustrate one sample observation.</p>
    <ResultsState model={model} selected={false} /><ResultsState model={model} selected />
  </section>;
}

function ResultsState({ model, selected }: { model: MetadataPreviewModel; selected: boolean }) {
  return <section className="metadata-result-state" aria-label={selected ? "After selection" : "Before selection"}>
    <h3>{selected ? "After selection" : "Before selection"}</h3>
    <div className="panel panel-toolbar metadata-result-toolbar"><span>Count in lists: <b>{selected ? "articles" : "chemicals / species"}</b></span><span>Rows in selection: <b>1 (sample)</b></span></div>
    <div className="metadata-preview-scroll" role="region" aria-label={`${selected ? "Selected" : "Unselected"} results workspace`} tabIndex={0}>
      <div className="grouped-result-row metadata-result-workspace">
        <EntityPanel kind="chemical" columns={model.chemicals} selected={selected} />
        <div className="metadata-result-center">
          {selected ? <StructurePreview columns={model.structures} /> : <Container><p className="empty-state">Hover or select a chemical to show its structure</p></Container>}
          {selected ? <ObservationsPreview columns={model.results} /> : <Container><p className="empty-state">Select species or chemical</p></Container>}
        </div>
        <EntityPanel kind="species" columns={model.species} selected={selected} />
      </div>
    </div>
  </section>;
}

function EntityPanel({ kind, columns, selected }: { kind: "chemical" | "species"; columns: PreviewColumn[]; selected: boolean }) {
  const Icon = kind === "chemical" ? Molecule : BranchesRight;
  const title = kind === "chemical" ? "Chemical" : "Species";
  return <Container maxHeight="none" style={{ minWidth: 0 }}>
    <div className="side-panel__header"><span className={`badge badge-${kind}`}><Icon width={16} height={16} aria-hidden />{title} ({columns.length ? 1 : 0})</span></div>
    {!columns.length ? <p className="empty-state">No visible result fields for this entity.</p> : selected ? <table className="metadata-entity-table"><tbody>{columns.map(c => <tr key={c.name}>
      <td><InfoTip text={c.description || ""} /> <ColumnOrder column={c} columns={columns} view="show_in_results"><ColumnTarget column={c}>{c.label || c.name}</ColumnTarget></ColumnOrder></td><td><SampleCell column={c} /></td>
    </tr>)}</tbody></table> : <ol className="ranked-select-list"><li><div className="ranked-select-list__item">
      <span className="ranked-select-list__index">1.</span><span className="ranked-select-list__value"><ColumnTarget column={columns[0]}>{previewValue(columns[0])}</ColumnTarget></span>
      <span className="ranked-select-list__count">{kind === "chemical" ? "species" : "chemicals"}: 1</span>
    </div></li></ol>}
  </Container>;
}

export function EntityPagePreview({ kind, columns, smilesColumn }: { kind: "chemical" | "species"; columns: PreviewColumn[]; smilesColumn?: PreviewColumn }) {
  const title = kind === "chemical" ? "Chemical page" : "Species page";
  const details = {
    meta: columns.map(column => previewDataMeta(column, kind)),
    row: entityDetailRow(Object.fromEntries(columns.map(column => [column.name, column.data_type === "set" ? [previewValue(column)] : previewValue(column)]))),
  };
  const configuredSmiles = smilesColumn ?? columns.find(column => column.smiles);
  const smiles = configuredSmiles ? previewValue(configuredSmiles) : "CCO";
  const detailLabel = (column: DataMeta, visibleColumns: DataMeta[]) => {
    const source = columns.find(candidate => candidate.name === column.name);
    const peers = visibleColumns.flatMap(visible => columns.filter(candidate => candidate.name === visible.name));
    return source ? <ColumnOrder column={source} columns={peers} view={kind === "chemical" ? "show_on_chemical_page" : "show_on_species_page"}><ColumnTarget column={source}>{column.show_name}</ColumnTarget></ColumnOrder> : column.show_name;
  };
  const content = <ReadOnlyPageContent content={kind === "chemical" ? "## Example chemical description\n\nThis representative Markdown content shows how an imported chemical page will read next to its structure and selected details." : "## Example species description\n\nThis representative Markdown content shows the page description beside its taxonomy links and selected details."} error={null} />;
  return <section aria-label={`${title} preview`}>
    <h3>{title}</h3>
    <p>This uses the public {kind} page frame with example content only. It cannot load data, navigate, or edit a page.</p>
    {kind === "chemical" ? <ChemicalPageView smiles={smiles} details={details} renderDetailLabel={detailLabel}>
      {content}
    </ChemicalPageView> : <TaxonPageView taxon={previewTaxon(columns)} details={details} renderDetailLabel={detailLabel} renderTaxonLink={(_, content) => <span className="metadata-preview-taxon-link">{content}</span>}>
      {content}
    </TaxonPageView>}
  </section>;
}

function previewTaxon(columns: PreviewColumn[]) {
  const titleColumn = columns.find(column => column.classification?.level === 0) ?? columns[0];
  const title = titleColumn ? previewValue(titleColumn) : "Example species";
  return { rank: titleColumn?.classification?.level ?? 0, name: title, title, parent: { rank: 1, name: "Example genus" }, children: [{ rank: -1, name: "Example child taxon", source_column: "classification" }] };
}

function previewDataMeta(column: PreviewColumn, kind: "chemical" | "species") {
  // A draft preview must never expose a live destination. Keep the public
  // table's layout, with inert links and references that cannot load active data.
  const type = column.smiles ? "smiles" : column.classification ? "clas" : "";
  return new DataMeta(type, column.name, column.label || column.name, column.description || "", column.link_template || "", kind === "species" ? "specie" : "chemical", {
    isSet: column.data_type === "set",
    classificationLevel: column.classification?.level ?? null,
    classificationTag: previewClassificationTag(column),
  });
}

function ObservationsPreview({ columns }: { columns: PreviewColumn[] }) {
  return <Container maxHeight="none"><h3>Observations</h3>
    {columns.length ? <div className="metadata-observation-table"><ColumnOrderRail columns={columns} view="show_in_results" /><div className="table metadata-preview-scroll"><table><thead><tr>{columns.map(c => <th key={c.name} scope="col">{c.reference && <BookOpen width={18} height={18} aria-hidden />}<ColumnTarget column={c}>{c.label || c.name}</ColumnTarget> <InfoTip text={c.description || ""} /></th>)}</tr></thead>
      <tbody><tr>{columns.map(c => <td key={c.name}><SampleCell column={c} /></td>)}</tr></tbody></table></div></div> : <p>No general columns are selected for the observation table.</p>}
    <div className="metadata-reference-preview"><h3><BookOpen width={18} height={18} aria-hidden /> References</h3>
      {columns.some(c => c.reference) ? columns.filter(c => c.reference).map(c => <p key={c.name}><SampleCell column={c} /></p>) : <p>No visible reference column is configured.</p>}
      <small>Reference keys are illustrative; bibliography details require imported data.</small>
    </div>
  </Container>;
}

function SampleCell({ column }: { column: PreviewColumn }) {
  const value = previewValue(column);
  const row = entityDetailRow({ [column.name]: column.data_type === "set" ? [value] : value });
  const cell = <MetadataCell column={previewDataMeta(column, column.domain === "species" ? "species" : "chemical")} row={row}
    renderValue={value => <SampleValue column={column} value={value} />} />;
  // Popover buttons remain separate from editor buttons on the field labels.
  return column.data_type === "set" ? cell : <ColumnTarget column={column}>{cell}</ColumnTarget>;
}
function SampleValue({ column, value }: { column: PreviewColumn; value: string }) {
  if (column.example == null) return <span>{value}</span>;
  if (column.link_template) {
    const url = safeMetadataLink(column.link_template, value);
    return url ? <span className="link-button" title={url}>{value}</span> : <span>Invalid link template</span>;
  }
  if (column.classification) return <span>{value} <small>{column.classification.tag || "default"}</small></span>;
  if (column.smiles) return <code>{value}</code>;
  if (column.reference) return <span className="citation-ref-list">{value.split(/\s*,\s*/).map((key, index) => <span key={index} className="citation-ref-list__item"><span className="metadata-sample-link">{index > 0 ? ", " : ""}[{key}]</span></span>)}</span>;
  return <span>{value}</span>;
}

function StructurePreview({ columns }: { columns: PreviewColumn[] }) {
  return <Container maxHeight="none"><h3><Molecule width={18} height={18} aria-hidden /> Molecular structures</h3>
    {columns.length ? columns.map(c => <div key={c.name}><ColumnTarget column={c}><strong>{c.label || c.name}</strong></ColumnTarget><SmilesPreview key={c.example} column={c} /></div>) : <p className="empty-state">No SMILES column is configured.</p>}
  </Container>;
}

type SmilesRenderer = {
  Drawer: new (options: { width: number; height: number; isomeric: boolean }) => { draw: (tree: unknown, id: string, theme: string, weights: boolean) => void };
  parse: (value: string, success: (tree: unknown) => void, failure: () => void) => void;
};
function SmilesPreview({ column }: { column: PreviewColumn }) {
  const id = `metadata-molecule-${useId().replace(/:/g, "")}`;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState("Preparing molecular drawing…");
  useEffect(() => {
    if (!column.example) return;
    const renderer = (window as Window & { SmilesDrawer?: SmilesRenderer }).SmilesDrawer;
    if (!renderer) { setStatus("Molecular renderer unavailable. SMILES is shown below."); return; }
    let active = true;
    const failure = () => { if (active) setStatus("Invalid SMILES example; no molecular drawing is available."); };
    try {
      renderer.parse(column.example, tree => {
        if (!active || !canvas.current) return;
        try { new renderer.Drawer({ width: 300, height: 200, isomeric: true }).draw(tree, id, "light", false); setStatus(""); } catch { failure(); }
      }, failure);
    } catch { failure(); }
    return () => { active = false; };
  }, [column.example, id]);
  return <div className="metadata-molecule">
    {column.example && <><ColumnTarget column={column}><canvas ref={canvas} id={id} width={300} height={200} hidden={!!status} role="img" aria-label={`Molecular structure for ${column.label || column.name}`} /></ColumnTarget>{status && <p role="status">{status}</p>}</>}
    <ColumnTarget column={column}><code>{previewValue(column)}</code></ColumnTarget>
  </div>;
}

export function ClassificationPreview({ columns }: { columns: PreviewColumn[] }) {
  const rows = classificationRows(columns);
  return <section aria-label="Classification preview"><h3>Taxonomy levels</h3>
    {rows.length ? <div className="metadata-taxonomy-scroll"><ol className="metadata-taxonomy">{rows.map(({ level, lanes }, index) => <li key={level} data-classification-level={level}>
      {index > 0 && <div className="metadata-taxonomy-arrow" aria-label={`Down to level ${level}`}>↓</div>}
      <span className="metadata-taxonomy-level-label">Level {level}</span><div className="metadata-taxonomy-level-nodes">{lanes.filter(lane => lane.columns.length).map(({ tag, columns }) => <div className="metadata-taxonomy-lane" data-classification-tag={tag} key={tag} aria-label={`${tag === "default" ? "Default classification" : tag}, level ${level}`}>
        {columns.map(c => <div className="metadata-taxonomy-node" key={c.name}>
        <ColumnTarget column={c}><strong>{c.label || c.name}</strong><span>{tag === "default" ? "Default classification" : tag}</span><span>{previewValue(c)}</span>{c.default_column && <small>Default from {c.default_column}</small>}</ColumnTarget>
      </div>)}</div>)}</div>
    </li>)}</ol></div> : <p>No visible classification columns are configured.</p>}
    <p>Levels descend from greatest to lowest; equal levels share a centered row. Within each level the default comes first, followed by named types alphabetically. Arrows show level order, not inferred ancestry between example values.</p>
  </section>;
}
