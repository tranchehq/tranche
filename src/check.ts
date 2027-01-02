import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, posix } from "node:path";
import ts from "typescript";
import { codeOnly } from "./comments.ts";
import { codeName, utf8, withInput } from "./git.ts";
import type { Use } from "./links.ts";
import { labelOf, langOf, namesFor } from "./langs.ts";
import { python } from "./tools.ts";

type Facts = { error?: string; names?: string[] | null; imports?: [number, string, string | null][]; undefined?: string[]; ast?: string; /** Python only. */ links?: { uses: Use[]; passes: (Use & { as: string | null })[]; runtime: boolean } };
const JS = /\.(ts|tsx|js|jsx|mts|mjs)$/;
const cache = new Map<string, Facts>();

function jsFacts(path: string, src: string): Facts {
  const opts: ts.CompilerOptions = { noResolve: true, noLib: true, allowJs: true, checkJs: true, jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext, types: [] };
  const name = "/x" + posix.extname(path), sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true);
  const host: ts.CompilerHost = {
    getSourceFile: (f) => (f === name ? sf : undefined), getDefaultLibFileName: () => "", writeFile() {}, getCurrentDirectory: () => "/",
    getCanonicalFileName: (f) => f, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n", fileExists: (f) => f === name, readFile: () => undefined,
  };
  const prog = ts.createProgram([name], opts, host), syntax = prog.getSyntacticDiagnostics(sf);
  if (syntax.length) return { error: ts.flattenDiagnosticMessageText(syntax[0].messageText, " ") };
  const undef = prog.getSemanticDiagnostics(sf).filter((d) => [2304, 2552, 2503, 18004].includes(d.code)).map((d) => src.slice(d.start!, d.start! + d.length!));
  const names = new Set<string>(), imports: [number, string, string | null][] = [];
  let open = false;
  const bind = (n: ts.BindingName): void => { if (ts.isIdentifier(n)) names.add(n.text); else for (const e of n.elements) if (ts.isBindingElement(e)) bind(e.name); };
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier)) {
      const m = s.moduleSpecifier.text, c = s.importClause, b = c?.namedBindings;
      imports.push([0, m, c?.name ? "default" : null]);
      if (b && ts.isNamedImports(b)) for (const e of b.elements) imports.push([0, m, (e.propertyName ?? e.name).text]);
    } else if (ts.isExportDeclaration(s)) {
      const m = s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier.text : null;
      if (!s.exportClause) open = true;
      else if (ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) { names.add(e.name.text); if (m) imports.push([0, m, (e.propertyName ?? e.name).text]); }
      else names.add(s.exportClause.name.text);
    } else if (ts.isExportAssignment(s)) names.add("default");
    else if (ts.canHaveModifiers(s) && ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.getModifiers(s)!.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) names.add("default");
      else if (ts.isVariableStatement(s)) s.declarationList.declarations.forEach((d) => bind(d.name));
      else if ("name" in s && s.name) names.add((s.name as ts.Identifier).text);
    }
  }
  // The syntax tree without comments or whitespace. Its shape counts, because a line break can end a statement: `return` and `x` on two
  // lines are the same words as `return x`, but not the same program. JSX text is included, so visible copy still counts.
  const toks: string[] = [];
  const walk = (n: ts.Node): void => { const k = n.getChildren(sf); if (k.length) { toks.push(`${n.kind}(`); k.forEach((x) => ts.isJSDoc(x) || walk(x)); toks.push(")"); } else toks.push(`${n.kind}:${n.getText(sf)}`); };
  try { walk(sf); } catch { return { names: open ? null : [...names], imports, undefined: undef }; /* nested too deeply to compare */ }
  return { names: open ? null : [...names], imports, undefined: undef, ast: createHash("sha256").update(toks.join("\0")).digest("hex") };
}

