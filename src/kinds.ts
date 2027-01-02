import { posix } from "node:path";
import { resolve } from "./check.ts";
import { git, utf8 } from "./git.ts";
import type { Change, Unit } from "./units.ts";

const LOCK = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|Gemfile\.lock|composer\.lock)$/;
const SNAPSHOT = /\.(snap|ambr)$/;
const HEADER = /@generated|code generated .{0,80}do not edit|this file (is|was) (auto-?|automatically )generated/i;

/** Go's own rule: the exact marker on a line by itself, anywhere before the first line of code. */
function goMarker(src: string): boolean {
  for (const l of src.split(/\r?\n/)) { if (/^\/\/ Code generated .* DO NOT EDIT\.$/.test(l)) return true; if (l && !l.startsWith("//")) return false; }
  return false;
}
const toolMade = (path: string, src: string) => HEADER.test(src.split("\n", 6).join("\n")) || (path.endsWith(".go") && goMarker(src));

export type Generated = "lockfile" | "snapshot" | "generated";

/** Files a tool wrote. Uses well-known names, then the base's .gitattributes, then a file header the PR didn't add. */
export function generatedFiles(c: Change): Map<string, Generated> {
  const out = new Map<string, Generated>(), marked = new Map<string, string>();
  try {
    const raw = git(c.repo, ["check-attr", `--source=${c.base}`, "-z", "--stdin", "linguist-generated"], c.files.map((f) => f.path + "\0").join("")).split("\0");
    for (let i = 0; i + 2 < raw.length; i += 3) marked.set(raw[i], raw[i + 2]);
  } catch { /* older git: fall back to names and headers */ }
  for (const f of c.files) {
    if (LOCK.test(f.path)) out.set(f.path, "lockfile");
    else if (SNAPSHOT.test(f.path)) out.set(f.path, "snapshot");
    else if (["set", "true"].includes(marked.get(f.path) ?? "")) out.set(f.path, "generated");
    else if (!["unset", "false"].includes(marked.get(f.path) ?? "") && f.newMode !== "160000" && f.oldMode !== "160000"
      && (f.status === "D" ? [f.oldSha] : [f.oldSha, f.newSha]).every((sha) => toolMade(f.path, utf8(c.blob(sha))))) out.set(f.path, "generated");
  }
  return out;
}

// Indentation means nothing in these, so a block that moved into another one still counts as the same. Everywhere else it might.
const BRACES = /\.([mc]?[jt]sx?|go|rs|java|kts?|[ch]|cc|cpp|cxx|hh|hpp|cs|php|rb|swift|dart|css|scss|less|json)$/;
const real = (s: string) => /\w/.test(s);
// Whole lines only: a plain named import with nothing after it. Side-effect imports don't match.
const IMPORT = /^(import\s+(type\s+)?([\w$]+|([\w$]+\s*,\s*)?\{[\w$\s,]*\}|\*\s+as\s+[\w$]+)\s+from\s+(["'])[^"']+\5;?|export\s+(type\s+)?(\*|\{[\w$\s,]*\})\s+from\s+(["'])[^"']+\8;?|from\s+[\w.]+\s+import\s+\w+(\s+as\s+\w+)?(\s*,\s*\w+(\s+as\s+\w+)?)*|(pub\s+)?use\s+[\w:{}\s,]+;|#include\s*(<[^<>]+>|"[^"]+"))$/;
const CLOSER = /^[\])}]+[;,]?$/;
// A name defined at the top level: the line must not be indented.
const DEF = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:def|class|function\*?|const|let|var|interface|type|enum)[\s*]+([\w$]+)|^([\w$]+)\s*(?::[^=]*)?=(?!=)/;

type Import = { kind: string; mod: string; name: string; local: string };
type Block = { from: string; to: string; defines: Set<string>; uses: Set<string> };
type Imports = Map<string, Record<"-" | "+", Import[]>>;

/** One entry per imported name. Rust `use` and `#include` are kept as whole lines. */
function imported(line: string): Import[] {
  const whole = [{ kind: "", mod: line, name: "", local: "" }];
  const py = line.match(/^from\s+([\w.]+)\s+import\s+(.+)$/), js = line.match(/^(import|export)(\s+type)?\s+(.+?)\s*\bfrom\s+["']([^"']+)["'];?$/);
  if (!py && !js) return whole;
  const kind = js ? js[1] + (js[2] ? " type" : "") : "from", mod = js ? js[4] : py![1], clause = js ? js[3] : py![2];
  const outside = js ? clause.replace(/\{[^}]*\}/, "") : "", inside = js ? clause.match(/\{([^}]*)\}/)?.[1] ?? "" : clause;
  const each = (s: string) => s.split(",").map((n) => n.trim()).filter(Boolean);
  const entry = (s: string, isDefault: boolean) => {
    const [name, local = name] = s.split(/\s+as\s+/);
    return { kind, mod, name: isDefault && name !== "*" ? "default" : name, local };
  };
  const out = [...each(outside).map((s) => entry(s, true)), ...each(inside).map((s) => entry(s, false))];
  return out.length ? out : whole;
}

