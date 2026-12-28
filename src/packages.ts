import { posix } from "node:path";

type Kind = "js" | "py" | "go" | "rs" | "rb";
/** Files that say which version of each package a project uses, with a way to read one. */
const LISTS: [RegExp, Kind, (text: string) => [string, string][]][] = [
  [/^package\.json$/, "js", (t) => { const j = JSON.parse(t); return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "overrides", "resolutions"].flatMap((k) => Object.entries(j[k] ?? {}).map(([n, v]): [string, string] => [n, JSON.stringify(v)])); }],
  [/^(package-lock|npm-shrinkwrap)\.json$/, "js", (t) => { const j = JSON.parse(t); return Object.entries<any>(j.packages ?? {}).flatMap(([k, v]): [string, string][] => { const n = k.split("node_modules/"); return n.length === 2 ? [[n[1], String(v.version)]] : []; }).concat(j.packages ? [] : Object.entries<any>(j.dependencies ?? {}).map(([n, v]) => [n, String(v.version)])); }],
  [/^pnpm-lock\.yaml$/, "js", (t) => pairs(t, /^ +'?([^'\s:]+)'?:\n +specifier: .*\n +version: '?([^('\s]+)/gm)],
  [/^pnpm-workspace\.yaml$/, "js", (t) => pairs(t, /^ +["']?([^"'\s:]+)["']?: +["']?([~^<>=]*\d[^"'\s]*)/gm)],
  [/^yarn\.lock$/, "js", (t) => [...t.matchAll(/^(\S.*):\n +version:? "?([^"\n]+)/gm)].flatMap((m) => [...m[1].matchAll(/(?:^|[\s,"])(@?[^@",\s]+)@/g)].map((n): [string, string] => [n[1], m[2]]))],
  [/^bun\.lock$/, "js", (t) => pairs(t, /^ +"([^"]+)": \["(?:@?[^@"]+)@([^"]+)"/gm)],
  [/^(requirements|constraints)[^/]*\.txt$/, "py", (t) => pairs(t, /^([\w.-]+)(?:\[.*?\])?\s*([=<>~!][^#;\n\\]*)/gm)],
  [/^pyproject\.toml$/, "py", (t) => [...pairs(t, /["']([\w.-]+)(?:\[[^\]"']*\])?\s*([=<>~!][^"']*)["']/g), ...pairs(t, /^([\w.-]+)\s*=\s*(["'{].*)$/gm)]],
  [/^(poetry|uv|pdm)\.lock$/, "py", (t) => pairs(t, /^name = "([^"]+)"\nversion = "([^"]+)"/gm)],
  [/^go\.mod$/, "go", (t) => pairs(t, /^\s*(?:require\s+|replace\s+)?([\w.-]+\.[\w-]+\/[^\s]+|[\w.-]+\.[a-z]+)\s+((?:=> .*)|v[^\s]+)/gm)],
  [/^Cargo\.toml$/, "rs", (t) => pairs(t, /^([\w-]+)\s*=\s*(["{].*)$/gm)],
  [/^Cargo\.lock$/, "rs", (t) => pairs(t, /^name = "([^"]+)"\nversion = "([^"]+)"/gm)],
  [/^Gemfile$/, "rb", (t) => pairs(t, /^\s*gem\s+["']([^"']+)["']\s*,?(.*)$/gm)],
  [/^Gemfile\.lock$/, "rb", (t) => pairs(t, /^ {4}([^\s(]+) \(([^)]+)\)/gm)],
];
const pairs = (t: string, re: RegExp) => [...t.matchAll(re)].map((m): [string, string] => [m[1], m[2].trim()]);
const listFor = (path: string) => LISTS.find(([re]) => re.test(posix.basename(path)));
/** Whether a file lists packages and their versions. What else it mentions isn't something it uses. */
export const isPackageList = (path: string) => !!listFor(path);

/** The packages whose version differs between two texts of the same file. */
export function movedPackages(path: string, old: string | null, now: string | null): string[] {
  const list = listFor(path); if (!list || old === null || now === null) return [];
  const read = (t: string) => { const m = new Map<string, Set<string>>(); for (const [n, v] of list[2](t.replaceAll("\r\n", "\n"))) m.set(n, (m.get(n) ?? new Set()).add(v)); return new Map([...m].map(([n, v]) => [n, [...v].sort().join()])); };
  try { const a = read(old), b = read(now); return [...new Set([...a.keys(), ...b.keys()])].filter((n) => a.get(n) !== b.get(n)); } catch { return []; }
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const IMPORT: Record<Kind, [RegExp, (name: string) => RegExp]> = {
  js: [/\.([mc]?[jt]sx?|vue|svelte|astro)$/, (n) => new RegExp(`(?:\\bfrom|\\bimport|\\brequire(?:\\.resolve)?|\\bimport\\.meta\\.resolve)\\s*\\(?\\s*["'\`]${esc(n)}["'\`/]`)],
  // A package and its module can be spelled a little differently, like `typing-extensions` and `typing_extensions`.
  py: [/\.pyi?$/, (n) => new RegExp(`^\\s*(?:from|import)\\s+(?:[\\w.]+(?:\\s+as\\s+\\w+)?\\s*,\\s*)*${esc(n).replace(/\\?[-_.]/g, "[-_.]")}(?![\\w-])`, "im")],
  go: [/\.go$/, (n) => new RegExp(`"${esc(n)}["/]`)],
  rs: [/\.rs$/, (n) => new RegExp(`(?<![\\w:])${esc(n.replaceAll("-", "_"))}(?:::|\\s*;|\\s+as\\b)`)],
  rb: [/\.rb$/, (n) => new RegExp(`\\brequire\\s*\\(?\\s*["']${esc(n).replaceAll("-", "[-/]")}["'/]`)],
};
/** Which packages a file imports, out of those a package list moved. The list only speaks for files in its folder and below. */
export function importsMoved(path: string, src: string, list: string, moved: string[]): string[] {
  const kind = listFor(list)?.[1], dir = posix.dirname(list);
  if (!kind || !IMPORT[kind][0].test(path) || (dir !== "." && !path.startsWith(dir + "/"))) return [];
  return moved.filter((n) => src.includes(kind === "py" || kind === "rs" || kind === "rb" ? n.split(/[-_.]/)[0].toLowerCase() : n) || kind === "py" ? IMPORT[kind][1](n).test(src) : false);
}
