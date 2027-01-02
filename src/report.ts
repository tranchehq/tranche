import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LABEL, program, type Choice } from "./choice.ts";
import { basicCheckLines } from "./check.ts";
import { codeName, git, latin1, utf8, visible } from "./git.ts";
import { generatedFiles, movedLines } from "./kinds.ts";
import { prepare } from "./langs.ts";
import { ADDED, advicePrompt, askFor, makePlan, readAgain, readPrompts, settle, shortened, type Advise, type Ask, type Read } from "./plan.ts";
import { advised, describe, edits, followNames, landed, outdated, regroup, rehome, statuses, unadvised, unread, UNRATED, version, type Review } from "./review.ts";
import { isTest, judge, owners, type Config, type Level } from "./risk.ts";
import { DATA, need } from "./setup.ts";
import { before as was, modeMove, readChange } from "./units.ts";
import { tool } from "./tools.ts";

export type Source = { repo: string; base: string; head: string; title: string; label: string; /** What is compared, when there's no PR link. */ from?: string; /** Branches from earlier versions, which this one replaces. */ replaces?: RegExp };
export const BADGE: Record<Level, string> = { cleared: "🟢 Cleared", quick: "🟢 Quick look", normal: "🟡 Normal review", careful: "🔴 Careful review" };
export const parsePr = (url: string) => { const m = url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/); if (!m) throw new Error("that isn't a GitHub pull request link. To review a local branch, run this in its folder: tranche main..my-branch"); return m; };

export const repoFor = (url: string) => { const [, owner, name] = parsePr(url); return join(DATA, "repos", `${owner}__${name}.git`); };

export function fetchPr(url: string): Source {
  const m = parsePr(url);
  const [, owner, name, num] = m, slug = `${owner}/${name}`;
  const api = (p: string, jq: string) => {
    try { const [cmd, first] = tool("gh"); return execFileSync(cmd, [...first, "api", p, "--jq", jq], { maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] }).toString().trim(); }
    catch (e) {
      const why = String((e as { stderr?: Buffer }).stderr ?? e).trim();
      throw new Error(/HTTP 404/.test(why) ? `can't find ${url}. If it's private, check that your GitHub login can open it: gh auth status` : `GitHub said: ${why}`);
    }
  };
  const pr = JSON.parse(api(`repos/${slug}/pulls/${num}`, "{title, base: .base.sha, head: .head.sha}"));
  const base = api(`repos/${slug}/compare/${pr.base}...${pr.head}`, ".merge_base_commit.sha");
  const repo = repoFor(url);
  if (!existsSync(repo)) {
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q", "--bare"]);
    git(repo, ["remote", "add", "origin", `https://github.com/${slug}`]);
  }
  bring(repo, base, pr.head);
  return { repo, base, head: pr.head as string, title: pr.title as string, label: `${name}-${num}` };
}

/** Downloads two versions and the files that differ between them. */
export function bring(repo: string, base: string, head: string) {
  git(repo, ["fetch", "-q", "--depth=1", "--filter=blob:none", "--no-tags", "origin", base, head]);
  // The files come one by one if left to Git. Asking for all of them at once is much faster, and it's fine if that fails.
  try {
    const want = new Set(git(repo, ["diff", "--raw", "--no-abbrev", "--no-renames", base, head]).split("\n").flatMap((l) => { const [a, b, x, y] = l.split(" "); return [...(a === ":160000" ? [] : [x]), ...(b === "160000" ? [] : [y])]; }).filter((s) => s && !/^0+$/.test(s)));
    if (want.size) git(repo, ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "-q", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "--stdin", "origin"], [...want].join("\n") + "\n");
  } catch { /* Git gets them one by one */ }
}

