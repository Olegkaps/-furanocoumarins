type Span = { start: number; end: number; column: string };

// Search alternatives arrive as validated backend expressions. Locate column
// tokens only, leaving parsing and query validity to the backend.
function columnSpans(query: string): Span[] {
  const spans: Span[] = [];
  for (let i = 0; i < query.length;) {
    if (query[i] === "[") {
      const end = query.indexOf("]", i + 1);
      i = end < 0 ? query.length : end + 1;
      continue;
    }
    if (query[i] === "'") {
      i++;
      while (i < query.length) {
        if (query[i++] !== "'") continue;
        if (query[i] === "'") { i++; continue; }
        break;
      }
      continue;
    }
    const identifier = /^[A-Za-z][A-Za-z0-9_]*/.exec(query.slice(i));
    if (!identifier) { i++; continue; }
    const end = i + identifier[0].length;
    if (/^\s*(?:!=|<=|>=|=|<|>|LIKE\b|CONTAINS\b|SUBSTRUCTURE\b)/.test(query.slice(end))) {
      spans.push({ start: i, end, column: identifier[0] });
    }
    i = end;
  }
  return spans;
}

export function alternativeQueryParts(original: string, query: string, from: string, to: string) {
  const before = columnSpans(original);
  const after = columnSpans(query);
  const parts: { text: string; changed: boolean }[] = [];
  let position = 0;
  after.forEach((span, index) => {
    if (before[index]?.column !== from || span.column !== to) return;
    if (position < span.start) parts.push({ text: query.slice(position, span.start), changed: false });
    parts.push({ text: query.slice(span.start, span.end), changed: true });
    position = span.end;
  });
  if (position < query.length) parts.push({ text: query.slice(position), changed: false });
  return parts;
}
