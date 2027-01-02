import { posix } from "node:path";
import ts from "typescript";
import { factsFor } from "./check.ts";
import { codeOnly } from "./comments.ts";
import { isPackageList } from "./packages.ts";
import { blobs } from "./files.ts";
import { codeName, git, latin1, utf8 } from "./git.ts";

/** Something a file loads. No `name` means all of it. `prefix` is a path that's only finished while the program runs. */
export type Use = { mod: string; name: string | null; level?: number; prefix?: boolean; /** Only text that looks like a path, so not finding it means nothing. */ soft?: boolean; /** The name belongs to Python itself. */ std?: boolean; /** `from x import *`, which really takes everything. */ star?: boolean };
/** What a file loads, and what it hands on to whoever loads it. `as` is null when it hands on everything. */
export type Links = { uses: Use[]; passes: (Use & { as: string | null })[]; /** Why some of what it loads can't be told. */ unsure?: string; /** The names a Python file has, when it makes up others as they're asked for. */ lazy?: string[]; /** It uses `module.exports`, so a default import gets all of it. */ whole?: boolean };

const JS = /\.[mc]?[jt]sx?$/, PAGE = /\.(vue|svelte|astro)$/, CODE = /\.([mc]?[jt]sx?|vue|svelte|astro)$/;
const RUNTIME = "loads code by a name that's only known when it runs";
/** Names no package can have, so the project has to say what they mean. */
const ALIAS = /^([@~]\/|#|@[^/]*$)/;

function jsLinks(path: string, src: string): Links {
  if (PAGE.test(path)) src = [...src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).concat(path.endsWith(".astro") ? src.match(/^\s*---\r?\n([\s\S]*?)\n---/)?.[1] ?? [] : []).join("\n;\n");
  const sf = ts.createSourceFile(PAGE.test(path) ? "x.tsx" : "x" + posix.extname(path), src, ts.ScriptTarget.Latest, false), out: Links = { uses: [], passes: [] };
  const text = (n?: ts.Node) => (n && ts.isStringLiteralLike(n) ? n.text : undefined), local = new Map<string, Use>(), sent: [string, string][] = [];
  /** `import(x)` and `require(x)`: the whole path, its fixed beginning, or nothing. */
  const loaded = (arg: ts.Expression | undefined): Use[] | undefined => {
    const whole = text(arg); if (whole !== undefined) return [{ mod: whole, name: null }];
    if (arg && ts.isConditionalExpression(arg)) { const a = loaded(arg.whenTrue), b = loaded(arg.whenFalse); return a && b && [...a, ...b]; }
    while (arg && ts.isBinaryExpression(arg)) arg = arg.left;
    const start = text(arg) ?? (arg && ts.isTemplateExpression(arg) ? arg.head.text : "");
    return start.includes("/") ? [{ mod: start, name: null, prefix: true }] : undefined;
  };
  const held = new Map<string, string[]>(), holds = (name: string, xs: string[]) => { if (xs.length) held.set(name, [...(held.get(name) ?? []), ...xs]); };
  /** The names an object is made of, as in `{ get, put: save }`. */
  const inside = (e?: ts.Expression): string[] => {
    while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e))) e = e.expression;
    return !e || !ts.isObjectLiteralExpression(e) ? [] : e.properties.flatMap((x) => (ts.isShorthandPropertyAssignment(x) ? [x.name.text] : ts.isSpreadAssignment(x) && ts.isIdentifier(x.expression) ? [x.expression.text] : ts.isPropertyAssignment(x) ? (ts.isIdentifier(x.initializer) ? [x.initializer.text] : inside(x.initializer)) : []));
  };
  /** The names a value is made from, as in `memo(View)`, `api.get` or `Object.assign({}, { get })`. */
  const from = (e?: ts.Expression): string[] => {
    if (!e) return [];
    if (ts.isIdentifier(e)) return [e.text];
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return from(e.expression);
    if (ts.isArrayLiteralExpression(e)) return e.elements.flatMap((x) => from(ts.isSpreadElement(x) ? x.expression : x));
    if (ts.isConditionalExpression(e)) return [...from(e.whenTrue), ...from(e.whenFalse)];
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(e.operatorToken.kind)) return [...from(e.left), ...from(e.right)];
    if (ts.isCallExpression(e) || ts.isNewExpression(e)) return [...from(e.expression), ...(e.arguments ?? []).flatMap(from)];
    return ts.isObjectLiteralExpression(e) ? e.properties.flatMap((x) => (ts.isShorthandPropertyAssignment(x) ? [x.name.text] : ts.isSpreadAssignment(x) ? from(x.expression) : ts.isPropertyAssignment(x) ? from(x.initializer) : [])) : [];
  };
  const walk = (n: ts.Node, shown: string | null | undefined): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isImportEqualsDeclaration(n)) return top(n);
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) holds(n.name.text, [...inside(n.initializer), ...from(n.initializer)]);
    if (ts.isVariableStatement(n) && n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return n.declarationList.declarations.forEach((d) => { if (ts.isIdentifier(d.name) && d.initializer && ts.isIdentifier(d.initializer)) sent.push([d.name.text, d.initializer.text]); if (ts.isIdentifier(d.name)) for (const x of new Set([d.name.text, ...inside(d.initializer), ...from(d.initializer)])) sent.push([d.name.text, x]); else for (const e of d.name.elements) if (ts.isBindingElement(e)) for (const x of from(d.initializer)) sent.push([ts.isIdentifier(e.name) ? e.name.text : "", x]); walk(d, ts.isIdentifier(d.name) ? d.name.text : null); });
    if (ts.isExportAssignment(n)) { for (const x of new Set([...inside(n.expression), ...from(n.expression)])) sent.push([n.isExportEquals ? "" : "default", x]); if (ts.isIdentifier(n.expression)) sent.push([n.isExportEquals ? "" : "default", n.expression.text]); shown = n.isExportEquals ? null : "default"; }
    if (ts.isTypeAliasDeclaration(n) && ts.isTypeReferenceNode(n.type) && ts.isIdentifier(n.type.typeName)) { holds(n.name.text, [n.type.typeName.text]); if (n.modifiers?.length) sent.push([n.name.text, n.name.text]); }
    if (ts.isClassDeclaration(n) && n.name && n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      for (const m of n.members) if (ts.isPropertyDeclaration(m) && m.modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) holds(n.name.text, from(m.initializer));
      sent.push([n.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? "default" : n.name.text, n.name.text]);
    }
    // `Table.Row = Row`
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left) && ts.isIdentifier(n.left.expression) && !/^(module|exports)$/.test(n.left.expression.text)) holds(n.left.expression.text, from(n.right));
    // `require("./a")`, or `require("./a").pay`.
    let call = ts.isVariableDeclaration(n) ? n.initializer : undefined, part: string | undefined; while (call && ts.isPropertyAccessExpression(call)) { part = call.name.text; call = call.expression; }
    if (ts.isVariableDeclaration(n) && call && ts.isCallExpression(call) && ts.isIdentifier(call.expression) && call.expression.text === "require") {
      const mod = text(call.arguments[0]);
      if (mod !== undefined) for (const b of ts.isIdentifier(n.name) ? [{ name: n.name, was: null }] : n.name.elements.flatMap((e) => (ts.isBindingElement(e) && ts.isIdentifier(e.name) ? [{ name: e.name, was: e.propertyName && ts.isIdentifier(e.propertyName) ? e.propertyName.text : e.name.text }] : []))) local.set(b.name.text, { mod, name: part ?? b.was });
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const to = n.left.getText(sf).match(/^(?:module\.)?exports(?:\.(\w+))?$/);
      if (to) {
        shown = to[1] ?? null;
        if (ts.isIdentifier(n.right)) sent.push([to[1] ?? "", n.right.text]);
        else if (ts.isObjectLiteralExpression(n.right)) for (const x of n.right.properties) {
          if (ts.isShorthandPropertyAssignment(x)) sent.push([x.name.text, x.name.text]);
          else if (ts.isPropertyAssignment(x)) for (const y of from(x.initializer)) sent.push([ts.isIdentifier(x.name) ? x.name.text : "", y]);
          else if (ts.isSpreadAssignment(x) && ts.isIdentifier(x.expression)) sent.push(["", x.expression.text]);
        } else for (const x of from(n.right)) sent.push([to[1] ?? "", x]);
      }
    }
    // `Object.assign(exports, x)`, `__exportStar(x, exports)` and `Object.defineProperty(exports, "a", { get })`, which compilers write too.
    if (ts.isCallExpression(n) && n.arguments.some((a) => /^(module\.)?exports$/.test(a.getText(sf)))) {
      const how = n.expression.getText(sf).split(".").at(-1)!, ids = (x: ts.Node): string[] => (ts.isIdentifier(x) ? [x.text] : ts.forEachChild(x, (c) => { found.push(...ids(c)); }) ?? []), found: string[] = [];
      if (/^(assign|defineProperty|_*exportStar|_*reExport)$/.test(how)) {
        shown = how === "defineProperty" ? text(n.arguments[1]) ?? null : null;
        for (const a of n.arguments) found.push(...ids(a));
        for (const x of new Set(found)) sent.push([shown ?? "", x]);
      }
    }
    if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      const u = loaded(n.arguments[0]);
      if (!u) out.unsure = RUNTIME; else { out.uses.push(...u); if (shown !== undefined) out.passes.push(...u.map((x) => ({ ...x, as: shown! }))); }
    }
    if (ts.isStringLiteralLike(n) && (n.text.startsWith("./") || n.text.startsWith("../") || (ALIAS.test(n.text) && !/^@[^/]*$/.test(n.text)))) {
      const star = n.text.search(/[*{]/); out.uses.push({ mod: star < 0 ? n.text : n.text.slice(0, star), name: null, prefix: star >= 0, soft: true });
    }
    // `import.meta.glob("/src/pages/*.ts")` and `require.context("./ui")` take in whole folders.
    if (ts.isCallExpression(n) && /^(import\.meta\.glob(Eager)?|require\.context)$/.test(n.expression.getText(sf))) for (const a of n.arguments.slice(0, 1).flatMap((x) => (ts.isArrayLiteralExpression(x) ? [...x.elements] : [x]))) {
      const t = text(a); if (t && /^\.{0,2}\//.test(t)) out.uses.push({ mod: n.expression.getText(sf) === "require.context" ? `${t.replace(/\/$/, "")}/` : t.replace(/[*{][\s\S]*$/, ""), name: null, prefix: true, soft: true });
    }
    ts.forEachChild(n, (c) => walk(c, shown));
  };
  const top = (n: ts.ImportDeclaration | ts.ExportDeclaration | ts.ImportEqualsDeclaration) => {
    const use = (mod: string, name: string | null, bound?: string) => { const u = { mod, name }; out.uses.push(u); if (bound) local.set(bound, u); };
    if (ts.isImportEqualsDeclaration(n)) { const m = ts.isExternalModuleReference(n.moduleReference) ? text(n.moduleReference.expression) : undefined; if (m !== undefined) use(m, null, n.name.text); return; }
    const mod = text(n.moduleSpecifier);
    if (ts.isImportDeclaration(n)) {
      const b = n.importClause?.namedBindings; if (mod === undefined) return;
      if (n.importClause?.name) use(mod, "default", n.importClause.name.text);
      if (b && ts.isNamedImports(b)) for (const e of b.elements) use(mod, (e.propertyName ?? e.name).text, e.name.text);
      else if (b && ts.isNamespaceImport(b)) use(mod, null, b.name.text);
      if (!n.importClause) use(mod, null);
      return;
    }
    const e = n.exportClause, hand = (as: string | null, name: string | null) => { out.uses.push({ mod: mod!, name }); out.passes.push({ mod: mod!, name, as }); };
    if (e && ts.isNamedExports(e)) for (const x of e.elements) { const was = (x.propertyName ?? x.name).text; if (mod === undefined) sent.push([x.name.text, was]); else hand(x.name.text, was); }
    else if (mod !== undefined) hand(e ? e.name.text : null, null);
  };
  try { ts.forEachChild(sf, (n) => walk(n, undefined)); } catch (e) { if (!(e instanceof RangeError)) throw e; out.unsure = "is nested too deeply to read"; }
  // `import { a } from "./a"; export { a }` hands it on too.
  for (const [as, name] of sent) { const all = new Set([name]); for (const y of all) for (const z of held.get(y) ?? []) all.add(z); for (const x of all) { const u = local.get(x); if (u) out.passes.push({ ...u, as: as || null }); } }
  if (/\bexports\b/.test(src) && !sf.statements.some((n) => ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isExportAssignment(n))) out.whole = true;
  return out;
}