export function reviewSummary({ pieces, gone, dropped }: ReturnType<typeof statuses>): string[] {
  const n = (s: string) => pieces.filter((p) => p.state === s).length, read = pieces.reduce((a, p) => a + unread(p), 0);
  const asked = pieces.filter((p) => p.state === "changed" && p.asked).length;
  return [
    `**Your review: ✅ ${n("approved")} still approved · 🟠 ${n("recheck")} to check again · 🔁 ${n("changed")} changed (${read} line${read === 1 ? "" : "s"} to read${asked ? `; ${asked} piece${asked === 1 ? "" : "s"} you sent back` : ""}) · 🔴 ${n("waiting")} waiting for changes · ⚪ ${n("unreviewed")} not reviewed**`, "",
    ...(gone.length ? [`⚠️ Edits you approved are no longer in the PR: ${gone.map(codeName).join(", ")}`, ""] : []),
    ...dropped.flatMap((d) => [`ℹ️ You sent back "${d.piece}", and it's no longer in the PR: ${d.paths.map(codeName).join(", ")}`, ""]),
  ];
}

/** "piece 2" or "pieces 2, 4". */
export const some = (numbers: number[]) => `piece${numbers.length === 1 ? "" : "s"} ${numbers.join(", ")}`;

/** Removes branches Tranche made for an earlier version. Git keeps one that is checked out, and nobody else's are touched. */
function tidy(repo: string, here: string, count: number, replaces?: RegExp) {
  const mine = git(repo, ["for-each-ref", "--format=%(refname:short)%09%(authoremail)", "refs/heads/tranche/"]).split("\n").map((l) => l.split("\t")).filter(([, who]) => who === "<tranche@localhost>").map(([b]) => b);
  for (const b of mine) if (b.startsWith(here) ? Number(b.slice(here.length)) > count : replaces?.test(b)) try { git(repo, ["branch", "-D", "--", b]); } catch { /* checked out */ }
}

/** What a deep read found. `clean` makes the AI's words safe to show. */
export const bugList = ({ bugs, oldBugs }: { bugs?: string[]; oldBugs: boolean }, clean = (s: string) => s) => (bugs?.length ? [`**Possible bugs${oldBugs ? ", found before the last changes" : ""}:**`, "", ...bugs.map((b) => `- ${clean(b)}`), ""] : []);

export type Options = { url?: string; before?: Review; reuse?: boolean; check?: string; cfg?: Config; to?: Choice; /** Used in place of `to` by the tests. */ ask?: Ask; /** Writes new advice for pieces that changed. Without it, old advice is kept and marked as old. */ advise?: Advise; /** Reads each piece again, only to look for bugs. */ read?: Read; log?: (s: string) => void };

