import { posix } from "node:path";
import { utf8 } from "./git.ts";
import { movedLines, type Generated } from "./kinds.ts";
import { reliesOn } from "./langs.ts";
import { linker } from "./links.ts";
import type { Piece } from "./plan.ts";
import { isTest } from "./risk.ts";
import { buildStep, type Change } from "./units.ts";

const LIMIT = 300, MANY = 300;
type Group = { files: string[]; after: Set<Group> };

/** A file's name without what only marks it as a test. */
const stem = (p: string) => posix.basename(p).replace(/\.[^.]+$/, "").replace(/\.(test|spec|d|stories)$/, "").replace(/^test[-_]|[-_](test|spec)$|(?<=[a-z0-9])Tests?$/g, "").toLowerCase();
const top = (p: string) => (posix.dirname(p) === "." ? "" : posix.dirname(p));
/** How many folders two files share, from the top. */
const near = (a: string, b: string) => { const x = a.split("/"), y = b.split("/"); let n = 0; while (n < x.length - 1 && x[n] === y[n]) n++; return n; };

/** Splits a change without any AI: a file stays with its tests, what others rely on comes first, and small neighbours share a piece. */
export function splitByFile(c: Change, generated = new Map<string, Generated>()): Piece[] {
  const paths = [...new Set(c.units.map((u) => u.path))].sort(), gone = new Set(c.files.filter((f) => f.status === "D").map((f) => f.path));
  const lines = (ps: string[]) => { const us = c.units.filter((u) => ps.includes(u.path) && !generated.has(u.path)); return us.reduce((a, u) => a + u.added + u.removed, 0) - 2 * movedLines(us).lines; };
  const own = paths.filter((p) => !generated.has(p) && !isTest(p)), groups: Group[] = own.map((p) => ({ files: [p], after: new Set() })), home = new Map(groups.map((g) => [g.files[0], g]));
  const alone = (p: string) => { const g: Group = { files: [p], after: new Set() }; groups.push(g); home.set(p, g); };
  const uses = links(c, paths);
  const closest = (p: string, from: string[]) => from.filter((o) => home.has(o)).sort((a, b) => near(b, p) - near(a, p) || (a < b ? -1 : 1))[0];
  const join = (p: string, to?: string) => { if (!to) return alone(p); const g = home.get(to)!; g.files.push(p); home.set(p, g); };
  // A test goes with the file it's named after, or else with the only changed file it uses.
  for (const p of paths.filter((q) => !generated.has(q) && isTest(q))) {
    const used = [...(uses.get(p) ?? [])].filter((o) => own.includes(o));
    const same = own.filter((o) => stem(o) === stem(p)), kind = (o: string) => posix.extname(o).replace(/^\.[mc]?[jt]sx?$/, ".js");
    join(p, closest(p, same.filter((o) => used.includes(o))) ?? closest(p, same.filter((o) => kind(o) === kind(p))) ?? (used.length === 1 ? used[0] : undefined));
  }
  // What a tool wrote goes with what it was probably made from: a lock file with its manifest, a snapshot with its test.
  for (const p of paths.filter((q) => generated.has(q))) {
    const rest = paths.filter((q) => !generated.has(q)), kind = generated.get(p);
    join(p, kind === "lockfile" ? closest(p, rest.filter((o) => top(o) === top(p) && /(^|\/)(package\.json|pnpm-workspace\.yaml|Cargo\.toml|go\.mod|pyproject\.toml|Gemfile|composer\.json)$/.test(o))) : closest(p, rest.filter((o) => stem(o) === stem(p) || posix.basename(p).startsWith(posix.basename(o) + "."))));
  }
  for (const [p, on] of uses) for (const o of on) if (home.get(p) !== home.get(o)) (gone.has(o) ? home.get(o)! : home.get(p)!).after.add(gone.has(o) ? home.get(p)! : home.get(o)!);

  // What nothing waits for comes first, staying in one folder for as long as possible. In a circle, the one waiting for the least goes next.
  const order: Group[] = [], left = new Set(groups);
  for (let last = ""; left.size;) {
    const waits = (g: Group) => [...g.after].filter((x) => left.has(x)).length;
    const next = [...left].sort((a, b) => waits(a) - waits(b) || near(b.files[0], last + "/x") - near(a.files[0], last + "/x") || (a.files[0] < b.files[0] ? -1 : 1))[0];
    order.push(next); left.delete(next); last = top(next.files[0]);
  }
  // Neighbours share a piece while it stays easy to read: first within a folder, then whatever is still tiny.
  let out = order.map((g) => g.files);
  const merge = (fits: (a: string[], b: string[]) => boolean) => { const to: string[][] = []; for (const g of out) { const last = to.at(-1); if (last && lines([...last, ...g]) <= LIMIT && fits(last, g)) last.push(...g); else to.push([...g]); } out = to; };
  merge((a, b) => top(a[0]) === top(b[0]));
  merge((a, b) => near(a[0], b[0]) > 0 && Math.min(lines(a), lines(b)) < (out.length > 6 ? LIMIT / 3 : LIMIT / 10));
  if (out.length > 6) merge((a, b) => Math.min(lines(a), lines(b)) < LIMIT / 10);
  return out.map((files) => ({ units: c.units.filter((u) => files.includes(u.path)).map((u) => u.id) })).map((p) => ({ title: nameOf(c, p.units, generated), purpose: "", risk: "medium", reason: "", ...p }));
}

