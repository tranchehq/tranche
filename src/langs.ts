import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";
import { utf8 } from "./git.ts";

const load = createRequire(import.meta.url), PKG = "@vscode/tree-sitter-wasm";
const { Parser, Language } = load(PKG) as typeof import("@vscode/tree-sitter-wasm");

/**
 * How to read names in each language, by syntax node. A rule is a list of `action:field`:
 *   T defines a type        D defines a function, value or member, depending on where it is   M defines a member
 *   L binds a local name    B binds a type parameter   Q is a member of something unknown      S is not a name we follow
 *   O opens a type's body   F opens a function         `.` and `::` are `object,name` access
 * Fields can also be `*` (everything), `0` (first child) or `1` (last child).
 */
type Lang = { label: string; wasm: string; names: string[]; rules: Record<string, string> };
const share = (types: string, rule: string) => Object.fromEntries(types.split(" ").map((t) => [t, rule]));
const LANGS: Record<string, Lang> = {
  go: { label: "Go", wasm: "go", names: ["identifier", "type_identifier", "field_identifier", "package_identifier"], rules: {
    function_declaration: "D:name F", method_declaration: "M:name F", func_literal: "F", ...share("method_elem method_spec field_declaration", "M:name"),
    ...share("type_spec type_alias const_spec var_spec", "D:name"), ...share("short_var_declaration range_clause receive_statement", "L:left"),
    ...share("parameter_declaration variadic_parameter_declaration", "L:name"), type_parameter_declaration: "B:name", type_switch_statement: "L:alias",
    keyed_element: "Q:key", selector_expression: ".:operand,field", qualified_type: ".:package,name", labeled_statement: "S:label", ...share("break_statement continue_statement goto_statement package_clause", "S:*"),
  } },
  rust: { label: "Rust", wasm: "rust", names: ["identifier", "type_identifier", "field_identifier", "shorthand_field_identifier"], rules: {
    function_item: "D:name F", ...share("function_signature_item type_item const_item static_item mod_item", "D:name"), ...share("struct_item enum_item union_item trait_item", "T:name O:name"),
    impl_item: "O:type", ...share("associated_type enum_variant field_declaration", "M:name"), field_initializer: "Q:field", field_expression: ".:value,field",
    ...share("scoped_identifier scoped_type_identifier", "::path,name"), ...share("let_declaration parameter for_expression let_condition", "L:pattern"), ...share("closure_parameters match_pattern", "L:*"),
    ...share("type_parameter const_parameter", "B:name"), ...share("lifetime attribute_item inner_attribute_item macro_definition extern_crate_declaration label", "S:*"), field_pattern: "S:name",
  } },
  java: { label: "Java", wasm: "java", names: ["identifier", "type_identifier"], rules: {
    ...share("class_declaration interface_declaration enum_declaration record_declaration annotation_type_declaration", "T:name O:name"), method_declaration: "M:name F",
    ...share("constructor_declaration compact_constructor_declaration", "S:name F"), variable_declarator: "D:name", enum_constant: "M:name", lambda_expression: "L:parameters F",
    ...share("formal_parameter catch_formal_parameter enhanced_for_statement resource instanceof_expression", "L:name"), ...share("type_pattern record_pattern_component", "L:*"), type_parameter: "B:0",
    field_access: ".:object,field", method_invocation: ".:object,name", ...share("method_reference scoped_type_identifier scoped_identifier", ".:0,1"), element_value_pair: "S:key", labeled_statement: "S:0",
    ...share("package_declaration break_statement continue_statement annotation_type_element_declaration", "S:*"),
  } },
  cs: { label: "C#", wasm: "c-sharp", names: ["identifier"], rules: {
    ...share("class_declaration struct_declaration interface_declaration record_declaration enum_declaration", "T:name O:name"), delegate_declaration: "T:name", method_declaration: "M:name F",
    local_function_statement: "L:name F", constructor_declaration: "S:name F", ...share("property_declaration event_declaration enum_member_declaration", "M:name"), variable_declarator: "D:name",
    ...share("parameter catch_declaration declaration_pattern declaration_expression recursive_pattern", "L:name"), ...share("var_pattern tuple_pattern", "L:*"), foreach_statement: "L:left", type_parameter: "B:name",
    argument: "S:name", ...share("name_colon name_equals using_directive attribute_target_specifier labeled_statement goto_statement", "S:*"), ...share("namespace_declaration file_scoped_namespace_declaration", "S:name"),
    member_access_expression: ".:expression,name", member_binding_expression: "Q:name", qualified_name: ".:qualifier,name",
  } },
  cpp: { label: "C/C++", wasm: "cpp", names: ["identifier", "type_identifier", "field_identifier", "namespace_identifier"], rules: {
    ...share("preproc_def preproc_function_def alias_declaration concept_definition", "T:name"), preproc_params: "S:*", ...share("preproc_ifdef namespace_definition", "S:name"), ...share("preproc_if preproc_elif", "S:condition"),
    ...share("type_parameter_declaration variadic_type_parameter_declaration", "B:0"), optional_type_parameter_declaration: "B:name", enumerator: "M:name D:name", lambda_expression: "F", structured_binding_declarator: "L:*",
    field_expression: ".:argument,field", qualified_identifier: "::scope,name", ...share("using_declaration namespace_alias_definition goto_statement attribute_declaration destructor_name", "S:*"), labeled_statement: "S:label", field_designator: "Q:0",
  } },
  php: { label: "PHP", wasm: "php", names: ["name"], rules: {
    ...share("class_declaration interface_declaration trait_declaration enum_declaration", "T:name O:name"), method_declaration: "M:name F", function_definition: "D:name F", const_element: "D:0",
    ...share("property_element enum_case property_promotion_parameter", "M:name"), ...share("variable_name qualified_name", "S:*"), argument: "S:name",
    ...share("member_access_expression nullsafe_member_access_expression member_call_expression nullsafe_member_call_expression", ".:object,name"),
    ...share("scoped_call_expression scoped_property_access_expression", "::scope,name"), class_constant_access_expression: "::0,1", namespace_definition: "S:name",
  } },
  rb: { label: "Ruby", wasm: "ruby", names: ["identifier", "constant"], rules: {
    ...share("class module", "T:name O:name"), method: "D:name F", singleton_method: "M:name F", alias: "M:name", ...share("assignment operator_assignment", "L:left"), for: "L:pattern",
    ...share("method_parameters block_parameters lambda_parameters exception_variable", "L:*"), call: ".:receiver,method", scope_resolution: "::scope,name",
  } },
};
const EXT: Record<string, string> = { go: "go", rs: "rust", java: "java", cs: "cs", php: "php", rb: "rb", rake: "rb", ...Object.fromEntries("c h cc hh cpp hpp cxx hxx".split(" ").map((e) => [e, "cpp"])) };
/** The language of a path these checks can read. Python, JavaScript and TypeScript have their own. */
export const langOf = (path: string): string | undefined => { const e = path.match(/\.([a-z]+)$/)?.[1]; return e && Object.hasOwn(EXT, e) ? EXT[e] : undefined; };
export const labelOf = (lang: string) => LANGS[lang].label;

