import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { git, utf8 } from "./git.ts";
import { spent, type Ask } from "./plan.ts";
import { analyze, BADGE, fetchPr, type Source } from "./report.ts";
import { approve, describe, snapshot, type Review } from "./review.ts";

/** Everything Tranche remembers about a PR. It travels inside Tranche's own comment, so there is no server. */
type State = { review: Review; /** When the current pieces were first shown. */ shown: string; /** Newest command already handled. */ last: number };
type Comment = { id: number; body: string; created_at: string; updated_at: string; user: { login: string; type: string } | null };
export type Api = (method: string, path: string, body?: unknown) => Promise<any>;

const MARK = "<!-- tranche:v1 ", BOT = "github-actions[bot]", LIMIT = 65_000;
export const pack = (s: State) => `${MARK}${gzipSync(JSON.stringify(s)).toString("base64")} -->`;
export function unpack(body: string): State | undefined {
  const m = body.startsWith(MARK) ? body.slice(MARK.length).match(/^([\w+/=]+) -->/) : null;
  if (!m) return undefined;
  try { return JSON.parse(gunzipSync(Buffer.from(m[1], "base64"), { maxOutputLength: 1 << 25 }).toString()); } catch { return undefined; }
}

export type Command = { kind: "run" | "replan" | "approve"; numbers: number[] };
export function parseCommand(body: string): Command | undefined {
  const m = body.trim().match(/^\/tranche(?:[ \t]+(replan|approve)((?:[ \t,]+\d{1,4})*))?[ \t]*$/);
  if (!m || (m[1] === "replan" && m[2]) || (m[1] === "approve" && !m[2])) return undefined;
  return { kind: (m[1] as Command["kind"]) ?? "run", numbers: (m[2]?.match(/\d+/g) ?? []).map(Number) };
}

/** Text from Claude or the PR can't ping people, link anywhere or add its own formatting. Code spans stay. */
export const safe = (s: string) => s.replace(/\s+/g, " ").split(/(`[^`]+`)/).map((t, i) => (i % 2 ? t.replaceAll("|", "\\|")
  : t.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replace(/[\\[\]*_~`|!]/g, "\\$&").replace(/@(?=\w)/g, "@<!-- -->").replace(/#(?=\d)/g, "#<!-- -->").replaceAll("://", ":<!-- -->//").replace(/www\./gi, "www<!-- -->."))).join("");

type Result = Awaited<ReturnType<typeof analyze>>;
const STATE = { approved: "✅ Approved", recheck: "🟠 Check again", changed: "🔁 Changed", unreviewed: "⚪ Not reviewed" };

export function render(r: Result, url: string, state: State, notes: string[]): string {
  const { rows, c, all } = r, done = rows.filter((x) => x.review?.state === "approved").length, hidden = pack(state);
  const file = (row: (typeof rows)[number], path: string) => {
    const hash = createHash("sha256").update(Buffer.from(path, "latin1")).digest("hex"), u = c.units.find((x) => x.path === path && row.units.includes(x.id))!;
    return `- [\`${utf8(path).replace(/[`\n]/g, "")}\`](${url}/files#diff-${hash}${u.kind === "edit" && u.newCount ? `R${u.newStart}` : ""})`;
  };
  const build = (detail: number) => [
    hidden, `### Tranche: ${done ? `${done} of ${rows.length} pieces approved` : rows.length > 1 ? `review this in ${rows.length} pieces` : "this is best reviewed as one piece"}`, "",
    ...notes.flatMap((n) => [`> ${n}`, ""]),
    "| | Piece | Lines | Care | Status |", "| --- | --- | --- | --- | --- |",
    ...rows.map((x, i) => `| ${i + 1} | ${safe(x.title)} | ${x.toReview} | ${BADGE[x.level].replace(" review", "")} | ${STATE[x.review?.state ?? "unreviewed"]}${x.review?.state === "changed" ? ` (${x.review.fresh.reduce((a, f) => a + f.lines, 0)} lines)` : ""} |`), "",
    ...(r.review?.gone.length ? [`⚠️ Approved edits are no longer in the PR: ${r.review.gone.slice(0, 10).map((p) => `\`${utf8(p).replace(/[`\n]/g, "")}\``).join(", ")}`, ""] : []),
    ...(detail ? rows.flatMap((x, i) => [
      `<details><summary><b>${i + 1}. ${safe(x.title).replace(/`([^`]+)`/g, (_, t) => `<code>${t.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\\|", "|")}</code>`)}</b></summary>`, "",
      ...(x.review && x.review.state !== "unreviewed" ? (detail > 1 || x.review.state !== "changed" ? describe(x.review) : ["🔁 **Changed since it was approved**", ""]) : []),
      safe(x.purpose), "", `**Check:** ${safe(x.why)}`, "",
      ...x.paths.slice(0, 15).map((p) => file(x, p)), ...(x.paths.length > 15 ? [`- and ${x.paths.length - 15} more files`] : []), "", "</details>", "",
    ]) : ["The details are too long for a GitHub comment. Run Tranche on your computer to see them.", ""]),
    "**After you've read a piece,** comment `/tranche approve 1` (or several: `1 3`). `/tranche replan` makes a new split.", "",
    `<sub>+${all.add} -${all.del} in ${c.files.length} files, as of ${c.head.slice(0, 7)}. The pieces add up to exactly this PR. The project's tests were not run. Approvals here don't replace GitHub's own approval.</sub>`,
  ].join("\n");
  for (const d of [2, 1, 0]) { const s = build(d); if (s.length <= LIMIT) return s; }
  throw new Error("This PR has too many separate edits for Tranche to keep track of in a comment.");
}

