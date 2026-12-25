import { git, utf8 } from "./git.ts";
import type { Change, Unit } from "./units.ts";

const LOCK = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|Gemfile\.lock|composer\.lock)$/;
const SNAPSHOT = /\.(snap|ambr)$|(^|\/)__snapshots__\//;
const HEADER = /@generated|code generated .{0,80}do not edit|this file (is|was) (auto-?|automatically )generated/i;

export type Generated = "lockfile" | "snapshot" | "generated";

/** Files a tool wrote. Uses the repo's own .gitattributes, then well-known names, then the file header. */
export function generatedFiles(c: Change): Map<string, Generated> {
  const out = new Map<string, Generated>(), marked = new Map<string, string>();
  try {
    const raw = git(c.repo, ["check-attr", `--source=${c.head}`, "-z", "linguist-generated", "--", ...c.files.map((f) => f.path)]).split("\0");
    for (let i = 0; i + 2 < raw.length; i += 3) marked.set(raw[i], raw[i + 2]);
  } catch { /* older git: fall back to names and headers */ }
  for (const f of c.files) {
    if (LOCK.test(f.path)) out.set(f.path, "lockfile");
    else if (SNAPSHOT.test(f.path)) out.set(f.path, "snapshot");
    else if (["set", "true"].includes(marked.get(f.path) ?? "")) out.set(f.path, "generated");
    else if (!["unset", "false"].includes(marked.get(f.path) ?? "") && f.newMode !== "160000" && f.oldMode !== "160000"
      && HEADER.test(utf8(c.blob(f.status === "D" ? f.oldSha : f.newSha)).split("\n", 6).join("\n"))) out.set(f.path, "generated");
  }
  return out;
}

const norm = (s: string) => s.trim();
const real = (s: string) => /\w/.test(s);
const IMPORT = /^(import\b|from\s+\S+\s+import\b|export\s+(\*|\{.*\})\s+from\b|use\s|#include\b)/;

export type Moved = { lines: number; rest: number };

/** Added lines that are an exact copy (ignoring indentation) of a block removed in the same piece. Blocks need 4+ real lines. */
export function movedLines(units: Unit[]): Moved {
  const side = (sign: string) => units.map((u) => u.text.split("\n").filter((l) => l.startsWith(sign)).map((l) => norm(l.slice(1))));
  const gone = side("-"), added = side("+"), used = gone.map((g) => g.map(() => false)), at = new Map<string, [number, number][]>();
  gone.forEach((g, i) => g.forEach((l, j) => { if (real(l)) at.set(l, [...(at.get(l) ?? []), [i, j]]); }));
  let moved = 0, rest = 0;
  for (const a of added) {
    for (let k = 0; k < a.length; ) {
      let best = 0, where: [number, number] = [0, 0];
      for (const [i, j] of at.get(a[k]) ?? []) {
        let n = 0;
        while (k + n < a.length && j + n < gone[i].length && !used[i][j + n] && a[k + n] === gone[i][j + n]) n++;
        if (n > best) { best = n; where = [i, j]; }
      }
      if (a.slice(k, k + best).filter(real).length >= 4) {
        for (let n = 0; n < best; n++) used[where[0]][where[1] + n] = true;
        moved += best; k += best;
      } else { if (real(a[k]) && !IMPORT.test(a[k])) rest++; k++; }
    }
  }
  gone.forEach((g, i) => g.forEach((l, j) => { if (!used[i][j] && real(l) && !IMPORT.test(l)) rest++; }));
  return { lines: moved, rest };
}
