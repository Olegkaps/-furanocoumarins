// Definitions use \newcommand{\name}[argument count]{Markdown body}.
function group(text, start, open = "{", close = "}") {
  if (text[start] !== open) return null;
  let depth = 1;
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\" && (text[i + 1] === open || text[i + 1] === close)) { i++; continue; }
    if (text[i] === open) depth++;
    if (text[i] === close && --depth === 0) return { value: text.slice(start + 1, i), end: i + 1 };
  }
  return null;
}

export function parseMarkdownMacros(text) {
  const macros = Object.create(null);
  let i = 0;
  while (i < text.length) {
    while (/\s/.test(text[i] ?? "") && i < text.length) i++;
    if (i === text.length) break;
    if (!text.startsWith("\\newcommand", i)) throw new Error("Expected \\newcommand definition.");
    i += "\\newcommand".length;
    while (/\s/.test(text[i] ?? "") && i < text.length) i++;
    const name = group(text, i);
    if (!name || !/^\\[a-zA-Z]+$/.test(name.value)) throw new Error("Expected a command name such as {\\species}.");
    i = name.end;
    while (/\s/.test(text[i] ?? "") && i < text.length) i++;
    let count = 0;
    if (text[i] === "[") {
      const args = group(text, i, "[", "]");
      if (!args || !/^[0-9]+$/.test(args.value)) throw new Error("Expected an argument count in brackets.");
      count = Number(args.value);
      if (!Number.isSafeInteger(count)) throw new Error("Invalid argument count.");
      i = args.end;
      while (/\s/.test(text[i] ?? "") && i < text.length) i++;
    }
    const body = group(text, i);
    if (!body) throw new Error("Expected a balanced command body.");
    macros[name.value.slice(1)] = { count, body: body.value };
    i = body.end;
  }
  return macros;
}

function expandWithArgs(text, macros, depth = 0, budget = { remaining: 100000 }) {
  if (depth >= 32 || budget.remaining <= 0) return text;
  let result = "";
  for (let i = 0; i < text.length;) {
    if (budget.remaining <= 0) { result += text.slice(i); break; }
    const command = /^\\([a-zA-Z]+)/.exec(text.slice(i));
    if (!command || !macros[command[1]]) { result += text[i++]; continue; }
    const macro = macros[command[1]];
    let end = i + command[0].length;
    const args = [];
    for (let n = 0; n < macro.count; n++) {
      const arg = group(text, end);
      if (!arg) break;
      args.push(arg.value);
      end = arg.end;
    }
    if (args.length !== macro.count) { result += command[0]; i += command[0].length; continue; }
    const pieces = [];
    let size = 0, position = 0;
    for (const placeholder of macro.body.matchAll(/#([1-9][0-9]*)/g)) {
      const prefix = macro.body.slice(position, placeholder.index);
      const value = args[Number(placeholder[1]) - 1] ?? placeholder[0];
      size += prefix.length + value.length;
      if (size > budget.remaining) break;
      pieces.push(prefix, value);
      position = placeholder.index + placeholder[0].length;
    }
    if (size <= budget.remaining) {
      const suffix = macro.body.slice(position);
      size += suffix.length;
      pieces.push(suffix);
    }
    if (size > budget.remaining) { result += text.slice(i, end); i = end; continue; }
    const body = pieces.join("");
    budget.remaining -= body.length;
    const expanded = expandProtected(body, macros, depth + 1, budget);
    result += expanded;
    i = end;
  }
  return result;
}

function expandProtected(text, macros, depth, budget) {
  const code = /(^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$))|(^ {0,3}\t[^\n]*(?:\n|$)|^ {4}[^\n]*(?:\n|$))|(`+)([\s\S]*?)\4/gm;
  let result = "", last = 0;
  for (const match of text.matchAll(code)) {
    if (match.index < last) continue;
    result += expandWithArgs(text.slice(last, match.index), macros, depth, budget);
    let end = match.index + match[0].length;
    if (match[2]) {
      const marker = match[2][0];
      const closer = new RegExp(`^ {0,3}${marker}{${match[2].length},}[ \t]*(?=\n|$)`, "gm");
      closer.lastIndex = end;
      const closing = closer.exec(text);
      end = closing ? closing.index + closing[0].length : text.length;
    }
    result += text.slice(match.index, end);
    last = end;
  }
  return result + expandWithArgs(text.slice(last), macros, depth, budget);
}

export function expandMarkdownMacros(text, macros) {
  return expandProtected(text, macros, 0, { remaining: 100000 });
}
