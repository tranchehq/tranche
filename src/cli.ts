#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { git, latin1, utf8 } from "./git.ts";
import { basicCheckLines } from "./check.ts";
import { generatedFiles, movedLines } from "./kinds.ts";
import { askClaude, makePlan, settle } from "./plan.ts";
import { approve, describe, load, regroup, save, snapshot, statuses } from "./review.ts";
import { isTest, judge, owners, type Config, type Level } from "./risk.ts";
import { DATA, need } from "./setup.ts";
import { readChange } from "./units.ts";

const USAGE = `tranche <github PR link>
tranche --repo <path> --base <ref> --head <branch>
tranche approve <github PR link> <piece numbers>
tranche approve --repo <path> --head <branch> <piece numbers>

  --version
  --replan              ask Claude for a new split (approvals are kept)
  --check "<command>"   run this in a checkout of every step (runs the PR's code on your machine)
Nothing is ever pushed or posted.`;
const BADGE: Record<Level, string> = { cleared: "🟢 Cleared", quick: "🟢 Quick look", normal: "🟡 Normal review", careful: "🔴 Careful review" };
const log = (s: string) => console.error("  " + s);

const parsePr = (url: string) => { const m = url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/); if (!m) throw new Error(USAGE); return m; };
/** Approvals live here, on this machine only. */
const reviewFile = (key: string) => join(DATA, "reviews", key.replace(/[^\w.-]/g, "_") + ".json");
const prKey = (url: string) => parsePr(url).slice(1).join("__").toLowerCase();
const localKey = (repo: string, head: string) => `local__${basename(resolve(repo))}__${createHash("sha256").update(`${resolve(repo)}\0${head}`).digest("hex").slice(0, 12)}`;

