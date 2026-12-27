import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { git, utf8 } from "./git.ts";
import { analyze, BADGE, bugList, fetchPr, type Source } from "./report.ts";
import { approve, describe, snapshot, unread, type Review } from "./review.ts";

/** Everything Tranche remembers about a PR. It travels inside Tranche's own comment, so there is no server. */
type State = { review: Review; /** Who shared the split. */ by: string; /** When the current pieces were first shown. */ shown: string; /** Newest command already handled. */ last: number };
type Comment = { id: number; node_id?: string; body: string; created_at: string; updated_at: string; user: { login: string; type: string } | null };
export type Api = (method: string, path: string, body?: unknown) => Promise<any>;

export const BOT = "github-actions[bot]";
const MARK = "<!-- tranche:v1 ", LIMIT = 65_000;
const hide = (x: unknown) => `${MARK}${gzipSync(JSON.stringify(x)).toString("base64")} -->`;
export const pack = (s: State) => hide(s);
export function unpack(body: string): State | undefined {
  const m = body.startsWith(MARK) ? body.slice(MARK.length).match(/^([\w+/=]+) -->/) : null;
  if (!m) return undefined;
  try { return JSON.parse(gunzipSync(Buffer.from(m[1], "base64"), { maxOutputLength: 1 << 25 }).toString()); } catch { return undefined; }
}

/** The comment `tranche share` posts. Only the split goes in: approvals are given on the PR itself. */
export function planComment({ head, pieces }: Review): string {
  const body = `/tranche plan\n${hide({ head, pieces })}\n\nShared a review plan for this PR, made with [Tranche](https://github.com/tranchehq/tranche).`;
  if (body.length > LIMIT) throw new Error("This PR has too many separate edits to share in a comment.");
  return body;
}

/** Whether a comment is a shared plan, or the bot's report of one. */
export const hasPlan = (body: string, bot: boolean) => (bot ? !!unpack(body) : parseCommand(body)?.kind === "plan");

/** Someone else's comment, so nothing in it is trusted beyond being a way to group the edits. */
function readPlan(body: string): Review | undefined {
  const x = unpack(body.slice(body.indexOf("\n") + 1)) as unknown as Review | undefined, text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  if (!x || !Array.isArray(x.pieces) || !x.pieces.length || x.pieces.length > 50) return undefined;
  const pieces = x.pieces.map((p) => ({
    title: text(p?.title, 120) || "Untitled", purpose: text(p?.purpose, 1000), reason: text(p?.reason, 1000), ...(p?.about ? { about: text(p.about, 16) } : {}), ...(Array.isArray(p?.bugs) ? { bugs: p.bugs.slice(0, 20).map((b) => text(b, 600)).filter(Boolean) } : {}), ...(p?.read ? { read: text(p.read, 17) } : {}), risk: ["low", "medium", "high"].includes(p?.risk) ? p.risk : "high",
    edits: (Array.isArray(p?.edits) ? p.edits : []).map((e) => ({ print: text(e?.print, 80), path: text(e?.path, 4096), at: Number(e?.at) || 0, blob: "", of: 0 })),
  }));
  return { head: text(x.head, 64), pieces, approvals: [] };
}

export type Command = { kind: "run" | "approve"; numbers: number[] } | { kind: "changes"; numbers: number[]; said: string } | { kind: "plan"; numbers: number[]; plan: Review };
export function parseCommand(body: string): Command | undefined {
  if (/^\/tranche plan\r?\n/.test(body)) { const plan = readPlan(body); return plan && { kind: "plan", numbers: [], plan }; }
  const m = body.trim().match(/^\/tranche(?:[ \t]+approve((?:[ \t,]+\d{1,4})+))?[ \t]*$/);
  const ask = body.trim().match(/^\/tranche[ \t]+changes((?:[ \t,]+\d{1,4})+)[ \t]*(?:(?::|\r?\n)([\s\S]*))?$/);
  if (ask) return { kind: "changes", numbers: ask[1].match(/\d+/g)!.map(Number), said: (ask[2] ?? "").trim().slice(0, 500) };
  return m ? { kind: m[1] ? "approve" : "run", numbers: (m[1]?.match(/\d+/g) ?? []).map(Number) } : undefined;
}

