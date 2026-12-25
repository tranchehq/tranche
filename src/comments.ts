/**
 * Rust and Go source with comments removed and line indentation ignored. Text inside strings is kept exactly.
 * Doc comments stay in unless `dropDocs`, because Rust runs examples in them and macros can read them.
 * Pass `docs` to collect Rust doc comments, grouped by the item they document.
 */
export function codeOnly(path: string, src: string, dropDocs = false, docs?: string[][]): string | null {
  const rust = path.endsWith(".rs");
  if (!rust && !path.endsWith(".go")) return null;
  const goTest = path.endsWith("_test.go"); // `go test` checks the output comments of examples
  let out = "", i = 0;
  const keep = (end: number) => { out += src.slice(i, end).replaceAll("\n", "\0"); i = end; };
  let seen = 0, inner = false;
  // Blank lines, plain comments and attributes don't separate the doc comments of one item. Other code does.
  const collect = (end: number) => {
    if (!docs) return;
    const between = out.slice(seen).replaceAll("\0", "\n").trim(), bang = src[i + 2] === "!";
    if (!docs.length || bang !== inner || (between && !/^#!?\[[\s\S]*\]$/.test(between))) docs.push([]);
    docs.at(-1)!.push(src.slice(i, end));
    seen = out.length; inner = bang;
  };
  while (i < src.length) {
    const rest = src.slice(i, i + 400), c = src[i];
    const raw = rust ? rest.match(/^(?:b|c)?r(#*)"/) : null;
    if (rest.startsWith("//")) {
      let end = src.indexOf("\n", i); if (end < 0) end = src.length;
      const line = src.slice(i, end), doc = rust && /^\/\/(\/(?!\/)|!)/.test(line);
      const directive = !rust && /^\/\/(go:|export |line |\s*\+build)/.test(line);
      const output = goTest && /^\/\/\s*(unordered )?output:/i.test(line);
      if (output) end += src.slice(end).match(/^(\r?\n[ \t]*\/\/.*)*/)![0].length; // the expected output runs to the end of the comment block
      if (doc) collect(end);
      if (directive || output || (doc && !dropDocs)) keep(end); else i = end;
    } else if (rest.startsWith("/*")) {
      const doc = rust && /^\/\*(\*(?![*/])|!)/.test(rest);
      const output = goTest && /^\/\*\s*(unordered )?output:/i.test(rest);
      let end = i + 2, depth = 1;
      while (end < src.length && depth) {
        if (src.startsWith("*/", end)) { depth--; end += 2; } else if (rust && src.startsWith("/*", end)) { depth++; end += 2; } else end++;
      }
      if (depth) return null;
      if (doc) collect(end);
      if (output || (doc && !dropDocs)) keep(end); else { out += src.slice(i, end).includes("\n") ? "\n" : " "; i = end; }
    } else if (raw && !/\w/.test(src[i - 1] ?? "")) {
      const close = '"' + raw[1], end = src.indexOf(close, i + raw[0].length);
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
  const code = out.split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
  // cgo compiles the comment above `import "C"`. Checked with comments removed, so none can hide the import.
  return !rust && /^import\s*(\([^)]*)?["`]C["`]/m.test(code) ? null : code;
}
