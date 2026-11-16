export type MetadataIssue = { path: (string | number)[]; message: string; offset?: number };
export type JsonRange = { start: number; end: number; line: number; column: number };
export const pathKey = (path: (string | number)[]) => JSON.stringify(path);
export const issueLocation = (path: (string | number)[]) => path.reduce<string>((label, part) => typeof part === "number" ? `${label}[${part}]` : `${label}${label ? "." : ""}${part}`, "");

// Maps positions only: JSON.parse owns syntax, and the server owns metadata rules.
export function jsonSourceRanges(raw: string): Map<string, JsonRange> {
  const ranges = new Map<string, JsonRange>();
  try { JSON.parse(raw); } catch { return ranges; }

  const tokens = [...raw.matchAll(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}[\],:]/g)];
  const lineStarts = [0, ...[...raw.matchAll(/\n/g)].map(match => match.index! + 1)];
  let index = 0;

  const visit = (path: (string | number)[]) => {
    const first = tokens[index++];
    const start = first.index!;
    if (first[0] === "{" || first[0] === "[") {
      const object = first[0] === "{";
      let item = 0;
      while (tokens[index][0] !== (object ? "}" : "]")) {
        const key = object ? JSON.parse(tokens[index++][0]) as string : item++;
        if (object) index++;
        visit([...path, key]);
        if (tokens[index][0] === ",") index++;
      }
      index++;
    }

    const last = tokens[index - 1];

    let low = 0, high = lineStarts.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (lineStarts[middle] <= start) low = middle;
      else high = middle;
    }

    ranges.set(pathKey(path), { start, end: last.index! + last[0].length, line: low + 1, column: start - lineStarts[low] + 1 });
  };

  try { visit([]); } catch { ranges.clear(); } // Deep JSON must remain editable even if mapping exceeds the call stack.
  return ranges;
}

export function issueRange(raw: string, issue: MetadataIssue, ranges = jsonSourceRanges(raw)): JsonRange {
  if (issue.offset !== undefined) {
    const start = Math.min(issue.offset, Math.max(0, raw.length - 1));
    const before = raw.slice(0, start).split("\n");
    return { start, end: Math.min(raw.length, start + 1), line: before.length, column: before[before.length - 1].length + 1 };
  }
  for (let length = issue.path.length; length >= 0; length--) {
    const found = ranges.get(pathKey(issue.path.slice(0, length)));
    if (found) return found;
  }
  return { start: 0, end: raw.length ? 1 : 0, line: 1, column: 1 };
}

export function syntaxIssue(raw: string, error: unknown): MetadataIssue {
  const message = error instanceof Error ? error.message : "Invalid JSON";
  const position = /position (\d+)/.exec(message);
  const line = /line (\d+) column (\d+)/.exec(message);
  const offset = position ? Number(position[1]) : line ? raw.split("\n").slice(0, Number(line[1]) - 1).reduce((sum, text) => sum + text.length + 1, 0) + Number(line[2]) - 1 : raw.length;
  return { path: [], message, offset };
}