/** Text from the AI or the PR can't ping people, link anywhere or add its own formatting. Code spans stay. */
export const safe = (s: string) => s.replace(/\s+/g, " ").split(/(`[^`]+`)/).map((t, i) => (i % 2 ? t.replaceAll("|", "\\|")
  : t.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replace(/[\\[\]*_~`|!]/g, "\\$&").replace(/@(?=\w)/g, "@<!-- -->").replace(/#(?=\d)/g, "#<!-- -->").replaceAll("://", ":<!-- -->//").replace(/www\./gi, "www<!-- -->."))).join("");

type Result = Awaited<ReturnType<typeof analyze>>;
const STATE = { approved: "✅ Approved", recheck: "🟠 Check again", changed: "🔁 Changed", waiting: "🔴 Needs changes", unreviewed: "⚪ Not reviewed" };

export function render(r: Result, url: string, state: State, notes: string[]): string {
  const { rows, c, all } = r, done = rows.filter((x) => x.review?.state === "approved").length, hidden = pack(state);
  const file = (row: (typeof rows)[number], path: string) => {
    const hash = createHash("sha256").update(Buffer.from(path, "latin1")).digest("hex"), u = c.units.find((x) => x.path === path && row.units.includes(x.id))!;
    return `- [\`${utf8(path).replace(/[`\n]/g, "")}\`](${url}/files#diff-${hash}${u.kind === "edit" && u.newCount ? `R${u.newStart}` : ""})`;
  };
  /** `detail` is how many new lines to show in each piece. Below zero leaves the pieces out. */
  const build = (detail: number) => [
    hidden, `### Tranche: ${done ? `${done} of ${rows.length} pieces approved` : rows.length > 1 ? `review this in ${rows.length} pieces` : "this is best reviewed as one piece"}`, "",
    ...notes.flatMap((n) => [`> ${n}`, ""]),
    "| | Piece | Lines | Care | Status |", "| --- | --- | --- | --- | --- |",
    ...rows.map((x, i) => `| ${i + 1} | ${safe(x.title)} | ${x.review?.state === "changed" ? `${unread(x.review)} new of ${x.toReview}` : x.toReview} | ${BADGE[x.level].replace(" review", "")} | ${STATE[x.review?.state ?? "unreviewed"]}${x.review?.asked && x.review.state === "changed" ? " after a request" : ""} |`), "",
    ...(r.review?.gone.length ? [`⚠️ Approved edits are no longer in the PR: ${r.review.gone.slice(0, 10).map((p) => `\`${utf8(p).replace(/[`\n]/g, "")}\``).join(", ")}`, ""] : []),
    ...(detail >= 0 ? rows.flatMap((x, i) => [
      `<details><summary><b>${i + 1}. ${safe(x.title).replace(/`([^`]+)`/g, (_, t) => `<code>${t.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\\|", "|")}</code>`)}</b></summary>`, "",
      ...(x.review && x.review.state !== "unreviewed" ? describe(x.review, { max: detail, clean: safe, rest: `[See every change since it was last read](${url}/files/${x.review.from}..${c.head})` }) : []),
      safe(x.purpose), "", ...(x.why ? [`**Check:** ${safe(x.why)}`, ""] : []), ...(x.oldAdvice ? [`_Written before the last changes, so check whether it still applies:_ ${safe(x.oldAdvice)}`, ""] : []), ...bugList(x, safe),
      ...x.paths.slice(0, 15).map((p) => file(x, p)), ...(x.paths.length > 15 ? [`- and ${x.paths.length - 15} more files`] : []), "", "</details>", "",
    ]) : ["The details are too long for a GitHub comment. Run Tranche on your computer to see them.", ""]),
    "**After you've read a piece,** comment `/tranche approve 1` (or several: `1 3`). If it isn't right, comment `/tranche changes 1: what to fix`, and the next push shows only what's new.", "",
    `<sub>+${all.add} -${all.del} in ${c.files.length} files, as of ${c.head.slice(0, 7)}. The pieces add up to exactly this PR. Split shared by ${safe(state.by)}. The project's tests were not run. What to check was written by AI, so it can be wrong or miss things. Approvals here don't replace GitHub's own approval.</sub>`,
  ].join("\n");
  for (const d of [Infinity, 400, 80, 0, -1]) { const s = build(d); if (s.length <= LIMIT) return s; }
  throw new Error("This PR has too many separate edits for Tranche to keep track of in a comment.");
}

