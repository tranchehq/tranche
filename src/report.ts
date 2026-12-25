import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { basicCheckLines } from "./check.ts";
import { git, latin1, utf8 } from "./git.ts";
import { generatedFiles, movedLines } from "./kinds.ts";
import { prepare } from "./langs.ts";
import { askClaude, makePlan, settle, type Ask } from "./plan.ts";
import { describe, regroup, statuses, type Review } from "./review.ts";
import { isTest, judge, owners, type Config, type Level } from "./risk.ts";
import { DATA, need } from "./setup.ts";
import { readChange } from "./units.ts";

export type Source = { repo: string; base: string; head: string; title: string; label: string };
export const BADGE: Record<Level, string> = { cleared: "🟢 Cleared", quick: "🟢 Quick look", normal: "🟡 Normal review", careful: "🔴 Careful review" };
export const parsePr = (url: string) => { const m = url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/); if (!m) throw new Error("that isn't a GitHub pull request link. Run tranche --help to see how to use it."); return m; };

export function fetchPr(url: string): Source {
  const m = parsePr(url);
  const [, owner, name, num] = m, slug = `${owner}/${name}`;
  const api = (p: string, jq: string) => {
    try { return execFileSync("gh", ["api", p, "--jq", jq], { maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] }).toString().trim(); }
    catch (e) {
      const why = String((e as { stderr?: Buffer }).stderr ?? e).trim();
      throw new Error(/HTTP 404/.test(why) ? `can't find ${url}. If it's private, check that your GitHub login can open it: gh auth status` : `GitHub said: ${why}`);
    }
  };
  const pr = JSON.parse(api(`repos/${slug}/pulls/${num}`, "{title, base: .base.sha, head: .head.sha}"));
  const base = api(`repos/${slug}/compare/${pr.base}...${pr.head}`, ".merge_base_commit.sha");
  const repo = join(DATA, "repos", `${owner}__${name}.git`);
  if (!existsSync(repo)) {
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q", "--bare"]);
    git(repo, ["remote", "add", "origin", `https://github.com/${slug}`]);
  }
  git(repo, ["fetch", "-q", "--depth=1", "--filter=blob:none", "--no-tags", "origin", base, pr.head]);
  return { repo, base, head: pr.head as string, title: pr.title as string, label: `${name}-${num}` };
}

