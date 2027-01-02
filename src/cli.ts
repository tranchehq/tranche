#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { spent } from "./ai.ts";
import { choose, program, where, type Choice } from "./choice.ts";
import { main as actionMain, planComment } from "./action.ts";
import { git, latin1, readable, utf8, visible, withInput } from "./git.ts";
import { claudeFixer, fixMessage, outside, runFix, saveFix, sentBack } from "./fix.ts";
import { adviseWith, readWith } from "./plan.ts";
import { analyze, fetchPr, parsePr, repoFor } from "./report.ts";
import { alone, approve, followNames, load, save, snapshot, undo, unread, type Review } from "./review.ts";
import { readConfig } from "./risk.ts";
import { DATA, need } from "./setup.ts";
import { setUp } from "./github.ts";
import { asReview, lastApproval } from "./since.ts";
import { hub, look } from "./watch.ts";
import { quote, tool } from "./tools.ts";

const USAGE = `tranche <github PR link>
tranche since <github PR link>   what changed since you last approved it on GitHub. Nobody has to set anything up
tranche main..my-branch          a local branch, compared with main
tranche show <github PR link> <piece number>       the code in one piece
tranche approve <github PR link> <piece numbers>
tranche changes <github PR link> <piece numbers>   ask for changes, so the next push shows only what's new
tranche undo <github PR link> <piece numbers>      take back an approval or a request for changes
tranche fix <github PR link>     a message for your AI about the pieces you sent back. With --run, Claude makes the fix
tranche share <github PR link>   comment the split on the PR, so your team can approve it there
For a local branch, use main..my-branch in place of the link, or --repo <path> --base <ref> --head <branch> from another folder.

tranche setup <owner/repo>       open a PR that adds Tranche to a GitHub repository, for the whole team
tranche watch <owner/repo>       split and share big PRs by itself, when you open them or are asked to review

tranche where                    which AI your code is sent to, and what was sent

  --by <github name>    for since: compare with someone else's approval
  --note "<why>"        for changes: what needs to change
  --fix                 for changes: have Claude make the fix right away, on a branch of its own
  --min-lines 300       for setup and watch: skip smaller PRs
  --merge-check         for setup: also add a check that turns green when every piece is approved
  --ai copilot          use GitHub Copilot instead of Claude. For an open model on your computer: ollama. To split by file without any AI: none
  --deep                read every piece again to look for bugs. Finds more, and uses 3 to 5 times as much of your AI plan
  --version
  --replan              ask for a new split (approvals are kept)
  --check "<command>"   run this in a checkout of every step (runs the PR's code on your machine)
Only setup, share and watch post anything to GitHub.`;
const COMMANDS = ["since", "show", "approve", "changes", "undo", "fix", "share", "setup", "watch", "where"];
/** The commands that are about a review that was already started. */
const ON_REVIEW = ["show", "approve", "changes", "undo", "fix"];
/** One slip apart: a letter missing, added, wrong or swapped with the next. */
const close = (a: string, b: string) => {
  let i = 0, j = 0; while (i < a.length && a[i] === b[i]) i++; while (j < Math.min(a.length, b.length) - i && a.at(-1 - j) === b.at(-1 - j)) j++;
  const x = a.slice(i, a.length - j), y = b.slice(i, b.length - j); return (x.length <= 1 && y.length <= 1) || (x.length === 2 && y === x[1] + x[0]);
};
const log = (s: string) => console.error("  " + visible(s));
// Someone closed the output early, like `| head` does.
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code === "EPIPE") process.exit(0); throw e; });
/** Approvals live here, on this machine only. */
const reviewFile = (key: string) => join(DATA, "reviews", key.replace(/[^\w.-]/g, "_") + ".json");
const prKey = (url: string) => parsePr(url).slice(1).join("__").toLowerCase();
/** The real folder, so a link to it finds the same review. Reviews saved under the link by older versions are still found. */
const localKey = (repo: string, head: string) => {
  const key = (at: string) => `local__${basename(at)}__${createHash("sha256").update(`${at}\0${head}`).digest("hex").slice(0, 12)}`, real = key(realpathSync(repo)), old = key(resolve(repo));
  return !existsSync(reviewFile(real)) && existsSync(reviewFile(old)) ? old : real;
};

