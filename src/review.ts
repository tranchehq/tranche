import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { factsFor, resolve } from "./check.ts";
import { git, utf8 } from "./git.ts";
import { reliesOn } from "./langs.ts";
import type { Piece } from "./plan.ts";
import { lines, type Change, type Unit } from "./units.ts";

/** One edit as a reviewer saw it. `print` changes if the edit or the code right around it changes. */
type Edit = { print: string; path: string; at: number; blob: string; /** How many edits the file had. */ of: number };
type Approval = Edit & { head: string; by: string; when: string; piece: string };
type SavedPiece = Omit<Piece, "units"> & { edits: Edit[] };
export type Review = { head: string; pieces: SavedPiece[]; approvals: Approval[] };

export const load = (file: string): Review | undefined => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined);
export function save(file: string, r: Review) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(r, null, 1)); }

/** Fingerprints ignore line numbers, so they survive rebases and edits elsewhere in the file. */
export function edits(c: Change): Map<string, Edit> {
  const out = new Map<string, Edit>(), count = new Map<string, number>(), near = 3;
  for (const f of c.files) for (const [u, us] of c.units.filter((u) => u.path === f.path).map((u, _, us) => [u, us] as const)) {
    const parts: unknown[] = [u.path, u.kind];
    if (u.kind === "edit") {
      const from = lines(c.blob(f.oldSha)), to = lines(c.blob(f.newSha));
      const a = u.oldCount ? u.oldStart - 1 : u.oldStart, b = u.newCount ? u.newStart - 1 : u.newStart, end = b + u.newCount;
      parts.push(u.context, f.newMode, from.slice(a, a + u.oldCount), to.slice(b, end), to.slice(Math.max(0, b - near), b), to.slice(end, end + near));
    } else parts.push(f.oldPath, f.status, f.oldMode, f.newMode, f.oldSha, f.newSha);
    const hash = createHash("sha256").update(JSON.stringify(parts)).digest("hex"), n = (count.get(hash) ?? 0) + 1;
    count.set(hash, n);
    out.set(u.id, { print: n > 1 ? `${hash}#${n}` : hash, path: u.path, at: u.newStart, blob: f.newSha, of: us.length });
  }
  return out;
}

export function snapshot(c: Change, pieces: Piece[], approvals: Approval[] = []): Review {
  const es = edits(c);
  return { head: c.head, approvals, pieces: pieces.map(({ units, ...p }) => ({ ...p, edits: units.map((id) => es.get(id)!) })) };
}

/** Approves what the last report showed, never something pushed since. */
export function approve(r: Review, numbers: number[], by: string, when: string): Review {
  const bad = numbers.find((n) => !Number.isInteger(n) || !r.pieces[n - 1]);
  if (!numbers.length || bad !== undefined) throw new Error(`Choose pieces from 1 to ${r.pieces.length}.`);
  const fresh = [...new Set(numbers)].flatMap((n) => r.pieces[n - 1].edits.map((e) => ({ ...e, head: r.head, by, when, piece: r.pieces[n - 1].title })));
  const mine = new Set(fresh.map((e) => e.print));
  return { ...r, approvals: [...r.approvals.filter((a) => !mine.has(a.print)), ...fresh] };
}

/** Puts a new version of the PR into the pieces already under review, so they don't shift between pushes. */
export function regroup(c: Change, r: Review): Piece[] {
  const es = edits(c), now = new Set([...es.values()].map((e) => e.print)), into: string[][] = r.pieces.map(() => []), extra: string[] = [];
  const all = r.pieces.flatMap((p, i) => p.edits.map((e) => ({ ...e, i }))), home = new Map(all.map((e) => [e.print, e.i]));
  for (const [id, e] of es) {
    const same = all.filter((o) => o.path === e.path), replaced = same.filter((o) => !now.has(o.print));
    const close = (replaced.length ? replaced : same).sort((a, b) => Math.abs(a.at - e.at) - Math.abs(b.at - e.at))[0];
    const i = home.get(e.print) ?? close?.i;
    if (i === undefined) extra.push(id); else into[i].push(id);
  }
  const kept = r.pieces.map(({ edits: _, ...p }, i): Piece => ({ ...p, units: into[i] })).filter((p) => p.units.length);
  return extra.length ? [...kept, { title: "Added since this PR was split", purpose: "Files that weren't in the PR when it was split into pieces.", risk: "medium", reason: "Nobody has described or rated these files yet, so read them in full.", units: extra }] : kept;
}

export type Status = {
  state: "unreviewed" | "approved" | "recheck" | "changed";
  /** Who approved it, or why it needs another look. */
  notes: string[];
  /** Edits nobody approved, with only the lines that differ from the approved version where there is one. */
  fresh: { unit: Unit; text: string; lines: number }[];
};

/** Paths whose contents differ between two versions of the repository, or null if the old one is gone. */
function changedPaths(c: Change, old: string): string[] | null {
  if (old === c.head) return [];
  try { return git(c.repo, ["diff", "--name-only", "--no-renames", "-z", old, c.head]).split("\0").filter(Boolean); } catch { return null; }
}

