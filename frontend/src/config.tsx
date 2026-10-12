const config = {
    "FONT_SIZE": "1rem",
    // Production uses Caddy as a same-origin BFF so HttpOnly refresh cookies
    // remain first-party. Vite development still calls its configured backend.
    "BASE_URL": import.meta.env.PROD
        ? window.location.origin
        : import.meta.env.VITE_REACT_APP_BACKEND_SOURCE || "http://localhost:8081",
    "MAX_TABLES_COUNT": 15,
    /** Auto-pick tree “to” rank so drawn leaf clades stay at most this many (when URL has no `to`). */
    "TREE_MAX_VISIBLE_CLADES": 40,
    /** Vertical size of one leaf row in the phylogenetic tree (px). */
    "TREE_LEAF_ROW_PX": 34,
    /** Extra vertical gap between sibling subtrees (px); leaves in different branches get this separation. */
    "TREE_BRANCH_GAP_PX": 18,
    /** Max number of queries to compare at once (including the primary). */
    "MAX_COMPARE_QUERIES": 4,
    /**
     * 8 high-contrast colors for compare-query chips. Assigned randomly without
     * reuse inside the active set (see allocateCompareColor).
     */
    "COMPARE_QUERY_COLORS": [
        "#D97706",
        "#2563EB",
        "#16A34A",
        "#DC2626",
        "#0891B2",
        "#CA8A04",
        "#9A3412",
        "#1E3A8A",
    ],
    /** Client-side TTL for cached /search, /metadata, /article responses (ms). */
    "API_CACHE_TTL_MS": 30 * 60 * 1000,
    /** Keep query-history groups for this long (default ~1.5 years). */
    "QUERY_HISTORY_RETENTION_MS": 18 * 30 * 24 * 60 * 60 * 1000,
    /** Developer initials shown in the site footer (replace the placeholder). */
    "DEVELOPER_INITIALS": "🍩 Oleg Kapshayi",
}


export default config;