export function reviewSummary({ pieces, gone }: ReturnType<typeof statuses>): string[] {
  const n = (s: string) => pieces.filter((p) => p.state === s).length, read = pieces.flatMap((p) => p.fresh).reduce((a, f) => a + f.lines, 0);
  return [
    `**Your review: ✅ ${n("approved")} still approved · 🟠 ${n("recheck")} to check again · 🔁 ${n("changed")} changed (${read} lines) · ⚪ ${n("unreviewed")} not reviewed**`, "",
    ...(gone.length ? [`⚠️ Edits you approved are no longer in the PR: ${gone.map((p) => `\`${utf8(p)}\``).join(", ")}`, ""] : []),
  ];
}

export type Options = { url?: string; before?: Review; reuse?: boolean; check?: string; cfg?: Config; ask?: Ask; log?: (s: string) => void };

/** Splits the change, or keeps the split already under review, and works out what to say about each piece. */
export async function analyze(src: Source, { url, before, reuse, check: check_, cfg = {}, ask = askClaude, log = () => {} }: Options) {
  const c = readChange(src.repo, src.base, src.head);
  if (!c.units.length) throw new Error("This PR changes nothing.");
  const size = (us: typeof c.units) => ({ add: us.reduce((a, u) => a + u.added, 0), del: us.reduce((a, u) => a + u.removed, 0) });
  const all = size(c.units), generated = generatedFiles(c), approvals = before?.approvals ?? [];
  log(`${c.files.length} files, ${c.units.length} separate edits, +${all.add} -${all.del}; planning`);
  need([...(reuse || ask !== askClaude ? [] : ["claude" as const]), ...(c.files.some((f) => f.path.endsWith(".py")) ? ["python3" as const] : [])]);
  await prepare(c.files.flatMap((f) => [f.path, f.oldPath ?? f.path]));
  const plan = reuse && before ? settle(c, regroup(c, before), 0) : await makePlan(c, src.title, ask, log, generated);

  const headTree = git(c.repo, ["rev-parse", `${c.head}^{tree}`]).trim();
  if (plan.steps.at(-1)!.tree !== headTree) throw new Error("The pieces do not add up to the original PR, so nothing was created.");

  const review = approvals.length ? statuses(c, plan.pieces, plan.steps.at(-1)!.contents, approvals) : undefined;

  let rules = "";
  for (const p of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) { try { rules = utf8(git(c.repo, ["show", `${c.base}:${p}`])); break; } catch { /* try the next place */ } }

  const empty = { tree: "", contents: new Map(c.files.flatMap((f): [string, string | null][] => [[f.path, f.status === "A" || f.status === "R" || f.status === "C" ? null : c.blob(f.oldSha)], ...(f.status === "R" ? [[f.oldPath!, c.blob(f.oldSha)] as [string, string]] : [])])) };
  let parent = c.base;
  const rows = plan.pieces.map((p, i) => {
    const us = c.units.filter((u) => p.units.includes(u.id)), paths = [...new Set(us.map((u) => u.path))];
    const verdict = judge(i ? plan.steps[i - 1] : empty, plan.steps[i], p, { units: us, generated, cfg });
    const total = size(us), gen = size(us.filter((u) => generated.has(u.path)));
    const moved = movedLines(us.filter((u) => !generated.has(u.path))).lines;
    parent = git(c.repo, ["commit-tree", plan.steps[i].tree, "-p", parent], latin1(`${p.title}\n\n${p.purpose}\n`)).trim();
    const branch = `tranche/${src.label}/${i + 1}`;
    git(c.repo, ["update-ref", `refs/heads/${branch}`, parent]);
    const tally = new Map<string, number>();
    for (const u of us) for (const o of owners(rules, u.path)) tally.set(o, (tally.get(o) ?? 0) + u.added + u.removed);
    let check: string | undefined;
    if (check_) {
      const dir = join(mkdtempSync(join(tmpdir(), "tranche-")), "step");
      git(c.repo, ["worktree", "add", "-q", "--detach", dir, parent]);
      try { check = spawnSync(check_, { cwd: dir, shell: true, stdio: "ignore", timeout: 900_000 }).status === 0 ? "passed" : "FAILED"; }
      finally { git(c.repo, ["worktree", "remove", "--force", dir]); }
    }
    return { ...p, ...verdict, review: review?.pieces[i], ...total, generated: gen.add + gen.del, moved, tests: size(us.filter((u) => isTest(u.path) && !generated.has(u.path))), toReview: total.add + total.del - gen.add - gen.del - 2 * moved, paths, branch, commit: parent, check, owners: [...tally].sort((a, b) => b[1] - a[1]).map(([o]) => o) };
  });

  const md = [
    `# ${src.title}`, "", `${url ?? src.repo}`, "", `**+${all.add} -${all.del} in ${c.files.length} files → ${rows.length} piece${rows.length > 1 ? "s" : ""}**`, "",
    ...(review ? reviewSummary(review) : []),
    ...rows.flatMap((r, i) => [
      `## ${i + 1}. ${r.title}`, "", `${BADGE[r.level]} · **${r.toReview} lines to review**${r.tests.add + r.tests.del ? `, ${r.tests.add + r.tests.del >= r.toReview ? "all" : r.tests.add + r.tests.del} in tests` : ""}${r.moved ? `, ${r.moved} moved unchanged` : ""}${r.generated ? `, ${r.generated} generated` : ""} · ${r.paths.length} file${r.paths.length > 1 ? "s" : ""} · ${r.owners.length ? r.owners.join(", ") : "no listed owner"}${r.check ? ` · check ${r.check}` : ""}`, "",
      ...(r.review ? describe(r.review) : []), r.purpose, "", `**Review:** ${r.why}`, "", ...r.paths.map((p) => `- \`${p}\``), "", `Branch: \`${r.branch}\``, "",
    ]),
    "## Checks", "",
    `- ✅ All ${c.units.length} edits are used exactly once, and the last step is byte-for-byte the original PR (tree \`${headTree.slice(0, 12)}\`).`,
    ...basicCheckLines(c.files.map((f) => f.path), plan.steps.at(-1)!.contents),
    check_ ? `- ${rows.every((r) => r.check === "passed") ? "✅" : "❌"} \`${check_}\` on every step.` : "- ⚪ The project's own tests were not run.",
    ...(plan.merged ? [`- ⚠️ ${plan.merged} pair${plan.merged > 1 ? "s" : ""} of pieces could not stand alone and were joined.`] : []), "",
  ].join("\n");
  return { c, plan, rows, review, md, all, headTree };
}