/** Splits the change, or keeps the split already under review, and works out what to say about each piece. */
export async function analyze(src: Source, { url, before: saved, reuse, check: check_, cfg = {}, to = { ai: "claude" }, ask, advise, read, log = () => {} }: Options) {
  const c = readChange(src.repo, src.base, src.head);
  if (!c.units.length) throw new Error(url || !src.from ? "This PR changes nothing." : `there's nothing to review: ${src.from} has no changes.`);
  const size = (us: typeof c.units) => ({ add: us.reduce((a, u) => a + u.added, 0), del: us.reduce((a, u) => a + u.removed, 0) });
  const before = saved && followNames(c, saved), all = size(c.units), generated = generatedFiles(c);
  log(`${c.files.length} files, ${c.units.length} separate edits, +${all.add} -${all.del}; ${reuse && before ? "keeping the pieces you know" : "planning"}`);
  need([...(reuse || ask ? [] : program(to)), ...(c.files.some((f) => f.path.endsWith(".py")) ? ["python3" as const] : [])]);
  await prepare(c.files.flatMap((f) => [f.path, f.oldPath ?? f.path]));
  const plan = reuse && before ? settle(c, regroup(c, before), 0) : await makePlan(c, src.title, ask ?? (to.ai === "none" ? undefined : askFor({ ...to, about: src.label })), log, generated);
  const approvals = rehome(c, plan.pieces, landed(c, before?.approvals ?? []));
  /** Nobody has said what to check in this one. */
  const silent = (p: { reason: string }) => !p.reason.trim() || p.reason.includes(UNRATED), quiet = plan.pieces.every(silent);

  const headTree = git(c.repo, ["rev-parse", `${c.head}^{tree}`]).trim();
  if (plan.steps.at(-1)!.tree !== headTree) throw new Error("The pieces do not add up to the original PR, so nothing was created.");

  const review = approvals.length ? statuses(c, plan.pieces, plan.steps.at(-1)!.contents, approvals) : undefined;

  // A fix for one piece can quietly change others, so say so.
  const backs = review?.pieces.flatMap((p, i) => (p.state === "changed" && p.asked && p.from ? [i] : [])) ?? [], also = new Set<number>();
  for (const i of backs) {
    let moved: Set<string>; try { moved = new Set(git(c.repo, ["diff", "--name-only", "--no-renames", "-z", review!.pieces[i].from!, c.head]).split("\0")); } catch { continue; }
    review!.pieces.forEach((p, j) => { if (!p.asked && (p.state === "changed" ? p.fresh.some((f) => moved.has(f.unit.path)) : p.state === "unreviewed" && plan.pieces[j].title.startsWith(ADDED))) also.add(j + 1); });
  }

  const extra = [...also].sort((a, b) => a - b), newLines = (i: number) => (review!.pieces[i].state === "changed" ? unread(review!.pieces[i]) : c.units.filter((u) => plan.pieces[i].units.includes(u.id) && !generated.has(u.path)).reduce((n, u) => n + u.added + u.removed, 0));
  /** Pieces nobody sent back that changed along with the ones somebody did. */
  const beyond = extra.length ? { sent: backs.map((i) => i + 1), also: extra, lines: extra.reduce((n, i) => n + newLines(i - 1), 0) } : undefined;

  const prints = edits(c), stale = review ? plan.pieces.flatMap((p, i) => ((review.pieces[i].fresh.length || review.pieces[i].taken || p.reason.includes(UNRATED)) && unadvised(p, prints) ? [i] : [])) : [];
  if (advise && to.ai !== "none" && stale.length) {
    log(`asking ${LABEL[to.ai]} what to check in ${stale.length} changed piece${stale.length === 1 ? "" : "s"}`);
    try {
      const text = advicePrompt(src.title, stale.map((i) => { const p = plan.pieces[i], s = review!.pieces[i]; return { number: i + 1, title: p.title, before: p.reason, asked: s.asked?.said ?? [], fresh: (s.fresh.map((f) => `${utf8(f.unit.path)}:${f.at}\n${f.text}`).join("\n") || (s.taken ? "" : "(all of it)")) + (s.taken ? `\n--- Taken out of the PR since it was read\n${s.taken.map((t) => `${utf8(t.path)}:${t.at}\n${t.text}`).join("\n")}` : "") + (s.beside?.length ? `\n--- From the base branch, only for context. The author didn't change these lines, so don't call them new or review them\n${s.beside.map((b) => `${utf8(b.path)}:${b.at}\n${b.text}`).join("\n")}` : ""), units: c.units.filter((u) => p.units.includes(u.id)) }; }), generated);
      if (text.length > 600_000) throw new Error("the changes are too large for one request");
      for (const a of await advise(text)) if (stale.includes(a.piece - 1) && a.reason.trim()) plan.pieces[a.piece - 1] = advised(plan.pieces[a.piece - 1], prints, a.risk, a.reason.trim());
    } catch (e) { log(`couldn't get new advice, so the old advice is marked as old: ${(e as Error).message}`); }
  }

  let missed: number[] = [];
  if (read && to.ai !== "none") {
    // What's approved, or was already read like this, doesn't need it again.
    const prompts = plan.pieces.map((p, i) => (review?.pieces[i].state === "approved" || p.read === version(p, prints) ? [] : readPrompts(src.title, plan.pieces, i, c.units, plan.steps.at(-1)!.contents, generated))), n = prompts.filter((x) => x.length).length;
    if (n) log(`reading ${n === 1 ? "one piece" : `${n} pieces`} in full to look for bugs`);
    // An open model runs on one computer, which usually handles one request at a time.
    ({ pieces: plan.pieces, missed } = await readAgain(plan.pieces, prompts, read, to.ai === "ollama" ? 1 : 4, (p) => version(p, prints), log));
  }
  const inFull = plan.pieces.filter((p) => p.read === version(p, prints));

  let rules = "";
  for (const p of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) { try { rules = utf8(git(c.repo, ["show", `${c.base}:${p}`])); break; } catch { /* try the next place */ } }

  const empty = { tree: "", contents: new Map(c.files.flatMap((f): [string, string | null][] => [[f.path, f.status === "A" || f.status === "R" || f.status === "C" ? null : was(c, f)], ...(f.status === "R" ? [[f.oldPath!, was(c, f)] as [string, string | null]] : [])])) };
  let parent = c.base;
  const here = `tranche/${src.label}/`;
  tidy(c.repo, here, plan.pieces.length, src.replaces);
  const rows = plan.pieces.map((p, i) => {
    const us = c.units.filter((u) => p.units.includes(u.id)), paths = [...new Set(us.map((u) => u.path))];
    // Advice about an earlier version can be wrong now, so it's kept apart from what is known about this one.
    const rate = (reason: string) => judge(i ? plan.steps[i - 1] : empty, plan.steps[i], { risk: p.risk, reason }, { units: us, generated, cfg }), full = rate(p.reason), old = outdated(p, prints) && full.why.endsWith(p.reason);
    const verdict = { level: full.level, why: (old ? rate("").why : full.why).trim(), oldAdvice: old ? p.reason : undefined, oldBugs: !p.read?.startsWith(version(p, prints)) };
    const total = size(us), gen = size(us.filter((u) => generated.has(u.path)));
    const moved = movedLines(us.filter((u) => !generated.has(u.path))).lines;
    parent = git(c.repo, ["commit-tree", plan.steps[i].tree, "-p", parent], latin1(`${p.title}\n\n${p.purpose}\n`)).trim();
    const branch = `${here}${i + 1}`;
    git(c.repo, ["update-ref", `refs/heads/${branch}`, parent]);
    const tally = new Map<string, number>();
    for (const u of us) for (const o of owners(rules, utf8(u.path))) tally.set(o, (tally.get(o) ?? 0) + u.added + u.removed);
    let check: string | undefined;
    if (check_) {
      const top = mkdtempSync(join(tmpdir(), "tranche-")), dir = join(top, "step");
      git(c.repo, ["worktree", "add", "-q", "--detach", dir, parent]);
      try {
        const ran = spawnSync(check_, { cwd: dir, shell: true, stdio: ["ignore", "pipe", "pipe"], timeout: 900_000, maxBuffer: 1 << 28 }); check = ran.status === 0 ? "passed" : "FAILED";
        if (check === "FAILED") log(visible(`the check failed on piece ${i + 1}${ran.error ? ` (${ran.error.message})` : ""}. The end of what it printed:\n${`${ran.stdout ?? ""}${ran.stderr ?? ""}`.trimEnd().split("\n").slice(-20).map((l) => `    ${l}`).join("\n")}`));
      } finally { git(c.repo, ["worktree", "remove", "--force", dir]); rmSync(top, { recursive: true, force: true }); }
    }
    return { ...p, ...verdict, review: review?.pieces[i], ...total, generated: gen.add + gen.del, moved, tests: size(us.filter((u) => isTest(u.path) && !generated.has(u.path))), toReview: total.add + total.del - gen.add - gen.del - 2 * moved, paths, branch, commit: parent, check, owners: [...tally].sort((a, b) => b[1] - a[1]).map(([o]) => o) };
  });

  const lead = (r: (typeof rows)[number]) => {
    const s = r.review?.state, whole = `${r.toReview} line${r.toReview === 1 ? "" : "s"}`;
    return s === "changed" ? `**${unread(r.review!)} new line${unread(r.review!) === 1 ? "" : "s"} to read**, ${whole} in the piece` : s === "approved" || s === "waiting" || s === "recheck" ? `nothing new in it, ${whole} in the piece` : `**${whole} to review**`;
  };
  const show = `tranche show ${url ?? src.from ?? ""}`.trim();
  const cutShort = quiet ? 0 : c.units.filter((u) => !generated.has(u.path) && shortened(u) && !inFull.some((p) => p.units.includes(u.id))).length;
  const md = visible([
    `# ${src.title}`, "", `${url ?? src.from ?? src.repo}`, "", `**+${all.add} -${all.del} in ${c.files.length} files → ${rows.length} piece${rows.length > 1 ? "s" : ""}**`, "",
    ...(review ? reviewSummary(review) : []),
    ...(beyond ? [`⚠️ You sent back ${some(beyond.sent)}, but ${some(beyond.also)} changed since then too (${beyond.lines} line${beyond.lines === 1 ? "" : "s"} to read).`, ""] : []),
    ...(plan.byFile ? [`Split by file, without AI${plan.byFile === true ? "" : `, because ${plan.byFile}`}.`, ""] : []),
    quiet ? `There's no advice on what to check${review ? "" : ", so read each piece in full"}.` : "What to check in each piece was written by AI. It can be wrong or miss problems, so read the code too.", "",
    ...rows.flatMap((r, i) => [
      `## ${i + 1}. ${r.title}`, "", `${BADGE[r.level]} · ${lead(r)}${r.tests.add + r.tests.del ? `, ${r.tests.add + r.tests.del >= r.toReview ? "all" : r.tests.add + r.tests.del} in tests` : ""}${r.moved ? `, ${r.moved} moved unchanged` : ""}${r.generated ? `, ${r.generated} generated` : ""} · ${r.paths.length} file${r.paths.length > 1 ? "s" : ""}${r.owners.length ? ` · ${r.owners.join(", ")}` : ""}${r.check ? ` · check ${r.check}` : ""}`, "",
      ...(r.review && r.review.state !== "changed" ? describe(r.review) : []), ...(r.purpose.trim() ? [r.purpose, ""] : []),
      ...(r.why ? [`**What to check:** ${r.why}`, ""] : []), ...(r.oldAdvice ? [`_Written before the last changes, so check whether it still applies:_ ${r.oldAdvice}`, ""] : []), ...bugList(r), ...(r.review?.state === "changed" ? describe(r.review) : []), ...r.paths.map((p) => { const f = c.files.find((x) => x.path === p), mode = f && modeMove(f); return `- ${codeName(p)}${mode ? ` (${mode})` : ""}`; }), "", `See the code: \`${show} ${i + 1}\``, "",
    ]),
    "## Checks", "",
    `- ✅ All ${c.units.length} edits are used exactly once, and the last step is byte-for-byte the original PR (tree \`${headTree.slice(0, 12)}\`).`,
    ...basicCheckLines(c.files.map((f) => f.path), plan.steps.at(-1)!.contents),
    ...(cutShort ? [`- ⚠️ The AI only saw the start of ${cutShort} long edit${cutShort > 1 ? "s" : ""}, so check the rest without its help.`] : []),
    check_ ? `- ${rows.every((r) => r.check === "passed") ? "✅" : "❌"} \`${check_}\` on every step.` : "- ⚪ The project's own tests were not run.",
    ...(missed.length ? [`- ⚠️ Piece${missed.length > 1 ? "s" : ""} ${missed.join(", ")} couldn't be read in full to look for bugs. Run it with \`--deep\` again to retry.`] : []),
    ...(inFull.length ? [`- ⚪ AI read ${inFull.length === plan.pieces.length ? "every piece" : `${inFull.length} of ${plan.pieces.length} pieces`} in full to look for bugs. It misses most of them, so an empty list doesn't mean there are none.`] : []),
    ...(plan.merged ? [`- ⚠️ ${plan.merged} pair${plan.merged > 1 ? "s" : ""} of pieces could not stand alone and were joined.`] : []), "",
  ].join("\n"));
  return { c, plan, rows, review, beyond, md, all, headTree, /** The decisions so far, under the names files have now. */ approvals };
}
