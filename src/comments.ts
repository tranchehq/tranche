/**
 * Rust and Go source with comments removed and line indentation ignored. Text inside strings is kept exactly.
 * Doc comments stay in unless `dropDocs`, because Rust runs examples in them and macros can read them.
 */
export function codeOnly(path: string, src: string, dropDocs = false): string | null {
  const rust = path.endsWith(".rs");
  if (!rust && !path.endsWith(".go")) return null;
  if (!rust && /^\s*import\s+(\(\s*)?"C"/m.test(src)) return null; // cgo compiles the comment above the import
  let out = "", i = 0;
  const keep = (end: number) => { out += src.slice(i, end).replaceAll("\n", "\0"); i = end; };
  while (i < src.length) {
    const rest = src.slice(i, i + 400), c = src[i];
    if (rest.startsWith("//")) {
      let end = src.indexOf("\n", i); if (end < 0) end = src.length;
      const line = src.slice(i, end), doc = rust && /^\/\/(\/(?!\/)|!)/.test(line);
      const directive = !rust && /^\/\/(go:|export |line |\s*\+build)/.test(line);
      if (directive || (doc && !dropDocs)) keep(end); else i = end;
    } else if (rest.startsWith("/*")) {
      const doc = rust && /^\/\*(\*(?![*/])|!)/.test(rest);
      let end = i + 2, depth = 1;
      while (end < src.length && depth) {
        if (src.startsWith("*/", end)) { depth--; end += 2; } else if (rust && src.startsWith("/*", end)) { depth++; end += 2; } else end++;
      }
      if (depth) return null;
      if (doc && !dropDocs) keep(end); else { out += src.slice(i, end).includes("\n") ? "\n" : " "; i = end; }
    } else if (rust && /^(b|c)?r#*"/.test(rest) && !/\w/.test(src[i - 1] ?? "")) {
      const close = '"' + rest.match(/#*(?=")/)![0], end = src.indexOf(close, src.indexOf('"', i) + 1);
      if (end < 0) return null;
      keep(end + close.length);
    } else if (!rust && c === "`") {
      const end = src.indexOf("`", i + 1); if (end < 0) return null; keep(end + 1);
    } else if (c === '"') {
      let end = i + 1; while (end < src.length && src[end] !== '"') end += src[end] === "\\" ? 2 : 1;
      if (end >= src.length) return null;
      keep(end + 1);
    } else if (c === "'") {
      const m = rest.match(/^'(\\[^\n]{1,10}?|[^\\'\n]{1,2})'/u); keep(i + (m ? m[0].length : 1)); // otherwise a Rust lifetime
    } else { out += c; i++; }
  }
  return out.split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
}
