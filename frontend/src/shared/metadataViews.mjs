/** View settings are normalized by the backend before reaching the UI. */
export const metadataViews = ["search", "show_in_results", "show_on_chemical_page", "show_on_species_page"];

export function metadataViewApplies(column, view) {
  return !column.hidden && column[view]?.apply === true;
}

/** Stable sorting preserves source order when positions are equal. */
export function orderMetadataColumns(columns, view) {
  return [...columns].sort((left, right) => (left[view]?.order ?? Infinity) - (right[view]?.order ?? Infinity));
}

export function defaultMetadataViews(order = 1) {
  return Object.fromEntries(metadataViews.map(view => [view, { apply: false, order }]));
}
