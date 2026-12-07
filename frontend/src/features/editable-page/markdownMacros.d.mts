export type MarkdownMacros = Record<string, { count: number; body: string }>;
export function parseMarkdownMacros(text: string): MarkdownMacros;
export function expandMarkdownMacros(text: string, macros: MarkdownMacros): string;