const parsers = new Map<string, InstanceType<typeof Parser>>();
/** Loads the parsers these paths need. Loading can't be done on demand, because it has to wait. */
export async function prepare(paths: Iterable<string>): Promise<void> {
  const want = [...new Set([...paths].map(langOf))].filter((l) => l !== undefined && !parsers.has(l)) as string[];
  if (!want.length) return;
  await Parser.init();
  const dir = dirname(load.resolve(PKG));
  for (const l of want) { const p = new Parser(); p.setLanguage(await Language.load(join(dir, `tree-sitter-${LANGS[l].wasm}.wasm`))); parsers.set(l, p); }
}

type N = { t: string; f: string | null; s: string; c: N[] };
type Def = { name: string; owner: string; member: boolean };
/** `via` is what the name was reached through: "" for nothing, "?" when that can't be known. */
type Use = { name: string; via: string; path: boolean; owners: string[] };
export type Names = { error: boolean; pkg: string; defs: Def[]; uses: Use[]; locals: Set<string>; /** Names that are local in one function, but not where another one uses them. */ free: Set<string>; imports: { name: string; from: string }[]; /** Java packages taken in whole, with `import b.*`. */ stars: string[]; /** PHP names written in full, which need no import. */ full: { name: string; from: string }[]; files: string[] };

