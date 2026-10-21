// Explicit presentation settings for mocked API columns; type remains semantic.
export function columnViews({ search = false, results = false, order = 1 } = {}) {
  return {
    search: { apply: search, order },
    show_in_results: { apply: results, order },
    show_on_chemical_page: { apply: false, order },
    show_on_species_page: { apply: false, order },
  };
}
