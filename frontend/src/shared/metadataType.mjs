function hasUnsafeTemplateCharacters(value) {
  return /\s/u.test(value) || value.includes("\\") || hasControlCharacters(value);
}

function hasUnsafeLinkValueCharacters(value) {
  return value.includes("\\") || hasControlCharacters(value);
}

function hasControlCharacters(value) {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return true;
  }
  return false;
}

function isSafeMetadataLinkTemplate(template) {
  if (typeof template !== "string" || template.split("%s").length !== 2) return false;
  if (hasUnsafeTemplateCharacters(template)) return false;

  const placeholder = template.indexOf("%s");
  const candidate = template.replace("%s", "safe-value");
  if (template.startsWith("https://")) {
    const authorityTail = template.slice("https://".length);
    const separator = authorityTail.search(/[/?#]/u);
    const authorityEnd = separator < 0 ? template.length : "https://".length + separator;
    if (placeholder < authorityEnd) return false;
    if (!hasPathPlaceholder(template, placeholder, authorityEnd)) return false;
    try {
      const parsed = new URL(candidate);
      return parsed.protocol === "https:" && parsed.hostname !== "" && parsed.username === "" && parsed.password === "";
    } catch {
      return false;
    }
  }

  if (template.startsWith("/") && !template.startsWith("//") && placeholder > 1) {
    if (!hasPathPlaceholder(template, placeholder, 0)) return false;
    try {
      const parsed = new URL(candidate, "https://metadata.invalid");
      return parsed.origin === "https://metadata.invalid" && parsed.pathname.startsWith("/");
    } catch {
      return false;
    }
  }
  return false;
}

function hasPathPlaceholder(template, placeholder, pathStart) {
  const query = template.indexOf("?", pathStart);
  const fragment = template.indexOf("#", pathStart);
  const endings = [query, fragment].filter((index) => index >= 0);
  const pathEnd = endings.length === 0 ? template.length : Math.min(...endings);
  const placeholderEnd = placeholder + "%s".length;
  return placeholder > pathStart && placeholderEnd <= pathEnd;
}

function encodeMetadataPathSegment(value) {
  if (value === ".") return "%252E";
  if (value === "..") return "%252E%252E";
  return encodeURIComponent(value);
}

/** Build a clickable URL only from a fixed-authority, prevalidated template. */
export function safeMetadataLink(template, value) {
  if (typeof value !== "string" || hasUnsafeLinkValueCharacters(value) || !isSafeMetadataLinkTemplate(template)) return null;

  let generated;
  try {
    generated = template.replace("%s", encodeMetadataPathSegment(value));
  } catch {
    return null;
  }
  if (!generated || hasUnsafeTemplateCharacters(generated)) return null;

  const base = "https://metadata.invalid";
  try {
    const parsed = new URL(generated, base);
    if (parsed.protocol === "https:" && parsed.username === "" && parsed.password === "") {
      if (parsed.origin === base || generated.startsWith("https://")) return generated;
    }
  } catch {
    return null;
  }
  return null;
}