function fetchPr(url: string) {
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

function reviewSummary({ pieces, gone }: ReturnType<typeof statuses>): string[] {
  const n = (s: string) => pieces.filter((p) => p.state === s).length, read = pieces.flatMap((p) => p.fresh).reduce((a, f) => a + f.lines, 0);
  return [
    `**Your review: ✅ ${n("approved")} still approved · 🟠 ${n("recheck")} to check again · 🔁 ${n("changed")} changed (${read} lines) · ⚪ ${n("unreviewed")} not reviewed**`, "",
    ...(gone.length ? [`⚠️ Edits you approved are no longer in the PR: ${gone.map((p) => `\`${utf8(p)}\``).join(", ")}`, ""] : []),
  ];
}

async function main() {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { repo: { type: "string" }, base: { type: "string" }, head: { type: "string" }, check: { type: "string" }, replan: { type: "boolean" }, version: { type: "boolean" }, help: { type: "boolean" } } });
  if (v.version) return console.log(JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")).version);
  if (v.help || (!positionals[0] && !(v.repo && v.base && v.head))) return console.log(USAGE);
  if (positionals[0] === "approve") {
    const link = v.repo ? undefined : positionals[1], numbers = positionals.slice(link ? 2 : 1).map(Number);
    if (!link && !(v.repo && v.head)) throw new Error(USAGE);
    const file = reviewFile(link ? prKey(link) : localKey(v.repo!, v.head!)), saved = load(file);
    if (!saved) throw new Error("Make a report for this PR first, so there is something to approve.");
    let by = "you"; try { by = execFileSync("git", ["config", "user.name"]).toString().trim() || by; } catch { /* no name set */ }
    save(file, approve(saved, numbers, by, new Date().toISOString()));
    return console.log(`Approved ${[...new Set(numbers)].map((n) => `${n}. ${saved.pieces[n - 1].title}`).join("; ")} (as of ${saved.head.slice(0, 8)}). Saved on this computer only; nothing was posted to GitHub.`);
  }
  if (positionals[0]) parsePr(positionals[0]);
  need(positionals[0] ? ["git", "gh"] : ["git"]);
  const t0 = Date.now();
  log("reading the change");
  const src = positionals[0] ? fetchPr(positionals[0]) : (() => {
    const head = git(v.repo!, ["rev-parse", `${v.head}^{commit}`]).trim();
    return { repo: v.repo!, base: git(v.repo!, ["merge-base", v.base!, head]).trim(), head, title: git(v.repo!, ["log", "-1", "--format=%s", head]).trim(), label: "local-" + head.slice(0, 8) };
  })();
  const c = readChange(src.repo, src.base, src.head);
  if (!c.units.length) throw new Error("This PR changes nothing.");
  const size = (us: typeof c.units) => ({ add: us.reduce((a, u) => a + u.added, 0), del: us.reduce((a, u) => a + u.removed, 0) });
  const all = size(c.units);
  log(`${c.files.length} files, ${c.units.length} separate edits, +${all.add} -${all.del}; planning`);
  const generated = generatedFiles(c);
  const saved = reviewFile(positionals[0] ? prKey(positionals[0]) : localKey(v.repo!, v.head!)), before = load(saved), approvals = before?.approvals ?? [];
  const reuse = before && approvals.length && !v.replan;
  need([...(reuse ? [] : ["claude" as const]), ...(c.files.some((f) => f.path.endsWith(".py")) ? ["python3" as const] : [])]);
  const plan = reuse ? settle(c, regroup(c, before), 0) : await makePlan(c, src.title, askClaude, log, generated);

  const headTree = git(c.repo, ["rev-parse", `${c.head}^{tree}`]).trim();
  if (plan.steps.at(-1)!.tree !== headTree) throw new Error("The pieces do not add up to the original PR, so nothing was created.");

  const review = approvals.length ? statuses(c, plan.pieces, plan.steps.at(-1)!.contents, approvals) : undefined;

  const cfgPath = join(process.cwd(), "tranche.json");
  const cfg: Config = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")) : {};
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
    if (v.check) {
      const dir = join(mkdtempSync(join(tmpdir(), "tranche-")), "step");
      git(c.repo, ["worktree", "add", "-q", "--detach", dir, parent]);
      try { check = spawnSync(v.check, { cwd: dir, shell: true, stdio: "ignore", timeout: 900_000 }).status === 0 ? "passed" : "FAILED"; }
      finally { git(c.repo, ["worktree", "remove", "--force", dir]); }
    }
    return { ...p, ...verdict, review: review?.pieces[i], ...total, generated: gen.add + gen.del, moved, tests: size(us.filter((u) => isTest(u.path) && !generated.has(u.path))), toReview: total.add + total.del - gen.add - gen.del - 2 * moved, paths, branch, commit: parent, check, owners: [...tally].sort((a, b) => b[1] - a[1]).map(([o]) => o) };
  });

  const md = [
    `# ${src.title}`, "", `${positionals[0] ?? src.repo}`, "", `**+${all.add} -${all.del} in ${c.files.length} files → ${rows.length} piece${rows.length > 1 ? "s" : ""}**`, "",
    ...(review ? reviewSummary(review) : []),
    ...rows.flatMap((r, i) => [
      `## ${i + 1}. ${r.title}`, "", `${BADGE[r.level]} · **${r.toReview} lines to review**${r.tests.add + r.tests.del ? `, ${r.tests.add + r.tests.del >= r.toReview ? "all" : r.tests.add + r.tests.del} in tests` : ""}${r.moved ? `, ${r.moved} moved unchanged` : ""}${r.generated ? `, ${r.generated} generated` : ""} · ${r.paths.length} file${r.paths.length > 1 ? "s" : ""} · ${r.owners.length ? r.owners.join(", ") : "no listed owner"}${r.check ? ` · check ${r.check}` : ""}`, "",
      ...(r.review ? describe(r.review) : []), r.purpose, "", `**Review:** ${r.why}`, "", ...r.paths.map((p) => `- \`${p}\``), "", `Branch: \`${r.branch}\``, "",
    ]),
    "## Checks", "",
    `- ✅ All ${c.units.length} edits are used exactly once, and the last step is byte-for-byte the original PR (tree \`${headTree.slice(0, 12)}\`).`,
    ...basicCheckLines(c.files.map((f) => f.path)),
    v.check ? `- ${rows.every((r) => r.check === "passed") ? "✅" : "❌"} \`${v.check}\` on every step.` : "- ⚪ The project's own tests were not run.",
    ...(plan.merged ? [`- ⚠️ ${plan.merged} pair${plan.merged > 1 ? "s" : ""} of pieces could not stand alone and were joined.`] : []), "",
  ].join("\n");
  mkdirSync(join(DATA, "reports"), { recursive: true });
  const file = join(DATA, "reports", src.label);
  writeFileSync(file + ".md", md);
  writeFileSync(file + ".json", JSON.stringify({ source: src, attempts: plan.attempts, merged: plan.merged, seconds: (Date.now() - t0) / 1000, pieces: rows }, null, 2));
  // Keep this version so a later push can be compared with it, even after a force-push.
  git(c.repo, ["update-ref", `refs/tranche/seen/${c.head}`, c.head]);
  save(saved, snapshot(c, plan.pieces, approvals));
  console.log(md);
  log(`to approve pieces: tranche approve ${positionals[0] ?? `--repo ${v.repo} --head ${v.head}`} 1 2`);
  log(`${plan.attempts} planning attempt(s), ${Math.round((Date.now() - t0) / 1000)}s. Saved ${file}.md; branches are in ${c.repo}`);
}
main().catch((e) => { console.error("tranche: " + (e as Error).message); process.exitCode = 1; });