const gh = (args: string[], input?: string) => {
  const run = (stdin: number | "ignore") => execFileSync(tool("gh")[0], [...tool("gh")[1], "api", ...args], { stdio: [stdin, "pipe", "pipe"] }).toString().trim();
  return input === undefined ? run("ignore") : withInput(input, run);
};

/** Saves what a report showed. A run can take minutes, so decisions saved since it began are kept too. */
function remember(file: string, { c, plan, rows, approvals }: Awaited<ReturnType<typeof analyze>>, title: string, before: Review | undefined) {
  const late = alone(file, () => {
    const now = load(file)?.approvals ?? [], late = JSON.stringify(now) !== JSON.stringify(before?.approvals ?? []);
    // Keep this version so a later push can be compared with it, even after a force-push.
    for (const x of [c.head, c.base]) git(c.repo, ["update-ref", `refs/tranche/seen/${x}`, x]);
    save(file, { ...snapshot(c, plan.pieces, late ? followNames(c, { head: c.head, pieces: [], approvals: now }).approvals : approvals), title, commits: rows.map((r) => r.commit) });
    return late;
  });
  if (late) log("⚠️ you approved or sent back something while this was running. That's saved, but this report doesn't show it yet. Run it again to see it");
}

function needSetup(repo: string) {
  try { gh([`repos/${repo}/contents/.github/workflows/tranche.yml`, "--jq", ".sha"]); }
  catch { throw new Error(`${repo} isn't set up for Tranche yet, so nothing was posted. To add it: tranche setup ${repo}`); }
}

function share(url: string): string {
  const [, owner, name, num] = parsePr(url), saved = load(reviewFile(prKey(url)));
  if (!saved) throw new Error(`Split it first: tranche ${url}`);
  need(["gh"]); needSetup(`${owner}/${name}`);
  return gh([`repos/${owner}/${name}/issues/${num}/comments`, "--input", "-", "--jq", ".html_url"], JSON.stringify({ body: planComment(saved) }));
}

/** Has Claude fix what was sent back, then shows only what it changed. */
async function fix(repo: string, r: Review, link: string | undefined, name: string, title: string, numbers: number[], to: Choice, again: string) {
  if (to.ai !== "claude") throw new Error(`only Claude can make the fix by itself for now. To get a message you can give any AI, run: tranche fix ${again}`);
  need(["claude"]);
  const whole = sentBack(repo, r, numbers), told = whole.sent.map((p) => p.number).join(", ");
  const who = Object.fromEntries([["name", "NAME"], ["email", "EMAIL"]].flatMap(([k, K]) => { try { const x = utf8(git(repo, ["config", `user.${k}`]).trim()); return x ? [[`GIT_AUTHOR_${K}`, x], [`GIT_COMMITTER_${K}`, x]] : []; } catch { return []; } }));
  log(`Claude is fixing piece ${told} on a copy of the code. It can't run anything or push`);
  const { commit, said } = await runFix(repo, r.head, fixMessage(title, whole.sent), `Address review: ${whole.sent[0].said[0].split("\n")[0].slice(0, 60)}\n`, claudeFixer({ ...to, about: name }), who);
  console.log(`Claude says:\n${said.replace(/^/gm, "  ")}\n`);
  if (!commit) { process.exitCode = 1; return console.log("It changed nothing, so there is nothing to review."); }
  const branch = saveFix(repo, name, commit), extra = outside(repo, r.head, commit, whole);
  console.log(readable(repo, r.head, commit));
  const list = (small: boolean) => extra.filter((x) => x.small === small).map((x) => `\n  - ${x.text}`).join("");
  if (list(false)) console.log(`⚠️ It also changed code you didn't send back:${list(false)}`);
  if (list(true)) console.log(`ℹ️ It also added tests or a few lines nearby, without removing anything:${list(true)}`);
  if (!extra.length) console.log("✅ It only changed code in the pieces you sent back.");
  console.log(`⚪ Nothing was run or tested${spent.usd ? `. About $${spent.usd.toFixed(2)} at API prices` : ""}.\n`);
  if (link) {
    const [, owner, repoName, num] = parsePr(link), here = `It's on the branch ${branch} in ${repo}.`;
    let at: { ref: string; full: string | null };
    try { at = JSON.parse(gh([`repos/${owner}/${repoName}/pulls/${num}`, "--jq", "{ref: .head.ref, full: .head.repo.full_name}"])); }
    catch (e) { return console.log(`${here} Nothing was pushed. GitHub couldn't say where the PR comes from, so push it there yourself: ${visible(String((e as { stderr?: Buffer }).stderr || (e as Error).message).trim().split("\n")[0])}`); }
    if (!at.full) return console.log(`${here} The PR's own repository is gone, so it can't be added there.`);
    if (visible(at.ref) !== at.ref) return console.log(`${here} Nothing was pushed. The PR's branch has hidden characters in its name: ${visible(at.ref)}`);
    console.log(`Nothing was pushed. If it looks right, this adds it to the PR:\n  git -C ${quote(repo)} push https://github.com/${at.full} ${quote(`${branch}:refs/heads/${at.ref}`)}`);
  } else console.log(`It's on the branch ${branch}, and your own branch hasn't changed. If it looks right, switch to your branch and run:\n  git merge --ff-only ${quote(branch)}`);
  console.log(`Then see what's left to review: tranche ${again}`);
}

