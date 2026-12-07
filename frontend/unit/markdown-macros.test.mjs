import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMarkdownMacros, expandMarkdownMacros } from "../src/features/editable-page/markdownMacros.mjs";

test("shared commands expand arguments, nested groups and other commands", () => {
  const macros = parseMarkdownMacros(String.raw`\newcommand{\species}[1]{*#1*}
\newcommand{\pair}[2]{\species{#1} and #2}
\newcommand{\site}{Furanocoumarins}`);
  assert.equal(expandMarkdownMacros(String.raw`\pair{A {B}}{C} at \site`, macros), "*A {B}* and C at Furanocoumarins");
});

test("code and unknown commands stay intact and recursive definitions terminate", () => {
  const macros = parseMarkdownMacros(String.raw`\newcommand{\x}{expanded}\newcommand{\loop}{\loop}`);
  const input = "\\x `\\x`\n```\n\\x\n```\n\\unknown \\loop";
  assert.equal(expandMarkdownMacros(input, macros), "expanded `\\x`\n```\n\\x\n```\n\\unknown \\loop");
});

test("invalid definition is reported", () => {
  assert.throws(() => parseMarkdownMacros(String.raw`\newcommand{\x}[1]{unclosed`), /balanced/);
});

test("unclosed and indented code and code produced by macros do not expand", () => {
  const macros = parseMarkdownMacros(String.raw`\newcommand{\x}{expanded}\newcommand{\code}[1]{` + "`#1`" + "}");
  assert.equal(expandMarkdownMacros("    \\x\n\\code{\\x}\n```\n\\x", macros), "    \\x\n`\\x`\n```\n\\x");
});

test("large repeated expansions stay bounded and leave remaining invocations visible", () => {
  const macros = parseMarkdownMacros(`\\newcommand{\\x}{${"a".repeat(9000)}}`);
  const result = expandMarkdownMacros("\\x".repeat(5000), macros);
  assert.ok(result.length < 120000);
  assert.ok(result.includes("\\x"));
});

test("longer closing fences and tab-indented blocks follow Markdown code rules", () => {
  const macros = parseMarkdownMacros(String.raw`\newcommand{\x}{expanded}`);
  assert.equal(expandMarkdownMacros("```\n\\x\n````\n\\x\n\t\\x", macros), "```\n\\x\n````\nexpanded\n\t\\x");
});

test("repeated large arguments do not materialize excessive expanded text", () => {
  const macros = parseMarkdownMacros(`\\newcommand{\\x}[1]{${"#1".repeat(4000)}}`);
  const input = `\\x{${"a".repeat(9000)}}`;
  assert.equal(expandMarkdownMacros(input, macros), input);
});
