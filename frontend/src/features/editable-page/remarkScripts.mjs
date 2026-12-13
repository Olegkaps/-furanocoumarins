// Turn only plain, unnested script tags into Markdown nodes; all other HTML stays literal.
export function remarkScripts() {
  function visit(node, insideHtml = false) {
    if (!node.children) return;
    const stack = [];
    const children = node.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.type !== "html") {
        visit(child, insideHtml || stack.length > 0);
        continue;
      }

      const opening = /^<(sup|sub)>$/.exec(child.value);
      const text = children[i + 1];
      const closing = children[i + 2];
      if (!insideHtml && !stack.length && opening && text?.type === "text" && closing?.type === "html" && closing.value === `</${opening[1]}>`) {
        children.splice(i, 3, { type: "scriptText", data: { hName: opening[1] }, children: [text] });
        continue;
      }

      const tag = /^<\s*(\/?)\s*([a-zA-Z][\w-]*)\b[^>]*>$/.exec(child.value);
      if (!tag) continue;
      if (tag[1]) {
        if (stack.at(-1) === tag[2].toLowerCase()) stack.pop();
      } else if (!/\/\s*>$/.test(child.value)) {
        stack.push(tag[2].toLowerCase());
      }
    }
  }
  return (tree) => visit(tree);
}