export type Env = { api: Api; repo: string; number: number; minLines: number; server?: string; fetch?: (url: string) => Source; ask?: Ask; now?: () => Date; log?: (s: string) => void };

/** One pass: handle new commands, compare with the latest push, and update Tranche's comment. Safe to run again. */
export async function run({ api, repo, number, minLines, server = "https://github.com", fetch = fetchPr, ask, now = () => new Date(), log = console.log }: Env): Promise<string> {
  const pr = await api("GET", `/repos/${repo}/pulls/${number}`), url = `${server}/${repo}/pull/${number}`;
  if (pr.state !== "open") return "closed";
  const comments: Comment[] = [];
  for (let page = 1; ; page++) { const got: Comment[] = await api("GET", `/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`); comments.push(...got); if (got.length < 100) break; }
  // Only a comment written by this bot counts, so nobody can post their own approvals.
  const mine = comments.find((x) => x.user?.login === BOT && x.user.type === "Bot" && unpack(x.body)), old = mine && unpack(mine.body);
  const todo = comments.filter((x) => x.id > (old?.last ?? 0) && x.user?.type === "User").flatMap((x) => { const cmd = parseCommand(x.body); return cmd ? [{ ...cmd, comment: x }] : []; });
  if (!old && !todo.some((t) => t.kind !== "approve") && (pr.draft || pr.additions + pr.deletions < minLines)) return "skipped";

  let review = old?.review, replan = false;
  const notes: string[] = [], who = new Map<string, boolean>();
  for (const { kind, numbers, comment } of todo) {
    const login = comment.user!.login, react = (content: string) => api("POST", `/repos/${repo}/issues/comments/${comment.id}/reactions`, { content }).catch(() => {});
    const no = async (why: string) => { notes.push(`⚠️ ${safe(login)}'s \`/tranche ${kind === "run" ? "" : kind}`.trimEnd() + `\` wasn't counted: ${why}`); await react("confused"); };
    if (!who.has(login)) who.set(login, await api("GET", `/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`).then((p) => ["admin", "write"].includes(p.permission), () => false));
    if (!who.get(login)) { await no("only people with write access can do that."); continue; }
    if (kind !== "approve") { replan ||= kind === "replan"; await react("+1"); continue; }
    if (login === pr.user?.login) { await no("you can't approve your own PR."); continue; }
    if (!review || !old) { await no("there was no report to approve yet."); continue; }
    if (comment.updated_at !== comment.created_at) { await no("the comment was edited. Please post a new one."); continue; }
    // GitHub's times are whole seconds, and nobody reads a report in ten of them.
    if (Date.parse(comment.created_at) < Date.parse(old.shown) + 10_000) { await no("the report changed around the same time. Please look again."); continue; }
    try { review = approve(review, numbers, login, comment.created_at); await react("+1"); } catch (e) { await no((e as Error).message); }
  }

  const src = fetch(url), reuse = !!review && !replan;
  for (const head of new Set(review?.approvals.map((a) => a.head) ?? [])) {
    try { git(src.repo, ["fetch", "-q", "--depth=1", "--filter=blob:none", "--no-tags", "origin", head]); } catch { /* a missing version is reported as "check again" */ }
  }
  let cfg = {}; try { cfg = JSON.parse(utf8(git(src.repo, ["show", `${src.base}:tranche.json`]))); } catch { /* optional */ }
  const r = await analyze(src, { url, before: review, reuse, cfg, ask, log });
  const next = snapshot(r.c, r.plan.pieces, review?.approvals), key = (x: Review) => JSON.stringify([x.head, x.pieces.map((p) => p.edits.map((e) => e.print))]);
  const state: State = { review: next, shown: old && key(old.review) === key(next) ? old.shown : now().toISOString(), last: Math.max(old?.last ?? 0, ...todo.map((t) => t.comment.id)) };
  const body = render(r, url, state, notes);
  if (mine) await api("PATCH", `/repos/${repo}/issues/comments/${mine.id}`, { body }); else await api("POST", `/repos/${repo}/issues/${number}/comments`, { body });
  log(`${r.rows.length} pieces, ${r.rows.filter((x) => x.review?.state === "approved").length} approved${spent.usd ? `, about $${spent.usd.toFixed(2)}` : ""}`);
  return mine ? "updated" : "posted";
}

export async function main() {
  const env = process.env, event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH!, "utf8")), number = event.pull_request?.number ?? (event.issue?.pull_request ? event.issue.number : undefined);
  if (!number) return console.log("Not a pull request, so there is nothing to do.");
  if (event.comment && !/^\s*\/tranche\b/.test(event.comment.body)) return console.log("Not a Tranche command.");
  if (!env.ANTHROPIC_API_KEY && !env.CLAUDE_CODE_OAUTH_TOKEN) {
    return console.log("::warning::Tranche needs a Claude API key. Add it as the ANTHROPIC_API_KEY repository secret. PRs from forks can't use secrets, so on those, someone with write access can comment /tranche.");
  }
  const api: Api = async (method, path, body) => {
    const r = await globalThis.fetch(`${env.GITHUB_API_URL}${path}`, { method, headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "tranche" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error(`GitHub said ${r.status} for ${method} ${path}: ${(await r.text()).slice(0, 300)}`);
    return r.status === 204 ? undefined : r.json();
  };
  console.log(await run({ api, repo: env.GITHUB_REPOSITORY!, number, minLines: Number(env.TRANCHE_MIN_LINES) || 300, server: env.GITHUB_SERVER_URL }));
}
