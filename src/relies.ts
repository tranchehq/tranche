import { posix } from "node:path";
import { codeOnly } from "./comments.ts";
import { fits } from "./glob.ts";
import { langOf, namesFor, reliesOn, type Names } from "./langs.ts";

/** One version of the repository. `text` is null for a file that isn't in it. */
export type Version = { files: () => string[]; text: (path: string) => string | null; /** Gets many at once, so `text` is quick. */ ready: (paths: string[]) => void; /** Whether `text` already has this one. */ got?: (path: string) => boolean };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const dirOf = (p: string) => (posix.dirname(p) === "." ? "" : posix.dirname(p));
const names = (path: string, src: string | null) => (src === null ? undefined : namesFor(new Map([[path, src]])).get(path));
const outer = (n: Names) => n.defs.filter((d) => !d.member && !d.owner).map((d) => d.name);
/** Everything a file names, whether by itself or as part of something. */
const said = (n: Names) => new Set(n.uses.flatMap((u) => [u.name, u.via]));

/** How many changed files in one language are read in full. */
export const MANY = 300;
/** Whether a file's name, or its folder's, is mentioned in some code. `words` is that code's words without case or underscores. */
const hinted = (o: string, words: Set<string>) => { const parts = o.replace(/\.\w+$/, "").split("/").slice(-2); return parts.some((p) => words.has(p.replace(/[^A-Za-z0-9]/g, "").toLowerCase())) || (dirOf(o) === "" && /^(mod|lib)$/.test(parts.at(-1)!)); };
/** Finds which changed files a Go, Rust, Java, C#, C++, PHP or Ruby file relies on, in one version of the repository. */
export function finder(v: Version) {
  const memo = <T>(make: (k: string) => T) => { const m = new Map<string, T>(); return (k: string): T => { if (!m.has(k)) m.set(k, make(k)); return m.get(k)!; }; };
  const has = new Set<string>(); let listed = false;
  const exists = (p: string) => { if (!listed) { v.files().forEach((f) => has.add(f)); listed = true; } return has.has(p); };
  /** The closest folder at or above a file that has `name` in it. */
  const above = (path: string, name: string): string | undefined => { for (let d = dirOf(path); ; d = dirOf(d)) { if (exists(posix.join(d, name))) return d; if (!d) return undefined; } };
  const under = (path: string, dir: string) => (dir ? path.slice(dir.length + 1) : path);

  // Go: a package's full name is its module's name and the folders below it.
  const module = memo((dir) => v.text(posix.join(dir, "go.mod"))?.match(/^[ \t]*module\s+(?:\(\s*)?"?([^\s"()]+)/m)?.[1]);
  const goPackage = (path: string): string | undefined => {
    const vendored = dirOf(path).match(/(?:^|\/)vendor\/(.+)$/)?.[1]; if (vendored) return vendored;
    const at = above(path, "go.mod"), mod = at === undefined ? undefined : module(at); return mod && posix.join(mod, under(dirOf(path), at!));
  };
  /** Modules that are really a folder here: `replace github.com/up/pay => ../fork/pay`. */
  const replaced = memo((_) => {
    const mods = v.files().filter((f) => posix.basename(f) === "go.mod"); v.ready(mods);
    return mods.flatMap((f) => [...(v.text(f) ?? "").matchAll(/^[ \t]*(?:replace\s+)?(\S+)(?:[ \t]+v\S+)?[ \t]+=>[ \t]+(\.\.?\/\S*)/gm)].map((m) => ({ name: m[1], dir: posix.join(dirOf(f), m[2]).replace(/\/$/, "").replace(/^\.$/, "") })));
  });
  /** The methods a Go file has, as type and name. */
  const goMethods = memo((path) => [...(v.text(path) ?? "").matchAll(/^func\s*\(\s*(?:\w+\s+)?\*?\s*(\w+)(?:\[[^\]]*\])?\s*\)\s*(\w+)/gm)].map((m) => ({ type: m[1], name: m[2] })));
  /** Which types of a Go package have a method, by its name. */
  const goOwners = memo((dir) => {
    const files = v.files().filter((f) => f.endsWith(".go") && dirOf(f) === dir), out = new Map<string, Set<string>>(); v.ready(files);
    for (const f of files) for (const m of goMethods(f)) out.set(m.name, (out.get(m.name) ?? new Set()).add(m.type));
    return out;
  });
  /** Methods that types from the standard library have too, so a call says little about whose it is. */
  const STD = new Set("String Error Close Read Write Len Less Swap Lock Unlock Get Set Add Done Wait Unwrap Is As Next Scan Name Reset Flush Start Stop Run Do Value Type Format Header Body Context Err Key Index Int Bool Bytes Print Printf Println Copy Seek Load Store Delete Range Push Pop Equal Before After Sub Unix".split(" "));
  const go = (path: string, n: Names, src: string, o: string, on: Names): boolean | undefined => {
    const same = dirOf(o) === dirOf(path), pkg = goPackage(o), all = said(n), methods = on.defs.some((d) => d.member && all.has(d.name));
    if (o.endsWith("_test.go") && !(same && path.endsWith("_test.go"))) return false;
    if (same) {
      const called = new Set([...src.matchAll(/\.(\w+)\b/g)].map((m) => m[1]));
      // A test in a package of its own can take in everything from the one beside it.
      if (n.pkg !== on.pkg && n.imports.some((i) => /^[._]$/.test(i.name) && i.from === pkg) && outer(on).some((d) => n.uses.some((u) => u.name === d && !u.via))) return true;
      // `s.store.Save(x)` doesn't say whose Save it is. If one type in the package has it, that's the one.
      return goMethods(o).some((m) => called.has(m.name) && (all.has(m.type) ? !STD.has(m.name) || new RegExp(`func\\s*\\(\\s*(\\w+)\\s+\\*?${esc(m.type)}\\b[\\s\\S]*?\\b\\1\\.${esc(m.name)}\\b`).test(src) : !STD.has(m.name) && goOwners(dirOf(o)).get(m.name)?.size === 1)) || undefined;
    }
    if (!pkg) return undefined;
    const others = replaced("").filter((r) => dirOf(o) === r.dir || dirOf(o).startsWith(r.dir ? r.dir + "/" : "")).map((r) => posix.join(r.name, under(dirOf(o), r.dir))), imps = n.imports.filter((i) => i.from === pkg || others.includes(i.from)); if (!imps.length) return false;
    return methods || imps.some((i) => i.name === "_" || outer(on).some((d) => n.uses.some((u) => u.name === d && (i.name === "." ? !u.via : u.via === i.name || u.via === on.pkg))));
  };

  const java = (path: string, n: Names, src: string, o: string, on: Names): boolean | undefined => {
    const all = said(n), tops = outer(on), near = n.pkg === on.pkg || (!!on.pkg && new RegExp(`^[ \\t]*import\\s+${esc(on.pkg)}\\.\\*`, "m").test(src));
    if (near && tops.some((d) => all.has(d))) return true;
    if (on.pkg && tops.some((d) => new RegExp(`(?<![\\w.])${esc(on.pkg)}\\.${esc(d)}\\b`).test(src))) return true;
    return n.pkg === on.pkg ? undefined : false;
  };

  const cs = (_path: string, n: Names, src: string, o: string, on: Names): boolean | undefined => {
    const added = [...(v.text(o) ?? "").matchAll(/\b(\w+)\s*(?:<[^<>()]*>)?\s*\(\s*this\s/g)].map((m) => m[1]), all = said(n);
    if (added.some((m) => all.has(m))) return true;
    // One class can be spread over several files.
    const spread = (s: string) => new Set([...s.matchAll(/\bpartial\s+(?:record\s+)?(?:class|struct|interface|record)\s+(\w+)/g)].map((m) => m[1])), mine = spread(src);
    if (mine.size && [...spread(v.text(o) ?? "")].some((t) => mine.has(t)) && on.defs.some((d) => d.member && all.has(d.name))) return true;
    return [...src.matchAll(/^[ \t]*(?:global\s+)?using\s+(?:static\s+|\w+\s*=\s*)([^;\n]+)/gm)].some((m) => (m[1].match(/\w+(?![\w.])/g) ?? []).some((x) => outer(on).includes(x))) || undefined;
  };

  const stem = (p: string) => posix.basename(p).replace(/\.\w+$/, "");
  /** A header says what there is, and the file of the same name does it. */
  const cpp = (path: string, n: Names, _src: string, o: string, on: Names): boolean | undefined => {
    const source = /\.(c|cc|cpp|cxx)$/, all_ = said(n), shares = on.files.some((f) => n.files.some((g) => posix.basename(f) === posix.basename(g)));
    // `void S::go() {` can be in a file with any name.
    if (source.test(o) && source.test(path) && shares && [...(v.text(o) ?? "").matchAll(/^[^\n;=(]*?\b(\w+)(?:<[^\n>]*>)?::~?(\w+)\s*\([^;]*?\{/gm)].some((m) => all_.has(m[1]) && all_.has(m[2]))) return true;
    const head = on.files.find((f) => stem(f) === stem(o)); if (!/\.(c|cc|cpp|cxx)$/.test(o) || !/\.(c|cc|cpp|cxx)$/.test(path) || !head || !n.files.some((f) => posix.basename(f) === posix.basename(head))) return undefined;
    const all = said(n), made = [...(v.text(o) ?? "").matchAll(/::\s*~?(\w+)\s*\(/g)].map((m) => m[1]); return [...made, ...on.defs.map((d) => d.name)].some((d) => all.has(d)) || undefined;
  };

  /** `new \\App\\Services\\Mailer()`, in full or from the current namespace or an imported one. */
  const php = (_path: string, n: Names, src: string, o: string, on: Names): boolean | undefined => {
    const slashed = (s: string) => esc(s.replaceAll(".", "\\"));
    const ways = (d: string) => { const full = on.pkg ? `${on.pkg}.${d}` : d; return [full, ...(n.pkg && full.startsWith(n.pkg + ".") ? [full.slice(n.pkg.length + 1)] : []), ...n.imports.filter((i) => full.startsWith(i.from + ".")).map((i) => i.name + full.slice(i.from.length))]; };
    return outer(on).some((d) => ways(d).some((w) => new RegExp(`(?<![\\w\\\\])\\\\?${slashed(w)}\\b`).test(src) && (w.includes(".") || src.includes("\\" + d)))) || (!on.pkg && !!n.pkg && fallsBack(src, v.text(o) ?? "")) || undefined;
  };
  /** Inside a namespace, PHP still finds functions and constants that have none. */
  const fallsBack = (src: string, there: string) => {
    const used = (d: string, end: string) => new RegExp(`(?<![\\w\\\\>:$'"]|function\\s|new\\s)${esc(d)}${end}`).test(src);
    return [...there.matchAll(/^[ \t]*function\s+&?(\w+)\s*\(/gm)].some((m) => used(m[1], "\\s*\\(")) || [...there.matchAll(/^const\s+(\w+)\s*=|\bdefine\(\s*['"](\w+)['"]/gm)].some((m) => used(m[1] ?? m[2], "\\b(?!\\s*\\()"));
  };

  // Rust: which module a file is, and which file a path like `crate::a::b` ends up in.
  type Place = { root: string; mod: string[] };
  const place = memo((path): Place => {
    const own = cargo("").libs.find((l) => path === l.file || path.startsWith(l.dir ? l.dir + "/" : "")); if (own && !/(^|\/)(tests|examples|benches)\//.test(path.slice(own.dir.length))) { const parts = under(path, own.dir).replace(/\.rs$/, "").split("/"); if (parts.at(-1) === "mod") parts.pop(); return { root: own.dir, mod: path === own.file ? [] : parts }; }
    const m = path.match(/^(.*?\/)?(src\/bin|src|tests|examples|benches)\/(.+)\.rs$/); if (!m) return { root: path, mod: [] };
    const parts = m[3].split("/"), base = m[1] ?? "";
    if (m[2] !== "src") return { root: `${base}${m[2]}/${parts[0]}`, mod: parts.at(-1) === "main" ? [] : parts.slice(1) };
    if (parts.at(-1) === "mod") parts.pop(); else if (parts.length === 1 && /^(lib|main)$/.test(parts[0])) parts.pop();
    return { root: `${base}src`, mod: parts };
  });
  /** The crates here, by every name they're used by, and the ones whose code isn't in `src`. */
  const cargo = memo((_) => {
    const lists = v.files().filter((f) => /(^|\/)Cargo\.toml$/.test(f)); v.ready(lists);
    const at = new Map<string, string>(), packages = new Map<string, string>(), libs: { file: string; dir: string }[] = [], id = (s: string) => s.replaceAll("-", "_");
    for (const f of lists) {
      const parts = (v.text(f) ?? "").split(/^(?=\[)/m), get = (part: string, key: string) => parts.find((x) => x.startsWith(`[${part}]`))?.match(new RegExp(`^${key}[ \\t]*=[ \\t]*["']([^"']+)["']`, "m"))?.[1];
      const pack = get("package", "name"), name = get("lib", "name") ?? pack, file = get("lib", "path"), src = posix.join(dirOf(f), "src"), lib = file && posix.join(dirOf(f), file), root = lib && dirOf(lib) !== src ? dirOf(lib) : src;
      if (!name) continue;
      if (lib && root !== src) libs.push({ file: lib, dir: root });
      at.set(id(name), root); if (pack) packages.set(pack, root);
    }
    // `pay = { package = "acme-pay", path = "../pay" }` gives a crate another name.
    for (const f of lists) for (const m of (v.text(f) ?? "").matchAll(/^([\w-]+)[ \t]*=[ \t]*\{[^}\n]*\bpackage[ \t]*=[ \t]*["']([^"']+)["']|^\[(?:.*\.)?dependencies\.([\w-]+)\][ \t]*\n(?:(?!\[).*\n)*?package[ \t]*=[ \t]*["']([^"']+)["']/gm)) { const root = packages.get(m[2] ?? m[4]); if (root !== undefined) at.set(id(m[1] ?? m[3]), root); }
    return { at, libs };
  });
  const crates = (_: string) => cargo("").at;
  const rustFiles = memo((_) => { const m = new Map<string, string[]>(); for (const f of v.files()) if (f.endsWith(".rs")) { const p = place(f), k = [p.root, ...p.mod].join("\0"); m.set(k, [...(m.get(k) ?? []), f]); } return m; });
  /** The names a file has of its own, without the modules it only points at. */
  const definedIn = memo((path) => { const n = names(path, v.text(path)); return new Set([...(n?.defs ?? []).filter((d) => !n!.files.includes(d.name)).map((d) => d.name), ...macros(path)]); });
  const macros = memo((path) => [...plainOf(path).matchAll(/macro_rules!\s*(\w+)/g)].map((m) => m[1]));
  type Imported = { path: string[]; as: string };
  // Which files a path leads through is only known on the way, and getting them one at a time is slow. So a file that isn't here yet is noted
  // and skipped, all of the noted ones are fetched together, and the search starts again. Each round gets one step further.
  let missing = new Set<string>();
  const near = (path: string) => { if (v.got && !v.got(path)) { missing.add(path); return null; } return v.text(path); };
  const plain = (path: string) => { near(path); return missing.has(path) ? "" : plainOf(path); };
  const plainOf = memo((path) => { const s = v.text(path); return s === null ? "" : (codeOnly(path, s, true) ?? s).replaceAll("\0", "\n"); });
  /** Every `use` in a file. A path that ends in `*` takes in all of a module. */
  const imported = (path: string): Imported[] => { near(path); return missing.has(path) ? [] : importedOf(path); };
  const importedOf = memo((path): Imported[] => {
    const out: Imported[] = [];
    const split = (s: string) => { const parts: string[] = []; let depth = 0, from = 0; for (let i = 0; i <= s.length; i++) { if (s[i] === "{") depth++; else if (s[i] === "}") depth--; else if (i === s.length || (s[i] === "," && !depth)) { parts.push(s.slice(from, i)); from = i + 1; } } return parts.map((x) => x.trim()).filter(Boolean); };
    const go = (s: string, lead: string[]): void => {
      if (lead.length > 50) return; // nobody writes that
      const open = s.indexOf("{"), words = (x: string) => x.split("::").map((w) => w.trim().replace(/^r#/, "")).filter(Boolean);
      if (open >= 0) return split(s.slice(open + 1, s.lastIndexOf("}"))).forEach((x) => go(x, [...lead, ...words(s.slice(0, open))]));
      const [from, as] = s.split(/\s+as\s+/), p = [...lead, ...words(from)]; if (p.at(-1) === "self" && p.length > 1) p.pop();
      if (p.length) out.push({ path: p, as: as?.trim() ?? p.at(-1)! });
    };
    for (const m of plain(path).matchAll(/(?<![\w])use\s+([^;]+);/g)) go(m[1], []);
    for (const m of plain(path).matchAll(/\bextern\s+crate\s+(\w+)(?:\s+as\s+(\w+))?\s*;/g)) out.push({ path: [m[1]], as: m[2] ?? m[1] });
    return out;
  });
  /** The files a path leads to, looking through re-exports, or null if it isn't in this repository. `wanted` is what the asking file uses. */
  const lead = (from: string, path: string[], wanted: Set<string>, seen = new Set<string>()): Set<string> | null => {
    const key = `${from}\0${path.join("::")}`, out = new Set<string>(); if (seen.has(key) || seen.size > 200) return out; seen.add(key);
    const me = place(from), at: Place[] = []; let rest = path;
    if (path[0] === "crate" || path[0] === "$crate") at.push({ root: me.root, mod: path.slice(1) });
    else if (path[0] === "self" || path[0] === "super") {
      let up = 0; while (rest[0] === "self" || rest[0] === "super") { if (rest[0] === "super") up++; rest = rest.slice(1); }
      // `super` inside `mod tests { ... }` means the file itself, so try both.
      for (let i = Math.max(0, up - 1); i <= up; i++) at.push({ root: me.root, mod: [...me.mod.slice(0, me.mod.length - i), ...rest] });
    } else {
      const crate = crates("").get(path[0]), alias = imported(from).find((i) => i.as === path[0] && i.path.join() !== path.join() && i.path.at(-1) !== "*");
      if (alias) return lead(from, [...alias.path, ...path.slice(1)], wanted, seen);
      at.push({ root: me.root, mod: [...me.mod, ...path] }); if (crate !== undefined) at.push({ root: crate, mod: path.slice(1) });
    }
    let found = false;
    for (const { root, mod } of at) {
      let k = mod.length; while (k > 0 && !rustFiles("").has([root, ...mod.slice(0, k)].join("\0"))) k--;
      // Nothing below the crate's own file matches a path that doesn't say where it starts, so it's from outside.
      const files = rustFiles("").get([root, ...mod.slice(0, k)].join("\0")) ?? [], next = mod[k]; if (!files.length) continue;
      for (const f of files) {
        near(f); if (missing.has(f)) continue;
        const defined = definedIn(f);
        if (next === undefined) { found = true; out.add(f); continue; }
        const names_ = next === "*" ? [...wanted] : [next];
        if (names_.some((x) => defined.has(x))) { found = true; out.add(f); }
        for (const i of imported(f)) if (i.path.at(-1) === "*" ? !names_.some((x) => defined.has(x)) || next === "*" : names_.includes(i.as)) {
          const more = lead(f, i.path.at(-1) === "*" && next !== "*" ? [...i.path.slice(0, -1), next] : i.path, wanted, seen);
          if (more?.size) { found = true; more.forEach((x) => out.add(x)); }
        }
      }
    }
    return found ? out : null;
  };
  const rustUses = memo((path) => { for (let round = 0; ; round++) { missing = new Set(); const found = followed(path); if (!missing.size) return found; if (round > 12) v.got = undefined; else v.ready([...missing]); } });
  const followed = (path: string): { to: Set<string>; lost: Set<string> } => {
    const n = names(path, v.text(path))!, wanted = said(n), to = new Set<string>(), lost = new Set<string>(), text = plain(path).replace(/\br#(?=\w)/g, "");
    for (const m of text.matchAll(/\b(\w+)!/g)) wanted.add(m[1]);
    const paths = [...imported(path).map((i) => i.path), ...[...text.replace(/(?<!\w)use\s+[^;]+;/g, "").matchAll(/(?<![\w:])(?:::)?([A-Za-z_]\w*(?:::[A-Za-z_]\w*)+)/g)].map((m) => m[1].split("::"))];
    for (const p of paths) { const got = lead(path, p, wanted); if (got) got.forEach((f) => to.add(f)); else lost.add(p.at(-1)!); }
    return { to, lost };
  };
  const rust = (path: string, n: Names, src: string, o: string, on: Names): boolean | undefined => {
    const { to, lost } = rustUses(path), all = said(n); if (to.has(o) || [...src.matchAll(/#\[\s*path\s*=\s*"([^"]+)"\s*\]/g)].some((m) => posix.join(dirOf(path), m[1]) === o)) return true;
    const mine = place(path).root, there = place(o).root, near = mine === there || [...crates("")].some(([crate, r]) => r === there && new RegExp(`\\b${esc(crate)}\\b`).test(plain(path)));
    if (!near) return n.files.length ? undefined : false;
    // Methods can be added to a type in any file, and macros work without a path.
    if (on.defs.some((d) => d.member && d.owner && (all.has(d.owner) || n.imports.some((i) => i.name === d.owner)) && all.has(d.name))) return true;
    if (macros(o).some((m) => new RegExp(`\\b${esc(m)}!`).test(plain(path)))) return true;
    return outer(on).some((d) => lost.has(d)) || n.files.length ? undefined : false;
  };

  const RULES: Record<string, ((path: string, n: Names, src: string, o: string, on: Names) => boolean | undefined) | undefined> = { go, java, cs, cpp, php, rust };
  /** What the file `path` with the text `src` relies on, out of the changed files `others`. */
  return (path: string, src: string, others: string[]): string[] => {
    const lang = langOf(path); if (!lang) return [];
    let pool = others.filter((o) => langOf(o) === lang);
    // After a very big merge, reading every changed file could take many minutes. `tooMany` says when that happens.
    if (pool.length > MANY) { const words = new Set((src.match(/\w+/g) ?? []).map((w) => w.replaceAll("_", "").toLowerCase())); pool = pool.filter((o) => dirOf(o) === dirOf(path) || hinted(o, words)); }
    if (!pool.length) return [];
    v.ready(pool);
    const guess = new Set(reliesOn(path, pool, new Map([[path, src], ...pool.map((o): [string, string | null] => [o, v.text(o)])]))), rule = RULES[lang], n = names(path, src);
    // A rule that knows for sure wins over matching by name alone.
    return pool.filter((o) => { const on = rule && n && names(o, v.text(o)); return (on ? rule(path, n, src, o, on) : undefined) ?? guess.has(o); });
  };
}

/** Whether so many files changed that only the likely ones were read for this one. */
export const tooMany = (path: string, others: string[]) => { const lang = langOf(path); return !!lang && others.filter((o) => langOf(o) === lang).length > MANY; };

/** `//go:embed` puts files into the program. */
function embeds(path: string, src: string, o: string): boolean {
  const dir = dirOf(path); if (dir && !o.startsWith(dir + "/")) return false;
  const rel = dir ? o.slice(dir.length + 1) : o;
  return [...src.matchAll(/^\/\/go:embed\s+(.+)$/gm)].flatMap((m) => m[1].match(/"[^"]*"|`[^`]*`|\S+/g) ?? []).some((p) => fits(p.replace(/^["`]|["`]$/g, "").replace(/^all:/, "").replace(/\/$/, ""), rel, { below: true, deep: false }));
}

/** An `__init__.py` without its imports and list of names, which rarely change what the rest of the package does. */
const bare = (s: string | null) => (s ?? "").replace(/#.*$/gm, "").replace(/^[ \t]*(from\s+[\w.]+\s+import\s*(\([^)]*\)|.*)|import\s.*)$/gm, "").replace(/^__(all|version)__\s*[+=:][^[(\n]*(\[[^\]]*\]|\([^)]*\)|.*)/gm, "").replace(/\s+/g, "");
const JS = /\.([mc]?[jt]sx?|vue|svelte|astro)$/;

/** Files that reach others without being named in an import: test fixtures, package fronts, mocks, templates and the like. `texts` gives the old and new text, and is only called when the name fits. */
export function implied(path: string, src: string, o: string, texts: () => (string | null)[], isModule: boolean): boolean {
  const base = posix.basename(o), dir = dirOf(o), inside = !dir || path.startsWith(dir + "/"), word = (w: string) => new RegExp(`\\b${esc(w)}\\b`).test(src);
  // A submodule is a folder here, and its files are used by path.
  if (isModule) return new RegExp(`(^|[^\\w-])${esc(base)}[/.:"'\`]`).test(src);
  if (path.endsWith(".go") && embeds(path, src, o)) return true;
  if (path.endsWith(".py")) {
    if (base === "conftest.py" && inside && /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(path)) return texts().some((t) => /autouse|def pytest_/.test(t ?? "") || [...(t ?? "").matchAll(/def\s+(\w+)/g)].some((m) => word(m[1])));
    if (base === "__init__.py" && dir && (path.startsWith(dir + "/") || new RegExp(`^[ \\t]*(from|import)\\s+([\\w.]+\\.)?${esc(posix.basename(dir))}\\.`, "m").test(src))) return new Set(texts().map(bare)).size > 1;
  }
  if (JS.test(path)) {
    if (o === posix.join(posix.dirname(path), "__snapshots__", posix.basename(path) + ".snap")) return true;
    const mock = o.match(/^(.*?\/)?__mocks__\/(.+?)\.[mc]?[jt]sx?$/), quoted = [...src.matchAll(/["'`]([^"'`\n]+)["'`]/g)].map((m) => m[1]);
    if (mock && (/\bmock\(/.test(src) || !mock[1]) && quoted.some((q) => q === mock[2] || (/^\.\.?\//.test(q) && posix.join(posix.dirname(path), q).replace(JS, "") === (mock[1] ?? "") + mock[2]))) return true;
    // Types that are simply there for every file, without an import.
    if (/\.d\.[mc]?ts$/.test(o) && /\.([mc]?tsx?|vue|svelte|astro)$/.test(path)) return texts().some((t) => !!t && !/^(import|export)\b/m.test(t) && [...t.matchAll(/^[ \t]*(?:declare\s+)?(?:const|let|var|function|class|interface|type|enum|namespace)\s+(\w+)/gm)].some((m) => word(m[1])));
  }
  // Java and Kotlin, Scala or Groovy are often mixed in one project. Only the Java side is read.
  if (path.endsWith(".java") && /\.(kts?|scala|groovy)$/.test(o)) return word(base.replace(/\.\w+$/, "")) || word(base.replace(/\.\w+$/, "Kt")) || texts().some((t) => [...(t ?? "").matchAll(/\b(?:class|interface|object|trait)\s+(\w+)/g)].some((m) => word(m[1])));
  if (path.endsWith(".rb")) {
    // Rails finds a model by the name of the relation, and a page by the name of the controller.
    const model = o.match(/(?:^|\/)app\/models\/(?:.+\/)?(\w+)\.rb$/)?.[1], page = o.match(/(?:^|\/)app\/views\/(.+)\/[^/]+$/)?.[1], one = model && esc(model), many = one?.replace(/y$/, "(?:y|ies)");
    if (model && new RegExp(`\\b(?:has_many|has_one|belongs_to|has_and_belongs_to_many)[\\s(]+:(?:${one}|${many}|${one}e?s)\\b`).test(src)) return true;
    if (page && path.match(/(?:^|\/)app\/(?:controllers|mailers)\/(.+?)(?:_controller)?\.rb$/)?.[1] === page) return true;
  }
  if (path.endsWith(".php")) {
    // Laravel writes folders with dots: view("users.show") and config("billing.rate").
    const blade = o.match(/(?:^|\/)resources\/views\/(.+)\.blade\.php$/)?.[1], conf = o.match(/(?:^|\/)config\/(\w+)\.php$/)?.[1];
    if (blade && new RegExp(`["']${esc(blade).replaceAll("/", "[./]")}["']`).test(src)) return true;
    if (conf && new RegExp(`\\b(?:config\\(|Config::\\w+\\()\\s*["']${conf}[."']`).test(src)) return true;
  }
  if (path.endsWith(".cs")) {
    const razor = o.match(/(?:^|\/)(?:Views|Pages)\/(?:(\w+)\/)?(\w+)\.cshtml$/);
    if (razor && (path === `${o}.cs` || (/\b(?:Partial)?View(?:Async)?\(/.test(src) && (word(`${razor[1]}Controller`) || base === `${razor[2]}.cshtml` && new RegExp(`View(?:Async)?\\(\\s*"${razor[2]}"`).test(src))))) return true;
  }
  // Web frameworks find a template by its path below a folder with a fixed name.
  const view = o.match(/(?:^|\/)(?:templates|views)\/(.+)$/)?.[1];
  return !!view && !/\.(py|go|rs|rb|java|cs|php|[mc]?[jt]sx?)$/.test(view) && new RegExp(`["'\`]${esc(view)}["'\`]`).test(src);
}

const READ = /\.([mc]?[jt]sx?|vue|svelte|astro|py)$/;
/** Text, data and pages, which only use other files by path. */
const DATA = /\.(mdx?|txt|rst|adoc|snap|lock|svg|json[5c]?|ya?ml|toml|ini|cfg|conf|properties|csv|tsv|xml|css|s[ac]ss|less|html?|png|jpe?g|gif|webp|avif|ico|pdf|woff2?|ttf|otf|eot|mp[34]|wav|webm|zip|gz|wasm|sum|mod|patch|diff|pem|po|pot)$|(^|\/)(LICENSE|CHANGELOG|NOTICE|CODEOWNERS|AUTHORS|\.[\w-]*(ignore|attributes|config|rc)|\.env[\w.]*)$/i;
/** Whether a file is code whose links to other files can't be followed. */
export const unfollowed = (path: string) => !READ.test(path) && !langOf(path) && (/^\.github\/(workflows|actions)\//.test(path) || !DATA.test(path));
/** The start of the reason, for people. */
export const cantFollow = (paths: string[], name: (p: string) => string) => `Tranche can't follow what ${paths.slice(0, 3).map(name).join(", ")}${paths.length > 3 ? ` and ${paths.length - 3} more` : ""} use${paths.length > 1 ? "" : "s"}, so that wasn't checked.`;