function tree(lang: string, src: string): { root: N; error: boolean } {
  const p = parsers.get(lang);
  if (!p) throw new Error(`the ${LANGS[lang].label} parser wasn't loaded`);
  const t = p.parse(src)!, cur = t.walk(), names = new Set([...LANGS[lang].names, "interpreted_string_literal", "raw_string_literal", "string_content", "simple_symbol", "system_lib_string", "self", "this", "super", "crate", "relative_scope"]);
  try {
    const read = (): N => {
      const n: N = { t: cur.nodeType, f: cur.currentFieldName, s: "", c: [] };
      if (names.has(n.t)) n.s = cur.nodeText;
      if (cur.gotoFirstChild()) { do if (cur.nodeIsNamed) n.c.push(read()); while (cur.gotoNextSibling()); cur.gotoParent(); }
      return n;
    };
    return { root: read(), error: t.rootNode.hasError };
  } finally { cur.delete(); t.delete(); }
}

const SELF = new Set(["this", "self", "Self", "static", "relative_scope", "super"]);
const goName = (path: string) => { const s = path.split("/"), last = s.at(-1)!; return (/^v\d+$/.test(last) && s.length > 1 ? s.at(-2)! : last).replace(/\.v\d+$/, ""); };

function read(lang: string, src: string): Names {
  const { names, rules } = LANGS[lang], isName = new Set(names), { root, error } = tree(lang, src);
  const out: Names = { error, pkg: "", defs: [], uses: [], locals: new Set(), free: new Set(), imports: [], stars: [], full: [], files: [] }, seen = new Set<string>();
  const leaves = (n: N): N[] => (isName.has(n.t) ? [n] : n.c.flatMap(leaves));
  const pick = (n: N, f: string) => (f === "*" ? n.c : f === "0" ? n.c.slice(0, 1) : f === "1" ? n.c.slice(1).slice(-1) : n.c.filter((c) => c.f === f));
  /** What one function names and has of its own. Outside of functions, nothing is hidden. */
  let spot = { own: new Set<string>(), used: new Set<string>() };
  const types = new Set<string>(), local = (name: string) => { out.locals.add(name); spot.own.add(name); };
  const marks = new Map<N, (n: N) => void>();
  const mark = (n: N, act: (n: N) => void) => { if (!marks.has(n)) marks.set(n, act); };
  const use = (name: string, via: string, path: boolean, owners: string[]) => {
    if (!via) spot.used.add(name);
    const key = [name, via, path, ...(via ? [] : owners)].join("\0");
    if (!seen.has(key)) { seen.add(key); out.uses.push({ name, via, path, owners }); }
  };
  const def = (name: string, owner: string, member: boolean) => out.defs.push({ name, owner, member });
  const strings = (n: N): string[] => (/string_content|_string_literal$|system_lib/.test(n.t) && n.s ? [n.s.replace(/^["`<]|[">`]$/g, "")] : n.c.flatMap(strings));

  /** Imports, and the package a file says it belongs to. True when there is nothing more to read inside. */
  const special = (n: N, owners: string[], fn: boolean): boolean => {
    const all = () => leaves(n).map((l) => l.s);
    if (lang === "go") {
      if (n.t === "package_clause") out.pkg = all()[0] ?? "";
      if (n.t === "import_spec") { const from = strings(n)[0] ?? "", as = pick(n, "name")[0]; out.imports.push({ name: as ? as.s || "_" : goName(from), from }); return true; }
    } else if (lang === "java") {
      if (n.t === "package_declaration") out.pkg = all().join(".");
      if (n.t === "import_declaration") { const p = all(); if (n.c.some((c) => c.t === "asterisk")) out.stars.push(p.join(".")); else out.imports.push({ name: p.at(-1) ?? "", from: p.slice(0, -1).join(".") }); return true; }
    } else if (lang === "php") {
      if (n.t === "namespace_definition") out.pkg = pick(n, "name").flatMap(leaves).map((l) => l.s).join(".");
      // `new \B\Order` needs no import, so it's kept apart. Without the first slash it starts at an import or this package.
      if (n.t === "qualified_name") {
        const p = all(), as = out.imports.find((i) => i.name === p[0]);
        for (const from of as ? [[as.from, ...p.slice(1)]] : out.pkg ? [p, [out.pkg, ...p]] : [p]) { const f = from.join("."); if (!out.full.some((i) => i.from === f)) out.full.push({ name: f, from: f }); }
      }
      if (n.t === "namespace_use_declaration") {
        const lead = n.c.filter((c) => c.t === "namespace_name").flatMap(leaves).map((l) => l.s);
        const clause = (c: N): void => {
          if (c.t !== "namespace_use_clause") return c.c.forEach(clause);
          const p = [...lead, ...c.c.filter((x) => x.f !== "alias").flatMap(leaves).map((l) => l.s)], as = pick(c, "alias")[0]?.s;
          out.imports.push({ name: as ?? p.at(-1) ?? "", from: p.join(".") });
        };
        clause(n); return true;
      }
    } else if (lang === "rust") {
      if (n.t === "mod_item" && !pick(n, "body").length) out.files.push(all()[0]);
      if (n.t === "use_declaration") {
        const words = (x: N): string[] => (x.s ? [x.s] : x.c.flatMap(words));
        const go = (x: N, lead: string[]): void => {
          if (x.t === "scoped_use_list") { const p = [...lead, ...pick(x, "path").flatMap(words)]; pick(x, "list").forEach((l) => go(l, p)); }
          else if (x.t === "use_list") x.c.forEach((y) => go(y, lead));
          else if (x.t === "use_as_clause") { const p = [...lead, ...pick(x, "path").flatMap(words)]; out.imports.push({ name: pick(x, "alias")[0]?.s || "_", from: p.join("::") }); }
          else if (x.t !== "use_wildcard") { const p = [...lead, ...words(x)]; if (p.at(-1) === "self") p.pop(); out.imports.push({ name: p.at(-1) ?? "", from: p.join("::") }); }
        };
        pick(n, "argument").forEach((a) => go(a, [])); return true;
      }
    } else if (lang === "cpp") {
      if (n.t === "preproc_include") { if (!n.c.some((c) => c.t === "system_lib_string")) out.files.push(...strings(n)); return true; }
      if (/^(class|struct|union|enum)_specifier$/.test(n.t)) pick(n, "name").flatMap(leaves).slice(-1).forEach((l) => mark(l, () => { if (pick(n, "body").length) def(l.s, owners.at(-1) ?? "", false); }));
      if (/^(declaration|function_definition|field_declaration|type_definition|parameter_declaration|optional_parameter_declaration|for_range_loop)$/.test(n.t)) for (let d of pick(n, "declarator")) {
        for (let inner: N | undefined = d; inner; inner = pick(d, "declarator")[0] ?? (/^(reference|parenthesized|attributed)/.test(d.t) ? d.c.at(-1) : undefined)) d = inner;
        // `void A::m() {}` needs A to declare m, so it counts as a use of it.
        if (isName.has(d.t)) mark(d, (l) => { if (/parameter|range/.test(n.t) || (fn && n.t !== "function_definition")) local(l.s); else def(l.s, owners.at(-1) ?? "", n.t === "field_declaration" || owners.length > 0); });
      }
    } else if (lang === "rb") {
      const called = n.t === "call" && !pick(n, "receiver").length ? pick(n, "method")[0]?.s : "";
      if (called === "require_relative") { out.files.push(...strings(n)); return true; }
      if (called && /^(attr_(reader|writer|accessor)|define_method|delegate|scope)$/.test(called)) n.c.forEach((a) => a.c.filter((x) => x.t === "simple_symbol").forEach((x) => def(x.s.slice(1), owners.at(-1) ?? "", true)));
      if (n.t === "assignment" && !fn) pick(n, "left").filter((l) => l.t === "constant").forEach((l) => mark(l, () => def(l.s, owners.at(-1) ?? "", false)));
      // A module that only holds other classes is a namespace. Any file can open it again.
      if (n.t === "module" || n.t === "class") { const body = pick(n, "body").flatMap((b) => b.c); if (body.length && body.every((b) => b.t === "class" || b.t === "module")) pick(n, "name").flatMap(leaves).forEach((l) => mark(l, () => {})); }
    } else if (n.t === "initializer_expression") n.c.filter((c) => c.t === "assignment_expression").forEach((c) => pick(c, "left").filter((l) => isName.has(l.t)).forEach((l) => mark(l, () => use(l.s, "?", false, []))));
    return false;
  };

  const walk = (n: N, owners: string[], fn: boolean): void => {
    if (isName.has(n.t) && n.s) { const act = marks.get(n); return act ? act(n) : use(n.s, "", false, owners); }
    if (special(n, owners, fn)) return;
    let inOwners = owners, inFn = fn;
    if (lang === "cpp") {
      if (/^(class|struct|union|enum)_specifier$/.test(n.t) && pick(n, "body").length) { const o = pick(n, "name").flatMap(leaves).at(-1); if (o) { inOwners = [...owners, o.s]; inFn = false; } }
      if (n.t === "function_definition") inFn = true;
    }
    for (const rule of Object.hasOwn(rules, n.t) ? rules[n.t].split(" ") : []) {
      const act = rule[0], field = rule.slice(rule.lastIndexOf(":") + 1);
      if (act === "F") inFn = true;
      else if (act === "O") { const o = pick(n, field).flatMap(leaves); const name = (lang === "rb" ? o.at(-1) : o[0])?.s; inOwners = [...owners, name ?? ""]; inFn = false; }
      else if (act === "." || act === ":") {
        const [a, b] = field.split(","), obj = pick(n, a)[0], name = pick(n, b).flatMap(leaves)[0];
        if (!name || !obj) continue;
        const word = obj.s || (obj.t === "variable_name" ? obj.c[0]?.s === "this" ? "this" : "?" : SELF.has(obj.t) ? "this" : "");
        // For `a::b::c` the part that matters is `b`.
        const via = SELF.has(word) || word === "crate" ? (owners.length && word !== "super" && word !== "crate" ? owners.at(-1)! : "?") : word || (act === ":" ? leaves(obj).at(-1)?.s ?? "?" : /^(scoped|qualified|generic|template|scope_res)/.test(obj.t) ? leaves(obj).at(-1)?.s ?? "?" : "?");
        mark(name, (l) => use(l.s, via || "?", act === ":", owners));
      } else for (const l of act === "Q" ? pick(n, field).flatMap((k) => { const x = leaves(k); return x.length === 1 ? x : []; }) : pick(n, field).flatMap(leaves).slice(0, "TM".includes(act) && lang !== "go" ? 1 : undefined)) mark(lang === "rb" && act === "T" ? pick(n, field).flatMap(leaves).at(-1)! : l, (x) => {
        if (act === "S") return;
        if (act === "Q") return use(x.s, "?", false, owners);
        // In patterns, a capitalised Rust or Ruby name is a constant or type, not a new variable.
        if (act === "L" && (lang === "rust" || lang === "rb") && /^[A-Z]/.test(x.s)) return use(x.s, "", false, owners);
        if (act === "L" || act === "B" || (act === "D" && fn && n.t !== "enumerator")) { if (x.t !== "type_identifier" || act !== "L") { local(x.s); if (/type_param|const_parameter/.test(n.t)) types.add(x.s); /* `config := config()` */ if (act !== "B" && leaves(n).some((y) => y !== x && y.s === x.s && !marks.has(y))) out.free.add(x.s); } else use(x.s, "", false, owners); return; }
        def(x.s, owners.at(-1) ?? "", act === "M" || (act === "D" && owners.length > 0 && n.t !== "enumerator"));
        if (n.t === "enumerator") def(x.s, "", false);
      });
    }
    const before = spot; if (inFn && !fn) spot = { own: new Set(), used: new Set() };
    for (const c of n.c) walk(c, inOwners, inFn);
    if (spot !== before) { for (const x of spot.used) if (!spot.own.has(x)) out.free.add(x); spot = before; }
  };
  walk(root, [], false);
  for (const x of spot.used) out.free.add(x);
  // The T of `Box<T>` is a placeholder wherever it stands.
  for (const x of types) out.free.delete(x);
  return out;
}

/** Code nested too deeply to walk counts as unreadable, so it can't stop a whole review. */
function readSafely(lang: string, src: string): Names {
  try { return read(lang, src); } catch (e) { if (!(e instanceof RangeError)) throw e; return { error: true, pkg: "", defs: [], uses: [], locals: new Set(), free: new Set(), imports: [], stars: [], full: [], files: [] }; }
}
const cache = new Map<string, Names>();
export function namesFor(contents: Map<string, string | null>): Map<string, Names> {
  const out = new Map<string, Names>();
  for (const [p, s] of contents) {
    const lang = langOf(p);
    if (!lang || s === null) continue;
    const key = lang + "\0" + createHash("sha256").update(s).digest("hex");
    if (!cache.has(key)) cache.set(key, readSafely(lang, utf8(s)));
    out.set(p, cache.get(key)!);
  }
  return out;
}

/**
 * Whether a method or field name says enough by itself to follow on an object of unknown type.
 * One plain word like `calls` can belong to anything. `pickNearest` or `pick_nearest` is a name somebody made up.
 */
const USUAL = new Set("tostring to_string to_str to_s to_a to_h as_str as_ref as_mut is_empty isempty hashcode getname setname getid getvalue setvalue gettype getkey setup teardown movenext getenumerator".split(" "));
const distinct = (name: string) => /[a-z0-9][A-Z]|[A-Za-z0-9]_[A-Za-z0-9]/.test(name) && !USUAL.has(name.toLowerCase());

/** The place a bare name is looked up: Go's folder, Java's and PHP's package, one file in Rust, anywhere in the rest. */
const scope = (lang: string, path: string, n: Names) => (lang === "go" ? posix.dirname(path) + ":" + n.pkg : lang === "java" || lang === "php" ? n.pkg : lang === "rust" ? path : "");
/** Whether a Rust module path like `crate::a::b` could mean this file. */
function rustFile(file: string, mod: string, from: string): boolean {
  const segs = mod.split("::"), stem = file.replace(/\.rs$/, "").replace(/\/(mod|lib|main)$/, ""), parts = stem.replaceAll("-", "_").split("/");
  const crate = (p: string) => p.replace(/(^|\/)src\/.*$/, "$1src");
  if (["crate", "self", "super"].includes(segs[0])) {
    if (crate(file) !== crate(from)) return false;
    const rest = segs.filter((s) => !["crate", "self", "super"].includes(s));
    return !rest.length || parts.at(-1) === rest.at(-1);
  }
  return segs.length === 1 ? parts.at(-1) === segs[0] || parts.includes(segs[0]) : parts.includes(segs[0]) && parts.at(-1) === segs.at(-1);
}

type Found = { path: string; names: Names; def: Def };
type Index = { files: Map<string, Names>; by: Map<string, Found[]> };
const index = (contents: Map<string, string | null>): Index => {
  const files = namesFor(contents), by = new Map<string, Found[]>();
  for (const [path, names] of files) for (const def of names.defs) { const k = langOf(path) + "\0" + def.name; if (!by.has(k)) by.set(k, []); by.get(k)!.push({ path, names, def }); }
  return { files, by };
};

/** Whether a name only means something inside the functions that use it. */
const hidden = (n: Names, name: string) => n.locals.has(name) && !n.free.has(name);
/** The definitions in `at` that this use could mean, or undefined when the use can't be followed. */
function targets(at: Index, path: string, n: Names, u: Use, owners: Set<string>): Found[] | undefined {
  const lang = langOf(path)!, all = [...(at.by.get(lang + "\0" + u.name) ?? []), /* [Paid] is short for [PaidAttribute]. */ ...(lang === "cs" ? at.by.get(`cs\0${u.name}Attribute`) ?? [] : [])], here = scope(lang, path, n);
  if (!u.via) {
    if (hidden(n, u.name) || n.imports.some((i) => i.name === u.name)) return undefined;
    return all.filter((f) => (scope(lang, f.path, f.names) === here || n.stars.includes(f.names.pkg)) && !f.def.member || (f.def.member && !["go", "rust"].includes(lang) && u.owners.includes(f.def.owner)));
  }
  if (lang === "go" && !n.locals.has(u.via)) {
    const imp = n.imports.find((i) => i.name === u.via);
    if (imp) return all.filter((f) => !f.def.member && posix.dirname(f.path) !== "." && ("/" + imp.from).endsWith("/" + posix.basename(posix.dirname(f.path))));
  }
  if (u.via !== "?" && !n.locals.has(u.via)) {
    if (owners.has(lang + "\0" + u.via)) return all.filter((f) => f.def.owner === u.via);
    if (lang === "rust" && u.path) { const mod = n.imports.find((i) => i.name === u.via)?.from ?? u.via; return all.filter((f) => !f.def.member && rustFile(f.path, mod, path)); }
    if (u.path || /^[A-Z]/.test(u.via)) return undefined;
  }
  // Macros can hide which class a C++ function is in, so any definition of the name will do there.
  return !distinct(u.name) ? undefined : all.filter((f) => f.def.member || lang === "cpp");
}

/**
 * Finds code that relies on a part of the PR that isn't there: names a later piece adds or an earlier one removed.
 * It compares with the code before and after the whole PR, so it needs no build and never guesses about other files.
 */
export function gapFinder(before: Map<string, string | null>, after: Map<string, string | null>) {
  const ends = [index(before), index(after)], owners = new Set<string>();
  for (const e of ends) for (const [p, n] of e.files) for (const d of n.defs) if (d.owner) owners.add(langOf(p) + "\0" + d.owner);
  // A name that worked while the PR's files didn't define it must also come from somewhere else.
  const elsewhere = new Set<string>(), id = (p: string, n: Names, u: Use) => [langOf(p), u.name, u.via ? (owners.has(langOf(p) + "\0" + u.via) ? u.via : "?") : scope(langOf(p)!, p, n)].join("\0");
  for (const e of ends) for (const [p, n] of e.files) for (const u of n.uses) if (targets(e, p, n, u, owners)?.length === 0) elsewhere.add(id(p, n, u));
  const doubles = (x: Index) => new Set([...x.by.values()].flatMap((fs) => fs.filter((f) => !f.def.member && !f.def.owner && /\.(go|java)$/.test(f.path) && !["init", "_", "main"].includes(f.def.name) && fs.some((g) => g !== f && !g.def.member && !g.def.owner && scope(langOf(f.path)!, f.path, f.names) === scope(langOf(g.path)!, g.path, g.names))).map((f) => `${f.path}: defines \`${f.def.name}\`, which is already defined in the same package`)));
  const fine = new Set(ends.flatMap((e) => [...doubles(e)]));

  return (contents: Map<string, string | null>): Set<string> => {
    const now = index(contents), out = new Set<string>(), touched = [...contents.keys()];
    for (const d of doubles(now)) if (!fine.has(d)) out.add(d);
    for (const [p, n] of now.files) {
      const lang = langOf(p)!, was = ends.map((e) => e.files.get(p)).filter((x) => x !== undefined);
      if (n.error) out.add(`${p}: does not parse`);
      for (const u of n.uses) {
        if (!u.via && !hidden(n, u.name) && !n.imports.some((i) => i.name === u.name) && was.some((w) => w.imports.some((i) => i.name === u.name)) && !now.by.get(lang + "\0" + u.name)?.some((f) => scope(lang, f.path, f.names) === scope(lang, p, n)) && !elsewhere.has(id(p, n, u))) { out.add(`${p}: uses \`${u.name}\` without importing it`); continue; }
        if (targets(now, p, n, u, owners)?.length !== 0 || elsewhere.has(id(p, n, u))) continue;
        const from = ends.flatMap((e) => targets(e, p, n, u, owners) ?? []);
        // Where the parser lost its place, a definition may be there without being seen.
        const count = (at: Map<string, string | null>, f: string) => (at.get(f) ?? "").split(u.name).length;
        if (from.some((f) => (now.files.get(f.path)?.error || f.names.error) && count(contents, f.path) >= Math.max(...[before, after].filter((_, k) => ends[k].files.get(f.path) === f.names).map((at) => count(at, f.path))))) continue;
        if (from.length) out.add(`${p}: uses \`${u.name}\`, which isn't there yet or was already removed`);
      }
      for (const i of [...n.imports, ...n.full]) {
        if (lang === "go") { // Go refuses to build with an unused import.
          const used = (x: Names) => x.uses.some((u) => !u.via && u.name === i.name);
          if (!["_", "."].includes(i.name) && !used(n) && was.some((w) => used(w) && w.imports.some((j) => j.name === i.name && j.from === i.from))) out.add(`${p}: imports \`${i.name}\` but doesn't use it yet`);
        } else if (lang === "java" || lang === "php" || lang === "rust") {
          const name = lang === "java" ? i.name : i.from.split(lang === "php" ? "." : "::").at(-1)!, mod = lang === "java" ? i.from : i.from.split(lang === "php" ? "." : "::").slice(0, -1).join(lang === "php" ? "." : "::");
          const find = (x: Index) => (x.by.get(lang + "\0" + name) ?? []).some((f) => !f.def.member && (lang === "rust" ? !!mod && rustFile(f.path, mod, p) : f.names.pkg === mod));
          if (!find(now) && ends.some(find) && !ends.some((e) => !find(e) && [...(e.files.get(p)?.imports ?? []), ...(e.files.get(p)?.full ?? [])].some((j) => j.from === i.from && j.name === i.name))) out.add(`${p}: imports \`${name}\`, which isn't there yet or was already removed`);
        }
      }
      for (const f of n.files) {
        const dir = posix.dirname(p), at = lang === "rust" ? [dir, p.replace(/\.rs$/, "")].flatMap((d) => [posix.join(d, f + ".rs"), posix.join(d, f, "mod.rs")]) : [posix.join(dir, f + (lang === "rb" && !f.endsWith(".rb") ? ".rb" : ""))];
        const hits = touched.filter((t) => at.includes(t) || (lang === "cpp" && t.endsWith("/" + f)));
        if (hits.length && hits.every((t) => contents.get(t) === null)) out.add(`${p}: includes ${f}, which does not exist yet or was already removed`);
      }
    }
    return out;
  };
}

/** Which of `others` a file directly relies on, by the types and functions it names. */
export function reliesOn(path: string, others: string[], contents: Map<string, string | null>): string[] {
  const lang = langOf(path), pool = others.filter((o) => langOf(o) === lang);
  if (!lang || !pool.length || !contents.get(path)) return [];
  const all = index(new Map([path, ...pool].map((p) => [p, contents.get(p) ?? null]))), n = all.files.get(path)!, owners = new Set<string>(), hit = new Set<string>();
  for (const [p, x] of all.files) for (const d of x.defs) if (d.owner) owners.add(langOf(p) + "\0" + d.owner);
  for (const u of n.uses) if (!u.via || u.via !== "?") for (const f of targets(all, path, n, u, owners) ?? []) if (!f.def.member || owners.has(lang + "\0" + u.via)) hit.add(f.path);
  for (const i of n.imports) for (const f of all.by.get(lang + "\0" + (i.from.split(/::|\./).at(-1) === i.name || lang === "java" ? i.name : i.from.split(/::|\./).at(-1)!)) ?? []) if (!f.def.member) hit.add(f.path);
  for (const f of n.files) for (const o of pool) if (o.replace(/\.(rb|rs)$/, "").endsWith(f.replace(/^(\.\.?\/)+/, "").replace(/\.rb$/, ""))) hit.add(o);
  if (lang === "rb") for (const [, f] of contents.get(path)!.matchAll(/^[ \t]*require[ \t(]+["']([^"']+)["']/gm)) for (const o of pool) if (`/${o}`.endsWith(`/${f.replace(/\.rb$/, "")}.rb`)) hit.add(o);
  hit.delete(path);
  return pool.filter((o) => hit.has(o));
}