export type Env = { api: Api; repo: string; number: number; server?: string; fetch?: (url: string) => Source; now?: () => Date; log?: (s: string) => void };

/** Who last changed Tranche's comment, if it wasn't Tranche. Undefined when GitHub doesn't say. */
async function meddler(api: Api, id: string | undefined, log: (s: string) => void): Promise<string | undefined> {
  if (!id) return undefined;
  try {
    const r = await api("POST", "/graphql", { query: "query($id:ID!){node(id:$id){... on IssueComment{editor{login __typename}}}}", variables: { id } });
    if (r.errors || !r.data?.node) throw new Error(r.errors?.[0]?.message ?? "no answer");
    const who = r.data.node.editor;
    return who && !(who.__typename === "Bot" && who.login === BOT.replace("[bot]", "")) ? who.login : undefined;
  } catch (e) { log(`couldn't check who edited Tranche's comment: ${(e as Error).message}`); return undefined; }
}

/** One pass: handle new commands, compare with the latest push, and update Tranche's comment. Safe to run again. */
export async function run({ api, repo, number, server = "https://github.com", fetch = fetchPr, now = () => new Date(), log = console.log }: Env): Promise<string> {
  const pr = await api("GET", `/repos/${repo}/pulls/${number}`), url = `${server}/${repo}/pull/${number}`;
  if (pr.state !== "open") return "closed";
  const comments: Comment[] = [];
  for (let page = 1; ; page++) { const got: Comment[] = await api("GET", `/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`); comments.push(...got); if (got.length < 100) break; }
  // Only a comment written by this bot counts, so nobody can post their own approvals.
  const mine = comments.find((x) => x.user?.login === BOT && x.user.type === "Bot" && unpack(x.body)), old = mine && unpack(mine.body);
  const changedBy = mine && await meddler(api, mine.node_id, log);
  let todo = comments.filter((x) => x.id > (old?.last ?? 0) && x.user?.type === "User").flatMap((x) => { const cmd = parseCommand(x.body); return cmd ? [{ ...cmd, comment: x }] : []; });
  // Whoever edited it could also have reset which commands were handled, so old ones aren't read again.
  if (changedBy) todo = todo.filter((x) => x.kind === "plan");
  if (!old && !todo.length) return "no plan shared yet";

  let review = old?.review, by = old?.by ?? "", replanned = false;
  const notes: string[] = [], who = new Map<string, boolean>();
  if (review && changedBy) { review = { ...review, approvals: [] }; notes.push(`⚠️ ${safe(changedBy)} edited this comment, which stores the approvals. They were cleared, so please approve again.`); }
  // Every stored decision needs the comment it came from, still there and never edited.
  if (review) {
    const real = (m: Review["approvals"][number]) => comments.some((x) => x.user?.type === "User" && x.user.login === m.by && x.created_at === m.when && x.updated_at === x.created_at && parseCommand(x.body)?.kind === (m.asks === undefined ? "approve" : "changes"));
    const lost = review.approvals.filter((m) => !real(m));
    review = { ...review, approvals: review.approvals.filter(real) };
    for (const by of new Set(lost.map((m) => m.by))) notes.push(`⚠️ ${safe(by)}'s earlier decision no longer counts, because the comment it came from was edited or deleted.`);
  }
  for (const { comment, ...cmd } of todo) {
    const { kind, numbers } = cmd;
    const login = comment.user!.login, react = (content: string) => api("POST", `/repos/${repo}/issues/comments/${comment.id}/reactions`, { content }).catch(() => {});
    const no = async (why: string) => { notes.push(`⚠️ ${safe(login)}'s \`/tranche ${kind === "run" ? "" : kind}`.trimEnd() + `\` wasn't counted: ${why}`); await react("confused"); };
    if (!who.has(login)) who.set(login, await api("GET", `/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`).then((p) => ["admin", "write"].includes(p.permission), () => false));
    if (!who.get(login)) { await no("only people with write access can do that."); continue; }
    if (cmd.kind === "plan") { review = { ...cmd.plan, approvals: review?.approvals ?? [] }; by = login; replanned = true; await react("+1"); continue; }
    if (kind === "run") { await react(review ? "+1" : "confused"); continue; }
    if (login === pr.user?.login) { await no(kind === "approve" ? "you can't approve your own PR." : "you can't review your own PR."); continue; }
    if (!review || !old || replanned) { await no("the pieces weren't shown yet. Please look at them first."); continue; }
    if (comment.updated_at !== comment.created_at) { await no("the comment was edited. Please post a new one."); continue; }
    // GitHub's times are whole seconds, and nobody reads a report in ten of them.
    if (Date.parse(comment.created_at) < Date.parse(old.shown) + 10_000) { await no("the report changed around the same time. Please look again."); continue; }
    try { review = approve(review, numbers, login, comment.created_at, cmd.kind === "changes" ? cmd.said : undefined); await react("+1"); } catch (e) { await no((e as Error).message); }
  }

  if (!review) return "no plan shared yet";
  const src = fetch(url);
  for (const head of new Set(review.approvals.map((a) => a.head))) {
    try { git(src.repo, ["fetch", "-q", "--depth=1", "--filter=blob:none", "--no-tags", "origin", head]); } catch { /* a missing version is reported as "check again" */ }
  }
  let cfg = {}; try { cfg = JSON.parse(utf8(git(src.repo, ["show", `${src.base}:tranche.json`]))); } catch { /* optional */ }
  const r = await analyze(src, { url, before: review, reuse: true, cfg, log });
  const next = snapshot(r.c, r.plan.pieces, review.approvals), key = (x: Review) => JSON.stringify([x.head, x.pieces.map((p) => p.edits.map((e) => e.print))]);
  const state: State = { review: next, by, shown: old && !changedBy && key(old.review) === key(next) ? old.shown : now().toISOString(), last: Math.max(old?.last ?? 0, ...(changedBy ? comments : todo.map((t) => t.comment)).map((x) => x.id)) };
  const body = render(r, url, state, notes);
  if (mine) await api("PATCH", `/repos/${repo}/issues/comments/${mine.id}`, { body }); else await api("POST", `/repos/${repo}/issues/${number}/comments`, { body });
  log(`${r.rows.length} pieces, ${r.rows.filter((x) => x.review?.state === "approved").length} approved`);
  return mine ? "updated" : "posted";
}

export async function main() {
  const env = process.env, event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH!, "utf8")), number = event.pull_request?.number ?? (event.issue?.pull_request ? event.issue.number : undefined);
  if (!number) return console.log("Not a pull request, so there is nothing to do.");
  if (event.comment && !/^\s*\/tranche\b/.test(event.comment.body)) return console.log("Not a Tranche command.");
  const api: Api = async (method, path, body) => {
    const r = await globalThis.fetch(path === "/graphql" ? env.GITHUB_GRAPHQL_URL! : `${env.GITHUB_API_URL}${path}`, { method, headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "tranche" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error(`GitHub said ${r.status} for ${method} ${path}: ${(await r.text()).slice(0, 300)}`);
    return r.status === 204 ? undefined : r.json();
  };
  console.log(await run({ api, repo: env.GITHUB_REPOSITORY!, number, server: env.GITHUB_SERVER_URL }));
}