/** Which of the changed files each one relies on. A deleted file is looked up the way things were before. */
function links(c: Change, paths: string[]): Map<string, Set<string>> {
  const out = new Map(paths.map((p) => [p, new Set<string>()]));
  if (paths.length > MANY) return out;
  const renamed = new Map(c.files.flatMap((f): [string, string][] => (f.status === "R" ? [[f.oldPath!, f.path]] : []))), all = new Set(c.units.map((u) => u.id));
  for (const [rev, ids] of [[c.head, all], [c.base, new Set<string>()]] as const) {
    const contents = buildStep(c, ids).contents, here = [...contents].flatMap(([p, s]) => (s === null ? [] : [p])), follow = linker(c.repo, rev), now = (p: string) => (rev === c.base ? renamed.get(p) ?? p : p);
    for (const p of here) {
      const others = here.filter((o) => o !== p && (rev === c.head || !out.has(o) || contents.get(o) !== undefined && c.files.some((f) => f.path === o && f.status === "D")));
      if (!others.length) continue;
      for (const o of [...follow([p], others).used.keys(), ...reliesOn(p, others, contents)]) if (out.has(now(p)) && out.has(now(o)) && now(p) !== now(o)) out.get(now(p))!.add(now(o));
    }
  }
  return out;
}

/** A name for a piece: its most changed file, how many more there are, and where. */
export function nameOf(c: Change, ids: string[], generated = new Map<string, Generated>()): string {
  const size = new Map<string, number>(); for (const u of c.units) if (ids.includes(u.id)) size.set(u.path, (size.get(u.path) ?? 0) + u.added + u.removed);
  const files = [...size.keys()], rank = (p: string) => (generated.has(p) ? 0 : isTest(p) ? 1 : 2), [main, ...rest] = files.sort((a, b) => rank(b) - rank(a) || size.get(b)! - size.get(a)! || (a < b ? -1 : 1));
  const say = (p: string) => { const t = utf8(p).replace(/\s+/g, " "); return t.length <= 60 ? t : "…/" + t.split("/").slice(-2).join("/").slice(-58); };
  if (!rest.length) return say(main);
  if (rank(main) === 2 && rest.every((p) => rank(p) === 1)) return `${say(main)} and its tests`;
  const more = `${rest.length} more file${rest.length > 1 ? "s" : ""}`, dir = top(main);
  return dir && rest.every((p) => p.startsWith(dir + "/")) ? `${say(posix.basename(main))} and ${more} in ${say(dir)}` : `${say(main)} and ${more}`;
}
