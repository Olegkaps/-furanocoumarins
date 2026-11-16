import { factCommentColumns, trustedFactRows } from "../shared/factTrust";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isEmpty } from "../shared/api";
import { ZoomableContainer, type ZoomableHandle } from "../shared/ui";
import config from "../config";
import { useWorkspaceSearchParams, WorkspaceLink } from "./SavedSearchWorkspace";
import {
  ArrowUpRightFromSquare,
  FontCase,
  Magnifier,
  Plus,
  Xmark,
} from "@gravity-ui/icons";
import { InfoTip } from "../shared/ui/InfoTip";
import { QueryCompareBar, type CompareSeries } from "./QueryCompareBar";
import type { RuntimeMetadataColumn } from "../shared/runtimeMetadata";
import { normalizeTreeClade, selectTreeTaxonomy } from "./treeTaxonomy";
import { usePublicConfig } from "../shared/publicConfig";
import {
  appendCladeClause,
  readCompareQueriesFromParams,
  writeCompareQuerySetToParams,
} from "./compareQueries";

class Specie {
  values_count: number;
  clades: Array<string>;

  constructor(count: number, clades: Array<string>) {
    this.values_count = count;
    this.clades = clades;
  }
}

const PATH_SEP = "›";

function isConfiguredCountValue(value: unknown): boolean {
  const normalized = String(value).replaceAll(" ", "").toLowerCase();
  return normalized !== "" && normalized !== "novalue";
}

type TreeViewCtx = {
  collapsedIds: Set<string>;
  toggleCollapsed: (
    id: string,
    pin?: { clientX: number; clientY: number },
  ) => void;
  matchIds: Set<string>;
  activeMatchId: string | null;
  spacing: TreeSpacing;
  countMode: CountMode;
};

type TreeSpacing = {
  leafPx: number;
  gapPx: number;
  /** Gap between leaf siblings when count chips are tall (0 = pack tightly). */
  leafGapPx: number;
};

function treeSpacingForSeries(seriesCount: number): TreeSpacing {
  const leafPx = config["TREE_LEAF_ROW_PX"];
  const gapPx = config["TREE_BRANCH_GAP_PX"];
  if (seriesCount <= 1) {
    return { leafPx, gapPx, leafGapPx: 0 };
  }
  if (seriesCount === 2) {
    return {
      leafPx: Math.max(leafPx, 40),
      gapPx: gapPx + 6,
      leafGapPx: 8,
    };
  }
  // 3–4 queries → 2×2 chips need extra vertical room between leaves.
  return {
    leafPx: Math.max(leafPx, 54),
    gapPx: gapPx + 14,
    leafGapPx: 16,
  };
}

function isBlankClade(name: string): boolean {
  return normalizeTreeClade(name) === "";
}

class PhilogeneticTreeNode {
  clade_name: string;
  childs: { [key: string]: PhilogeneticTreeNode };
  childs_num: number;
  clades_num: number;
  /** Pixel height for layout, including gaps between sibling branches. */
  layout_height: number;
  /** Per-query counts for compare mode (color + value). */
  series_counts: Array<{ color: string; n: number }>;
  is_visible: boolean;
  /** Column key for count-link query (optional for synthetic stems). */
  link_key: string;
  link_val: string;
  is_path_stem: boolean;
  /** Named clade immediately after an empty rank — keep count/link when unary/leaf. */
  after_empty_rank: boolean;

  constructor(clade_name: string) {
    this.clade_name = clade_name;
    this.childs = {};
    this.childs_num = 0;
    this.clades_num = 0;
    this.layout_height = 0;
    this.series_counts = [];
    this.is_visible = true;
    this.link_key = "";
    this.link_val = clade_name;
    this.is_path_stem = false;
    this.after_empty_rank = false;
  }

  add_child(
    clades: Array<string>,
    count: number,
    aggregateChildCounts: boolean,
  ) {
    const curr_clade = clades[0];
    if (!(curr_clade in this.childs)) {
      this.childs[curr_clade] = new PhilogeneticTreeNode(curr_clade);
    }
    this.clades_num += 1;
    if (aggregateChildCounts) {
      this.childs_num += count;
    }

    if (clades.length > 1) {
      this.childs[curr_clade].add_child(
        clades.slice(1),
        count,
        aggregateChildCounts,
      );
    } else {
      this.childs[curr_clade].clades_num = 1;
      this.childs[curr_clade].childs_num = count;
    }
  }