/** How many import changes are not explained by the moved blocks. */
function strayImports(imports: Imports, blocks: Block[], paths: string[]): number {
  const key = (i: Import) => [i.kind, i.mod, i.name, i.local].join(" ");
  // A name that is both removed and added in one file only had its line rewritten.
  for (const c of imports.values()) c["-"] = c["-"].filter((old) => {
    const at = c["+"].findIndex((i) => key(i) === key(old));
    if (at >= 0) c["+"].splice(at, 1);
    return at < 0;
  });
  const target = (from: string, i: Import) => {
    if (!i.kind || (!from.endsWith(".py") && !i.mod.startsWith("."))) return undefined;
    const level = from.endsWith(".py") ? i.mod.match(/^\.*/)![0].length : 0;
    return resolve(from, level, level ? i.mod.slice(level) : i.mod, paths);
  };
  const explained = (path: string, sign: "-" | "+", i: Import) => blocks.some((b) => {
    const other = sign === "+" ? "-" : "+", [here, there] = sign === "+" ? [b.to, b.from] : [b.from, b.to];
    // A moved name: the file it left imports it back, or an importer now points at its new home.
    const repointed = () => !!imports.get(path)?.[other].some((o) => o.name === i.name && o.local === i.local && target(path, o) === there);
    if (b.defines.has(i.name) && target(path, i) === here && ((i.name === i.local && path === (sign === "+" ? b.from : b.to)) || repointed())) return true;
    // Moved code still needs something that stayed behind.
    if (sign === "+" && path === b.to && target(path, i) === b.from && i.name === i.local && b.uses.has(i.local)) return true;
    // An import the moved code took with it. A relative one only means the same in the same folder.
    const relative = !i.kind || i.mod.startsWith(".");
    return path === here && (!i.local || b.uses.has(i.local))
      && (!relative || posix.dirname(b.from) === posix.dirname(b.to))
      && !!imports.get(there)?.[other].some((o) => key(o) === key(i));
  });
  let stray = 0;
  for (const [path, c] of imports) for (const sign of ["-", "+"] as const) stray += c[sign].filter((i) => !explained(path, sign, i)).length;
  return stray;
}

export type Moved = { lines: number; rest: number };

/**
 * Added lines that are an exact copy of a block removed from another file in the same piece. Blocks need 4+ real lines, next to each
 * other in both files. Two blocks that swapped places aren't both counted, since the order can change what the code does.
 */
export function movedLines(given: Unit[]): Moved {
  const units = [...given].sort((a, b) => +a.id.slice(1) - +b.id.slice(1));
  const raw = (sign: string) => units.map((u) => u.text.split("\n").filter((l) => l.startsWith(sign)).map((l) => l.slice(1)));
  /** Which separate edit of the file each line is in. Only the line between two edits starts with a dot. */
  const part = (sign: string) => units.map((u) => { let n = 0; return u.text.split("\n").flatMap((l) => { if (l === "...") n++; return l.startsWith(sign) ? [n] : []; }); });
  const outOf = part("-"), into = part("+"), last = new Map<string, [number, number]>(), between = (i: number, to: number) => units[i].oldPath + "\0" + units[i].path + "\0" + units[to].path;
  // Bytes that aren't valid text all look the same here, so lines with one never match.
  const side = (all: string[][], odd: string) => all.map((ls, i) => ls.map((l) => (l.includes("\uFFFD") ? odd + l : BRACES.test(units[i].path) ? l.trim() : l.trimEnd())));
  const whole = raw("+"), gone = side(raw("-"), "-"), added = side(whole, "+"), took = added.map((a) => a.map(() => false)), blocks: Block[] = [], moving = new Set<number>(), used = gone.map((g) => g.map(() => false)), at = new Map<string, [number, number][]>();
  gone.forEach((g, i) => g.forEach((l, j) => { if (l) at.set(l, [...(at.get(l) ?? []), [i, j]]); }));
  let moved = 0, rest = 0;
  for (const [to, a] of added.entries()) {
    for (let k = 0; k < a.length; ) {
      let best = 0, where: [number, number] = [0, 0];
      for (const [i, j] of at.get(a[k]) ?? []) {
        if (units[i].path === units[to].path) continue; // reordering within a file can change behaviour
        const before = last.get(between(i, to));
        if (before && (i < before[0] || (i === before[0] && j < before[1]))) continue;
        let n = 0;
        while (k + n < a.length && j + n < gone[i].length && outOf[i][j + n] === outOf[i][j] && into[to][k + n] === into[to][k] && !used[i][j + n] && a[k + n] === gone[i][j + n]) n++;
        if (n > best) { best = n; where = [i, j]; }
      }
      if (a.slice(k, k + best).filter(real).length >= 4) {
        for (let n = 0; n < best; n++) used[where[0]][where[1] + n] = took[to][k + n] = true;
        const defines = whole[to].slice(k, k + best).flatMap((l) => l.match(DEF)?.slice(1).find(Boolean) ?? []);
        blocks.push({ from: units[where[0]].path, to: units[to].path, defines: new Set(defines), uses: new Set(a.slice(k, k + best).join("\n").match(/[\w$]+/g)) });
        last.set(between(where[0], to), where); moving.add(where[0]).add(to);
        moved += best; k += best;
      } else k++;
    }
  }
  const imports: Imports = new Map();
  for (const [sign, all, done] of [["-", gone, used], ["+", added, took]] as const) all.forEach((ls, i) => ls.forEach((l, j) => {
    const t = l.trim();
    if (done[i][j] || !t) return;
    if (IMPORT.test(t)) {
      const c = imports.get(units[i].path) ?? { "-": [], "+": [] };
      c[sign].push(...imported(t));
      imports.set(units[i].path, c);
    // A closer beside moved code is left over from the move. Anywhere else it can pull a statement into another block.
    } else if (!CLOSER.test(t) || !moving.has(i)) rest++;
  }));
  rest += strayImports(imports, blocks, [...new Set(units.map((u) => u.path))]);
  return { lines: moved, rest };
}