async function watch(repo: string, minLines: number, to: Choice, deep: boolean) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !(minLines > 0)) throw new Error("Tell it which repo to watch: tranche watch owner/repo");
  need(["git", "gh", ...program(to)]); needSetup(repo);
  const h = hub(repo), seen = new Set<string>();
  log(`watching ${repo} for PRs of ${minLines}+ lines that ${h.me} opened or was asked to review. Press Ctrl+C to stop.`);
  for (;;) {
    try {
      await look(h, seen, minLines, async (n) => {
        const url = `https://github.com/${repo}/pull/${n}`, src = fetchPr(url), file = reviewFile(prKey(url)), before = load(file);
        // Someone may have started reviewing it here already.
        const done = await analyze(src, { url, before, reuse: !!before, to, read: deep ? readWith({ ...to, about: src.label }) : undefined, log });
        remember(file, done, src.title, before);
        log(`#${n}: ${done.plan.pieces.length} pieces, shared at ${share(url)}`);
      }, log);
    } catch (e) { log(`couldn't check GitHub, trying again in a minute: ${String((e as Error).message).split("\n")[0]}`); }
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

async function main() {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { repo: { type: "string" }, base: { type: "string" }, head: { type: "string" }, check: { type: "string" }, replan: { type: "boolean" }, deep: { type: "boolean" }, run: { type: "boolean" }, fix: { type: "boolean" }, version: { type: "boolean" }, "min-lines": { type: "string" }, "merge-check": { type: "boolean" }, note: { type: "string" }, by: { type: "string" }, ai: { type: "string" }, help: { type: "boolean" } } });
  // main..my-branch, in the repository this is run from.
  const at = ON_REVIEW.includes(positionals[0]) ? 1 : 0, range = positionals[at]?.includes("://") ? null : positionals[at]?.match(/^([^.\s]\S*?)\.\.\.?([^.\s]\S*)$/);
  if (range || v.repo) need(["git"]);
  if (range && !v.repo) {
    try { v.repo = utf8(git(".", ["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, "")); } catch { throw new Error("run this inside the repository that has the branch."); }
    [, v.base, v.head] = range;
    positionals.splice(at, 1);
  }
  // HEAD is whichever branch is checked out, and each branch has a review of its own.
  if (v.repo && v.head === "HEAD") try { v.head = utf8(git(v.repo, ["symbolic-ref", "-q", "--short", "HEAD"]).trim()); } catch { /* no branch is checked out */ }
  if (v.version) return console.log(JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")).version);
  if (v.help || (!positionals[0] && !(v.repo && v.base && v.head))) return console.log(USAGE);
  const since = positionals[0] === "since";
  if (v.by !== undefined && !since) throw new Error("--by only works with since, like: tranche since <github PR link> --by their-github-name");
  if (since) {
    positionals.shift();
    if (!positionals[0]) throw new Error("which pull request? For example: tranche since https://github.com/owner/repo/pull/123");
    parsePr(positionals[0]);
    if (v.replan || v.deep) throw new Error(`--${v.deep ? "deep" : "replan"} doesn't work with since. To split the PR: tranche ${positionals[0]}`);
  }
  // Comparing needs no AI. With one, it says what to check in what's new.
  const to = choose(since ? v.ai ?? "none" : v.ai);
  if (v.deep && to.ai === "none") throw new Error("--deep has an AI look for bugs, so it can't be used with --ai none.");
  if (positionals[0] === "where") return console.log(where(to));
  if (v.repo) try { git(v.repo, ["rev-parse", "--git-dir"]); } catch { throw new Error(existsSync(v.repo) ? `${v.repo} isn't a Git repository.` : `there's no folder at ${v.repo}. Check the path after --repo.`); }
  // Git gives and takes paths from the folder it's run in, so a folder inside the repository would leave out everything around it.
  if (v.repo) try { if (git(v.repo, ["rev-parse", "--show-prefix"]).trim()) v.repo = utf8(git(v.repo, ["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, "")); } catch { /* a repository with no files checked out */ }
  if (ON_REVIEW.includes(positionals[0])) {
    const doing = positionals[0];
    const link = v.repo ? undefined : positionals[1], numbers = positionals.slice(link ? 2 : 1).flatMap((n) => n.split(",").filter(Boolean)).flatMap((n) => {
      const [, a, b] = n.match(/^(\d{1,3})(?:-(\d{1,3}))?$/) ?? []; if (!a || (b && +b < +a)) throw new Error(`"${n}" isn't a piece number. Write them like this: tranche ${doing} ${link ?? range?.[0] ?? "..."} 1 3, or 1-3 for all from 1 to 3.`);
      return Array.from({ length: +(b ?? a) - +a + 1 }, (_, i) => +a + i);
    });
    if (!link && !(v.repo && v.head)) throw new Error(`which pull request? For example: tranche ${doing} https://github.com/owner/repo/pull/123${doing === "fix" ? "" : " 1"}`);
    if (v.note !== undefined && doing !== "changes") throw new Error(`--note only works when you ask for changes, so nothing was saved. To send it back: tranche changes ${link ?? range?.[0] ?? "..."} ${numbers[0] ?? 1} --note "..."`);
    if (v.fix && doing !== "changes") throw new Error(`--fix only works when you ask for changes, so nothing was saved.${doing === "fix" ? " To have Claude make the fix, use --run." : ""}`);
    if (v.run && doing !== "fix") throw new Error(`--run only works with fix, so nothing was saved.${doing === "changes" ? " To have Claude make the fix right away, use --fix." : ""}`);
    if ((v.note?.length ?? 0) > 5000) throw new Error("--note can have up to 5,000 characters, so nothing was saved.");
    const file = reviewFile(link ? prKey(link) : localKey(v.repo!, v.head!)), saved = load(file);
    const where = link ? repoFor(link) : v.repo!, again = link ?? (range ? `${quote(v.base!)}..${quote(v.head!)}` : `--repo ${quote(v.repo!)} --base <branch> --head ${quote(v.head!)}`);
    const name = (link ? parsePr(link).slice(2).join("-") : v.head!).replace(/[^\w-]+/g, "-");
    if (!saved) throw new Error(`split it into pieces first: tranche ${again}`);
    if (doing === "fix" || (doing === "changes" && v.fix)) {
      if (!link && git(where, ["rev-parse", `${v.head}^{commit}`]).trim() !== saved.head) throw new Error(`${v.head} has changed since the last report. Look at it again first: tranche ${again}`);
    }
    const title = saved.title ?? link ?? v.head!;
    if (doing === "fix") {
      if (v.run) return fix(where, saved, link, name, title, numbers, to, again);
      console.log(visible(fixMessage(title, sentBack(where, saved, numbers).sent)));
      return log(`give that to the AI that wrote the code. Or have Claude make the fix: tranche fix ${again} --run`);
    }
    if (doing === "show") {
      const n = numbers[0], commit = saved.commits?.[n - 1];
      if (numbers.length !== 1 || !commit) throw new Error(saved.commits ? `Choose one piece from 1 to ${saved.commits.length}.` : "Make the report again first, then try this.");
      // Escape codes in the code itself could repaint the terminal, so they're shown as symbols.
      const color = process.stdout.isTTY && !process.env.NO_COLOR, paint = (l: string) => (/^(\+\+\+|---|diff |index )/.test(l) ? `\x1b[1m${l}\x1b[m` : l[0] === "+" ? `\x1b[32m${l}\x1b[m` : l[0] === "-" ? `\x1b[31m${l}\x1b[m` : l.startsWith("@@") ? `\x1b[36m${l}\x1b[m` : l);
      const code = readable(where, `${commit}^`, commit), shown = color ? code.split("\n").map(paint).join("\n") : code;
      if (!process.stdout.isTTY) return void process.stdout.write(shown);
      const id = git(where, ["hash-object", "-w", "--stdin"], latin1(shown)).trim();
      process.exitCode = spawnSync(tool("git")[0], ["-C", where, "-p", "cat-file", "blob", id], { stdio: "inherit" }).status ?? 1;
      return;
    }
    let by = "you"; try { by = execFileSync(tool("git")[0], ["config", "user.name"]).toString().trim() || by; } catch { /* no name set */ }
    if (v.fix && doing === "changes" && !v.note?.trim()) throw new Error("say what's wrong, using --note.");
    /** Decides about the newest saved version, in case another command saved something since this one started. */
    const change = <T,>(how: (r: Review) => { review: Review; out: T }): T => alone(file, () => {
      const r = load(file);
      if (!r || r.head !== saved.head || r.pieces.length !== saved.pieces.length || r.pieces.some((p, i) => p.title !== saved.pieces[i].title)) throw new Error(`the report was made again just now, so nothing was saved. Look at it first: tranche ${again}`);
      const { review, out } = how(r); save(file, review); return out;
    });
    if (doing === "undo") {
      const found = change((r) => { const { review, found } = undo(r, numbers); return { review, out: found }; });
      return console.log(found.length ? `Took back what was decided about ${found.map((n) => `${n}. ${visible(saved.pieces[n - 1].title)}`).join("; ")}. ${found.length > 1 ? "They count" : "It counts"} as not reviewed now.` : "Nothing was decided about that yet, so there's nothing to take back.");
    }
    const marked = change((r) => { const review = approve(r, numbers, by, new Date().toISOString(), doing === "changes" ? (v.note ?? "").trim() : undefined); return { review, out: review }; });
    // The mark is for the version that was read, so say so if there's a newer one.
    let latest = ""; try { latest = link ? gh([`repos/${parsePr(link)[1]}/${parsePr(link)[2]}/pulls/${parsePr(link)[3]}`, "--jq", ".head.sha"]) : git(where, ["rev-parse", `${v.head}^{commit}`]).trim(); } catch { /* offline, or the branch is gone */ }
    if (/^[0-9a-f]{40}$/.test(latest) && latest !== saved.head) log(`⚠️ There are newer commits (${latest.slice(0, 8)}). This marks the version you split, ${saved.head.slice(0, 8)}. To see what's new: tranche ${again}`);
    if (doing === "changes" && v.fix) return fix(where, marked, link, name, title, numbers, to, again);
    return console.log(`${doing === "changes" ? "Asked for changes in" : "Approved"} ${[...new Set(numbers)].map((n) => `${n}. ${visible(saved.pieces[n - 1].title)}`).join("; ")} (as of ${saved.head.slice(0, 8)}). Saved on this computer only; nothing was posted to GitHub.`);
  }
  if (positionals[0] === "share" && !positionals[1]) throw new Error("which pull request? For example: tranche share https://github.com/owner/repo/pull/123");
  if (positionals[0] === "share") return console.log(`Shared: ${share(positionals[1] ?? "")}`);
  if (positionals[0] === "setup") {
    need(["gh"]);
    const { url, isNew } = setUp(positionals[1] ?? "", { minLines: Number(v["min-lines"] ?? 300), mergeCheck: !!v["merge-check"] }, gh);
    if (!isNew) return console.log(`${url.includes("/pull/") ? "There's already an open PR that adds it" : "Tranche is already set up there"}, so nothing was changed: ${url}`);
    return console.log(`Opened a PR that adds Tranche: ${url}\nMerge it, and Tranche starts on the next big PR.${v["merge-check"] ? "\nTo block merging, also require the check in the repository's settings: https://github.com/tranchehq/tranche/blob/main/docs/github.md#block-merging-until-every-piece-is-approved" : ""}`);
  }
  if (positionals[0] === "watch") return watch(positionals[1] ?? "", Number(v["min-lines"] ?? 300), to, !!v.deep);
  if (positionals[0] === "github-action") return actionMain();
  if (/^[a-z][a-z-]*$/i.test(positionals[0] ?? "")) {
    const near = COMMANDS.find((c) => close(c, positionals[0].toLowerCase()));
    throw new Error(`there's no command "${positionals[0]}".${near ? ` Did you mean: tranche ${near}` : " To see them all: tranche --help"}`);
  }
  if (positionals[0]) parsePr(positionals[0]);
  const saved = reviewFile(positionals[0] ? prKey(positionals[0]) : localKey(v.repo!, v.head!)), first = load(saved), own = first?.approvals ?? [];
  let before = first, approvals = own, told = "";
  if (since && own.length && !v.by) throw new Error(`you've already approved or sent back parts of this PR in Tranche, which is more exact. To see what's new: tranche ${positionals[0]}`);
  const cfgPath = join(process.cwd(), "tranche.json"), cfg = existsSync(cfgPath) ? readConfig(readFileSync(cfgPath, "utf8")) : {};
  // Everything that's missing is said at once, before a long download.
  need([...(positionals[0] ? ["git", "gh"] as const : ["git"] as const), ...(!v.replan && (since || approvals.length || (v.deep && before)) ? [] : program(to))]);
  const t0 = Date.now();
  log("reading the change");
  const src = positionals[0] ? fetchPr(positionals[0]) : (() => {
    const head = ((): string => { try { return git(v.repo!, ["rev-parse", "--verify", `${v.head}^{commit}`]).trim(); } catch { throw new Error(`there's no branch or commit called ${v.head} here.`); } })();
    const base = ((): string => {
      try { git(v.repo!, ["rev-parse", "--verify", `${v.base}^{commit}`]); } catch { throw new Error(`there's no branch or commit called ${v.base} here.`); }
      try { return git(v.repo!, ["merge-base", v.base!, head]).trim(); } catch { throw new Error(`${v.base} and ${v.head} have no commit in common here. If this copy was cloned with --depth, run git fetch --unshallow first.`); }
    })(), plain = v.head!.replace(/[^\w.-]+/g, "-"), name = `local-${plain}${plain === v.head ? "" : "-" + createHash("sha256").update(v.head!).digest("hex").slice(0, 6)}`;
    if (git(v.repo!, ["for-each-ref", "refs/heads/tranche"]).split("\n").some((l) => l.endsWith("\trefs/heads/tranche"))) throw new Error("there's a branch called tranche here, so Git can't make the branches for the pieces, which are called tranche/... Rename it first: git branch -m tranche another-name");
    // The first commit says what a branch is for. The last one is often just "fix review comments".
    const title = utf8(git(v.repo!, ["log", "--reverse", "--first-parent", "--format=%s", `${base}..${head}`]).split("\n")[0]) || v.head!;
    return { repo: v.repo!, base, head, title, label: `${name}-${head.slice(0, 8)}`, from: range ? `${quote(v.base!)}..${quote(v.head!)}` : `--repo ${quote(v.repo!)} --head ${quote(v.head!)}`, replaces: new RegExp(`^tranche/${name.replaceAll(".", "\\.")}-[0-9a-f]{8}/\\d+$`) };
  })();
  if (since) {
    const [, owner, name, number] = parsePr(positionals[0]), slug = `${owner}/${name}`, a = lastApproval(gh, slug, number, v.by), day = a.when.slice(0, 10), you = v.by ? a.by : "you";
    if (a.commit === src.head) return console.log(`Nothing was pushed since ${you} approved it on ${day}${a.dropped ? ", though GitHub dropped that approval" : ""}.`);
    told = `since ${you} approved it on ${day}${a.dropped ? ", which GitHub dropped" : ""}`;
    log(`comparing with the version from ${day}, ${a.commit.slice(0, 8)}`);
    before = await asReview(gh, src.repo, slug, number, a, src.title); approvals = before.approvals;
  }
  if (!positionals[0]) try {
    // Only commits are reviewed. Someone who just edited a file would otherwise think their edit had been looked at.
    const on = utf8(git(v.repo!, ["symbolic-ref", "-q", "--short", "HEAD"]).trim()), n = on === v.head!.replace(/^refs\/heads\//, "") || v.head === "HEAD" ? git(v.repo!, ["status", "--porcelain", "-z", "--no-renames"]).split("\0").filter(Boolean).length : 0;
    if (n) log(`⚠️ ${n} file${n === 1 ? " has" : "s have"} edits that aren't committed, so they're not part of this review. Commit them first to include them`);
  } catch { /* no branch is checked out, or there are no files here */ }
  const done = await analyze(src, { url: positionals[0], before, reuse: (approvals.length > 0 || (!!v.deep && before?.head === src.head)) && !v.replan, check: v.check, cfg, to, advise: adviseWith({ ...to, about: src.label }), read: v.deep ? readWith({ ...to, about: src.label }) : undefined, log }), { c, plan, rows, md } = done;
  mkdirSync(join(DATA, "reports"), { recursive: true });
  // Two projects can have the same name.
  const file = join(DATA, "reports", positionals[0] ? parsePr(positionals[0]).slice(1).join("-") : src.label);
  writeFileSync(file + ".md", md);
  writeFileSync(file + ".json", JSON.stringify({ source: src, attempts: plan.attempts, merged: plan.merged, seconds: (Date.now() - t0) / 1000, pieces: rows }, null, 2));
  // Someone else's approval isn't kept as a decision made here.
  if (!v.by) remember(saved, done, src.title, first);
  if (rows.some((r) => r.check === "FAILED")) process.exitCode = 1;
  console.log(md);
  const what = positionals[0] ?? src.from, open = rows.flatMap((r, i) => (["approved", "waiting"].includes(r.review?.state ?? "") ? [] : [i + 1]));
  if (told) {
    // Files that are new to the PR aren't changes to a piece, but they're just as new to the reader.
    const n = rows.reduce((a, r) => a + (r.review?.state === "changed" ? unread(r.review) : r.review?.state === "unreviewed" ? r.toReview : 0), 0), all = rows.reduce((a, r) => a + r.toReview, 0), again = rows.filter((r) => r.review?.state === "recheck").length, gone = done.review?.gone ?? [];
    log(`${n} line${n === 1 ? "" : "s"} to read ${told}, out of ${all} in the PR${again ? `. ${again} piece${again === 1 ? " is" : "s are"} the same, but something ${again === 1 ? "it uses" : "they use"} changed` : ""}${gone.length ? `. ⚠️ Edits that were approved are no longer in it, in ${gone.length} file${gone.length === 1 ? "" : "s"}: ${gone.slice(0, 5).map(utf8).join(", ")}${gone.length > 5 ? " and more" : ""}` : ""}`);
  }
  if (v.by) return;
  if (open.length) log(`once you've read a piece: tranche approve ${what} ${open[0]}\n  if it isn't right:         tranche changes ${what} ${open[0]} --note "what to fix"\n  (add --fix to have Claude fix it right away)`);
  log(`${plan.attempts} planning attempt(s), ${Math.round((Date.now() - t0) / 1000)}s${spent.usd ? `, about $${spent.usd.toFixed(2)} at API prices` : ""}. Saved ${file}.md; each piece is also a branch, ${rows[0].branch.replace(/\d+$/, "")}1${rows.length > 1 ? ` to ${rows.length}` : ""}, in ${resolve(c.repo)}`);
}
main().catch((e) => { console.error("tranche: " + visible(e.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? `there's no option ${e.message.match(/'(.+?)'/)?.[1] ?? "like that"}. To see them all: tranche --help` : (e as Error).message)); process.exitCode = 1; });