  render(
    meta: Array<string>,
    meta_names: Array<string>,
    meta_ind: number = 0,
    child_ind: number = 0,
    total_bros: number = 0,
    displayName?: string,
    ctx?: TreeViewCtx,
    nodePath: string = "",
  ) {
    const rawLabel = displayName ?? this.clade_name;
    const segmentCount = countCollapsedSegments(rawLabel);
    const isCollapsedPath = segmentCount > 1 || this.is_path_stem;
    const label = isCollapsedPath
      ? rawLabel.replace(/ /g, "\u00A0")
      : rawLabel;
    const branchWidth = estimateBranchWidth(segmentCount);
    const childNames = Object.keys(this.childs).sort((a, b) => {
      const ca = seriesCountSum(this.childs[a]);
      const cb = seriesCountSum(this.childs[b]);
      return cb - ca || a.localeCompare(b);
    });

    const pathId =
      nodePath ||
      (isBlankClade(this.clade_name) ? "__root__" : this.clade_name);
    const childCount = childNames.length;
    const subtreeHidden = ctx?.collapsedIds.has(pathId) ?? false;
    const canToggleSubtree =
      childCount > 1 &&
      pathId !== "__root__" &&
      !isCollapsedPath &&
      displayName == null;

    const wouldHideCount =
      (childCount <= 1 && total_bros === 1) ||
      (meta_ind === 1 && total_bros === 1);
    const showCount =
      !wouldHideCount ||
      (this.after_empty_rank && !isBlankClade(this.clade_name));

    const fullTitle = displayName
      ? displayName.replace(/\u00A0/g, " ")
      : meta_names[meta_ind] || rawLabel;

    const searchText = fullTitle.replace(/\u00A0/g, " ").trim();
    const isMatch = ctx?.matchIds.has(pathId) ?? false;
    const isActiveMatch = ctx?.activeMatchId === pathId;

    return (
      <div
        style={{
          width: "100%",
          backgroundColor: "var(--color-surface)",
          display: "table",
        }}
      >
        <div
          className={
            "tree-branch-cell" +
            (isMatch ? " is-search-match" : "") +
            (isActiveMatch ? " is-search-active" : "")
          }
          data-tree-node-id={pathId}
          data-tree-search-text={searchText}
          style={{
            display: "table-cell",
            verticalAlign: "middle",
            height: effectiveLayoutHeight(this, pathId, ctx),
            borderColor: "white",
            width: branchWidth,
            minWidth: branchWidth,
            maxWidth: branchWidth,
          }}
        >
          <TreeCladesAdapter
            drawLeftBorder={meta_ind === 0 || child_ind === 0}
          />
          <div className="tree-branch-line">
            <TreeCladeLine />
            {canToggleSubtree && ctx && (
              <button
                type="button"
                className="tree-subtree-toggle"
                data-tour="tree-subtree-toggle"
                title={subtreeHidden ? "Expand subtree" : "Collapse subtree"}
                aria-label={
                  subtreeHidden ? "Expand subtree" : "Collapse subtree"
                }
                onClick={(e) => {
                  e.stopPropagation();
                  const cell = (e.currentTarget as HTMLElement).closest(
                    ".tree-branch-cell",
                  ) as HTMLElement | null;
                  if (cell) {
                    const r = cell.getBoundingClientRect();
                    ctx.toggleCollapsed(pathId, {
                      clientX: r.left + r.width / 2,
                      clientY: r.top + r.height / 2,
                    });
                  } else {
                    ctx.toggleCollapsed(pathId);
                  }
                }}
              >
                <span className="tree-subtree-toggle__icon" aria-hidden>
                  {subtreeHidden ? (
                    <Plus width={12} height={12} />
                  ) : (
                    <Xmark width={12} height={12} />
                  )}
                </span>
              </button>
            )}
          </div>
          <div
            className={
              isCollapsedPath
                ? "tree-branch-label-wrap is-collapsed"
                : "tree-branch-label-wrap is-plain"
            }
          >
            <p
              className={
                isCollapsedPath
                  ? "tree-branch-label is-collapsed"
                  : "tree-branch-label is-plain"
              }
              style={{
                fontSize: config["FONT_SIZE"],
                maxWidth: Math.max(80, branchWidth - 140),
                left: 48,
              }}
              title={fullTitle}
            >
              {isCollapsedPath ? (
                <span className="tree-branch-label__text">{label}</span>
              ) : (
                label
              )}
            </p>
          </div>
          {showCount && (
            <div className="tree-branch-actions">
              <div className="tree-branch-count">
                <CountButton
                  number={this.childs_num}
                  seriesCounts={this.series_counts}
                  clade_key={this.link_key || meta[meta_ind] || ""}
                  clade_val={this.link_val || this.clade_name}
                  plain={this.is_path_stem}
                  countMode={ctx?.countMode ?? "all"}
                />
              </div>
            </div>
          )}
          <TreeCladesAdapter
            drawLeftBorder={meta_ind === 0 || child_ind === total_bros - 1}
          />
        </div>
        <div style={{ display: "table-cell", verticalAlign: "middle" }}>
          {isEmpty(this.childs) || !this.is_visible || subtreeHidden ? (
            <div>
              {subtreeHidden && canToggleSubtree && (
                <span className="tree-subtree-hidden-hint">
                  {childCount} branches hidden
                </span>
              )}
            </div>
          ) : (
            <div>
              {childNames.map((name, ind) => {
                const childPath = `${pathId}${PATH_SEP}${name}`;
                const isLast = ind === childNames.length - 1;
                const isLastFork = isLastDisplayFork(this);
                const gapH = isLastFork
                  ? (ctx?.spacing.leafGapPx ?? 0)
                  : (ctx?.spacing.gapPx ?? config["TREE_BRANCH_GAP_PX"]);
                const useBranchGap = childCount > 1 && gapH > 0;
                return (
                  <div key={name}>
                    <div className="tree-sibling">
                      {this.childs[name].render(
                        meta,
                        meta_names,
                        meta_ind + 1,
                        ind,
                        childNames.length,
                        undefined,
                        ctx,
                        childPath,
                      )}
                    </div>
                    {useBranchGap && !isLast && (
                      <div
                        className="tree-sibling-gap"
                        style={{ height: gapH }}
                        aria-hidden
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }
}

function countCollapsedSegments(label: string): number {
  const parts = label
    .split(/\s*\/\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  return Math.max(1, parts.length);
}

/** Horizontal length of a tree branch segment (px). */
function estimateBranchWidth(segmentCount: number): number {
  const n = Math.max(1, segmentCount);
  // Longer segments push clade names further from the fork / previous column.
  if (n === 1) return 290;
  return Math.max(310, Math.min(760, 250 + (n - 1) * 60));
}

function recomputeCladesNum(node: PhilogeneticTreeNode): number {
  const names = Object.keys(node.childs);
  if (names.length === 0) {
    node.clades_num = 1;
    return 1;
  }
  let sum = 0;
  names.forEach((name) => {
    sum += recomputeCladesNum(node.childs[name]);
  });
  node.clades_num = sum;
  return sum;
}

/** Pixel heights including extra gaps between sibling subtrees (not at last fork). */
function isLastDisplayFork(node: PhilogeneticTreeNode): boolean {
  const names = Object.keys(node.childs);
  if (names.length <= 1) return false;
  return names.every(
    (n) => Object.keys(node.childs[n].childs).length === 0,
  );
}

function recomputeLayoutHeight(
  node: PhilogeneticTreeNode,
  leafPx: number,
  gapPx: number,
  leafGapPx: number = 0,
): number {
  const names = Object.keys(node.childs);
  if (names.length === 0) {
    node.layout_height = leafPx;
    return leafPx;
  }
  let sum = 0;
  names.forEach((name) => {
    sum += recomputeLayoutHeight(node.childs[name], leafPx, gapPx, leafGapPx);
  });
  if (names.length > 1) {
    if (!isLastDisplayFork(node)) {
      sum += (names.length - 1) * gapPx;
    } else if (leafGapPx > 0) {
      sum += (names.length - 1) * leafGapPx;
    }
  }
  node.layout_height = sum;
  return sum;
}

/** Height taking collapsed subtrees as a single leaf row. */
function effectiveLayoutHeight(
  node: PhilogeneticTreeNode,
  pathId: string,
  ctx?: TreeViewCtx,
): number {
  const leafPx = ctx?.spacing.leafPx ?? config["TREE_LEAF_ROW_PX"];
  const gapPx = ctx?.spacing.gapPx ?? config["TREE_BRANCH_GAP_PX"];
  const leafGapPx = ctx?.spacing.leafGapPx ?? 0;
  const names = Object.keys(node.childs);
  if (names.length === 0) return leafPx;
  if (ctx?.collapsedIds.has(pathId)) return leafPx;

  let sum = 0;
  names.forEach((name) => {
    const childPath = `${pathId}${PATH_SEP}${name}`;
    sum += effectiveLayoutHeight(node.childs[name], childPath, ctx);
  });
  if (names.length > 1) {
    if (!isLastDisplayFork(node)) {
      sum += (names.length - 1) * gapPx;
    } else if (leafGapPx > 0) {
      sum += (names.length - 1) * leafGapPx;
    }
  }
  return sum;
}

function ensureChild(
  parent: PhilogeneticTreeNode,
  name: string,
): PhilogeneticTreeNode {
  if (!(name in parent.childs)) {
    parent.childs[name] = new PhilogeneticTreeNode(name);
  }
  return parent.childs[name];
}

/**
 * Build a display-only tree: levels before `fromLevel` become a path stem,
 * levels after `toLevel` are omitted. Counts are copied from the source tree.
 */
function projectTreeForDisplay(
  sourceRoot: PhilogeneticTreeNode,
  meta: string[],
  fromLevel: number,
  toLevel: number,
  spacing: TreeSpacing = treeSpacingForSeries(1),
): PhilogeneticTreeNode {
  const displayRoot = new PhilogeneticTreeNode("");

  const walk = (
    orig: PhilogeneticTreeNode,
    depth: number,
    /** Ancestor names only (not including `orig`). */
    prefix: string[],
    dParent: PhilogeneticTreeNode,
    sourceParent: PhilogeneticTreeNode,
  ) => {
    if (depth < fromLevel) {
      Object.values(orig.childs).forEach((child) => {
        walk(
          child,
          depth + 1,
          isBlankClade(orig.clade_name)
            ? prefix
            : [...prefix, orig.clade_name],
          dParent,
          orig,
        );
      });
      return;
    }

    if (depth > toLevel) {
      return;
    }

    let attach = dParent;
    if (depth === fromLevel && prefix.length > 0) {
      const stemName = prefix.filter((p) => !isBlankClade(p)).join(" / ");
      if (stemName) {
        const stem = ensureChild(dParent, stemName);
        stem.is_path_stem = true;
        // Stem represents the folded ancestors — use the parent's count.
        stem.childs_num = Math.max(stem.childs_num, sourceParent.childs_num);
        if (sourceParent.series_counts.length > 0) {
          stem.series_counts = sourceParent.series_counts.map((s) => ({ ...s }));
        }
        stem.link_key = "";
        stem.link_val = stemName;
        attach = stem;
      }
    }

    const dNode = ensureChild(attach, orig.clade_name);
    dNode.childs_num = orig.childs_num;
    dNode.series_counts = orig.series_counts.map((s) => ({ ...s }));
    dNode.link_key = meta[depth + 1] ?? "";
    dNode.link_val = orig.clade_name;
    dNode.is_path_stem = false;
    if (
      !isBlankClade(orig.clade_name) &&
      isBlankClade(attach.clade_name) &&
      !attach.is_path_stem
    ) {
      dNode.after_empty_rank = true;
    }

    if (depth < toLevel) {
      Object.values(orig.childs).forEach((child) => {
        walk(child, depth + 1, [], dNode, orig);
      });
    }
  };

  Object.values(sourceRoot.childs).forEach((child) => {
    walk(child, 0, [], displayRoot, sourceRoot);
  });
  displayRoot.childs_num = sourceRoot.childs_num;
  recomputeCladesNum(displayRoot);
  recomputeLayoutHeight(
    displayRoot,
    spacing.leafPx,
    spacing.gapPx,
    spacing.leafGapPx,
  );
  return displayRoot;
}

/** Collapse unary chains from the root into a folder-style path label. */
function collapseUnaryFromRoot(root: PhilogeneticTreeNode): {
  pathLabels: string[];
  tip: PhilogeneticTreeNode;
  metaOffset: number;
} {
  const pathLabels: string[] = [];
  let tip = root;
  let metaOffset = 0;
  let sawEmpty = false;

  while (Object.keys(tip.childs).length === 1) {
    const name = Object.keys(tip.childs)[0];
    tip = tip.childs[name];
    if (isBlankClade(name)) {
      sawEmpty = true;
    } else {
      pathLabels.push(name);
      if (sawEmpty) {
        tip.after_empty_rank = true;
        sawEmpty = false;
      }
    }
    metaOffset += 1;
  }

  return { pathLabels, tip, metaOffset };
}

/**
 * Deepest `to` in [from, maxLevel] such that the projected tree has at most
 * `maxClades` leaf tips. Monotonic in `to`, so binary search is safe.
 */
function chooseAutoDisplayTo(
  species: Array<Specie>,
  meta: Array<string>,
  from: number,
  maxLevel: number,
  maxClades: number,
): number {
  if (species.length === 0 || maxClades < 1) {
    return from;
  }
  const root = new PhilogeneticTreeNode("");
  for (const specie of species) {
    root.add_child(specie.clades, 1, false);
  }

  const leafCountAt = (to: number) =>
    projectTreeForDisplay(root, meta, from, to).clades_num;

  if (leafCountAt(maxLevel) <= maxClades) {
    return maxLevel;
  }

  let lo = from;
  let hi = maxLevel;
  let best = from;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (leafCountAt(mid) <= maxClades) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function TreeCladesAdapter({ drawLeftBorder }: { drawLeftBorder: boolean }) {
  return (
    <div
      style={
        drawLeftBorder
          ? { height: "50%" }
          : { height: "50%", borderLeft: "2px solid var(--color-ink)" }
      }
    >
      &nbsp;
    </div>
  );
}

function TreeCladeLine() {
  return (
    <hr
      className="tree-branch-hr"
      style={{
        borderColor: "var(--color-ink)",
        width: "100%",
        margin: 0,
      }}
    />
  );
}

function CountButton({
  number,
  seriesCounts,
  clade_key,
  clade_val,
  plain,
  countMode,
}: {
  number: number;
  seriesCounts?: Array<{ color: string; n: number }>;
  clade_key: string;
  clade_val: string;
  plain?: boolean;
  countMode: CountMode;
}) {
  const [searchParams] = useWorkspaceSearchParams();

  const showLink =
    !plain &&
    clade_key !== "__root__" &&
    clade_key !== "" &&
    !isBlankClade(clade_val);

  const visibleSeries = (seriesCounts ?? []).filter((s) => s.n > 0);
  const multi = (seriesCounts?.length ?? 0) > 1;
  const layoutN = visibleSeries.length;

  if (multi && layoutN === 0) {
    return null;
  }

  const chips =
    multi && layoutN > 0 ? (
      <span
        className={`tree-count-chip__series tree-count-chip__series--n${Math.min(layoutN, config["MAX_COMPARE_QUERIES"])}`}
      >
        {visibleSeries.map((s, i) => (
          <span
            key={i}
            className="tree-count-chip__num tree-count-chip__num--series"
            style={{
              color: s.color,
              borderColor: s.color,
              background: `color-mix(in srgb, ${s.color} 12%, var(--color-surface))`,
            }}
            title={countTitle(s.n, countMode)}
          >
            {formatCompactCount(s.n)}
          </span>
        ))}
      </span>
    ) : (
      <span className="tree-count-chip__num" title={countTitle(number, countMode)}>
        {formatCompactCount(number)}
      </span>
    );

  const cluster = multi && layoutN > 1;
  const blockClass =
    `tree-count-block` +
    (cluster
      ? ` tree-count-block--multi tree-count-block--n${Math.min(layoutN, config["MAX_COMPARE_QUERIES"])}`
      : " tree-count-block--single") +
    (showLink ? " tree-count-block--link" : "");

  if (!showLink) {
    return <span className={blockClass}>{chips}</span>;
  }

  let next = new URLSearchParams(searchParams);
  const nextPrimary = appendCladeClause(
    next.get("query") ?? "",
    clade_key,
    clade_val,
  );
  next.set("query", nextPrimary);
  const extras = readCompareQueriesFromParams(searchParams);
  if (extras.length > 0) {
    next = writeCompareQuerySetToParams(
      searchParams,
      nextPrimary,
      extras.map((q) => appendCladeClause(q, clade_key, clade_val)),
    );
  }
  const linkSearch = next.toString();

  return (
    <WorkspaceLink
      className={blockClass}
      data-tour="tree-subtree-link"
      path="/tree"
      params={new URLSearchParams(linkSearch)}
      title="Open subtree"
      aria-label="Open subtree"
    >
      <span className="tree-count-block__frame" aria-hidden>
        <ArrowUpRightFromSquare
          className="tree-count-block__frame-icon"
          width={10}
          height={10}
        />
      </span>
      {chips}
    </WorkspaceLink>
  );
}

/** Fit counts into ~3 characters: 999, 3.1k, 13k, 1.2M, … */
function formatCompactCount(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs < 1000) return sign + String(Math.round(abs));
  if (abs < 10000) {
    const v = abs / 1000;
    const rounded = Math.round(v * 10) / 10;
    const body =
      Math.abs(rounded - Math.round(rounded)) < 1e-9
        ? String(Math.round(rounded))
        : rounded.toFixed(1);
    return sign + body + "k";
  }
  if (abs < 1_000_000) return sign + String(Math.round(abs / 1000)) + "k";
  if (abs < 10_000_000) {
    const v = abs / 1_000_000;
    const rounded = Math.round(v * 10) / 10;
    const body =
      Math.abs(rounded - Math.round(rounded)) < 1e-9
        ? String(Math.round(rounded))
        : rounded.toFixed(1);
    return sign + body + "M";
  }
  return sign + String(Math.round(abs / 1_000_000)) + "M";
}

function countTitle(n: number, countMode: CountMode): string {
  const unit =
    countMode === "chemicals"
      ? "chemicals"
      : countMode === "articles"
        ? "articles"
        : "records";
  return `${n} ${unit}`;
}

export type CountMode = "chemicals" | "articles" | "all";

function parseCountMode(raw: string | null): CountMode {
  if (raw === "chemicals" || raw === "articles" || raw === "all") {
    return raw;
  }
  return "all";
}

function parseOptionalInt(raw: string | null): number | null {
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

type UniquesByClades = {
  [joined_clades: string]: {
    smiles: Set<string>;
    refs: Set<string>;
    total: number;
  };
};

const prefixCountsCache = new WeakMap<UniquesByClades, Map<string, Record<CountMode, number>>>();

export function countAtPrefix(
  uniquesByClades: UniquesByClades,
  pathParts: Array<string>,
  countMode: CountMode,
  smilesColumns: Array<string>,
  refColumns: Array<string>,
): number {
  let counts = prefixCountsCache.get(uniquesByClades);
  if (!counts) {
    const prefixes = new Map<string, UniquesByClades[string]>();
    for (const [joined, leaf] of Object.entries(uniquesByClades)) {
      // Empty prefix is the root, including when the first rank is blank.
      const keys = new Set(["", joined]);
      for (let i = joined.indexOf("@"); i >= 0; i = joined.indexOf("@", i + 1)) {
        keys.add(joined.slice(0, i));
      }
      for (const key of keys) {
        let total = prefixes.get(key);
        if (!total) {
          total = { total: 0, smiles: new Set(), refs: new Set() };
          prefixes.set(key, total);
        }
        total.total += leaf.total;
        leaf.smiles.forEach((value) => total.smiles.add(value));
        leaf.refs.forEach((value) => total.refs.add(value));
      }
    }
    counts = new Map(Array.from(prefixes, ([key, value]) => [key, {
      all: value.total, chemicals: value.smiles.size, articles: value.refs.size,
    }]));
    prefixCountsCache.set(uniquesByClades, counts);
  }
  if (countMode === "chemicals" && !smilesColumns.length) return 0;
  if (countMode === "articles" && !refColumns.length) return 0;
  return counts.get(pathParts.join("@"))?.[countMode] ?? 0;
}

function seriesCountSum(node: PhilogeneticTreeNode): number {
  if (node.series_counts.length > 0) {
    return node.series_counts.reduce((acc, s) => acc + s.n, 0);
  }
  return node.childs_num;
}

function leafCountFromUniques(
  u: { smiles: Set<string>; refs: Set<string>; total: number } | undefined,
  countMode: CountMode,
): number {
  if (!u) return 0;
  if (countMode === "chemicals") return u.smiles.size;
  if (countMode === "articles") return u.refs.size;
  return u.total;
}

function assignSeriesCountsToTree(
  node: PhilogeneticTreeNode,
  pathParts: Array<string>,
  series: Array<{ color: string; uniques: UniquesByClades }>,
  countMode: CountMode,
  smilesColumns: Array<string>,
  refColumns: Array<string>,
) {
  node.series_counts = series.map(({ color, uniques }) => ({
    color,
    n: countAtPrefix(
      uniques,
      pathParts,
      countMode,
      smilesColumns,
      refColumns,
    ),
  }));
  if (node.series_counts.length > 0) {
    node.childs_num = seriesCountSum(node);
  }
  Object.values(node.childs).forEach((child) => {
    assignSeriesCountsToTree(
      child,
      [...pathParts, child.clade_name],
      series,
      countMode,
      smilesColumns,
      refColumns,
    );
  });
}

function assignUniqueCountsToTree(
  node: PhilogeneticTreeNode,
  pathParts: Array<string>,
  uniquesByClades: UniquesByClades,
  smilesColumns: Array<string>,
  refColumns: Array<string>,
  countMode: "chemicals" | "articles",
) {
  node.childs_num = countAtPrefix(
    uniquesByClades,
    pathParts,
    countMode,
    smilesColumns,
    refColumns,
  );

  Object.values(node.childs).forEach((child) => {
    assignUniqueCountsToTree(
      child,
      [...pathParts, child.clade_name],
      uniquesByClades,
      smilesColumns,
      refColumns,
      countMode,
    );
  });
}

const leafCountsCache = new WeakMap<object, Map<string, UniquesByClades>>();

export function buildUniquesByClades(
  rows: Array<{ [index: string]: string }> | undefined,
  species_meta: Array<string>,
  chemicalColumns: Array<string>,
  refColumns: Array<string>,
  skipBlankChemicalValues = false,
): UniquesByClades {
  // Responses are immutable snapshots; retain alternate taxonomies while rows live.
  const cacheKey = JSON.stringify([species_meta, chemicalColumns, refColumns, skipBlankChemicalValues]);
  const cached = rows && leafCountsCache.get(rows)?.get(cacheKey);
  if (cached) return cached;
  const uniquesByClades: UniquesByClades = Object.create(null);
  rows?.forEach((row) => {
    const clades: Array<string> = [];
    species_meta.forEach((clade_name: string, ind: number) => {
      if (ind === 0) return;
      clades.push(normalizeTreeClade(row[clade_name]));
    });
    const joined_clades = clades.join("@");
    if (!(joined_clades in uniquesByClades)) {
      uniquesByClades[joined_clades] = {
        smiles: new Set(),
        refs: new Set(),
        total: 0,
      };
    }
    const u = uniquesByClades[joined_clades];
    u.total += 1;
    const chemicalValue = chemicalColumns[0] ? row[chemicalColumns[0]] : null;
    if (chemicalValue != null && (!skipBlankChemicalValues || isConfiguredCountValue(chemicalValue))) {
      u.smiles.add(chemicalValue);
    }
    if (refColumns[0] && row[refColumns[0]] != null) {
      u.refs.add(row[refColumns[0]]);
    }
  });
  if (rows) {
    let entries = leafCountsCache.get(rows);
    if (!entries) {
      entries = new Map();
      leafCountsCache.set(rows, entries);
    }
    entries.set(cacheKey, uniquesByClades);
  }
  return uniquesByClades;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildFindRegex(
  query: string,
  opts: { matchCase: boolean; regex: boolean; wholeWord: boolean },
): RegExp | null {
  if (query === "") return null;
  try {
    let source = opts.regex ? query : escapeRegExp(query);
    if (opts.wholeWord) {
      source = `(?<![\\w])(?:${source})(?![\\w])`;
    }
    return new RegExp(source, opts.matchCase ? "g" : "gi");
  } catch {
    return null;
  }
}

type SearchableNode = { id: string; text: string };

function collectSearchableNodes(
  node: PhilogeneticTreeNode,
  pathId: string,
  displayName: string | undefined,
  out: SearchableNode[],
) {
  const text = (displayName ?? node.clade_name).replace(/\u00A0/g, " ").trim();
  if (text !== "") {
    out.push({ id: pathId, text });
    // Also index path segments for collapsed labels
    text.split(/\s*\/\s*/).forEach((seg) => {
      const t = seg.trim();
      if (t && t !== text) out.push({ id: pathId, text: t });
    });
  }
  Object.keys(node.childs)
    .sort()
    .forEach((name) => {
      collectSearchableNodes(
        node.childs[name],
        `${pathId}${PATH_SEP}${name}`,
        undefined,
        out,
      );
    });
}

function ancestorIdsOf(pathId: string): string[] {
  const parts = pathId.split(PATH_SEP);
  const ids: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    ids.push(parts.slice(0, i).join(PATH_SEP));
  }
  return ids;
}

function pathLeaf(pathId: string): string {
  const parts = pathId.split(PATH_SEP);
  return parts[parts.length - 1] ?? pathId;
}

function collectPathIds(
  node: PhilogeneticTreeNode,
  pathId: string,
  out: Set<string>,
): void {
  out.add(pathId);
  Object.keys(node.childs).forEach((name) => {
    collectPathIds(node.childs[name], `${pathId}${PATH_SEP}${name}`, out);
  });
}

function displayTipPathId(
  pathLabels: string[],
  tip: PhilogeneticTreeNode,
): string {
  return (
    pathLabels.filter((p) => !isBlankClade(p)).join(PATH_SEP) ||
    (isBlankClade(tip.clade_name) ? "__root__" : tip.clade_name)
  );
}

/**
 * Keep collapsed nodes that still exist after a tree rebuild.
 * If a full path disappeared (e.g. classification tag change) but exactly one
 * node shares the same clade leaf name, remap to that path.
 */
function pruneCollapsedIds(
  prev: Set<string>,
  valid: Set<string>,
): Set<string> {
  if (prev.size === 0) return prev;

  const byLeaf = new Map<string, string[]>();
  valid.forEach((id) => {
    const leaf = pathLeaf(id);
    if (isBlankClade(leaf) || leaf === "__root__") return;
    const list = byLeaf.get(leaf);
    if (list) list.push(id);
    else byLeaf.set(leaf, [id]);
  });

  const next = new Set<string>();
  prev.forEach((id) => {
    if (valid.has(id)) {
      next.add(id);
      return;
    }
    const leaf = pathLeaf(id);
    if (isBlankClade(leaf) || leaf === "__root__") return;
    const candidates = byLeaf.get(leaf);
    if (candidates?.length === 1) {
      next.add(candidates[0]);
    }
  });

  if (next.size === prev.size) {
    let same = true;
    next.forEach((id) => {
      if (!prev.has(id)) same = false;
    });
    if (same) return prev;
  }
  return next;
}

function TreeFindBar({
  open,
  onClose,
  query,
  setQuery,
  matchCase,
  setMatchCase,
  useRegex,
  setUseRegex,
  wholeWord,
  setWholeWord,
  matchIndex,
  matchCount,
  onNext,
  onPrev,
}: {
  open: boolean;
  onClose: () => void;
  query: string;
  setQuery: (q: string) => void;
  matchCase: boolean;
  setMatchCase: (v: boolean) => void;
  useRegex: boolean;
  setUseRegex: (v: boolean) => void;
  wholeWord: boolean;
  setWholeWord: (v: boolean) => void;
  matchIndex: number;
  matchCount: number;
  onNext: () => void;
  onPrev: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="tree-find-bar"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        } else if (e.key === "Enter") {
          e.preventDefault();
          if (e.shiftKey) onPrev();
          else onNext();
        }
      }}
    >
      <Magnifier width={16} height={16} aria-hidden />
      <input
        ref={inputRef}
        type="text"
        className="tree-find-bar__input"
        placeholder="Find clade"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="Find clade"
      />
      <span className="tree-find-bar__count">
        {matchCount === 0 ? "No results" : `${matchIndex + 1} of ${matchCount}`}
      </span>
      <button
        type="button"
        className={`tree-find-bar__toggle${matchCase ? " is-active" : ""}`}
        title="Match Case"
        aria-pressed={matchCase}
        onClick={() => setMatchCase(!matchCase)}
      >
        <FontCase width={14} height={14} />
      </button>
      <button
        type="button"
        className={`tree-find-bar__toggle${wholeWord ? " is-active" : ""}`}
        title="Match Whole Word"
        aria-pressed={wholeWord}
        onClick={() => setWholeWord(!wholeWord)}
      >
        <span className="tree-find-bar__ab">Ab</span>
      </button>
      <button
        type="button"
        className={`tree-find-bar__toggle${useRegex ? " is-active" : ""}`}
        title="Use Regular Expression"
        aria-pressed={useRegex}
        onClick={() => setUseRegex(!useRegex)}
      >
        <span className="tree-find-bar__re">.*</span>
      </button>
      <button
        type="button"
        className="tree-find-bar__nav"
        title="Previous Match (⇧Enter)"
        onClick={onPrev}
      >
        ↑
      </button>
      <button
        type="button"
        className="tree-find-bar__nav"
        title="Next Match (Enter)"
        onClick={onNext}
      >
        ↓
      </button>
      <button
        type="button"
        className="tree-find-bar__close"
        title="Close (Esc)"
        onClick={onClose}
      >
        <Xmark width={14} height={14} />
      </button>
    </div>
  );
}

function PhilogeneticTree({
  species,
  meta,
  meta_names,
  countMode,
  uniquesByClades,
  compareSeriesUniques,
  smilesColumns,
  refColumns,
  displayFrom,
  displayTo,
}: {
  species: Array<Specie>;
  meta: Array<string>;
  meta_names: Array<string>;
  countMode: CountMode;
  uniquesByClades: UniquesByClades;
  compareSeriesUniques: Array<{ color: string; uniques: UniquesByClades }>;
  smilesColumns: Array<string>;
  refColumns: Array<string>;
  displayFrom: number;
  displayTo: number;
}) {
  const zoomRef = useRef<ZoomableHandle>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const pendingPinRef = useRef<{
    id: string;
    clientX: number;
    clientY: number;
  } | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [matchIndex, setMatchIndex] = useState(0);

  const sourceRoot = useMemo(() => {
    if (species.length === 0) return null;
    const aggregateChildCounts = countMode === "all";
    const root = new PhilogeneticTreeNode("");
    for (const specie of species) {
      root.add_child(specie.clades, specie.values_count, aggregateChildCounts);
    }
    if (compareSeriesUniques.length <= 1 && countMode !== "all") {
      assignUniqueCountsToTree(
        root,
        [],
        uniquesByClades,
        smilesColumns,
        refColumns,
        countMode,
      );
    }
    if (compareSeriesUniques.length > 1) {
      assignSeriesCountsToTree(
        root,
        [],
        compareSeriesUniques,
        countMode,
        smilesColumns,
        refColumns,
      );
    }
    return root;
  }, [
    species,
    countMode,
    uniquesByClades,
    compareSeriesUniques,
    smilesColumns,
    refColumns,
  ]);

  const treeModel = useMemo(() => {
    if (!sourceRoot) return null;
    const maxLevel = Math.max(0, meta.length - 2);
    const from = Math.max(0, Math.min(displayFrom, maxLevel));
    const to = Math.max(from, Math.min(displayTo, maxLevel));
    const spacing = treeSpacingForSeries(compareSeriesUniques.length);
    const projected = projectTreeForDisplay(sourceRoot, meta, from, to, spacing);
    const collapsed = collapseUnaryFromRoot(projected);
    return { projected, ...collapsed, from, to, spacing };
  }, [sourceRoot, meta, displayFrom, displayTo, compareSeriesUniques.length]);

  useEffect(() => {
    if (!treeModel) return;
    const { pathLabels, tip, projected } = treeModel;
    const valid = new Set<string>();
    if (pathLabels.length > 0) {
      collectPathIds(tip, displayTipPathId(pathLabels, tip), valid);
    } else {
      collectPathIds(projected, "__root__", valid);
    }
    setCollapsedIds((prev) => pruneCollapsedIds(prev, valid));
  }, [treeModel]);

  const toggleCollapsed = useCallback(
    (id: string, pin?: { clientX: number; clientY: number }) => {
      if (pin) {
        pendingPinRef.current = { id, clientX: pin.clientX, clientY: pin.clientY };
      }
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [],
  );

  useLayoutEffect(() => {
    const pin = pendingPinRef.current;
    if (!pin) return;
    pendingPinRef.current = null;
    const el = document.querySelector(
      `[data-tree-node-id="${CSS.escape(pin.id)}"]`,
    ) as HTMLElement | null;
    if (el) {
      zoomRef.current?.keepElementAtClientPoint(
        el,
        pin.clientX,
        pin.clientY,
      );
    }
  }, [collapsedIds]);

  const searchable = useMemo(() => {
    if (!treeModel) return [] as SearchableNode[];
    const out: SearchableNode[] = [];
    const { pathLabels, tip, projected } = treeModel;
    if (pathLabels.length > 0) {
      const tipId =
        pathLabels.filter((p) => !isBlankClade(p)).join(PATH_SEP) ||
        tip.clade_name;
      collectSearchableNodes(tip, tipId, pathLabels.join(" / "), out);
    } else {
      collectSearchableNodes(projected, "__root__", "", out);
    }
    return out;
  }, [treeModel]);

  const matchIdsList = useMemo(() => {
    const re = buildFindRegex(findQuery, {
      matchCase,
      regex: useRegex,
      wholeWord,
    });
    if (!re) return [] as string[];
    const seen = new Set<string>();
    const ids: string[] = [];
    searchable.forEach(({ id, text }) => {
      re.lastIndex = 0;
      if (re.test(text) && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    });
    return ids;
  }, [searchable, findQuery, matchCase, useRegex, wholeWord]);

  useEffect(() => {
    setMatchIndex(0);
  }, [findQuery, matchCase, useRegex, wholeWord, matchIdsList.length]);

  const activeMatchId =
    matchIdsList.length > 0
      ? matchIdsList[Math.min(matchIndex, matchIdsList.length - 1)]
      : null;

  const goMatch = useCallback(
    (dir: 1 | -1) => {
      if (matchIdsList.length === 0) return;
      setMatchIndex(
        (i) => (i + dir + matchIdsList.length) % matchIdsList.length,
      );
    },
    [matchIdsList.length],
  );

  // Expand ancestors and center on active match
  useEffect(() => {
    if (!activeMatchId) return;
    const ancestors = ancestorIdsOf(activeMatchId);
    setCollapsedIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      ancestors.forEach((id) => {
        if (next.has(id)) {
          next.delete(id);
          changed = true;
        }
      });
      // Also expand the match node itself if it was collapsed
      if (next.has(activeMatchId)) {
        next.delete(activeMatchId);
        changed = true;
      }
      return changed ? next : prev;
    });

    const t = window.setTimeout(() => {
      const el = document.querySelector(
        `[data-tree-node-id="${CSS.escape(activeMatchId)}"]`,
      ) as HTMLElement | null;
      if (el) zoomRef.current?.centerOnElement(el);
    }, 50);
    return () => window.clearTimeout(t);
  }, [activeMatchId, matchIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isFind = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f";
      if (isFind) {
        e.preventDefault();
        setFindOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!treeModel || species.length === 0) {
    return <div></div>;
  }

  const { pathLabels, tip, metaOffset, projected, spacing } = treeModel;
  const collapsedLabel = pathLabels.join(" / ");
  const tipId =
    pathLabels.filter((p) => !isBlankClade(p)).join(PATH_SEP) ||
    (isBlankClade(tip.clade_name) ? "__root__" : tip.clade_name);

  const ctx: TreeViewCtx = {
    collapsedIds,
    toggleCollapsed,
    matchIds: new Set(matchIdsList),
    activeMatchId,
    spacing,
    countMode,
  };

  return (
    <div className="tree-viewport-wrap" data-tour="tree-viewport">
      <TreeFindBar
        open={findOpen}
        onClose={() => setFindOpen(false)}
        query={findQuery}
        setQuery={setFindQuery}
        matchCase={matchCase}
        setMatchCase={setMatchCase}
        useRegex={useRegex}
        setUseRegex={setUseRegex}
        wholeWord={wholeWord}
        setWholeWord={setWholeWord}
        matchIndex={matchIndex}
        matchCount={matchIdsList.length}
        onNext={() => goMatch(1)}
        onPrev={() => goMatch(-1)}
      />
      <ZoomableContainer ref={zoomRef}>
        {pathLabels.length > 0
          ? tip.render(
              meta,
              meta_names,
              metaOffset,
              0,
              1,
              collapsedLabel,
              ctx,
              tipId,
            )
          : projected.render(
              meta,
              meta_names,
              0,
              0,
              0,
              undefined,
              ctx,
              "__root__",
            )}
      </ZoomableContainer>
    </div>
  );
}

const DEPTH_INFO =
  "Limits which taxonomic ranks are drawn. Levels before “from” are folded into one path stem; levels after “to” are hidden. Counts are unchanged. If “to” is not set, it is chosen automatically so at most a configured number of leaf tips are drawn.";

const EMPTY_COMPARE_SERIES: CompareSeries[] = [];

function PhilogeneticTreeOrNull({
  response,
  compareSeries = EMPTY_COMPARE_SERIES,
  colorsByQuery = {},
  primaryQuery = "",
  compareBarPrimaryQuery = primaryQuery,
}: {
  response: { [index: string]: any };
  compareSeries?: CompareSeries[];
  colorsByQuery?: Record<string, string>;
  primaryQuery?: string;
  compareBarPrimaryQuery?: string;
}) {
  const publicConfig = usePublicConfig();
  const [searchParams, setSearchParams] = useWorkspaceSearchParams();

  const tag = searchParams.get("tag") || "original";
  const countMode = parseCountMode(searchParams.get("count"));
  const trustedOnly = searchParams.get("facts") === "trusted";
  const chemicalIdentityMode = searchParams.get("chemical_identity") === "all" ? "all" : "planar";
  const displayFrom = parseOptionalInt(searchParams.get("from")) ?? 0;
  const displayTo = parseOptionalInt(searchParams.get("to"));

  const patchParams = (patch: Record<string, string | null>) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        Object.entries(patch).forEach(([key, value]) => {
          if (value == null || value === "") {
            next.delete(key);
          } else {
            next.set(key, value);
          }
        });
        return next;
      },
      { replace: true },
    );
  };

  const { taxonomy, species_meta, meta_names, cladeLevels, smilesColumns,
    refColumns, uniquesByClades, seriesForTree, species } = useMemo(() => {
    const taxonomy = selectTreeTaxonomy(
      (response["metadata"] ?? []) as RuntimeMetadataColumn[],
      tag,
    );
    const species_meta = ["__root__", ...taxonomy.columns.map((column) => column.column)];
    const meta_names = ["__root__", ...taxonomy.columns.map((column) => column.name)];

    const cladeLevels = meta_names.slice(1).map((name, index) => ({
      index,
      name: name || species_meta[index + 1] || `Level ${index + 1}`,
    }));

    const configuredChemicalColumn = (response["metadata"] ?? []).find(
      (m: { [index: string]: unknown }) => m["entity_count_key"] === "chemical",
    )?.["column"];
    const chemicalKeyColumn = (response["metadata"] ?? []).find(
      (m: RuntimeMetadataColumn) => m.primary_key && m.domain === "chemical",
    )?.["column"];
    const chemicalColumn = chemicalIdentityMode === "all" ? chemicalKeyColumn : configuredChemicalColumn ?? chemicalKeyColumn;
    const smilesColumns = typeof chemicalColumn === "string" && chemicalColumn !== ""
      ? [chemicalColumn]
      : (
      (response["metadata"] ?? []) as RuntimeMetadataColumn[]
    )
      .filter((m) => m.smiles)
      .map((m) => m["column"]);
    const skipBlankChemicalValues = Boolean(chemicalColumn);
    const refColumns = (
      (response["metadata"] ?? []) as RuntimeMetadataColumn[]
    )
      .filter((m) => m.reference)
      .map((m) => m["column"]);

    const commentColumns = factCommentColumns(response["metadata"] ?? []);
    const uniquesByClades = buildUniquesByClades(
      trustedFactRows(response["data"], commentColumns, trustedOnly),
      species_meta,
      smilesColumns,
      refColumns,
      skipBlankChemicalValues,
    );

    const seriesForTree =
      compareSeries.length > 1
        ? compareSeries.map((s) => ({
            color: s.color,
            uniques: buildUniquesByClades(
              trustedFactRows(s.response["data"], factCommentColumns(s.response["metadata"] ?? []), trustedOnly),
              species_meta,
              smilesColumns,
              refColumns,
              skipBlankChemicalValues,
            ),
          }))
        : [];

    const counts: { [index: string]: number } = {};
    if (seriesForTree.length > 1) {
      const pathSet = new Set<string>();
      seriesForTree.forEach((s) => {
        Object.keys(s.uniques).forEach((p) => pathSet.add(p));
      });
      pathSet.forEach((joined_clades) => {
        counts[joined_clades] = seriesForTree.reduce(
          (acc, s) =>
            acc + leafCountFromUniques(s.uniques[joined_clades], countMode),
          0,
        );
      });
    } else {
      Object.entries(uniquesByClades).forEach(([joined_clades, u]) => {
        counts[joined_clades] = leafCountFromUniques(u, countMode);
      });
    }

    const species = [] as Array<Specie>;
    Object.entries(counts).forEach(([joined_clades, count]) => {
      species.push(new Specie(count, joined_clades.split("@")));
    });
    return { taxonomy, species_meta, meta_names, cladeLevels, smilesColumns,
      refColumns, uniquesByClades, seriesForTree, species };
  }, [response, tag, compareSeries, countMode, chemicalIdentityMode, trustedOnly]);

  const maxLevel = Math.max(0, cladeLevels.length - 1);
  const effectiveFrom = Math.min(displayFrom, maxLevel);

  const effectiveTo = useMemo(() =>
    displayTo == null
      ? chooseAutoDisplayTo(
          species,
          species_meta,
          effectiveFrom,
          maxLevel,
          config["TREE_MAX_VISIBLE_CLADES"],
        )
      : Math.max(effectiveFrom, Math.min(displayTo, maxLevel)),
    [displayTo, species, species_meta, effectiveFrom, maxLevel],
  );

  if (isEmpty(response)) {
    return <div></div>;
  }

  const treeToolbar = (
    <div className="panel tree-toolbar">
      <div className="tree-toolbar__group" data-tour="tree-taxonomy">
        <span className="tree-toolbar__label">
          Select classification
          {publicConfig.taxonomy_info && <InfoTip text={publicConfig.taxonomy_info} label="About taxonomy sources" />}
        </span>
        <div className="tree-toolbar__buttons">
          {taxonomy.tags.map((item) => (
              <button
                key={item}
                type="button"
                className={`btn-toggle${item === tag ? " is-active" : ""}`}
                onClick={() => {
                  patchParams({
                    tag: item,
                    from: null,
                    to: null,
                  });
                }}
              >
                {item}
              </button>
            ))}
        </div>
      </div>

      <div className="tree-toolbar__divider" aria-hidden />

      <div className="tree-toolbar__group" data-tour="tree-count-mode">
        <span className="tree-toolbar__label">
          Number of
          <InfoTip text={`Chemical identity: ${smilesColumns.join(", ") || "none configured"}. Articles count distinct references from ${refColumns.join(", ") || "none configured"}. All counts observation rows. Each distinct nonempty chemical identity counts once per comparison series.`} />
        </span>
        <div className="tree-toolbar__buttons">
          {(["chemicals", "articles", "all"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`btn-toggle${mode === countMode ? " is-active" : ""}`}
              onClick={() => {
                patchParams({ count: mode === "all" ? null : mode });
              }}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>

      <div className="tree-toolbar__divider" aria-hidden />

      <div className="tree-toolbar__group" role="group" aria-label="Fact trust">
        <span className="tree-toolbar__label">Facts</span>
        <div className="tree-toolbar__buttons">
          {([false, true] as const).map(trusted => (
            <button key={String(trusted)} type="button" className={`btn-toggle${trusted === trustedOnly ? " is-active" : ""}`}
              aria-pressed={trusted === trustedOnly} onClick={() => patchParams({ facts: trusted ? "trusted" : null })}>
              {trusted ? "Trusted only" : "All facts"}
            </button>
          ))}
        </div>
      </div>

      <div className="tree-toolbar__divider" aria-hidden />

      <div className="tree-toolbar__group" role="group" aria-label="Chemical identity">
        <span className="tree-toolbar__label">Chemicals</span>
        <div className="tree-toolbar__buttons">
          {(["planar", "all"] as const).map(mode => (
            <button key={mode} type="button" className={`btn-toggle${mode === chemicalIdentityMode ? " is-active" : ""}`} aria-pressed={mode === chemicalIdentityMode} onClick={() => patchParams({ chemical_identity: mode })}>
              {mode === "planar" ? "Planar" : "All"}
            </button>
          ))}
        </div>
      </div>

      <div className="tree-toolbar__divider" aria-hidden />

      <div className="tree-toolbar__group" data-tour="tree-depth">
        <span className="tree-toolbar__label">
          Show ranks
          <InfoTip text={DEPTH_INFO} label="About display depth" />
        </span>
        <div className="tree-toolbar__depth">
          <label>
            from
            <select
              value={effectiveFrom}
              onChange={(e) => {
                const v = Number(e.target.value);
                const nextTo =
                  displayTo == null ? null : Math.max(displayTo, v);
                patchParams({
                  from: v === 0 ? null : String(v),
                  to: nextTo == null ? null : String(nextTo),
                });
              }}
            >
              {cladeLevels
                .filter((lvl) => lvl.index <= effectiveTo)
                .map((lvl) => (
                  <option key={lvl.index} value={lvl.index}>
                    {lvl.index + 1}. {lvl.name}
                  </option>
                ))}
            </select>
          </label>
          <label>
            to
            <select
              value={effectiveTo}
              onChange={(e) => {
                const v = Number(e.target.value);
                const nextFrom = Math.min(displayFrom, v);
                patchParams({
                  from: nextFrom === 0 ? null : String(nextFrom),
                  // Persist explicit choice (including maxLevel) so auto does not override.
                  to: String(v),
                });
              }}
            >
              {cladeLevels
                .filter((lvl) => lvl.index >= effectiveFrom)
                .map((lvl) => (
                  <option key={lvl.index} value={lvl.index}>
                    {lvl.index + 1}. {lvl.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
      </div>

      <div className="tree-toolbar__divider" aria-hidden />

      <div
        className="tree-toolbar__group tree-toolbar__group--compare"
        data-tour="tree-compare"
      >
        <QueryCompareBar
          primaryQuery={compareBarPrimaryQuery}
          colorsByQuery={colorsByQuery}
        />
      </div>
    </div>
  );

  if (species.length <= 1) {
    return (
      <div className="tree-page">
        {treeToolbar}
        <p className="empty-state">
          Phylogenetic tree is shown when the result contains at least two taxa.
          {species.length === 1
            ? " The current selection has only one species — open the result table or broaden the search."
            : " No taxa matched the current filters."}
        </p>
      </div>
    );
  }

  return (
    <div className="tree-page">
      {treeToolbar}
      <PhilogeneticTree
        species={species}
        meta={species_meta}
        meta_names={meta_names}
        countMode={countMode}
        uniquesByClades={uniquesByClades}
        compareSeriesUniques={seriesForTree}
        smilesColumns={smilesColumns}
        refColumns={refColumns}
        displayFrom={effectiveFrom}
        displayTo={effectiveTo}
      />
    </div>
  );
}

export default PhilogeneticTreeOrNull;
