export function classificationColumn(columns, rank) {
  const matching = columns.filter((column) => column.classification?.level === rank);
  return matching.find((column) => !column.classification.tag || ["default", "original"].includes(column.classification.tag))?.column ?? matching[0]?.column;
}

function textValue(value) {
  if (Array.isArray(value)) return textValue(value[0]);
  if (value == null) return "";
  return String(value).trim();
}

export function recordTitle(kind, columns, item) {
  if (kind === "species") {
    const genus = textValue(item[classificationColumn(columns, 1) ?? ""]);
    const species = textValue(item[classificationColumn(columns, 0) ?? ""]);
    if (genus || species) return [genus, species].filter(Boolean).join(" ");
  }
  const primary = columns.find((column) => column.primary_key);
  const chemicalNames = kind === "chemicals" ? columns.find((column) => column !== primary
    && (/(?:^|_)(?:chemical_)?names?(?:$|_)/i.test(column.column) || /trivial name/i.test(column.name))) : undefined;
  const preferred = chemicalNames ?? columns.find((column) => column !== primary && /^(?:chemical_?name|name|names|title)$/i.test(column.column));
  const name = textValue(item[preferred?.column ?? ""]);
  return (kind === "chemicals" ? name.split("=")[0].trim() : name) || textValue(item[primary?.column ?? ""]) || "Untitled record";
}

function pageStorageKey(kind, direction, cursor) {
  return `catalog-page:${kind}:${direction}:${encodeURIComponent(cursor)}`;
}

// Cursor values do not encode an ordinal. The first page is known from the
// URL; later pages are known only after this browser session followed a link.
export function catalogPageNumber(kind, cursor, before, storage) {
  if (!cursor && !before) return 1;
  const direction = cursor ? "cursor" : "before";
  const value = storage?.getItem(pageStorageKey(kind, direction, cursor || before));
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 ? page : null;
}

export function rememberCatalogPageNumber(kind, direction, cursor, page, storage) {
  if (storage && Number.isSafeInteger(page) && page > 0) {
    storage.setItem(pageStorageKey(kind, direction, cursor), String(page));
  }
}

export function cachedCatalogCountRequest(requests, kind, load) {
  let request = requests.get(kind);
  if (!request) {
    request = Promise.resolve().then(load).finally(() => {
      if (requests.get(kind) === request) requests.delete(kind);
    });
    requests.set(kind, request);
  }
  return request;
}

export function normalizeCatalogQuery(query) {
  return query.trim().toLowerCase();
}

export function catalogQueryKey(kind, query, pageSize) {
  return JSON.stringify([kind, normalizeCatalogQuery(query), pageSize]);
}
