import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import { api } from "../../shared/api";
import { remarkScripts } from "./remarkScripts.mjs";
import { expandMarkdownMacros, parseMarkdownMacros, type MarkdownMacros } from "./markdownMacros.mjs";

export const MACROS_PAGE = "site-markdown-macros";
export const MACROS_CHANGED = "markdown-macros-changed";

export function MarkdownContent({ content, draft }: { content: string; draft?: string }) {
  const [macros, setMacros] = useState<MarkdownMacros>({});
  useEffect(() => {
    let active = true;
    let generation = 0;
    const load = () => {
      const current = ++generation;
      void api.get(`/pages/${MACROS_PAGE}`, { responseType: "text" }).then(({ data }) => {
        if (active && current === generation) setMacros(parseMarkdownMacros(typeof data === "string" ? data : ""));
      }).catch(() => { if (active && current === generation) setMacros({}); });
    };
    load();
    window.addEventListener(MACROS_CHANGED, load);
    window.addEventListener("focus", load);
    return () => { active = false; window.removeEventListener(MACROS_CHANGED, load); window.removeEventListener("focus", load); };
  }, []);
  let selected = macros;
  if (draft !== undefined) { try { selected = parseMarkdownMacros(draft); } catch { /* Keep saved definitions until the draft is valid. */ } }
  return <ReactMarkdown remarkPlugins={[remarkScripts]}>{expandMarkdownMacros(content, selected)}</ReactMarkdown>;
}
