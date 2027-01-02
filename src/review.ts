import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sameProgram } from "./check.ts";
import { codeName, git, latin1, literal, utf8, visible } from "./git.ts";
import { version as versionOf } from "./files.ts";
import { linker, named, remapped } from "./links.ts";
import { covers, importsMoved, movedPackages } from "./packages.ts";
import { ADDED, type Piece } from "./plan.ts";
import { cantFollow, finder, implied, tooMany, unfollowed } from "./relies.ts";
import { changedLines, DIFF, hunksIn, lines, type Change, type Unit } from "./units.ts";

/** One edit as a reviewer saw it. `print` changes if the edit or the code right around it changes. */
type Edit = { print: string; path: string; at: number; blob: string; /** How many edits the file had. */ of: number; /** What the file was called in that version, if it was renamed since. */ was?: string };
/** One edit somebody read, and what they decided. */
type Mark = Edit & {
  head: string; by: string; when: string; piece: string;
  /** Where the PR left its base branch in that version. A PR is downloaded without its history, so Git can't work this out later. */
  base?: string;
  /** Set when they asked for changes instead of approving, with what they said. */
  asks?: string;
  /** Set when an approval replaced someone else's request for changes. */
  over?: string;
  /** Every edit in this version of the file had been read, so later versions can be compared with it. */
  whole?: boolean;
};
type SavedPiece = Omit<Piece, "units"> & { edits: Edit[] };
/** `approvals` holds every mark, including requests for changes. `commits` are the pieces as last reported, on this computer. */
export type Review = { head: string; base?: string; pieces: SavedPiece[]; approvals: Mark[]; commits?: string[]; title?: string };

