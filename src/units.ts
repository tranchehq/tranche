import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobs } from "./files.ts";
import { git, latin1, literal, utf8 } from "./git.ts";

export type Unit = {
  id: string; path: string; added: number; removed: number;
  kind: "edit" | "new" | "deleted" | "renamed" | "file";
  oldPath?: string; text: string; context?: string;
  /** More than text changed: a run permission, a link or a submodule. */ special?: boolean;
  /** Edits only: replace `oldCount` base lines at `oldStart` with head lines at `newStart`. */
  oldStart: number; oldCount: number; newStart: number; newCount: number;
};
type FileChange = { status: string; oldMode: string; newMode: string; oldSha: string; newSha: string; path: string; oldPath?: string };
export type Change = { repo: string; base: string; head: string; files: FileChange[]; units: Unit[]; blob(sha: string): string; /** Saves a text as a blob, and gives back its id. */ store(text: string): string };

/** Lines keep their terminator, so joining them gives back the exact bytes. */
export const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** The hunks of a diff. Only a line feed ends a line: a carriage return is part of it, as in files from Windows. */
export const hunksIn = (diff: string) => [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@([^\n]*)\n((?:[-+\\][^\n]*\n?)*)/gm)];
/** Added and removed lines in a piece of a diff. */
export const changedLines = (text: string) => text.split("\n").filter((l) => /^[-+]/.test(l)).length;
export const DIFF = ["-U0", "--inter-hunk-context=0", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none"];

const LINK = "120000", MODULE = "160000";
/** What a file held before the PR. A submodule has no text of its own. */
export const before = (c: Change, f: FileChange) => (f.oldMode === MODULE ? null : c.blob(f.oldSha));

/** Says so when a file with other changes can also be run now, or no longer. */
export const modeMove = (f: FileChange) => (/[MR]/.test(f.status) && f.oldMode !== f.newMode ? `its mode changed from ${f.oldMode} to ${f.newMode}` : "");

export function readChange(repo: string, base: string, head: string): Change {
  const files: FileChange[] = [];
  const raw = git(repo, ["diff", "--raw", "-z", "--no-abbrev", "--ignore-submodules=none", "-M", base, head]).split("\0");
  for (let i = 0; raw[i]; ) {
    const [oldMode, newMode, oldSha, newSha, status] = raw[i++].slice(1).split(" ");
    const oldPath = /^[RC]/.test(status) ? raw[i++] : undefined;
    files.push({ status: status[0], oldMode, newMode, oldSha, newSha, path: raw[i++], oldPath });
  }
  const cache = new Map<string, string>();
  const stored = new Map<string, string>(), store = (text: string) => { if (!stored.has(text)) stored.set(text, git(repo, ["hash-object", "-w", "--stdin"], text).trim()); return stored.get(text)!; };
  // Starting Git once for every file takes a minute when there are hundreds, so what they all need is read in one go.
  try { for (const [id, text] of blobs(repo, files.flatMap((f) => [...(f.oldMode === MODULE ? [] : [f.oldSha]), ...(f.newMode === MODULE ? [] : [f.newSha])]).filter((x) => !/^0+$/.test(x)))) if (text !== null) cache.set(id, text); } catch { /* too big for one go, so it's read file by file */ }
  /** Each file's part of the diff, in the same order as the list. A file that became a link, or the other way round, has two. */
  let parts: string[] | undefined;
  try { parts = git(repo, ["diff", ...DIFF, "-M", base, head]).split(/(?<![^\n])diff --git /).slice(1); } catch { /* the same */ }
  if (parts?.length !== files.reduce((a, f) => a + (f.status === "T" ? 2 : 1), 0)) parts = undefined;
  const blob = (sha: string) => {
    if (/^0+$/.test(sha)) return "";
    if (!cache.has(sha)) cache.set(sha, git(repo, ["cat-file", "blob", sha]));
    return cache.get(sha)!;
  };
  const units: Unit[] = [];
  for (const f of files) {
    const submodule = [f.oldMode, f.newMode].includes(MODULE);
    const paths = f.oldPath ? [f.oldPath, f.path] : [f.path];
    // A name that isn't valid text can't be passed to Git, and on a Mac Git rewrites accents written as two characters. So the contents are compared instead.
    const odd = !submodule && paths.some((p) => latin1(utf8(p).normalize("NFC")) !== p), id = (sha: string) => (/^0+$/.test(sha) ? git(repo, ["hash-object", "-w", "--stdin"], "").trim() : sha);
    const diff = (...more: string[]) => hunksIn(git(repo, ["diff", ...DIFF, ...more, ...(odd ? [id(f.oldSha), id(f.newSha)] : ["-M", base, head, "--", ...paths.map(literal)])]));
    let hunks = parts ? hunksIn(parts.splice(0, f.status === "T" ? 2 : 1).join("")) : diff();
    // A PR can add a .gitattributes that tells Git to treat code as binary, which would hide it here.
    if (!hunks.length && !submodule && f.oldSha !== f.newSha && ![f.oldSha, f.newSha].some((sha) => blob(sha).slice(0, 8000).includes("\0"))) hunks = diff("--text");
    const special = [LINK, MODULE].includes(f.newMode) || (/[MRT]/.test(f.status) && f.oldMode !== f.newMode);
    const push = (kind: Unit["kind"], hs: typeof hunks) => {
      const n = (s: string | undefined) => (s === undefined ? 1 : +s);
      units.push({
        id: `u${units.length + 1}`, path: f.path, oldPath: f.oldPath, kind, ...(special ? { special } : {}),
        added: hs.reduce((a, h) => a + n(h[4]), 0), removed: hs.reduce((a, h) => a + n(h[2]), 0),
        text: utf8(hs.map((h) => h[6]).join("...\n")) || (f.status === "M" && f.oldMode !== f.newMode && !submodule ? `(only its mode changed, from ${f.oldMode} to ${f.newMode})` : "(no text diff)"), context: modeMove(f) && hs.length ? modeMove(f) : utf8(hs[0]?.[5] ?? "").trim() || undefined,
        oldStart: +(hs[0]?.[1] ?? 0), oldCount: n(hs[0]?.[2]), newStart: +(hs[0]?.[3] ?? 0), newCount: n(hs[0]?.[4]),
      });
    };
    const editable = f.status === "M" && f.oldMode === f.newMode && !submodule && hunks.length > 0;
    if (editable) for (const h of hunks) push("edit", [h]);
    else push(({ A: "new", D: "deleted", R: "renamed" } as const)[f.status as "A"] ?? "file", hunks);
  }
  return { repo, base, head, files, units, blob, store };
}

/** Contents of an edited file with only the chosen edits applied. */
function applyEdits(c: Change, f: FileChange, chosen: Unit[]): string {
  const from = lines(c.blob(f.oldSha)), to = lines(c.blob(f.newSha)), out: string[] = [];
  let at = 0;
  for (const u of [...chosen].sort((a, b) => a.oldStart - b.oldStart || a.newStart - b.newStart)) {
    const start = u.oldCount ? u.oldStart - 1 : u.oldStart;
    // Joined first: passing every line as an argument overflows at about 120,000 lines.
    out.push(from.slice(at, start).join(""), to.slice(u.newStart - 1, u.newStart - 1 + u.newCount).join(""));
    at = start + u.oldCount;
  }
  return out.join("") + from.slice(at).join("");
}

export type Step = { tree: string; contents: Map<string, string | null> };

/** The full repository tree with only `ids` applied. `contents` covers every file the PR touches. */
export function buildStep(c: Change, ids: Set<string>): Step {
  const contents = new Map<string, string | null>(), index: string[] = [];
  const gone = "0 " + "0".repeat(c.base.length) + "\t";
  for (const f of c.files) {
    const mine = c.units.filter((u) => u.path === f.path), chosen = mine.filter((u) => ids.has(u.id));
    if (f.oldPath && f.status === "R") contents.set(f.oldPath, chosen.length ? null : before(c, f));
    if (!chosen.length) { contents.set(f.path, f.status === "M" || f.status === "D" || f.status === "T" ? before(c, f) : null); continue; }
    if (f.status === "R") index.push(gone + f.oldPath);
    if (f.status === "D") { index.push(gone + f.path); contents.set(f.path, null); continue; }
    if (mine[0].kind === "edit") {
      const text = applyEdits(c, f, chosen);
      contents.set(f.path, text);
      index.push(`${f.newMode} ${text === c.blob(f.newSha) ? f.newSha : c.store(text)}\t${f.path}`);
    } else {
      contents.set(f.path, f.newMode === MODULE ? null : c.blob(f.newSha));
      index.push(`${f.newMode} ${f.newSha}\t${f.path}`);
    }
  }
  const dir = mkdtempSync(join(tmpdir(), "tranche-"));
  try {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    git(c.repo, ["read-tree", c.base], undefined, env);
    if (index.length) git(c.repo, ["update-index", "-z", "--index-info"], index.join("\0") + "\0", env);
    return { tree: git(c.repo, ["write-tree", "--missing-ok"], undefined, env).trim(), contents };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