export function factsFor(contents: Map<string, string | null>): Map<string, Facts> {
  const out = new Map<string, Facts>(), py: Record<string, string> = {};
  const key = (p: string, s: string) => p + "\0" + createHash("sha256").update(s).digest("hex");
  for (const [p, s] of contents) {
    if (s === null || !(JS.test(p) || p.endsWith(".py"))) continue;
    const hit = cache.get(key(p, s));
    if (hit) out.set(p, hit);
    else if (p.endsWith(".py")) py[p] = utf8(s);
    else { const f = jsFacts(p, utf8(s)); cache.set(key(p, s), f); out.set(p, f); }
  }
  if (Object.keys(py).length) {
    const r: Record<string, Facts> = JSON.parse(withInput(JSON.stringify(py), (stdin) => execFileSync(python()[0], [...python()[1], "-I", "-W", "ignore", join(import.meta.dirname, "pyfacts.py")], { stdio: [stdin, "pipe", "inherit"], maxBuffer: 1 << 28 })).toString());
    for (const [p, f] of Object.entries(r)) { cache.set(key(p, contents.get(p)!), f); out.set(p, f); }
  }
  return out;
}

const stem = (p: string) => p.replace(/\.(d\.ts|[a-z]+)$/, "").replace(/\/(index|__init__)$/, "");

/** Which touched file an import points at. Untouched files can't break, so they are ignored. */
export function resolve(from: string,level: number, mod: string, touched: string[]): string | undefined {
  if (from.endsWith(".py")) {
    const rel = mod.replaceAll(".", "/");
    if (level) { let d = posix.dirname(from); for (let i = 1; i < level; i++) d = posix.dirname(d); const t = posix.join(d, rel); return touched.find((p) => p.endsWith(".py") && stem(p) === t); }
    return touched.find((p) => p.endsWith(".py") && (stem(p) === rel || stem(p).endsWith("/" + rel)));
  }
  const clean = mod.replace(JS, "");
  if (mod.startsWith(".")) { const t = posix.join(posix.dirname(from), clean); return touched.find((p) => JS.test(p) && stem(p) === stem(t + ".ts")); }
  const rest = clean.split("/").slice(1).join("/");
  return rest ? touched.find((p) => JS.test(p) && stem(p).endsWith("/" + rest)) : undefined;
}

export function problems(contents: Map<string, string | null>): Set<string> {
  const facts = factsFor(contents), touched = [...contents.keys()], out = new Set<string>();
  for (const [p, f] of facts) {
    if (f.error) { out.add(`${p}: does not parse`); continue; }
    for (const n of f.undefined ?? []) out.add(`${p}: uses undefined name \`${n}\``);
    for (const [level, mod, name] of f.imports ?? []) {
      const sub = p.endsWith(".py") && name ? resolve(p, level, mod ? `${mod}.${name}` : name, touched) : undefined;
      if (sub) { if (contents.get(sub) === null) out.add(`${p}: imports ${sub}, which does not exist yet`); continue; }
      const t = resolve(p, level, mod, touched);
      if (!t || t === p) continue;
      if (contents.get(t) === null) out.add(`${p}: imports ${t}, which does not exist yet`);
      else { const names = facts.get(t)?.names; if (name && names && !names.includes(name)) out.add(`${p}: imports \`${name}\` from ${t}, which does not define it yet`); }
    }
  }
  return out;
}