export const load = (file: string): Review | undefined => {
  if (!existsSync(file)) return undefined;
  try { const r = JSON.parse(readFileSync(file, "utf8")); if (r && !(Array.isArray(r.pieces) && Array.isArray(r.approvals))) throw 0; return r ?? undefined; } catch { throw new Error(`the saved review can't be read: ${file}. Move or delete that file to start this review again.`); }
};
export function save(file: string, r: Review) { mkdirSync(dirname(file), { recursive: true }); const next = `${file}.${process.pid}.new`; writeFileSync(next, JSON.stringify(r, null, 1)); renameSync(next, file); }
/** Runs something that reads a review and saves it again, while no other Tranche does. Without this, two decisions made at once could lose one. */
export function alone<T>(file: string, work: () => T): T {
  const lock = `${file}.lock`; mkdirSync(dirname(file), { recursive: true });
  for (let i = 0; ; i++) {
    try { closeSync(openSync(lock, "wx")); break; } catch (e) {
      // Windows says EPERM while another program is removing it.
      if (!["EEXIST", "EPERM"].includes((e as NodeJS.ErrnoException).code!)) throw e;
      // Saving takes well under a second, so an old one was left by a program that was stopped.
      let old = 0; try { old = Date.now() - statSync(lock).mtimeMs; } catch { /* just removed */ }
      if (old > 30_000) { rmSync(lock, { force: true }); continue; }
      if (i > 400) throw new Error("another Tranche is saving this review, so nothing was saved. Please try again in a minute.");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try { return work(); } finally { rmSync(lock, { force: true }); }
}

/** Fingerprints ignore line numbers, so they survive rebases and edits elsewhere in the file. */
export function edits(c: Change): Map<string, Edit> {
  const out = new Map<string, Edit>(), count = new Map<string, number>(), near = 3;
  const byPath = new Map<string, Unit[]>(); for (const u of c.units) { const us = byPath.get(u.path); if (us) us.push(u); else byPath.set(u.path, [u]); }
  for (const f of c.files) {
    const us = byPath.get(f.path) ?? [], text = us[0]?.kind === "edit", from = text ? lines(c.blob(f.oldSha)) : [], to = text ? lines(c.blob(f.newSha)) : [];
    for (const u of us) {
      const parts: unknown[] = [u.path, u.kind];
      if (u.kind === "edit") {
        const a = u.oldCount ? u.oldStart - 1 : u.oldStart, b = u.newCount ? u.newStart - 1 : u.newStart, end = b + u.newCount;
        parts.push(u.context, f.newMode, from.slice(a, a + u.oldCount), to.slice(b, end), to.slice(Math.max(0, b - near), b), to.slice(end, end + near));
      } else parts.push(f.oldPath, f.status, f.oldMode, f.newMode, f.oldSha, f.newSha);
      const hash = createHash("sha256").update(JSON.stringify(parts)).digest("hex"), n = (count.get(hash) ?? 0) + 1;
      count.set(hash, n);
      out.set(u.id, { print: n > 1 ? `${hash}#${n}` : hash, path: u.path, at: u.newStart, blob: f.newSha, of: us.length });
    }
  }
  return out;
}

const digest = (es: Edit[]) => createHash("sha256").update(es.map((e) => e.print).sort().join()).digest("hex").slice(0, 16);
/** Says which edits a piece has now. */
export const version = (p: Piece, es: Map<string, Edit>) => digest(p.units.map((id) => es.get(id)!));
/** Whether a piece changed after its advice was written, so the advice may no longer be true. */
export const outdated = (p: Piece, es: Map<string, Edit>) => !!p.about && p.about !== version(p, es);

export function snapshot(c: Change, pieces: Piece[], approvals: Mark[] = []): Review {
  const es = edits(c);
  return { head: c.head, base: c.base, approvals, pieces: pieces.map(({ units, ...p }) => { const mine = units.map((id) => es.get(id)!); return { ...p, about: p.about ?? digest(mine), edits: mine }; }) };
}

/** Records a decision on what the last report showed, never on something pushed since. `asks` means it needs changes. */
export function approve(r: Review, numbers: number[], by: string, when: string, asks?: string): Review {
  const bad = numbers.find((n) => !Number.isInteger(n) || !r.pieces[n - 1]);
  if (!numbers.length || bad !== undefined) throw new Error(`Choose pieces from 1 to ${r.pieces.length}.`);
  const old = new Map(r.approvals.map((a) => [a.print, a])), all = r.pieces.flatMap((p) => p.edits), now = new Set(all.map((e) => e.print));
  const fresh = [...new Set(numbers)].flatMap((n) => r.pieces[n - 1].edits.map((e): Mark => {
    const was = old.get(e.print), over = asks === undefined && was ? (was.asks !== undefined && was.by !== by ? was.by : was.over) : undefined;
    return { ...e, head: r.head, ...(r.base ? { base: r.base } : {}), by, when, piece: r.pieces[n - 1].title, ...(asks === undefined ? {} : { asks }), ...(over ? { over } : {}) };
  }));
  const mine = new Set(fresh.map((e) => e.print)), kept = r.approvals.filter((a) => !mine.has(a.print)), read = new Set([...kept.map((a) => a.print), ...mine]);
  const whole = new Set([...new Set(fresh.map((e) => e.path))].filter((path) => all.every((e) => e.path !== path || read.has(e.print))));
  // Once this whole version of a file has been read, marks on edits it no longer has are history. So are those of a piece that was read again without them.
  const titles = new Set(numbers.map((n) => r.pieces[n - 1].title)), past = (a: Mark) => !now.has(a.print) && (whole.has(a.path) || (titles.has(a.piece) && all.every((e) => e.path !== a.path || read.has(e.print))));
  return { ...r, approvals: [...kept.filter((a) => !past(a)), ...fresh.map((e) => (whole.has(e.path) ? { ...e, whole: true } : e))] };
}

/** Takes back every decision about some pieces, so they count as not reviewed. `found` is the pieces that had one. */
export function undo(r: Review, numbers: number[]): { review: Review; found: number[] } {
  const bad = numbers.find((n) => !r.pieces[n - 1]); if (!numbers.length || bad !== undefined) throw new Error(`Choose pieces from 1 to ${r.pieces.length}.`);
  const ofPiece = (a: Mark, n: number) => a.piece === r.pieces[n - 1].title || r.pieces[n - 1].edits.some((e) => e.print === a.print), found = [...new Set(numbers)].filter((n) => r.approvals.some((a) => ofPiece(a, n)));
  const out = r.approvals.filter((a) => numbers.some((n) => ofPiece(a, n))), paths = new Set(out.map((a) => a.path));
  // Without these, no version of the file has been read completely, so nothing can be compared with it.
  return { found, review: { ...r, approvals: r.approvals.filter((a) => !out.includes(a)).map(({ whole, ...a }) => (whole && !paths.has(a.path) ? { ...a, whole } : a)) } };
}

export const UNRATED = "Nobody has described or rated these files yet, so read them in full.";
/** Whether a piece has advice about the code as it is now. */
export const unadvised = (p: Piece, es: Map<string, Edit>) => outdated(p, es) || p.reason.includes(UNRATED);
/** Marks advice as being about the edits a piece has now. */
export const advised = (p: Piece, es: Map<string, Edit>, risk: string, reason: string): Piece => ({ ...p, risk, reason, about: version(p, es) });

/** Files renamed since they were read keep their pieces, and what was decided about them. */
export function followNames(c: Change, r: Review): Review {
  const has = new Set(c.files.map((f) => f.path)), known = new Set([...r.pieces.flatMap((p) => p.edits), ...r.approvals].map((e) => e.path)), to = new Map<string, string>();
  const lost = [...known].filter((p) => !has.has(p)), added = [...has].filter((p) => !known.has(p));
  if (!lost.length || !added.length || lost.length + added.length > 1000) return r;
  for (const head of new Set([r.head, ...r.approvals.map((a) => a.head)])) {
    try {
      const raw = git(c.repo, ["diff", "--raw", "-z", "-M", "--diff-filter=R", head, c.head, "--", ...[...lost, ...added].map(literal)]).split("\0");
      for (let i = 0; raw[i]; i += 3) if (!to.has(raw[i + 1]) && lost.includes(raw[i + 1]) && added.includes(raw[i + 2])) to.set(raw[i + 1], raw[i + 2]);
    } catch { /* that version is gone */ }
  }
  const move = <T extends Edit>(e: T): T => (to.has(e.path) ? { ...e, path: to.get(e.path)!, was: e.was ?? e.path } : e);
  return to.size ? { ...r, pieces: r.pieces.map((p) => ({ ...p, edits: p.edits.map(move) })), approvals: r.approvals.map(move) } : r;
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
  return extra.length ? [...kept, { title: ADDED, purpose: "Files that weren't in the PR when it was split into pieces.", risk: "medium", reason: UNRATED, units: extra }] : kept;
}

/** Leaves out approvals of files the base branch now has exactly as they were read. They reached it another way, so nothing was taken out. */
export function landed(c: Change, approvals: Mark[]): Mark[] {
  const open = new Set(c.files.flatMap((f) => [f.path, f.oldPath ?? f.path])), away = approvals.filter((a) => a.asks === undefined && !open.has(a.path)), paths = [...new Set(away.map((a) => a.path))];
  const there = new Map(paths.length ? git(c.repo, ["ls-tree", "-r", "-z", c.base, "--", ...paths.map(literal)]).split("\0").filter(Boolean).map((l) => [l.slice(l.indexOf("\t") + 1), l.split(/[ \t]/)[2]]) : []);
  // The newest version somebody read is the one that counts.
  const last = new Map(away.map((a) => [a.path, a.blob])), ok = new Set(paths.filter((p) => (there.get(p) ?? "0".repeat(last.get(p)!.length)) === last.get(p)));
  return ok.size ? approvals.filter((a) => a.asks !== undefined || !ok.has(a.path)) : approvals;
}

/** After a new split, edits that were read and then taken out still belong to a piece that no longer exists. They move to the one holding the rest of it, or nothing would show that they're gone. */
export function rehome(c: Change, pieces: Piece[], approvals: Mark[]): Mark[] {
  const es = edits(c), unit = new Map(c.units.map((u) => [u.id, u])), now = new Map<string, string>(), titles = new Set(pieces.map((p) => p.title)), to = new Map<string, string | undefined>();
  for (const p of pieces) for (const id of p.units) now.set(es.get(id)!.print, p.title);
  for (const old of new Set(approvals.map((a) => a.piece))) if (!titles.has(old)) {
    const mine = approvals.filter((a) => a.piece === old), paths = new Set(mine.map((a) => a.path)), left = mine.flatMap((a) => now.get(a.print) ?? []);
    const most = [...new Set(left)].sort((a, b) => left.filter((x) => x === b).length - left.filter((x) => x === a).length)[0];
    to.set(old, most ?? pieces.find((p) => p.units.some((id) => paths.has(unit.get(id)!.path)))?.title);
  }
  // All of them move together, so the next new split can still tell where they belong.
  return to.size ? approvals.map((a) => (to.get(a.piece) ? { ...a, piece: to.get(a.piece)! } : a)) : approvals;
}

/** Approved edits that were taken out along with their whole piece. No piece is left that could show it. */
export const orphans = (r: Review): Mark[] => { const now = new Set(r.pieces.flatMap((p) => p.edits.map((e) => e.print))), titles = new Set(r.pieces.map((p) => p.title)); return r.approvals.filter((a) => a.asks === undefined && !now.has(a.print) && !titles.has(a.piece)); };

/** One change in a file. `first` is how many lines are above it, and `count` how many it has now. */
type Hunk = { head: string; body: string; first: number; count: number };
const hunk = (text: string, from: number, count: number): Hunk => { const [, head, body] = text.match(/^(@@[^\n]*\n)?([\s\S]*)$/)!; return { head: head ?? "", body: body.endsWith("\n") ? body : body + "\n", first: count ? from - 1 : from, count }; };
/**
 * Changes in one file, from top to bottom, each with the three lines above and below it, so they can be read where they stand. Lines
 * between two neighbours are shown once, and the second then carries straight on from the first.
 */
function around(hunks: Hunk[], file: string[]): { text: string; on: boolean }[] {
  const show = (from: number, to: number) => file.slice(Math.max(0, from), Math.max(0, from, to)).map((l) => " " + (l.endsWith("\n") ? l : l + "\n")).join("");
  let shown = -1;
  return hunks.map((h, i) => {
    const top = Math.max(0, h.first - 3, Math.min(shown, h.first)), on = top === shown, end = h.first + h.count, next = hunks[i + 1];
    shown = Math.min(file.length, end + 3, next && next.first >= end ? next.first : Infinity);
    return { text: (on ? "" : h.head) + show(top, h.first) + h.body + show(end, shown), on };
  });
}

/** A file's mode, in words. */
export const modeText = (old: string, now: string) => {
  const word: Record<string, string> = { "100755": "it can be run as a program", "100644": "it can't be run as a program", "120000": "it's a link to another file", "160000": "it's a submodule" };
  return `(its mode changed from ${old} to ${now}${word[now] ? `, so now ${word[now]}` : ""})`;
};

type Taken = { path: string; at: number; text: string; lines: number };
type Left = { path: string; lines: number; at: number[] };
export type Status = {
  /** "waiting" means somebody asked for changes and the piece is still as they saw it. */
  state: "unreviewed" | "approved" | "recheck" | "changed" | "waiting";
  /** Who approved it, or why it needs another look. */
  notes: string[];
  /** What the base branch changed in these files that was left out of `fresh`: how many lines, and where. */
  base?: Left[];
  /** Lines the base branch changed that share a name with the new ones. They help in reading those, but aren't part of the PR. */
  beside?: { path: string; at: number; text: string; lines: number }[];
  /** Files shown as they are now, because comparing them with the version that was read would be longer. */
  afresh?: string[];
  /** Changed files this piece relies on, and the pieces that show what changed in them. */
  because?: string[]; see?: number[];
  /** Who asked for changes the last time this was read, and what they said. */
  asked?: { by: string; said: string[] };
  /** Files in an approved piece whose links to other files can't be followed, when other files changed. */
  blind?: string[];
  /** Set when too many other files changed to read them all, with how many. */
  many?: number;
  /** Edits nobody has read, with only the lines that differ from the version that was read where there is one. */
  fresh: { unit: Unit; at: number; text: string; lines: number; /** Carries straight on from the one before it. */ on?: boolean; /** Only the kind of file changed, like its permission to run. */ mode?: boolean; /** Compared with what was read, and the author changed nothing. */ same?: boolean }[];
  /** What was read and is no longer in the PR, where no unread edit shows that. */
  taken?: Taken[];
  /** Files where the author settled a merge conflict, so what the PR does there is shown in full. */
  clash?: string[];
  /** The version it was last read in. */
  from?: string;
};

/** Words that say nothing about whether two edits belong together. */
const COMMON = new Set("const let var function return import from export default class new this self def for while else elif not and None null undefined true false True False async await type interface static public private protected void int string bool func pub mut use impl struct fn end begin try catch except raise throw with pass list dict set tuple str bytes float bool object number string boolean any unknown never Any Array Promise Optional Union List Dict Set Map Record Vec Option Result Some String Error error len print println console log args kwargs cls err nil".split(" "));

/** One file with two sets of edits. `clash` is the lines where both changed the same place, which hold what `ours` has. */
type Merged = { text: string; clash: [from: number, to: number][] };
const BAR = 60;
/** Merges two sets of edits to one file the way Git does. */
function mergeText(ours: string, base: string, theirs: string): Merged {
  if (ours === base || ours === theirs) return { text: theirs, clash: [] };
  if (base === theirs) return { text: ours, clash: [] };
  const dir = mkdtempSync(join(tmpdir(), "tranche-merge-"));
  try {
    const at = [ours, base, theirs].map((s, i) => { const f = join(dir, `${i}`); writeFileSync(f, Buffer.from(s, "latin1")); return f; });
    let marked: string;
    // It ends with the number of conflicts, up to 127. Anything above is an error.
    try { return { text: git(dir, ["merge-file", "-p", "-q", ...at]), clash: [] }; } catch (e) { if (!((e as { status?: number }).status! < 128)) throw e; }
    try { marked = git(dir, ["merge-file", "-p", "-q", `--marker-size=${BAR}`, ...at]); } catch (e) { marked = (e as { stdout: Buffer }).stdout.toString("latin1"); }
    const text = git(dir, ["merge-file", "-p", "-q", "--ours", ...at]), clash: Merged["clash"] = [], sign = (l: string, c: string) => l.startsWith(c.repeat(BAR)) && l[BAR] !== c;
    let n = 0, from = -1, theirSide = false;
    for (const l of lines(marked)) {
      if (from < 0 && sign(l, "<")) from = n; else if (from >= 0 && !theirSide && sign(l, "=")) { clash.push([from, n]); theirSide = true; } else if (theirSide && sign(l, ">")) { from = -1; theirSide = false; } else if (!theirSide) n++;
    }
    const all = lines(text).length;
    return { text, clash: n === all && clash.length ? clash : [[0, all]] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Paths whose contents differ between two versions of the repository, or null if the old one is gone. */
function changedPaths(c: Change, old: string): string[] | null {
  if (old === c.head) return [];
  try { return git(c.repo, ["diff", "--name-only", "--no-renames", "-z", old, c.head]).split("\0").filter(Boolean); } catch { return null; }
}

export function statuses(c: Change, pieces: Piece[], contents: Map<string, string | null>, approvals: Mark[]): { pieces: Status[]; /** Files with approved edits that are no longer in the PR. */ gone: string[]; /** Pieces that were sent back and are no longer in the PR. */ dropped: { piece: string; paths: string[] }[] } {
  const es = edits(c), ok = new Map(approvals.map((a) => [a.print, a])), since = new Map<string, string[] | null>();
  const follow = linker(c.repo, c.head), code = (ps: Iterable<string>) => [...ps].map(codeName).join(", ");
  const isOpen = (u: Unit) => !ok.has(es.get(u.id)!.print), fromBase = new Map<string, Left>(), besides = new Map<string, { h: Hunk; id: string }[]>(), afresh = new Set<string>(), clashed = new Set<string>(), takenBy = new Map<string, (Taken & { id: string })[]>(), diffs = new Map<string, Map<string, Hunk[]> | null>();
  /** The newest mark on a version of a file that was read completely, if there is one. */
  const lastRead = (path: string): Mark | undefined => {
    const seen = approvals.filter((a) => a.path === path), last = seen.findLast((a) => a.whole) ?? seen.at(-1);
    return last && (last.whole || seen.filter((a) => a.head === last.head).length === last.of) ? last : undefined;
  };
  const save = c.store, compared = new Map<string, ReturnType<typeof hunksIn>>();
  const hunksOf = (from: string, to: string) => { const key = `${from} ${to}`; if (!compared.has(key)) compared.set(key, hunksIn(git(c.repo, ["diff", ...DIFF, "--text", from, to]))); return compared.get(key)!; };
  const isBinary = (text: string) => text.slice(0, 8000).includes("\0");
  /** What the base branch had in a file when it was last read, and what it has now. Undefined if that can't be told, and null for no such file. */
  const bases = (path: string, { head, base, was: old }: Mark): { was: string | null; now: string | null } | undefined => {
    const before = c.files.find((f) => f.path === path)?.oldPath, get = (rev: string) => text(rev, path) ?? (old ? text(rev, old) : null) ?? (before ? text(rev, before) : null);
    try { return { was: get(base ?? git(c.repo, ["merge-base", head, c.base]).trim()), now: get(c.base) }; } catch { return undefined; }
  };
  /** The version that was read, with everything the base branch did since merged in. Null if that can't be told. */
  const merged = (read: string, b: ReturnType<typeof bases>): Merged | null => (!b ? null : b.was === b.now ? { text: read, clash: [] } : mergeText(read, b.was ?? "", b.now ?? ""));
  /** What differs from the last version of a file that was read completely, shared out among its unread edits. Null if there was none. */
  const compare = (path: string): Map<string, Hunk[]> | null => {
    const last = lastRead(path), open = c.units.filter((u) => u.path === path && isOpen(u));
    if (!last) return null;
    try {
      const id = es.get(open[0].id)!.blob, now = c.blob(id), seen = c.blob(last.blob), parts = new Map<string, Hunk[]>(open.map((u) => [u.id, []])), hidden: { h: Hunk; id: string }[] = [];
      if (isBinary(now) || isBinary(seen)) return null;
      const from = (h: RegExpExecArray) => +h[3], size = (h: RegExpExecArray) => +(h[4] ?? 1), whole = (u: Unit) => hunk(latin1(u.text), u.newStart, u.newCount);
      const gap = (u: Unit, first: number, count: number) => Math.max(0, u.newStart - (first + Math.max(0, count - 1)), first - (u.newStart + Math.max(0, u.newCount - 1)));
      const nearest = (first: number, count: number) => open.reduce((a, u) => (gap(u, first, count) < gap(a, first, count) ? u : a)).id;
      const base = bases(path, last), { text: want, clash } = merged(seen, base) ?? { text: seen, clash: [] };
      // Anything that isn't what a plain merge gives is the author's doing. That includes putting back a line the base branch had changed.
      const mid = want === seen ? last.blob : save(want), theirs = hunksOf(mid, id);
      /** Where a hunk is, counted from 0, before and after. One that only adds or removes is a point on the other side. */
      const span = (start: string, count = "1"): [number, number] => (+count ? [+start - 1, +start - 1 + +count] : [+start, +start]), old = (h: RegExpExecArray) => span(h[1], h[2]), now_ = (h: RegExpExecArray) => span(h[3], h[4]);
      const meet = (a: [number, number], b: [number, number]) => a[0] <= b[1] && b[0] <= a[1], spot = (u: Unit): [number, number] => (!["edit", "new"].includes(u.kind) ? /* all its edits are in one */ [0, Infinity] : u.newCount ? [u.newStart - 1, u.newStart - 1 + u.newCount] : [u.newStart, u.newStart]);
      // Both sides changed the same place, and the author chose what stays. Neither side alone tells what's new there, so show all the PR does there now.
      const zones = clash.map((z): [number, number] => {
        const hit = theirs.filter((h) => meet(old(h), z)), move = (hs: typeof theirs) => hs.reduce((a, h) => a + +(h[4] ?? 1) - +(h[2] ?? 1), 0), before = move(theirs.filter((h) => old(h)[1] < z[0]));
        return [Math.min(z[0] + before, ...hit.map((h) => now_(h)[0])), Math.max(z[1] + before + move(hit), ...hit.map((h) => now_(h)[1]))];
      });
      const full = open.filter((u) => zones.some((z) => meet(z, spot(u)))), covered = (h: RegExpExecArray) => clash.some((z) => meet(old(h), z)) || full.some((u) => meet(now_(h), spot(u)));
      if (clash.length) clashed.add(path);
      for (const u of full) parts.get(u.id)!.push(whole(u));
      for (const h of theirs) if (!covered(h)) parts.get(nearest(from(h), size(h)))!.push(hunk(h[0], from(h), size(h)));
      for (const hs of parts.values()) hs.sort((a, b) => a.first - b.first);
      if (clash.length) {
        // What was read there and is gone wouldn't show up in that.
        const had = new Set(hunksOf(save(base?.was ?? ""), last.blob).flatMap((h) => lines(h[6]))), shows = new Set(full.flatMap((u) => lines(latin1(u.text))));
        for (const h of theirs.filter(covered)) {
          const body = lines(h[6]).filter((l) => /\w/.test(l.slice(1)) && had.has((l[0] === "-" ? "+" : "-") + l.slice(1)) && !shows.has("+" + l.slice(1)));
          if (body.length) takenBy.set(path, [...(takenBy.get(path) ?? []), { path, at: Math.max(1, from(h)), text: utf8(body.join("")), lines: body.length, id: nearest(from(h), size(h)) }]);
        }
      }
      for (const h of want === seen ? [] : hunksOf(last.blob, mid)) {
        const top = from(h), end = top + Math.max(1, size(h)), at = (o: RegExpExecArray) => ({ top: +o[1], end: +o[1] + Math.max(1, +(o[2] ?? 1)) });
        // Where the author changed it again, the lines above already show both.
        if (theirs.some((o) => at(o).top < end && top < at(o).end)) continue;
        const first = top + theirs.reduce((a, o) => (at(o).top < top ? a + size(o) - +(o[2] ?? 1) : a), 0);
        hidden.push({ h: hunk(h[0], first, size(h)), id: nearest(first, size(h)) });
      }
      // The text of a renamed file has all its edits in one, so it can't be shown in parts.
      if (full.some((u) => !["edit", "new"].includes(u.kind))) return null;
      // Half an edit reads like a mistake. Show the base's lines too, marked as such, where they share a name with new lines in the same function.
      const news = [...parts.values()].flat(), lot = news.reduce((a, h) => a + changedLines(h.body), 0), big = lot > 40 && lot > open.reduce((a, u) => a + u.added + u.removed, 0), names = (h: Hunk) => new Set(h.body.split("\n").filter((l) => /^[-+]/.test(l)).flatMap((l) => l.match(/[A-Za-z_$][\w$]{2,}/g) ?? []).filter((w) => !COMMON.has(w)));
      const where = (h: Hunk) => h.head.replace(/^@@.*?@@/, "").trim(), out: Left = { path, lines: 0, at: [] }, beside: { h: Hunk; id: string }[] = [];
      for (const { h, id } of hidden) {
        const mine = names(h), near = news.some((n) => (Math.abs(n.first - h.first) < 30 || (where(n) && where(n) === where(h))) && [...names(n)].some((w) => mine.has(w)));
        if (near && !big) beside.push({ h, id }); else { out.lines += changedLines(h.body); out.at.push(h.first + (h.count ? 1 : 0)); }
      }
      besides.set(path, beside);
      if (out.lines) fromBase.set(path, out);
      // When a push throws out much of what was read, the edits that are left can be quicker to read than what changed.
      if (big) { afresh.add(path); return null; }
      return parts;
    } catch { return null; }
  };
  /** Says how a file's mode changed since it was last read, if it did. */
  const modeMove = (path: string): string => {
    const last = approvals.findLast((a) => a.path === path), now = c.files.find((f) => f.path === path)?.newMode; if (!last || !now) return "";
    let old = ""; try { old = git(c.repo, ["ls-tree", "-z", last.head, "--", literal(last.was ?? path)]).slice(0, 6); } catch { /* that version is gone */ }
    return /^\d{6}$/.test(old) && old !== now ? modeText(old, now) : "";
  };
  const diffOf = (path: string) => { if (!diffs.has(path)) diffs.set(path, compare(path)); return diffs.get(path); };
  /** The unread edits of one piece, as they're shown. */
  const fresh = (units: Unit[]): Status["fresh"] => {
    const all = units.map((unit) => {
      return { unit, hunks: diffOf(unit.path)?.get(unit.id) ?? (unit.kind === "edit" ? [hunk(latin1(unit.text), unit.newStart, unit.newCount)] : null) };
    }), shown = new Map<Hunk, { text: string; on: boolean }>();
    for (const path of new Set(units.map((u) => u.path))) {
      const hs = all.filter((x) => x.unit.path === path).flatMap((x) => x.hunks ?? []); if (!hs.length) continue;
      around(hs, lines(c.blob(es.get(all.find((x) => x.unit.path === path)!.unit.id)!.blob))).forEach((x, i) => shown.set(hs[i], x));
    }
    return all.map(({ unit, hunks }) => {
      const moved = unit.kind === "edit" ? "" : modeMove(unit.path), also = moved && `${moved}\n`;
      if (!hunks) return { unit, at: Math.max(1, unit.newStart), text: also + unit.text, lines: unit.added + unit.removed };
      const h = hunks[0], text = (h ? also : "") + hunks.map((x) => shown.get(x)!.text).join(""), mode = h ? "" : moved;
      return { unit, at: Math.max(1, h ? h.first + (h.count ? 1 : 0) : unit.newStart), text: utf8(text) || mode || "(this edit is the same; the code right around it changed)", lines: hunks.reduce((a, x) => a + changedLines(x.body), 0), ...(mode ? { mode: true } : h ? {} : { same: true }), ...(h && shown.get(h)!.on ? { on: true } : {}) };
    });
  };
  const read = new Map<string, string | null>(), versions = new Map<string, ReturnType<typeof versionOf> & { relies: ReturnType<typeof finder> }>(), at = (head: string) => {
    if (!versions.has(head)) { const v = versionOf(c.repo, head, read); versions.set(head, { ...v, relies: finder(v) }); }
    return versions.get(head)!;
  }, text = (head: string, path: string) => at(head).text(path);
  const now = new Set([...es.values()].map((e) => e.print)), open = new Set(c.units.filter(isOpen).map((u) => u.path));
  // Edits the author took out of a file that has no unread ones left. Nothing else would show that.
  const removed = new Map<string, Taken[]>(), vanished = new Set<string>();
  /** Edits the author took out of a file that does have unread ones. What those show can be in another piece, or leave this out. */
  const missing = (path: string, away: Mark[]) => {
    const opens = c.units.filter((u) => u.path === path && isOpen(u)), diff = diffOf(path), signed = (t: string) => lines(t).filter((l) => /^[-+]/.test(l)), pool = new Map<string, number>();
    for (const l of opens.flatMap((u) => signed(latin1(u.text)))) pool.set(l, (pool.get(l) ?? 0) + 1);
    const span = (start: number, count: number): [number, number] => (count ? [start - 1, start - 1 + count] : [start, start]), many = (t: string | null, l: string) => lines(t ?? "").filter((x) => x === l).length;
    for (const a of away) {
      const p = pieces.find((x) => x.title === a.piece), mine = opens.filter((u) => p?.units.includes(u.id)); if (!p) continue;
      const give = (t: Omit<Taken, "path">) => { removed.set(a.piece, [...(removed.get(a.piece) ?? []), { path, ...t }]); vanished.add(a.print); };
      try {
        const b = bases(path, a), blob = opens[0] && es.get(opens[0].id)!.blob; if (!b || isBinary(c.blob(a.blob)) || isBinary(c.blob(blob))) throw 0;
        const h = hunksOf(save(b.was ?? ""), a.blob).find((x) => +x[3] === a.at); if (!h) throw 0;
        const body = signed(h[6]), was = span(+h[1], +(h[2] ?? 1)), same = b.was === b.now;
        const left = body.filter((l) => { const k = pool.get(l) ?? 0; if (k) pool.set(l, k - 1); return !k && (same || (l[0] === "+" ? many(b.now, l.slice(1)) <= many(b.was, l.slice(1)) : many(b.now, l.slice(1)) >= many(b.was, l.slice(1)))); });
        // Where this piece has another edit in the same place now, that one replaced it and is shown.
        if (mine.some((u) => { if (u.kind !== "edit") return true; const [x, y] = span(u.oldStart, u.oldCount); return same ? x <= was[1] && was[0] <= y : signed(latin1(u.text)).some((l) => /\w/.test(l) && body.includes(l)); })) continue;
        const shown = new Set([...mine.flatMap((u) => diff?.get(u.id) ?? []).flatMap((x) => signed(x.body)), ...(takenBy.get(path) ?? []).filter((t) => mine.some((u) => u.id === t.id)).flatMap((t) => signed(latin1(t.text)))]);
        const gone = left.map((l) => (l[0] === "+" ? "-" : "+") + l.slice(1)).filter((l) => !shown.has(l)).sort((x, y) => (x[0] === y[0] ? 0 : x[0] === "-" ? -1 : 1)); if (!gone.length) continue;
        const shift = hunksOf(a.blob, blob).filter((x) => +x[1] + +(x[2] ?? 1) <= a.at).reduce((n, x) => n + +(x[4] ?? 1) - +(x[2] ?? 1), 0);
        give({ at: Math.max(1, a.at + shift), text: utf8(gone.map((l) => (l.endsWith("\n") ? l : l + "\n")).join("")), lines: gone.length });
      } catch { if (!mine.length) give({ at: Math.max(1, a.at), text: "(an edit that was read here isn't in the PR any more)", lines: 0 }); }
    }
  };
  for (const path of new Set(approvals.map((a) => a.path))) {
    const mates = approvals.filter((a) => a.path === path), away = mates.filter((a) => !now.has(a.print) && a.head === mates.findLast((m) => m.piece === a.piece)!.head); if (!away.length) continue;
    if (open.has(path)) { missing(path, away); continue; }
    const give = (at: number, t: Omit<Taken, "path">) => { const a = away.reduce((x, y) => (Math.abs(y.at - at) < Math.abs(x.at - at) ? y : x)); removed.set(a.piece, [...(removed.get(a.piece) ?? []), { path, ...t }]); };
    const last = lastRead(path), here = c.files.some((f) => f.path === path);
    try {
      const read = last && c.blob(last.blob), want = last && merged(read!, bases(path, last)), src = text(c.head, path) ?? "";
      if (want && want.text === src) continue; // The base branch has the same edits now.
      if (!here) { for (const piece of new Set(away.map((a) => a.piece))) removed.set(piece, [...(removed.get(piece) ?? []), { path, at: 1, text: "(the PR doesn't change this file any more)", lines: 0 }]); continue; }
      if (!want || isBinary(src) || isBinary(want.text)) throw 0;
      for (const h of hunksOf(save(want.text), save(src))) { const x = hunk(h[0], +h[3], +(h[4] ?? 1)); give(+h[1], { at: Math.max(1, +h[3]), text: utf8(around([x], lines(src))[0].text), lines: changedLines(x.body) }); }
    } catch { give(away[0].at, { at: Math.max(1, away[0].at), text: "(an edit that was read here isn't in the PR any more)", lines: 0 }); }
  }
  const out = pieces.map((p): Status => {
    const us = c.units.filter((u) => p.units.includes(u.id)), got = us.map((u) => ok.get(es.get(u.id)!.print)).filter((a) => a !== undefined);
    const by = [...new Set(got.map((a) => `${a.by} on ${a.when.slice(0, 10)} (version ${a.head.slice(0, 7)})`))];
    const left = removed.get(p.title) ?? [], read = approvals.filter((a) => a.piece === p.title && (us.some((u) => u.path === a.path) || left.some((t) => t.path === a.path)));
    if (!got.length && !read.length) return { state: "unreviewed", notes: [], fresh: [] };
    const asks = (got.some((a) => a.asks !== undefined) ? got : read.filter((a) => a.when === read.at(-1)!.when)).filter((a) => a.asks !== undefined);
    const asked = asks.length ? { asked: { by: [...new Set(asks.map((a) => a.by))].join(", "), said: [...new Set(asks.map((a) => a.asks!))].filter(Boolean) } } : {};
    const from = () => (got.length ? got : read).reduce((a, b) => (b.when > a.when ? b : a)).head;
    if (got.length < us.length) {
      const unread = fresh(us.filter(isOpen)), paths = new Set(unread.map((f) => f.unit.path)), base = [...paths].flatMap((x) => fromBase.get(x) ?? []);
      const ids = new Set(us.map((u) => u.id)), beside = [...paths].flatMap((path) => (besides.get(path) ?? []).filter((x) => ids.has(x.id)).map(({ h }) => ({ path, at: Math.max(1, h.first + (h.count ? 1 : 0)), text: utf8(around([h], lines(c.blob(c.files.find((f) => f.path === path)!.newSha)))[0].text), lines: changedLines(h.body) })));
      const taken = [...left, ...[...paths].flatMap((x) => takenBy.get(x) ?? []).filter((x) => ids.has(x.id)).map(({ id: _, ...x }) => x)], clash = [...paths].filter((x) => clashed.has(x));
      if (taken.length || unread.some((f) => !f.same && (f.lines || f.unit.kind !== "edit"))) return { state: "changed", notes: by, fresh: unread, ...(base.length ? { base } : {}), ...(beside.length ? { beside } : {}), afresh: [...paths].filter((x) => afresh.has(x)), ...(taken.length ? { taken } : {}), ...(clash.length ? { clash } : {}), from: from(), ...asked };
      const old = new Map(read.flatMap((a) => (a.was ? [[a.path, a.was]] : []))), renamed = [...paths].filter((x) => old.has(x));
      if (renamed.length === paths.size) return { state: asks.length ? "waiting" : "recheck", notes: [renamed.map((x) => `${code([old.get(x)!])} is called ${code([x])} now`).join(" and ")], fresh: [], because: [...paths], ...asked };
      return { state: asks.length ? "waiting" : "recheck", notes: [`the code right around them in ${code(paths)} changed${base.length ? " on the base branch" : ""}`], fresh: [], because: [...paths], ...asked };
    }
    if (left.length) return { state: "changed", notes: by, fresh: [], taken: left, from: from(), ...asked };
    // The edits are identical. Now see whether code they rely on moved underneath them.
    const mine = new Set(us.map((u) => u.path)), moved = new Set<string>();
    const heads = [...new Set(got.map((a) => a.head))];
    for (const head of heads) {
      if (!since.has(head)) since.set(head, changedPaths(c, head));
      const paths = since.get(head);
      if (!paths) return { state: "recheck", notes: ["the approved version is no longer available to compare with"], fresh: [] };
      paths.forEach((x) => moved.add(x));
    }
    // An edit can be moved to another place that looks the same, such as a second copy of a function.
    const shifted = [...mine].filter((path) => {
      const last = lastRead(path), units = c.units.filter((u) => u.path === path); if (!moved.has(path) || !last || units.some(isOpen) || last.of !== units.length || units[0].kind !== "edit") return false;
      const want = merged(c.blob(last.blob), bases(path, last)); return !!want && !want.clash.length && want.text !== c.blob(es.get(units[0].id)!.blob);
    });
    const own = [...mine].filter((x) => moved.has(x) && !shifted.includes(x)), others = [...moved].filter((x) => !mine.has(x)), used = new Set<string>();
    const links = follow(mine, others); for (const x of links.used.keys()) used.add(x);
    for (const path of mine) {
      const src = contents.get(path) ?? "", isModule = (o: string) => [c.head, ...heads].some((h) => at(h).mode(o) === "160000");
      // What it uses may only be in the new version, or only in the one that was read.
      for (const hit of [...[c.head, ...heads].flatMap((h) => at(h).relies(path, src, others)), ...named(path, src, others)]) used.add(hit);
      for (const o of others) if (!used.has(o) && heads.some((h) => { const texts = () => [text(h, o), text(c.head, o)]; return implied(path, src, o, texts, isModule(o)) || remapped(path, src, o, texts); })) used.add(o);
    }
    // A change to nothing but comments or layout can't affect the code that uses it.
    for (const path of used) if (heads.every((head) => sameProgram(path, text(head, path), text(c.head, path)))) used.delete(path);
    // A package list, like package.json, matters to the code that imports a package whose version moved.
    const packs = new Map<string, Set<string>>();
    const lists = others.filter((l) => [...mine].some((path) => covers(l, path)));
    for (const h of [c.head, ...heads]) at(h).ready(lists);
    for (const list of lists) for (const head of heads) {
      const names = movedPackages(list, text(head, list), text(c.head, list)); if (!names.length) continue;
      for (const path of mine) for (const n of importsMoved(path, contents.get(path) ?? "", list, names)) packs.set(n, (packs.get(n) ?? new Set()).add(list));
    }
    const name = (x: string) => { const via = links.used.get(x); return code([x]) + (via ? ` (through ${code([via])})` : ""); };
    const notes = [...(shifted.length ? [`they are now in another place in ${code(shifted)}`] : []), ...(own.length ? [`other parts of ${code(own)} changed`] : []), ...(used.size ? [`it uses ${[...used].map(name).join(", ")}, which changed`] : []), ...(packs.size ? [`it imports ${code(packs.keys())}, whose version changed`] : []), ...(used.size || packs.size ? [] : links.unsure.map((x) => `${x}, so Tranche can't tell if what it needs changed`))];
    const because = [...new Set([...shifted, ...own, ...used, ...[...packs.values()].flatMap((x) => [...x])])];
    if (asks.length) return { state: "waiting", notes, fresh: [], because, ...asked };
    const blind = [...mine].filter(unfollowed), over = [...new Set(got.map((a) => a.over).filter(Boolean))];
    return notes.length ? { state: "recheck", notes, fresh: [], because } : { state: "approved", ...(others.length && blind.length ? { blind } : {}), ...([...mine].some((p) => tooMany(p, others)) ? { many: others.length } : {}), notes: [...by, ...(over.length ? [`even though ${over.join(", ")} had asked for changes`] : [])], fresh: [] };
  });
  for (const s of out) if (s.because?.length) s.see = out.flatMap((o, i) => (o !== s && o.fresh.some((f) => s.because!.includes(f.unit.path)) ? [i + 1] : []));
  /** Whether an edit was taken out where nothing shows it: its file has other unread edits, and wasn't read completely. */
  const lost = (a: Mark) => {
    if (diffs.get(a.path) || afresh.has(a.path)) return false;
    const mates = approvals.filter((m) => m.path === a.path && m.piece === a.piece), last = mates.at(-1)!.head, i = pieces.findIndex((p) => p.title === a.piece);
    return a.head === last && mates.filter((m) => m.head === last && !now.has(m.print)).length > c.units.filter((u) => u.path === a.path && isOpen(u) && !!pieces[i]?.units.includes(u.id)).length;
  };
  const titles = new Set(pieces.map((p) => p.title)), sent = approvals.filter((a) => a.asks !== undefined && !now.has(a.print) && !open.has(a.path) && !titles.has(a.piece));
  return { pieces: out, dropped: [...new Set(sent.map((a) => a.piece))].map((piece) => ({ piece, paths: [...new Set(sent.filter((a) => a.piece === piece).map((a) => a.path))] })), gone: [...new Set(approvals.filter((a) => a.asks === undefined && !now.has(a.print) && (!open.has(a.path) || vanished.has(a.print) || lost(a))).map((a) => a.path))] };
}

const count = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
/** How many new lines a piece has for someone who has read the earlier version. */
export const unread = (s: Status) => [...s.fresh, ...(s.taken ?? [])].reduce((a, f) => a + f.lines, 0);

/** The status line, and any new edits, for one piece of the report. `clean` makes people's own words safe to show. */
export function describe(s: Status, { max = Infinity, clean = (x: string) => x, rest = "" }: { max?: number; clean?: (x: string) => string; /** Where to read what `max` leaves out. */ rest?: string } = {}): string[] {
  const said = s.asked?.said.flatMap((x) => [`> ${clean(x.replace(/\s+/g, " "))}`, ""]) ?? [], who = clean(s.asked?.by ?? "");
  const see = s.see?.length ? ` The new lines are shown in piece${s.see.length > 1 ? "s" : ""} ${s.see.join(", ").replace(/, (\d+)$/, " and $1")}, so check whether they affect this one.` : "";
  if (s.state === "unreviewed") return ["⚪ **Not reviewed yet**", ""];
  if (s.state === "approved") return [`✅ **Still approved** by ${s.notes.join(", ")}. ${s.blind?.length ? `Nothing in it changed since. ${cantFollow(s.blind, codeName)}` : s.many ? `Nothing in it changed since. ${s.many} other files did, too many to read them all, so only the ones whose name or folder it mentions were checked.` : "Nothing in it changed since, or in the files Tranche can see it uses."}`, ""];
  if (s.state === "recheck") return [`🟠 **Check again:** these edits are the same as when they were approved, but ${s.notes.join(" and ")}.${see}`, ""];
  if (s.state === "waiting") return [`🔴 **Needs changes**, asked by ${who}. This piece hasn't changed since${s.notes.length ? `, but ${s.notes.join(" and ")}` : ""}.${see}`, "", ...said];
  // An edit that's the same as before has nothing to show, unless that's all there is.
  const news = s.fresh.filter((f) => !f.same && (f.lines || f.unit.kind !== "edit")), listed = news.length || s.taken ? news : s.fresh;
  const block = (xs: { path: string; at: number; text: string }[]) => xs.map((b, i) => `${i ? "\n" : ""}${utf8(b.path)}:${b.at}\n${b.text.replace(/\n+$/, "")}`).join("\n").split("\n").map(visible), away = s.taken ? block(s.taken) : [];
  const text = !listed.length ? [] : listed.map((f, i) => (f.on && listed[i - 1]?.unit.path === f.unit.path ? "" : `${i ? "\n" : ""}${utf8(f.unit.path)}:${f.at}\n`) + f.text.replace(/\n+$/, "")).join("\n").split("\n").map(visible), cut = text.length + away.length > max;
  const mark = (ls: string[]) => "`".repeat(Math.max(3, ...(ls.join("\n").match(/`+/g) ?? []).map((t) => t.length + 1))), fence = mark(text);
  const side = block(s.beside ?? []), room = !cut && text.length + away.length + side.length <= max;
  const tail = !s.beside?.length ? [] : room ? [`**From the base branch, not this PR.** The new lines share a name with ${count(s.beside.reduce((a, b) => a + b.lines, 0))} that came in with it, shown here to help you read them:`, "", mark(side) + "diff", ...side, mark(side), ""] : [`The new lines share a name with lines the base branch changed, which aren't shown: ${s.beside.map((b) => `${codeName(b.path)} near line ${b.at}`).join(", ")}.`, ""];
  return [`🔁 **Changed since ${s.asked ? `${who} asked for changes` : "it was approved"}: ${!unread(s) && s.fresh.some((f) => f.mode) ? "no new lines, but what kind of file it is" : !unread(s) && s.taken && !news.length ? "something was taken out" : !unread(s) ? "a file that can't be shown as lines, so open it to compare" : `${count(unread(s))} to read`}**`, "", ...said, ...(s.base?.length ? [`Left out, because they only came from the base branch: ${s.base.map((b) => `${count(b.lines)} in ${codeName(b.path)} (near line ${b.at.slice(0, 6).join(", ")}${b.at.length > 6 ? " and more" : ""})`).join("; ")}.`, ""] : []),
    ...(s.afresh?.length ? [`A lot of what was read in ${s.afresh.map(codeName).join(", ")} has been changed or taken out, so this shows what the PR does there now.`, ""] : []),
    ...(s.clash?.length ? [`The base branch changed the same place in ${s.clash.map(codeName).join(", ")}, and the author chose what to keep. So this shows everything the PR does there now, not only what's new.`, ""] : []),
    ...(cut ? [`⚠️ **${max ? "This isn't all of it" : "The new lines don't fit here"}.** ${rest}`, ""] : []), ...(max && text.length ? [fence + "diff", ...text.slice(0, max), fence, ""] : []),
    ...(max > text.length && away.length ? ["**Taken out of the PR since it was read:**", "", mark(away) + "diff", ...away.slice(0, max - text.length), mark(away), ""] : []), ...(max ? tail : [])];
}
