#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { main as actionMain, planComment } from "./action.ts";
import { git } from "./git.ts";
import { spent } from "./plan.ts";
import { analyze, fetchPr, parsePr } from "./report.ts";
import { approve, load, save, snapshot } from "./review.ts";
import type { Config } from "./risk.ts";
import { DATA, need } from "./setup.ts";
import { hub, look } from "./watch.ts";

const USAGE = `tranche <github PR link>
tranche --repo <path> --base <ref> --head <branch>
tranche approve <github PR link> <piece numbers>
tranche share <github PR link>   comment the split on the PR, so your team can approve it there
tranche approve --repo <path> --head <branch> <piece numbers>

tranche watch <owner/repo>       do both by itself for big PRs you open or are asked to review

  --min-lines 300       for watch: skip smaller PRs
  --version
  --replan              ask Claude for a new split (approvals are kept)
  --check "<command>"   run this in a checkout of every step (runs the PR's code on your machine)
Only share and watch post anything to GitHub.`;
const log = (s: string) => console.error("  " + s);
/** Approvals live here, on this machine only. */
const reviewFile = (key: string) => join(DATA, "reviews", key.replace(/[^\w.-]/g, "_") + ".json");
const prKey = (url: string) => parsePr(url).slice(1).join("__").toLowerCase();
const localKey = (repo: string, head: string) => `local__${basename(resolve(repo))}__${createHash("sha256").update(`${resolve(repo)}\0${head}`).digest("hex").slice(0, 12)}`;

const gh = (args: string[], input?: string) => execFileSync("gh", ["api", ...args], { input, stdio: ["pipe", "pipe", "pipe"] }).toString().trim();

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

async function watch(repo: string, minLines: number) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !(minLines > 0)) throw new Error("Tell it which repo to watch: tranche watch owner/repo");
  need(["git", "gh", "claude"]); needSetup(repo);
  const h = hub(repo), seen = new Set<string>();
  log(`watching ${repo} for PRs of ${minLines}+ lines that ${h.me} opened or was asked to review. Press Ctrl+C to stop.`);
  for (;;) {
    try {
      await look(h, seen, minLines, async (n) => {
        const url = `https://github.com/${repo}/pull/${n}`, src = fetchPr(url);
        const { c, plan } = await analyze(src, { url, log });
        save(reviewFile(prKey(url)), snapshot(c, plan.pieces));
        log(`#${n}: ${plan.pieces.length} pieces, shared at ${share(url)}`);
      }, log);
    } catch (e) { log(`couldn't check GitHub, trying again in a minute: ${String((e as Error).message).split("\n")[0]}`); }
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

async function main() {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { repo: { type: "string" }, base: { type: "string" }, head: { type: "string" }, check: { type: "string" }, replan: { type: "boolean" }, version: { type: "boolean" }, "min-lines": { type: "string" }, help: { type: "boolean" } } });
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
  if (positionals[0] === "share") return console.log(`Shared: ${share(positionals[1] ?? "")}`);
  if (positionals[0] === "watch") return watch(positionals[1] ?? "", Number(v["min-lines"] ?? 300));
  if (positionals[0] === "github-action") return actionMain();
  if (positionals[0]) parsePr(positionals[0]);
  need(positionals[0] ? ["git", "gh"] : ["git"]);
  const t0 = Date.now();
  log("reading the change");
  const src = positionals[0] ? fetchPr(positionals[0]) : (() => {
    const head = git(v.repo!, ["rev-parse", `${v.head}^{commit}`]).trim();
    return { repo: v.repo!, base: git(v.repo!, ["merge-base", v.base!, head]).trim(), head, title: git(v.repo!, ["log", "-1", "--format=%s", head]).trim(), label: "local-" + head.slice(0, 8) };
  })();
  const saved = reviewFile(positionals[0] ? prKey(positionals[0]) : localKey(v.repo!, v.head!)), before = load(saved), approvals = before?.approvals ?? [];
  const cfgPath = join(process.cwd(), "tranche.json");
  const cfg: Config = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")) : {};
  const { c, plan, rows, md } = await analyze(src, { url: positionals[0], before, reuse: approvals.length > 0 && !v.replan, check: v.check, cfg, log });
  mkdirSync(join(DATA, "reports"), { recursive: true });
  const file = join(DATA, "reports", src.label);
  writeFileSync(file + ".md", md);
  writeFileSync(file + ".json", JSON.stringify({ source: src, attempts: plan.attempts, merged: plan.merged, seconds: (Date.now() - t0) / 1000, pieces: rows }, null, 2));
  // Keep this version so a later push can be compared with it, even after a force-push.
  git(c.repo, ["update-ref", `refs/tranche/seen/${c.head}`, c.head]);
  save(saved, snapshot(c, plan.pieces, approvals));
  console.log(md);
  log(`to approve pieces: tranche approve ${positionals[0] ?? `--repo ${v.repo} --head ${v.head}`} 1 2`);
  log(`${plan.attempts} planning attempt(s), ${Math.round((Date.now() - t0) / 1000)}s${spent.usd ? `, about $${spent.usd.toFixed(2)} at API prices` : ""}. Saved ${file}.md; branches are in ${c.repo}`);
}
main().catch((e) => { console.error("tranche: " + (e as Error).message); process.exitCode = 1; });
