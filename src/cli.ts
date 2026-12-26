#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { spent } from "./ai.ts";
import { choose, where, type Choice } from "./choice.ts";
import { main as actionMain, planComment } from "./action.ts";
import { git, utf8, withInput } from "./git.ts";
import { adviseWith } from "./plan.ts";
import { analyze, fetchPr, parsePr, repoFor } from "./report.ts";
import { approve, load, save, snapshot } from "./review.ts";
import type { Config } from "./risk.ts";
import { DATA, need } from "./setup.ts";
import { hub, look } from "./watch.ts";

const USAGE = `tranche <github PR link>
tranche main..my-branch          a local branch, compared with main
tranche show <github PR link> <piece number>       the code in one piece
tranche approve <github PR link> <piece numbers>
tranche changes <github PR link> <piece numbers>   ask for changes, so the next push shows only what's new
tranche share <github PR link>   comment the split on the PR, so your team can approve it there
For a local branch, use main..my-branch in place of the link, or --repo <path> --base <ref> --head <branch> from another folder.

tranche watch <owner/repo>       do both by itself for big PRs you open or are asked to review

tranche where                    which AI your code is sent to, and what was sent

  --note "<why>"        for changes: what needs to change
  --min-lines 300       for watch: skip smaller PRs
  --ai copilot          use GitHub Copilot instead of Claude. For an open model on your computer: ollama
  --version
  --replan              ask for a new split (approvals are kept)
  --check "<command>"   run this in a checkout of every step (runs the PR's code on your machine)
Only share and watch post anything to GitHub.`;
const quote = (s: string) => (/^[\w./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
const log = (s: string) => console.error("  " + s);
/** Approvals live here, on this machine only. */
const reviewFile = (key: string) => join(DATA, "reviews", key.replace(/[^\w.-]/g, "_") + ".json");
const prKey = (url: string) => parsePr(url).slice(1).join("__").toLowerCase();
const localKey = (repo: string, head: string) => `local__${basename(resolve(repo))}__${createHash("sha256").update(`${resolve(repo)}\0${head}`).digest("hex").slice(0, 12)}`;

const gh = (args: string[], input?: string) => {
  const run = (stdin: number | "ignore") => execFileSync("gh", ["api", ...args], { stdio: [stdin, "pipe", "pipe"] }).toString().trim();
  return input === undefined ? run("ignore") : withInput(input, run);
};

function needSetup(repo: string) {
  try { gh([`repos/${repo}/contents/.github/workflows/tranche.yml`, "--jq", ".sha"]); }
  catch { throw new Error(`${repo} isn't set up for Tranche yet, so nothing was posted. See https://github.com/tranchehq/tranche/blob/main/docs/github.md`); }
}

function share(url: string): string {
  const [, owner, name, num] = parsePr(url), saved = load(reviewFile(prKey(url)));
  if (!saved) throw new Error(`Split it first: tranche ${url}`);
  need(["gh"]); needSetup(`${owner}/${name}`);
  return gh([`repos/${owner}/${name}/issues/${num}/comments`, "--input", "-", "--jq", ".html_url"], JSON.stringify({ body: planComment(saved) }));
}

async function watch(repo: string, minLines: number, to: Choice) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !(minLines > 0)) throw new Error("Tell it which repo to watch: tranche watch owner/repo");
  need(["git", "gh", ...(to.ai === "ollama" ? [] : [to.ai])]); needSetup(repo);
  const h = hub(repo), seen = new Set<string>();
  log(`watching ${repo} for PRs of ${minLines}+ lines that ${h.me} opened or was asked to review. Press Ctrl+C to stop.`);
  for (;;) {
    try {
      await look(h, seen, minLines, async (n) => {
        const url = `https://github.com/${repo}/pull/${n}`, src = fetchPr(url);
        const { c, plan } = await analyze(src, { url, to, log });
        save(reviewFile(prKey(url)), snapshot(c, plan.pieces));
        log(`#${n}: ${plan.pieces.length} pieces, shared at ${share(url)}`);
      }, log);
    } catch (e) { log(`couldn't check GitHub, trying again in a minute: ${String((e as Error).message).split("\n")[0]}`); }
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

async function main() {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { repo: { type: "string" }, base: { type: "string" }, head: { type: "string" }, check: { type: "string" }, replan: { type: "boolean" }, version: { type: "boolean" }, "min-lines": { type: "string" }, note: { type: "string" }, ai: { type: "string" }, help: { type: "boolean" } } });
  // main..my-branch, in the repository this is run from.
  const at = ["approve", "changes", "show"].includes(positionals[0]) ? 1 : 0, range = positionals[at]?.includes("://") ? null : positionals[at]?.match(/^([^.\s]\S*?)\.\.\.?([^.\s]\S*)$/);
  if (range && !v.repo) {
    try { v.repo = git(".", ["rev-parse", "--show-toplevel"]).trim(); } catch { throw new Error("run this inside the repository that has the branch."); }
    [, v.base, v.head] = range;
    positionals.splice(at, 1);
  }
  if (v.version) return console.log(JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")).version);
  if (v.help || (!positionals[0] && !(v.repo && v.base && v.head))) return console.log(USAGE);
  const to = choose(v.ai);
  if (positionals[0] === "where") return console.log(where(to));
  if (["approve", "changes", "show"].includes(positionals[0])) {
    const doing = positionals[0];
    const link = v.repo ? undefined : positionals[1], numbers = positionals.slice(link ? 2 : 1).map(Number);
    if (!link && !(v.repo && v.head)) throw new Error(USAGE);
    const file = reviewFile(link ? prKey(link) : localKey(v.repo!, v.head!)), saved = load(file);
    if (!saved) throw new Error("Make a report for this PR first, so there is something to approve.");
    if (doing === "show") {
      const n = numbers[0], commit = saved.commits?.[n - 1];
      if (numbers.length !== 1 || !commit) throw new Error(saved.commits ? `Choose one piece from 1 to ${saved.commits.length}.` : "Make the report again first, then try this.");
      process.exitCode = spawnSync("git", ["-C", link ? repoFor(link) : v.repo!, "diff", `${commit}^`, commit], { stdio: "inherit" }).status ?? 1;
      return;
    }
    let by = "you"; try { by = execFileSync("git", ["config", "user.name"]).toString().trim() || by; } catch { /* no name set */ }
    save(file, approve(saved, numbers, by, new Date().toISOString(), doing === "changes" ? (v.note ?? "").trim().slice(0, 500) : undefined));
    return console.log(`${doing === "changes" ? "Asked for changes in" : "Approved"} ${[...new Set(numbers)].map((n) => `${n}. ${saved.pieces[n - 1].title}`).join("; ")} (as of ${saved.head.slice(0, 8)}). Saved on this computer only; nothing was posted to GitHub.`);
  }
  if (positionals[0] === "share") return console.log(`Shared: ${share(positionals[1] ?? "")}`);
  if (positionals[0] === "watch") return watch(positionals[1] ?? "", Number(v["min-lines"] ?? 300), to);
  if (positionals[0] === "github-action") return actionMain();
  if (positionals[0]) parsePr(positionals[0]);
  need(positionals[0] ? ["git", "gh"] : ["git"]);
  const t0 = Date.now();
  log("reading the change");
  const src = positionals[0] ? fetchPr(positionals[0]) : (() => {
    const head = git(v.repo!, ["rev-parse", `${v.head}^{commit}`]).trim();
    const base = git(v.repo!, ["merge-base", v.base!, head]).trim(), name = "local-" + v.head!.replace(/[^\w.-]+/g, "-");
    // The first commit says what a branch is for. The last one is often just "fix review comments".
    const title = utf8(git(v.repo!, ["log", "--reverse", "--first-parent", "--format=%s", `${base}..${head}`]).split("\n")[0]) || v.head!;
    return { repo: v.repo!, base, head, title, label: `${name}-${head.slice(0, 8)}`, from: range ? `${quote(v.base!)}..${quote(v.head!)}` : `--repo ${quote(v.repo!)} --head ${quote(v.head!)}`, replaces: new RegExp(`^tranche/${name.replaceAll(".", "\\.")}-[0-9a-f]{8}/\\d+$`) };
  })();
  const saved = reviewFile(positionals[0] ? prKey(positionals[0]) : localKey(v.repo!, v.head!)), before = load(saved), approvals = before?.approvals ?? [];
  const cfgPath = join(process.cwd(), "tranche.json");
  const cfg: Config = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")) : {};
  const { c, plan, rows, md } = await analyze(src, { url: positionals[0], before, reuse: approvals.length > 0 && !v.replan, check: v.check, cfg, to, advise: adviseWith({ ...to, about: src.label }), log });
  mkdirSync(join(DATA, "reports"), { recursive: true });
  const file = join(DATA, "reports", src.label);
  writeFileSync(file + ".md", md);
  writeFileSync(file + ".json", JSON.stringify({ source: src, attempts: plan.attempts, merged: plan.merged, seconds: (Date.now() - t0) / 1000, pieces: rows }, null, 2));
  // Keep this version so a later push can be compared with it, even after a force-push.
  git(c.repo, ["update-ref", `refs/tranche/seen/${c.head}`, c.head]);
  save(saved, { ...snapshot(c, plan.pieces, approvals), commits: rows.map((r) => r.commit) });
  console.log(md);
  const what = positionals[0] ?? src.from, open = rows.flatMap((r, i) => (["approved", "waiting"].includes(r.review?.state ?? "") ? [] : [i + 1]));
  if (open.length) log(`once you've read a piece: tranche approve ${what} ${open[0]}\n  if it isn't right:         tranche changes ${what} ${open[0]} --note "what to fix"`);
  log(`${plan.attempts} planning attempt(s), ${Math.round((Date.now() - t0) / 1000)}s${spent.usd ? `, about $${spent.usd.toFixed(2)} at API prices` : ""}. Saved ${file}.md; each piece is also a branch, ${rows[0].branch.replace(/\d+$/, "")}1${rows.length > 1 ? ` to ${rows.length}` : ""}, in ${resolve(c.repo)}`);
}
main().catch((e) => { console.error("tranche: " + (e as Error).message); process.exitCode = 1; });