export function statuses(c: Change, pieces: Piece[], contents: Map<string, string | null>, approvals: Approval[]): { pieces: Status[]; gone: string[] } {
  const es = edits(c), ok = new Map(approvals.map((a) => [a.print, a])), since = new Map<string, string[] | null>();
  const facts = factsFor(contents), code = (ps: Iterable<string>) => [...ps].map((p) => `\`${utf8(p).replace(/[`\n]/g, "")}\``).join(", ");
  const isOpen = (u: Unit) => !ok.has(es.get(u.id)!.print), diffs = new Map<string, Map<string, string[]> | null>();
  /** What differs from the approved file, shared out among its unapproved edits. Null unless every edit in it was approved together. */
  const compare = (path: string): Map<string, string[]> | null => {
    const seen = approvals.filter((a) => a.path === path), last = seen.at(-1), open = c.units.filter((u) => u.path === path && isOpen(u));
    if (!last || seen.filter((a) => a.head === last.head).length !== last.of) return null;
    try {
      const diff = git(c.repo, ["diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", last.blob, es.get(open[0].id)!.blob]), parts = new Map<string, string[]>(open.map((u) => [u.id, []]));
      const hunks = [...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@.*\n(?:[-+\\].*\n?)*/gm)];
      if (!hunks.length && last.blob !== es.get(open[0].id)!.blob) return null;
      for (const h of hunks) {
        const from = +h[1], to = from + Math.max(0, +(h[2] ?? 1) - 1), gap = (u: Unit) => Math.max(0, u.newStart - to, from - (u.newStart + Math.max(0, u.newCount - 1)));
        parts.get(open.reduce((a, u) => (gap(u) < gap(a) ? u : a)).id)!.push(h[0]);
      }
      return parts;
    } catch { return null; }
  };
  const fresh = (unit: Unit) => {
    if (!diffs.has(unit.path)) diffs.set(unit.path, compare(unit.path));
    const hunks = diffs.get(unit.path)?.get(unit.id);
    if (!hunks) return { unit, text: unit.text, lines: unit.added + unit.removed };
    const text = hunks.join("");
    return { unit, text: utf8(text) || "(this edit is the same; the code right around it changed)", lines: (text.match(/^[-+]/gm) ?? []).length };
  };
  const out = pieces.map((p): Status => {
    const us = c.units.filter((u) => p.units.includes(u.id)), got = us.map((u) => ok.get(es.get(u.id)!.print)).filter((a) => a !== undefined);
    const by = [...new Set(got.map((a) => `${a.by} on ${a.when.slice(0, 10)}`))];
    if (!got.length && !us.some((u) => approvals.some((a) => a.path === u.path && a.piece === p.title))) return { state: "unreviewed", notes: [], fresh: [] };
    if (got.length < us.length) return { state: "changed", notes: by, fresh: us.filter(isOpen).map(fresh) };
    // The edits are identical. Now see whether code they rely on moved underneath them.
    const mine = new Set(us.map((u) => u.path)), moved = new Set<string>();
    for (const head of new Set(got.map((a) => a.head))) {
      if (!since.has(head)) since.set(head, changedPaths(c, head));
      const paths = since.get(head);
      if (!paths) return { state: "recheck", notes: ["the approved version is no longer available to compare with"], fresh: [] };
      paths.forEach((x) => moved.add(x));
    }
    const own = [...mine].filter((x) => moved.has(x)), others = [...moved].filter((x) => !mine.has(x)), used = new Set<string>();
    for (const path of mine) for (const [level, mod, name] of facts.get(path)?.imports ?? []) {
      const sub = path.endsWith(".py") && name ? resolve(path, level, mod ? `${mod}.${name}` : name, others) : undefined, hit = sub ?? resolve(path, level, mod, others);
      if (hit) used.add(hit);
    }
    for (const path of mine) for (const hit of reliesOn(path, others, contents)) used.add(hit);
    const notes = [...(own.length ? [`other parts of ${code(own)} changed`] : []), ...(used.size ? [`it uses ${code(used)}, which changed`] : [])];
    return notes.length ? { state: "recheck", notes, fresh: [] } : { state: "approved", notes: by, fresh: [] };
  });
  const now = new Set([...es.values()].map((e) => e.print)), open = new Set(c.units.filter(isOpen).map((u) => u.path));
  return { pieces: out, gone: [...new Set(approvals.filter((a) => !now.has(a.print) && !open.has(a.path)).map((a) => a.path))] };
}

/** The status line, and any new edits, for one piece of the report. */
export function describe(s: Status): string[] {
  if (s.state === "unreviewed") return ["⚪ **Not reviewed yet**", ""];
  if (s.state === "approved") return [`✅ **Still approved** by ${s.notes.join(", ")}. Nothing in it changed.`, ""];
  if (s.state === "recheck") return [`🟠 **Check again:** these edits are the same as when they were approved, but ${s.notes.join(" and ")}.`, ""];
  const text = s.fresh.map((f) => `${utf8(f.unit.path)}:${f.unit.newStart}\n${f.text.trimEnd()}`).join("\n\n").split("\n"), cut = text.length > 80;
  const fence = "`".repeat(Math.max(3, ...(text.join("\n").match(/`+/g) ?? []).map((t) => t.length + 1)));
  const n = s.fresh.reduce((a, f) => a + f.lines, 0);
  return [`🔁 **Changed since it was approved: ${n} line${n === 1 ? "" : "s"} to read**`, "", fence + "diff", ...text.slice(0, 80), ...(cut ? [`... ${text.length - 80} more lines on the branch`] : []), fence, ""];
}