// Comments that tools obey: how to run or build the file, or which checks to skip. Changing one is more than changing a comment.
const OBEYED = /@jsx|webpack[A-Z]\w*\s*:|@vite-ignore|[@#]__\w+__|sourceMappingURL|<reference|@ts-|@flow|eslint|biome-ignore|(istanbul|c8|v8) ignore|nolint|noqa|nosec|nosonar|semgrep|codeql|type:\s*ignore|(pylint|mypy|pyright|ruff|flake8|bandit|coverage):|pragma:|safety:/i;
/** Those comments, with the first line if it picks a program to run. Null if Python would read the file in an unusual encoding, which can hide code in a comment. */
function obeyed(path: string, src: string): string | null {
  const ls = src.split(/\r\n|[\r\n]/), coding = path.endsWith(".py") ? ls.slice(0, 2).map((l) => l.match(/^\s*#.*?coding[:=][ \t]*([-\w.]+)/)?.[1]).find(Boolean) : undefined;
  if (coding && !/^(utf[-_]?8|ascii|us-ascii|latin[-_]?1|iso-8859-1)$/i.test(coding)) return null;
  return [coding ?? "", ls[0].startsWith("#!") ? ls[0] : "", ...ls.map((l) => l.trim()).filter((l) => OBEYED.test(l))].join("\n");
}

/** True only when both versions parse to the same program (comments and formatting aside). */
export function sameProgram(path: string, a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  if (a === b) return true;
  const told = obeyed(path, a);
  if (told === null || told !== obeyed(path, b)) return false;
  const plain = codeOnly(path, a);
  if (plain !== null) return plain === codeOnly(path, b);
  const x = factsFor(new Map([[path, a]])).get(path)?.ast, y = factsFor(new Map([[path, b]])).get(path)?.ast;
  return !!x && x === y;
}

/** Says exactly how much was checked, so an unsupported language never gets a green tick. */
export function basicCheckLines(paths: string[], contents: Map<string, string | null> = new Map()): string[] {
  const mine = paths.filter((p) => (JS.test(p) || p.endsWith(".py")) && contents.get(p) !== null), own = mine.length, read = paths.filter(langOf), rest = paths.filter((p) => !JS.test(p) && !p.endsWith(".py") && !langOf(p)).length;
  // What is still wrong at the end isn't blamed on a step, but it isn't fine either.
  const wrong = [...problems(contents)], broken = new Set(wrong.flatMap((w) => (w.endsWith(": does not parse") ? [w.slice(0, -16)] : []))), lost = wrong.filter((w) => /: imports /.test(w)), good = own - broken.size, few = (xs: string[]) => xs.slice(0, 5).join(", ") + (xs.length > 5 ? ` and ${xs.length - 5} more` : "");
  const names = namesFor(contents), odd = read.filter((p) => names.get(p)?.error).length, files = (n: number) => `${n} ${[...new Set(read.map((p) => labelOf(langOf(p)!)))].join(", ")} file${n > 1 ? "s" : ""}`;
  return [
    ...(good ? [`- ✅ After every step, the ${good} Python/JavaScript/TypeScript file${good > 1 ? "s" : ""} in this PR can be read, and nothing in ${good > 1 ? "them" : "it"} uses a name or import that only a later step adds.`] : []),
    ...(broken.size ? [`- ⚠️ ${broken.size} file${broken.size > 1 ? "s" : ""} couldn't be read as code, even with the whole PR applied: ${few([...broken].map(codeName))}`] : []),
    ...(lost.length ? [`- ⚠️ Even with the whole PR applied: ${few(lost.map((l) => codeName(l.replace(/ yet$/, ""))))}`] : []),
    ...(read.length ? [`- ✅ After every step, nothing was found in the ${files(read.length)} that uses a part of this PR before it's added or after it's removed. This reads names, not types, so it's not a full build.`] : []),
    ...(odd ? [`- ⚪ ${odd} of those file${odd > 1 ? "s" : ""} couldn't be read completely, so problems there could be missed.`] : []),
    ...(rest ? [`- ⚪ ${rest} file${rest > 1 ? "s were" : " was"} not checked for working after each step (no support for that file type yet).`] : []),
  ];
}

/** The code without documentation comments, and the code blocks in Rust doc comments, which run as tests. */
function splitDocs(path: string, src: string): { plain: string | null; tests: string } {
  const docs: string[][] = [];
  const plain = codeOnly(path, src, true, docs);
  const tests = docs.flatMap((item) => {
    const text = item.flatMap((c) => c.split("\n")).map((l) => l.replace(/^\s*(\/\/[\/!]|\/\*[*!]|\*(?!\/))/, ""));
    // Fences can sit in lists or quotes and hold shorter fences, so an item with any fence counts whole.
    return text.some((l) => /```|~~~/.test(l)) ? text : text.filter((l) => /^( {4}|\t)/.test(l));
  }).join("\n");
  return { plain, tests };
}

/** Same code, though documentation comments may differ. Code blocks inside them count as code. */
export function sameButDocs(path: string, a: string | null, b: string | null): boolean {
  if (sameProgram(path, a, b)) return true;
  if (a === null || b === null) return false;
  if (obeyed(path, a) !== obeyed(path, b)) return false;
  const x = splitDocs(path, a), y = splitDocs(path, b);
  return x.plain !== null && x.plain === y.plain && x.tests === y.tests;
}