type Config = { dir: string; base?: string; paths: [string, string[]][] };
type Package = { dir: string; name: string; entries: Record<string, string[]> };
const strings = (x: unknown): string[] => (typeof x === "string" ? [x] : x && typeof x === "object" ? Object.values(x).flatMap(strings) : []);
const add = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const at = m.get(k); if (at) at.push(v); else m.set(k, [v]); };

/** Finds which of the changed files another file relies on, directly or through files that only pass things along, like an index file. */
export function linker(repo: string, head: string) {
  const text = new Map<string, string | null>(), known = new Map<string, Links>();
  let files: string[] | undefined, links: [string, string][] = [], here = new Map<string, string>(), configs: Config[] = [], packages: Package[] = [], outside = new Set<string>();
  /** What a folder with its own package.json stands for. */
  const mains = new Map<string, string[]>();
  const byKey = new Map<string, string[]>();

  const read = (paths: string[]) => {
    const need = [...new Set(paths)].filter((p) => !text.has(p) && here.has(p)), got = blobs(repo, need.map((p) => here.get(p)!));
    for (const p of need) text.set(p, got.get(here.get(p)!) ?? null);
  };
  const keys = (p: string) => { const a = p.replace(/\.(d\.[mc]?ts|[mc]?[jt]sx?|vue|svelte|astro|json)$/, ""), b = a.replace(/\.(ios|android|native|web)$/, ""); return new Set([p, a, b, b.replace(/(^|\/)index$/, "")]); };
  const setUp = () => {
    if (files) return;
    // Only ordinary files: a link or a submodule has no code of its own. What a link points to is followed below.
    const all = git(repo, ["ls-tree", "-r", "-z", head]).split("\0"), ends = all.filter((l) => l.startsWith("120000")).map((l) => [l.slice(l.indexOf("\t") + 1), l.split(/[ \t]/)[2]]), to = blobs(repo, ends.map((l) => l[1]));
    links = ends.flatMap(([p, id]) => { const t = to.get(id); return t && !t.startsWith("/") ? [...keys(p)].map((k): [string, string] => [k, posix.join(posix.dirname(p), t)]) : []; });
    here = new Map(all.flatMap((l): [string, string][] => (l.startsWith("100") ? [[l.slice(l.indexOf("\t") + 1), l.split(/[ \t]/)[2]]] : [])));
    files = [...here.keys()];
    for (const p of files) for (const k of keys(p)) add(byKey, k, p);
    const own = files.filter((p) => !/(^|\/)node_modules\//.test(p)), cfg = own.filter((p) => /(^|\/)[tj]sconfig[^/]*\.json$/.test(p)), pkg = own.filter((p) => /(^|\/)package\.json$/.test(p));
    read([...cfg, ...pkg]);
    const json = (p: string) => ts.parseConfigFileTextToJson(p, text.get(p) ?? "").config ?? {}, dirOf = (p: string) => (posix.dirname(p) === "." ? "" : posix.dirname(p));
    // A shared config in another folder works for the folder of the one that extends it.
    const uses = new Map<string, Set<string>>(cfg.map((p) => [p, new Set([dirOf(p)])]));
    for (const p of cfg) for (let at = [p], i = 0, been = new Set(at); at.length && i < 10; i++) {
      at = [...new Set(at.flatMap((q) => strings(json(q).extends).filter((x) => /^\.\.?\//.test(x)).flatMap((x) => { const to = posix.join(dirOf(q), latin1(x)); return [to, to + ".json"].filter((t) => here.has(t)).slice(0, 1); })))].filter((t) => !been.has(t)); for (const t of at) been.add(t);
      read(at); for (const q of at) uses.set(q, (uses.get(q) ?? new Set()).add(dirOf(p)));
    }
    for (const [p, dirs] of uses) for (const dir of dirs) {
      const o = json(p).compilerOptions; if (!o || typeof o !== "object") continue;
      const base = typeof o.baseUrl === "string" ? o.baseUrl : undefined, paths = Object.entries(o.paths ?? {}).map(([k, v]): [string, string[]] => [k, strings(v).map((t) => (t.startsWith("${configDir}") ? posix.join(dir, latin1(t.slice(12).replace(/^\//, ""))) : posix.join(dirOf(p), latin1(base ?? "."), latin1(t))))]);
      if (base !== undefined || paths.length) configs.push({ dir, base: base === undefined ? undefined : posix.join(dirOf(p), latin1(base)), paths });
    }
    configs.sort((a, b) => b.dir.length - a.dir.length);
    const listed = new Map<string, { from: string; what: string }[]>(), weak = new Set<Package>();
    for (const p of pkg) {
      const j = json(p); for (const k of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) for (const [d, what] of Object.entries(j[k] ?? {})) { outside.add(d); if (typeof what === "string") add(listed, d, { from: dirOf(p), what }); }
      mains.set(dirOf(p), [j.source, j.main, j.module, j.types].flatMap(strings).map((x) => posix.join(dirOf(p), latin1(x))));
      if (typeof j.name !== "string" || !j.name) continue;
      const entries: Record<string, string[]> = { ".": [j.source, j.main, j.module, j.types].flatMap(strings) };
      if (j.exports && typeof j.exports === "object" && Object.keys(j.exports).some((k) => k.startsWith("."))) for (const [k, v] of Object.entries(j.exports)) entries[k] = [...(entries[k] ?? []), ...strings(v)];
      else entries["."].push(...strings(j.exports));
      const made = { dir: dirOf(p), name: j.name, entries }; packages.push(made); if (/(^|\/)(__)?(tests?|fixtures?|examples?|templates?)(__)?\//.test(p)) weak.add(made);
    }
    // One in a folder like `templates` can be a real package or a made-up one for a test. It's real if nothing says the name means something else.
    const strong = new Set(packages.filter((p) => !weak.has(p)).map((p) => p.name)), all_ = packages;
    packages = all_.filter((p) => !weak.has(p) || (!strong.has(p.name) && (!listed.has(p.name) || listed.get(p.name)!.some((x) => /^(workspace:|file:|link:|portal:|\*$)/.test(x.what)))));
    // `"shared": "file:../packages/ui"` and `"ui": "workspace:@acme/ui@*"` give a package another name.
    for (const [name, xs] of listed) if (!packages.some((p) => p.name === name)) for (const { from, what } of xs) {
      const path = what.match(/^(?:file|link|portal|workspace):(\.\.?\/.*|\.\.?)$/)?.[1], other = what.match(/^(?:workspace|npm):(@?[^@]+)@/)?.[1], to = all_.find((p) => (path ? p.dir === posix.join(from, latin1(path)).replace(/\/$/, "") : !!other && p.name === other));
      if (to) { packages.push({ ...to, name }); break; }
    }
    for (const p of packages) outside.delete(p.name);
  };

  /** Where a path in the code could point. `sure` is false when nothing says what it means. */
  const places = (from: string, mod: string): { at: string[]; sure: boolean; within?: string } => {
    const m = latin1(mod.replace(/[?#].*$/, (x, i: number) => (i ? "" : x)));
    if (/^\.\.?(\/|$)/.test(m)) { const to = posix.join(posix.dirname(from), m); return { at: [to, ...(mains.get(to.replace(/\/$/, "")) ?? [])], sure: true }; }
    // Tools like Vite start these at the project's own folder.
    if (m.startsWith("/")) return { at: ["", ...[...mains.keys()].filter((d) => d && from.startsWith(d + "/"))].map((d) => posix.join(d, m.slice(1))), sure: true };
    // A build tool's own kind of import, like "worker:jobs/Proxy": what follows the colon is often a path.
    const own = /^(?!(?:node|bun|npm|jsr|data|https?|file|cloudflare):)[a-z][\w+.-]*:(.+)$/i.exec(m)?.[1];
    if (own) {
      if (/^\.\.?\//.test(own)) return { at: [posix.join(posix.dirname(from), own)], sure: true };
      const end = own.replace(/^\/+/, "").replace(JS, ""), at = files!.concat(extra).filter((f) => [...keys(f)].some((k) => k === end || k.endsWith("/" + end)));
      return { at, sure: at.length > 0 || !end.includes("/") };
    }
    const at: string[] = []; let mapped = false;
    for (const c of configs) {
      if (c.dir && !from.startsWith(c.dir + "/")) continue;
      for (const [pattern, to] of c.paths) {
        const [a, b] = latin1(pattern).split("*"), hit = b === undefined ? m === a : m.startsWith(a) && m.endsWith(b) && m.length >= a.length + b.length;
        if (hit) { at.push(...to.map((t) => (b === undefined ? t : t.replace("*", () => m.slice(a.length, m.length - b.length))))); mapped ||= pattern !== "*"; }
      }
      if (c.base !== undefined) at.push(posix.join(c.base, m));
    }
    if (mapped || at.some((t) => find(t).length)) return { at, sure: true };
    const p = packages.filter((x) => m === latin1(x.name) || m.startsWith(latin1(x.name) + "/")).sort((a, b) => b.name.length - a.name.length)[0];
    if (p) {
      const sub = m.slice(latin1(p.name).length + 1), inside = (x: string) => posix.join(p.dir, x), key = sub ? "./" + sub : ".";
      const listed = Object.entries(p.entries).flatMap(([k, v]) => { const [a, b] = k.split("*"); return k === key ? v : b !== undefined && key.startsWith(a) && key.endsWith(b) ? v.map((x) => x.replaceAll("*", () => key.slice(a.length, key.length - b.length))) : []; }).map(latin1);
      // What's published is often built from `src`, and only that is in the repository.
      const all = [...listed, ...listed.map((x) => x.replace(/^(\.\/)?(dist|lib|build|out)\/((cjs|esm|types)\/)?/, "src/").replace(/\.d\.[mc]?ts$/, "")), ...(sub ? [sub, `src/${sub}`] : ["src/index", "index"])].map(inside);
      return { at: all, sure: all.some((t) => find(t).length), within: p.dir };
    }
    if (mod.startsWith("node:") || outside.has(mod.split("/").slice(0, mod.startsWith("@") ? 2 : 1).join("/"))) return { at: [], sure: true };
    // Nothing says where this points. Any file whose path ends the same way might be the one.
    const rest = (/^@[^/]+$/.test(m) ? m.slice(1) : m.split("/").slice(1).join("/")).replace(JS, "");
    const same = rest ? (ALIAS.test(m) ? files!.concat(extra) : extra).filter((f) => CODE.test(f) && [...keys(f)].some((k) => k === rest || k.endsWith("/" + rest))) : [];
    return { at: same, sure: same.length > 0 || !ALIAS.test(m) };
  };
  let extra: string[] = [], extraKeys = new Map<string, string[]>();
  const find = (t: string, depth = 0): string[] => {
    const k = t.replace(/\/$/, "").replace(/^\.$/, ""), ks = new Set([k, k.replace(JS, "")]);
    const linked = depth > 4 ? [] : links.flatMap(([l, to]) => (ks.has(l) || k.startsWith(l + "/") ? find(ks.has(l) ? to : posix.join(to, k.slice(l.length + 1)), depth + 1) : []));
    return [...new Set([...[...ks].flatMap((x) => [...(byKey.get(x) ?? []), ...(extraKeys.get(x) ?? [])]), ...linked])];
  };

  const stem = (p: string) => p.replace(/\.pyi?$/, "").replace(/(^|\/)__init__$/, "");
  let pys = new Map<string, string[]>(), changed = new Set<string>();
  const python = (from: string, u: Use): string[] => {
    const rel = latin1(u.mod).replaceAll(".", "/"), fits = (r: string) => pys.get(posix.basename(r)) ?? [];
    const get = (r: string): string[] => {
      if (u.level) { let d = posix.dirname(from); for (let i = 1; i < u.level; i++) d = posix.dirname(d); const t = posix.join(d, r).replace(/^\.$/, "").replace(/\/$/, ""); return fits(t).filter((p) => stem(p) === t); }
      if (!r) return [];
      // Any changed file that fits counts. An unchanged one is only followed if its folder could be where imports start.
      return fits(r).filter((p) => stem(p) === r || (stem(p).endsWith("/" + r) && (posix.dirname(p) === posix.dirname(from) || !u.std) && ((changed.has(p) && (r.includes("/") || posix.dirname(p) === posix.dirname(from))) || !here.has(`${stem(p).slice(0, -r.length - 1)}/__init__.py`))));
    };
    const sub = u.name ? get(rel ? `${rel}/${latin1(u.name)}` : latin1(u.name)) : [];
    return sub.length ? sub : get(rel);
  };

  const linksOf = (paths: string[]) => {
    const need = paths.filter((p) => !known.has(p)); read(need);
    const py = new Map(need.filter((p) => p.endsWith(".py") && text.get(p) != null).map((p) => [p, text.get(p)!])), facts = py.size ? factsFor(py) : new Map();
    for (const p of need) {
      const s = text.get(p), f = facts.get(p);
      known.set(p, s == null ? { uses: [], passes: [] } : CODE.test(p) ? jsLinks(p, utf8(s)) : f?.links ? { uses: f.links.uses, passes: f.links.passes, ...(f.links.lazy ? { lazy: f.links.lazy } : {}), ...(f.links.runtime ? { unsure: RUNTIME } : {}) } : f?.error ? { uses: [], passes: [], unsure: "couldn't be read" } : { uses: [], passes: [] });
    }
  };

  return (mine: Iterable<string>, others: string[]): { used: Map<string, string | null>; unsure: string[] } => {
    const start = [...mine].filter((p) => CODE.test(p) || p.endsWith(".py")), used = new Map<string, string | null>(), unsure = new Set<string>();
    if (!start.length || !others.length) return { used, unsure: [] };
    setUp();
    // Files the push deleted aren't in the repository any more, but code can still ask for them.
    extra = others; extraKeys = new Map(); for (const p of others) for (const k of keys(p)) add(extraKeys, k, p);
    changed = new Set(others); pys = new Map();
    for (const p of new Set([...files!, ...others])) if (/\.pyi?$/.test(p)) add(pys, posix.basename(stem(p)), p);
    const done = new Set<string>(), say = (p: string, why: string) => { if (others.some((o) => (p.endsWith(".py") ? /\.pyi?$/ : CODE).test(o))) unsure.add(`${codeName(p)} ${why}`); };
    const clean = (s: string) => s.replace(/[`\s]/g, "").slice(0, 80);
    let next: { file: string; use: Use; first: string }[] = [];
    linksOf(start);
    for (const p of start) { const l = known.get(p)!; if (l.unsure) say(p, l.unsure); next.push(...l.uses.map((use) => ({ file: p, use, first: p }))); }
    while (next.length) {
      const through: { file: string; name: string | null; first: string; star?: boolean }[] = [];
      for (const { file, use, first } of next) {
        let to: string[];
        if (file.endsWith(".py")) to = python(file, use);
        else {
          const at = places(file, use.mod);
          to = use.prefix ? others.filter((o) => at.at.some((t) => o.startsWith(t))) : at.at.flatMap((t) => find(t));
          if (!at.sure && !use.soft && (!at.within || others.some((o) => CODE.test(o) && o.startsWith(at.within ? at.within + "/" : "")))) say(file, `uses \`${clean(use.mod)}\`, which couldn't be traced to a file`);
        }
        for (const t of to) {
          if (changed.has(t) && t !== first && !start.includes(t) && !used.has(t)) used.set(t, start.includes(file) ? null : file);
          const id = `${t}\0${use.name}\0${use.star ?? ""}`; if (done.has(id) || !(CODE.test(t) || t.endsWith(".py"))) continue;
          done.add(id); through.push({ file: t, name: use.name, first, star: use.star });
        }
      }
      if (done.size > 5000) { say(start[0], "has too many links to follow"); break; }
      linksOf([...new Set(through.map((t) => t.file))]);
      next = through.flatMap(({ file, name, first, star }) => {
        // Importing a whole Python module isn't asking for everything it imports, unless it's a package's front page.
        if (name === null && !star && file.endsWith(".py") && !file.endsWith("__init__.py")) return [];
        const { lazy, whole } = known.get(file)!; if (whole && name === "default") name = null; if (lazy && name && !lazy.includes(name) && !start.includes(file)) say(first, `gets \`${clean(name)}\` from ${codeName(file)}, which finds it by a name that's only known when it runs`);
        return known.get(file)!.passes.filter((p) => name === null || p.as === null || p.as === name).map(({ as, ...p }) => ({ file, first, use: as === null && p.name === null ? { ...p, name } : p }));
      });
    }
    return { used, unsure: [...unsure] };
  };
}

/** Whether a tsconfig sends one of a file's imports somewhere else than before. */
export function remapped(path: string, src: string, config: string, texts: () => (string | null)[]): boolean {
  if (!CODE.test(path) || !/(^|\/)[jt]sconfig[^/]*\.json$/.test(config) || (config.includes("/") && !path.startsWith(posix.dirname(config) + "/"))) return false;
  const read = (t: string | null) => { const o = ts.parseConfigFileTextToJson(config, t ?? "").config?.compilerOptions ?? {}; return { base: JSON.stringify(o.baseUrl), paths: new Map(Object.entries(o.paths ?? {}).map(([k, v]) => [k, JSON.stringify(v)])) }; };
  const [a, b] = texts().map(read), moved = [...new Set([...a.paths.keys(), ...b.paths.keys()])].filter((k) => a.base !== b.base || a.paths.get(k) !== b.paths.get(k));
  return jsLinks(path, utf8(src)).uses.some((u) => !/^\.\.?(\/|$)/.test(u.mod) && moved.some((k) => { const [x, y] = k.split("*"); return k !== "*" && (y === undefined ? u.mod === k : u.mod.startsWith(x) && u.mod.endsWith(y)); }));
}

/** The style sheets one loads. `@import` can name several, with or without quotes around an address. */
const sheetsIn = (text: string, lines: boolean) => [...text.matchAll(lines ? /@(use|forward|import)\s+([^\n]*)/g : /@(use|forward|import)\s+([^;{}]*)/g)].flatMap(([, kind, rest]) => {
  const all = [...rest.matchAll(/url\(\s*([^"'\s)]+)\s*\)|["']([^"'\n]+)["']/g)].map((m) => m[1] ?? m[2]);
  return kind === "import" ? all.concat(lines ? rest.split(",").map((x) => x.trim()).filter((x) => /^[\w./-]+$/.test(x)) : []) : all.slice(0, 1);
});

const PROSE = /\.(mdx?|txt|rst|adoc|snap|lock|svg)$|(^|\/)(CHANGELOG|LICENSE)/i;
/** Settings for tools that check or format code. The files they name are mostly ones to skip. */
const IGNORES = /(^|\/)(\.?(eslint|prettier|oxfmt|oxlint|stylelint|biome|markdownlint|ruff|flake8|rubocop|golangci)[^/]*|\.[a-z]+ignore|\.gitattributes|CODEOWNERS)$/i;
const LOOSE = /\.(sh|bash|zsh|fish|ps1|bat|cmd|mk)$|(^|\/)(Dockerfile[^/]*|[^/]*\.Dockerfile|Makefile|Procfile|Justfile)$/i;
/** Which of `others` a file names by path, like a template, a script or a config file. It needs the folder too, unless they share one. */
export function named(path: string, src: string, others: string[]): string[] {
  if (PROSE.test(path) || IGNORES.test(path)) return [];
  let text = codeOnly(path, src) ?? src;
  // A package.json lists files it publishes, which isn't using them. Its scripts do run files.
  if (isPackageList(path)) try { text = JSON.stringify(JSON.parse(src).scripts ?? ""); } catch { return []; }
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const here = posix.dirname(path), sheets = /\.(s[ac]ss|less|css)$/.test(path) ? sheetsIn(text, path.endsWith(".sass")) : [];
  const wide = /(^|\/)[jt]sconfig[^/]*\.json$/.test(path) ? [...text.matchAll(/"(\.\.?\/[^"\n]+)"/g)].map((m) => posix.join(here, m[1]) + ".json") : [];
  return others.filter((o) => {
    // Sass leaves out the ending and the underscore a file's name starts with.
    if (sheets.length && /\.(s[ac]ss|less|css)$/.test(o)) {
      const short = (p: string) => p.replace(/\.(s[ac]ss|less|css)$/, "").replace(/(^|\/)_([^/]+)$/, "$1$2").replace(/\/index$/, "");
      if (sheets.some((s) => short(o) === short(posix.join(here, s)) || (!s.startsWith(".") && short(o).endsWith("/" + short(s))))) return true;
    }
    if (wide.includes(o)) return true;
    // A workflow uses a local action by naming its folder.
    const to = o.replace(/^(\.github\/.+)\/action\.ya?ml$/, "$1"), file = posix.basename(to), dir = posix.basename(posix.dirname(to)); if (!text.includes(file)) return false;
    if (dir !== "." && dir && new RegExp(`(^|[^\\w.-])${esc(dir)}/${esc(file)}(?![\\w-]|\\.\\w)`).test(text)) return true;
    // A path that starts from this file's folder, like "../config.php", or one put together from parts.
    // Reads backward from the name, because looking for it from every letter of a long text would take minutes.
    const parts: string[] = []; for (let i = text.indexOf(file); i >= 0; i = text.indexOf(file, i + 1)) if (text[i - 1] === "/" && !/^(?:[\w-]|\.\w)/.test(text.slice(i + file.length, i + file.length + 2))) { let a = i; while (a && /[\w.@/-]/.test(text[a - 1])) a--; parts.push(text.slice(a, i)); }
    if (parts.some((p) => /(^|\/)\.\.?\//.test(p) && [here, ...(/dirname\(\s*(__DIR__|__FILE__)/.test(text) ? [posix.dirname(here)] : [])].some((d) => posix.join(d, p, file) === to))) return true;
    if (posix.dirname(to) === posix.dirname(here) && here !== "." && new RegExp(`dirname\\(\\s*__DIR__\\s*\\)\\s*\\.\\s*["']/${esc(file)}["']`).test(text)) return true;
    if ([...text.matchAll(new RegExp(`["'\`]([\\w.-]+)["'\`]\\s*[,/]\\s*["'\`]${esc(file)}["'\`]`, "g"))].some((m) => m[1] === dir || (m[1] === ".." && posix.dirname(posix.dirname(path)) === posix.dirname(to)))) return true;
    if (/\.ya?ml$/.test(path) && posix.dirname(o) === here && new RegExp(`(:|^[ \\t]*-)[ \\t]+${esc(file)}[ \\t\\r]*$`, "m").test(text)) return true;
    // In a script or a Dockerfile, a name doesn't need quotes.
    return posix.dirname(o) === posix.dirname(path) && (new RegExp(`(["'\`])(\\./|/)?${esc(file)}\\1`).test(text) || (LOOSE.test(path) && new RegExp(`(^|[\\s="'(/])${esc(file)}(?![\\w-]|\\.\\w)`, "m").test(text)));
  });
}
