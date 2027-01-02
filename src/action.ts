import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { codeName, git, utf8, visible } from "./git.ts";
import { analyze, BADGE, bugList, fetchPr, some, type Source } from "./report.ts";
import { readConfig } from "./risk.ts";
import { approve, describe, orphans, snapshot, unread, UNRATED, type Review } from "./review.ts";

/** Everything Tranche remembers about a PR. It travels inside Tranche's own comment, so there is no server. */
type State = { review: Review; /** Who shared the split. Empty when Tranche made it by itself, by file. */ by: string; /** When the current pieces were first shown. */ shown: string; /** Newest command already handled. */ last: number };
type Comment = { id: number; node_id?: string; body: string; created_at: string; updated_at: string; user: { login: string; type: string } | null };
export type Api = (method: string, path: string, body?: unknown) => Promise<any>;

export const BOT = "github-actions[bot]", /** The name teams pick when they make the check required. */ CHECK = "Tranche";
const TOO_MANY = "This PR has too many separate edits for Tranche to keep track of. Split it into smaller PRs";
const MARK = "<!-- tranche:v1 ", LIMIT = 65_000;
const hide = (x: unknown) => `${MARK}${gzipSync(JSON.stringify(x)).toString("base64")} -->`;
type Mark = Review["approvals"][number];
/** Marks in a row that share everything but the edit. `i` says which edits, `shift` how far their lines moved. */
type Group = { i: number[]; shift: number; same: Omit<Mark, "print" | "path" | "at"> };
/** `tight` leaves out what an approval repeats from the edit it's about. Older versions of Tranche can't read that, so it's only for PRs that need the room. */
export function pack(s: State, tight = false): string {
  if (!tight) return hide(s);
  const all = s.review.pieces.flatMap((p) => p.edits), index = new Map(all.map((e, i) => [e.print, i])), out: (Mark | Group)[] = [];
  let last = "";
  for (const m of s.review.approvals) {
    const { print, path: _, at, ...same } = m, i = index.get(print);
    if (i === undefined) { out.push(m); last = ""; continue; }
    const g: Group = { i: [i], shift: at - all[i].at, same }, key = JSON.stringify([g.shift, same]);
    if (key === last) (out.at(-1) as Group).i.push(i); else out.push(g);
    last = key;
  }
  return hide({ ...s, review: { ...s.review, approvals: [] }, tight: out });
}
function loosen({ tight, ...s }: State & { tight?: (Mark | Group)[] }): State {
  if (!tight) return s;
  const all = s.review.pieces.flatMap((p) => p.edits);
  return { ...s, review: { ...s.review, approvals: tight.flatMap((m) => ("i" in m ? m.i.map((i): Mark => ({ ...m.same, print: all[i].print, path: all[i].path, at: all[i].at + m.shift })) : [m])) } };
}
export function unpack(body: string): State | undefined {
  const m = body.startsWith(MARK) ? body.slice(MARK.length).match(/^([\w+/=]+) -->/) : null;
  if (!m) return undefined;
  try { return loosen(JSON.parse(gunzipSync(Buffer.from(m[1], "base64"), { maxOutputLength: 1 << 25 }).toString())); } catch { return undefined; }
}

/** The comment `tranche share` posts. Only the split goes in: approvals are given on the PR itself. */
export function planComment({ head, pieces }: Review): string {
  const body = `/tranche plan\n${hide({ head, pieces })}\n\nShared a review plan for this PR, made with [Tranche](https://github.com/tranchehq/tranche).`;
  if (body.length > LIMIT) throw new Error("This PR has too many separate edits to share in a comment.");
  return body;
}

/** Whether a comment is a shared plan, or the bot's report of one. A split made without AI only counts once someone has used it. */
export const hasPlan = (body: string, bot: boolean) => { if (!bot) return parseCommand(body)?.kind === "plan"; const s = unpack(body); return !!s && (!!s.by || s.review.approvals.length > 0); };

/** Someone else's comment, so nothing in it is trusted beyond being a way to group the edits. */
function readPlan(body: string): Review | undefined {
  const x = unpack(body.slice(body.indexOf("\n") + 1)) as unknown as Review | undefined, text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  if (!x || !Array.isArray(x.pieces) || !x.pieces.length || x.pieces.length > 500) return undefined;
  const pieces = x.pieces.map((p) => ({
    title: text(p?.title, 120) || "Untitled", purpose: text(p?.purpose, 1000), reason: text(p?.reason, 1000), ...(p?.about ? { about: text(p.about, 16) } : {}), ...(Array.isArray(p?.bugs) ? { bugs: p.bugs.slice(0, 20).map((b) => text(b, 600)).filter(Boolean) } : {}), ...(p?.read ? { read: text(p.read, 17) } : {}), risk: ["low", "medium", "high"].includes(p?.risk) ? p.risk : "high",
    edits: (Array.isArray(p?.edits) ? p.edits : []).map((e) => ({ print: text(e?.print, 80), path: text(e?.path, 4096), at: Number.isFinite(e?.at) ? e.at : 0, blob: "", of: 0 })),
  }));
  return { head: text(x.head, 64), pieces, approvals: [] };
}

export type Command = { kind: "run" | "approve"; numbers: number[] } | { kind: "changes"; numbers: number[]; said: string } | { kind: "plan"; numbers: number[]; plan: Review } | { kind: "unknown"; numbers: number[]; said: string };
/** Piece numbers the way people write them: `1 3`, `1-3`, `#1, #2 and 4`. */
const ONE = "#?\\d{1,4}(?:[ \\t]*-[ \\t]*#?\\d{1,4})?", LIST = `${ONE}(?:(?:[ \\t]*,[ \\t]*(?:and[ \\t]+)?|[ \\t]+(?:and|&)[ \\t]+|[ \\t]+)${ONE})*`;
const APPROVE = new RegExp(`^/tranche[ \\t]+approve[ \\t]+(${LIST})$`, "i"), CHANGES = new RegExp(`^/tranche[ \\t]+changes[ \\t]+(${LIST})(?:[ \\t]*(?::|\\r?\\n)|[ \\t]+|$)([\\s\\S]*)$`, "i");
const listed = (s: string): number[] | undefined => {
  const out = new Set<number>();
  for (const [, a, b = a] of s.matchAll(/(\d+)(?:[ \t]*-[ \t]*#?(\d+))?/g)) { if (+b < +a || +b > 1000) return undefined; for (let n = +a; n <= +b; n++) out.add(n); }
  return [...out];
};
/** Whether a comment is meant for Tranche. Quick, so it's safe to ask about anyone's comment. GitHub's own filter ignores capitals too. */
const forUs = (body: string) => /^\/tranche(?!\w)/i.test(body);
export function parseCommand(body: string): Command | undefined {
  // GitHub only starts Tranche for comments that begin with the command, so one that doesn't could be deleted without Tranche noticing.
  if (!forUs(body)) return undefined;
  const text = body.trim(), unknown: Command = { kind: "unknown", numbers: [], said: text.split(/[\r\n]/)[0].slice(0, 60) };
  if (/^\/tranche plan\r?\n/.test(body)) { const plan = readPlan(body); return plan ? { kind: "plan", numbers: [], plan } : unknown; }
  if (/^\/tranche$/i.test(text)) return { kind: "run", numbers: [] };
  const yes = listed(text.match(APPROVE)?.[1] ?? ""), ask = text.match(CHANGES), no = listed(ask?.[1] ?? "");
  // Words after an approval could be a condition, like "but not 2", so that isn't taken as one.
  if (yes?.length) return { kind: "approve", numbers: yes };
  return no?.length ? { kind: "changes", numbers: no, said: ask![2].trim().slice(0, 500) } : unknown;
}

/** Text from the AI or the PR can't ping people, link anywhere or add its own formatting. Code spans stay. */
export const safe = (s: string) => visible(s.replace(/\s+/g, " ")).split(/(`[^`]+`)/).map((t, i) => (i % 2 ? t.replaceAll("|", "\\|")
  : t.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replace(/[\\[\]*_~`|!]/g, "\\$&").replace(/@(?=\w)/g, "@<!-- -->").replace(/#(?=\d)/g, "#<!-- -->").replaceAll("://", ":<!-- -->//").replace(/www\./gi, "www<!-- -->."))).join("");

type Result = Awaited<ReturnType<typeof analyze>>;
const STATE = { approved: "✅ Approved", recheck: "🟠 Check again", changed: "🔁 Changed", waiting: "🔴 Needs changes", unreviewed: "⚪ Not reviewed" };

export function render(r: Result, url: string, state: State, notes: string[], mergeCheck = false): string {
  const { rows, c, all } = r, done = rows.filter((x) => x.review?.state === "approved").length;
  const file = (row: (typeof rows)[number], path: string) => {
    const hash = createHash("sha256").update(Buffer.from(path, "latin1")).digest("hex"), u = c.units.find((x) => x.path === path && row.units.includes(x.id))!;
    return `- [${codeName(path)}](${url}/files#diff-${hash}${u.kind === "edit" && u.newCount ? `R${u.newStart}` : ""})`;
  };
  /** `detail` is how many new lines to show in each piece. Below zero leaves the pieces out. */
  const build = (detail: number, hidden: string) => [
    hidden, `### Tranche: ${done ? `${done} of ${rows.length} pieces approved` : rows.length > 1 ? `review this in ${rows.length} pieces` : "this is best reviewed as one piece"}`, "",
    ...notes.flatMap((n) => [`> ${n}`, ""]),
    "| | Piece | Lines | Care | Status |", "| --- | --- | --- | --- | --- |",
    ...rows.map((x, i) => `| ${i + 1} | ${safe(x.title)} | ${x.review?.state === "changed" ? `${unread(x.review)} new of ${x.toReview}` : x.toReview} | ${BADGE[x.level].replace(" review", "")} | ${STATE[x.review?.state ?? "unreviewed"]}${x.review?.asked && x.review.state === "changed" ? " after a request" : ""} |`), "",
    ...(r.beyond ? [`⚠️ Changes were asked for in ${some(r.beyond.sent)}, but ${some(r.beyond.also)} changed since then too: ${r.beyond.lines} line${r.beyond.lines === 1 ? "" : "s"} to read.`, ""] : []),
    ...(r.review?.gone.length ? [`⚠️ Approved edits are no longer in the PR: ${r.review.gone.slice(0, 10).map(codeName).join(", ")}${mergeCheck && orphans(state.review).length ? ". Approving any piece confirms that this is fine." : ""}`, ""] : []),
    ...(r.review?.dropped ?? []).slice(0, 10).flatMap((d) => [`ℹ️ ${safe(d.piece)} was sent back, and it's no longer in the PR: ${d.paths.slice(0, 10).map(codeName).join(", ")}`, ""]),
    ...(detail >= 0 ? rows.flatMap((x, i) => [
      `<details><summary><b>${i + 1}. ${/* Markdown does nothing in here, so its backslashes would show. */ safe(x.title).replace(/`([^`]+)`|\\([\\[\]*_~`|!])/g, (_, t, sign) => (sign ?? `<code>${t.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\\|", "|")}</code>`))}</b></summary>`, "",
      ...(x.review && x.review.state !== "unreviewed" ? describe(x.review, { max: detail, clean: safe, rest: `[See every change since it was last read](${url}/files/${x.review.from}..${c.head})` }) : []),
      safe(x.purpose), "", ...(x.why ? [`**Check:** ${safe(x.why)}`, ""] : []), ...(x.oldAdvice ? [`_Written before the last changes, so check whether it still applies:_ ${safe(x.oldAdvice)}`, ""] : []), ...bugList(x, safe),
      ...x.paths.slice(0, 15).map((p) => file(x, p)), ...(x.paths.length > 15 ? [`- and ${x.paths.length - 15} more files`] : []), "", "</details>", "",
    ]) : ["The details are too long for a GitHub comment. Run Tranche on your computer to see them.", ""]),
    `**After you've read a piece,** comment \`/tranche approve 1\` (or several: \`1 3\`). If it isn't right, comment \`/tranche changes 1: what to fix\`, and the next push shows only what's new.${mergeCheck ? " The Tranche check turns green when every piece is approved." : ""}`, "",
    `<sub>+${all.add} -${all.del} in ${c.files.length} files, as of ${c.head.slice(0, 7)}. The pieces add up to exactly this PR. ${state.by ? `Split shared by ${safe(state.by)}.` : "Split by file, without AI. For an AI's split with notes on what to check, someone can [run Tranche on their computer](https://github.com/tranchehq/tranche#readme) and share it here."} The project's tests were not run. ${rows.some((x) => (x.reason.trim() && !x.reason.includes(UNRATED)) || x.bugs?.length) ? "What to check was written by AI, so it can be wrong or miss things. " : ""}Approvals here don't replace GitHub's own approval.</sub>`,
  ].join("\n");
  for (const tight of [false, true]) { const hidden = pack(state, tight); for (const d of [Infinity, 400, 80, 0, -1]) { const s = build(d, hidden); if (s.length <= LIMIT) return s; } }
  throw new Error(TOO_MANY);
}

export type Env = { api: Api; repo: string; number: number; server?: string; /** Split PRs with at least this many lines to review without being asked. */ minLines?: number; /** Also say on the commit whether merging can go ahead. Needs `minLines`. */ mergeCheck?: boolean; fetch?: (url: string) => Source; now?: () => Date; log?: (s: string) => void };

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

type Tell = (state: "success" | "pending" | "failure" | "error", said: string, head: string) => Promise<void>;

/** One pass: handle new commands, compare with the latest push, and update Tranche's comment. Safe to run again. */
export async function run(env: Env): Promise<string> {
  const { api, repo, number, server = "https://github.com", mergeCheck } = env, pr = await api("GET", `/repos/${repo}/pulls/${number}`), url = `${server}/${repo}/pull/${number}`;
  if (pr.state !== "open") return "closed";
  if (!mergeCheck) return pass(env, pr, url, async () => {});
  const tell: Tell = async (state, said, head) => {
    // GitHub keeps this on the commit, not the PR. Otherwise a small PR could unlock a big one that ends in the same commit.
    if (state === "success") {
      // Asking GitHub for a commit's PRs leaves out the ones from forks, so this looks through every open one.
      let twin: any;
      for (let page = 1, more = true; more && !twin; page++) { const got: any[] = await api("GET", `/repos/${repo}/pulls?state=open&per_page=100&page=${page}`); twin = got.find((x) => x.number !== number && x.head?.sha === head); more = got.length === 100; }
      if (twin) [state, said] = ["pending", `#${twin.number} has the same commits. Close it, then edit the title here to check again`];
      // GitHub may not start a run for these, so nothing would take the green check back later.
      if (/^[0-9a-f]{7,}$/i.test(pr.head.ref ?? "")) [state, said] = ["pending", "This branch is named like a commit, which GitHub can ignore. Use another branch name"];
    }
    await api("POST", `/repos/${repo}/statuses/${head}`, { state, description: said.slice(0, 140), context: CHECK, target_url: url });
  };
  // First, so an earlier green check is gone even if this run dies halfway.
  try { await tell("pending", "Reading the latest changes", pr.head.sha); return await pass(env, pr, url, tell); }
  catch (e) { await tell("error", (e as Error).message === TOO_MANY ? TOO_MANY : "Tranche couldn't check this PR. The run's log says why", pr.head.sha).catch(() => {}); throw e; }
}

async function pass({ api, repo, number, minLines, mergeCheck, fetch = fetchPr, now = () => new Date(), log = console.log }: Env, pr: any, url: string, tell: Tell): Promise<string> {
  const comments: Comment[] = [];
  for (let page = 1; ; page++) { const got: Comment[] = await api("GET", `/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`); comments.push(...got); if (got.length < 100) break; }
  // Only a comment written by this bot counts, so nobody can post their own approvals.
  const bots = comments.filter((x) => x.user?.login === BOT && x.user.type === "Bot"), stored = bots.find((x) => unpack(x.body)), old = stored && unpack(stored.body);
  // An edit can also break what's stored. The PR was split before, so it still is, and nothing that was decided gets lost quietly.
  const mine = stored ?? bots.find((x) => /^### Tranche: /m.test(x.body)), broken = !!mine && !stored;
  const changedBy = mine && (await meddler(api, mine.node_id, log) ?? (broken ? "Someone" : undefined));
  let todo = comments.filter((x) => x.id > (old?.last ?? 0) && x.user?.type === "User" && forUs(x.body));
  // Whoever edited it could also have reset which commands were handled, so old ones aren't read again.
  if (changedBy) todo = todo.filter((x) => /^\/tranche plan\r?\n/.test(x.body));
  // GitHub's own count can be behind a push, so a merge check counts the lines itself.
  const big = minLines !== undefined && !pr.draft && (mergeCheck || pr.additions + pr.deletions >= minLines), wait = () => tell("pending", "Waiting until this draft is ready for review", pr.head.sha);
  if (!mine && !todo.length && !big) { await wait(); return "no plan shared yet"; }

  let review = old?.review, by = old?.by ?? "", replanned = false, asked = false;
  const notes: string[] = [], who = new Map<string, boolean>();
  /** Only "not found" means no. Any other error stops this run, so that the next one tries again instead of dropping what somebody said. */
  const mayWrite = async (login: string) => {
    if (!who.has(login)) who.set(login, await api("GET", `/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`).then((p) => ["admin", "write"].includes(p.permission), (e) => { if (/said 404/.test((e as Error).message)) return false; throw e; }));
    return who.get(login)!;
  };
  if (changedBy && (review || broken)) { if (review) review = { ...review, approvals: [] }; notes.push(`⚠️ ${safe(changedBy)} edited this comment, which stores the approvals. They were cleared, so please approve again.`); }
  // Every stored decision needs the comment it came from, still there and never edited.
  if (review) {
    const real = (m: Review["approvals"][number]) => comments.some((x) => x.user?.type === "User" && x.user.login === m.by && x.created_at === m.when && x.updated_at === x.created_at && parseCommand(x.body)?.kind === (m.asks === undefined ? "approve" : "changes"));
    const lost = review.approvals.filter((m) => !real(m));
    review = { ...review, approvals: review.approvals.filter(real) };
    for (const by of new Set(lost.map((m) => m.by))) notes.push(`⚠️ ${safe(by)}'s earlier decision no longer counts, because the comment it came from was edited or deleted.`);
    for (const by of new Set(review.approvals.map((m) => m.by))) if (!await mayWrite(by)) { review = { ...review, approvals: review.approvals.filter((m) => m.by !== by) }; notes.push(`⚠️ ${safe(by)}'s earlier decision no longer counts, because only people with write access can decide.`); }
  }
  for (const comment of todo) {
    const login = comment.user!.login, react = (content: string) => api("POST", `/repos/${repo}/issues/comments/${comment.id}/reactions`, { content }).catch(() => {});
    // Checked before the rest is read, so a stranger's comment can't keep Tranche busy.
    const may = await mayWrite(login), cmd: Command = may ? parseCommand(comment.body)! : { kind: "unknown", numbers: [], said: comment.body.match(/^\/tranche( (approve|changes|plan)\b)?/i)![0] }, { kind, numbers } = cmd;
    const no = async (why: string) => { notes.push(`⚠️ ${safe(login)}'s \`${cmd.kind === "unknown" ? cmd.said.replace(/[^\w\s/#&:;,.!?'()-]/g, "").replace(/\s+/g, " ") : `/tranche ${kind === "run" ? "" : kind}`.trimEnd()}\` wasn't counted: ${why}`); await react("confused"); };
    if (!may) { await no("only people with write access can do that."); continue; }
    if (cmd.kind === "unknown") { await no(/^\/tranche\s+undo\b/.test(cmd.said) ? "to take back a decision here, delete the comment that made it." : "Tranche doesn't understand it. Write it like `/tranche approve 1 3` or `/tranche changes 1: what to fix`, with nothing after the numbers of an approval."); continue; }
    if (cmd.kind === "plan") { review = { ...cmd.plan, approvals: review?.approvals ?? [] }; by = login; replanned = true; await react("+1"); continue; }
    if (kind === "run") { asked = true; await react("+1"); continue; }
    if (login === pr.user?.login) { await no(kind === "approve" ? "you can't approve your own PR." : "you can't review your own PR."); continue; }
    if (!review || !old || replanned) { await no("the pieces weren't shown yet. Please look at them first."); continue; }
    if (comment.updated_at !== comment.created_at) { await no("the comment was edited. Please post a new one."); continue; }
    // GitHub's times are whole seconds, and nobody reads a report in ten of them.
    if (Date.parse(comment.created_at) < Date.parse(old.shown) + 10_000) { await no("the report changed around the same time. Please look again."); continue; }
    try { review = approve(review, numbers, login, comment.created_at, cmd.kind === "changes" ? cmd.said : undefined);
      // The plan they approved said which approved edits are gone, so that has been seen now.
      if (cmd.kind === "approve") { const seen = new Set(orphans(review)); review = { ...review, approvals: review.approvals.filter((a) => !seen.has(a)) }; }
      await react("+1"); } catch (e) { await no((e as Error).message); }
  }

  if (!review && !asked && !big && !broken) { await wait(); return "no plan shared yet"; }
  const src = fetch(url), last = Math.max(old?.last ?? 0, ...(changedBy ? comments : todo).map((x) => x.id));
  // A PR can end up with no changes, for example when they were merged another way. The decisions are kept in case there are some again.
  if (git(src.repo, ["rev-parse", `${src.base}^{tree}`]) === git(src.repo, ["rev-parse", `${src.head}^{tree}`])) {
    const kept: State = { review: review!, by, shown: now().toISOString(), last };
    if (mine) await api("PATCH", `/repos/${repo}/issues/comments/${mine.id}`, { body: [pack(kept, pack(kept).length > LIMIT - 5000), "### Tranche: there's nothing to review", "", ...notes.flatMap((n) => [`> ${n}`, ""]), `As of ${src.head.slice(0, 7)}, this PR changes nothing.`].join("\n") });
    await tell("success", "This PR changes nothing", src.head);
    return "nothing to review";
  }
  for (const head of new Set((review?.approvals ?? []).flatMap((a) => [a.head, ...(a.base ? [a.base] : [])]))) {
    try { git(src.repo, ["fetch", "-q", "--depth=1", "--filter=blob:none", "--no-tags", "origin", head]); } catch { /* a missing version is reported as "check again" */ }
  }
  let rules: string | undefined; try { rules = utf8(git(src.repo, ["show", `${src.base}:tranche.json`])); } catch { /* optional */ }
  let cfg = {}; try { if (rules !== undefined) cfg = readConfig(rules); } catch (e) { notes.push(`⚠️ This project's own rules weren't used. ${safe((e as Error).message)}`); }
  // A split Tranche made by itself is made again after a push, until someone has decided something about it.
  const r = await analyze(src, { url, before: review, reuse: !!review && (!!by || review.approvals.length > 0), to: { ai: "none" }, cfg, log });
  // Lock files and other generated code can make a small change look big.
  const lines = r.rows.reduce((a, x) => a + x.toReview, 0);
  if (!review && !asked && !broken && lines < minLines!) {
    const n = (x: number, one: string, many: string) => `${x} ${x === 1 ? one : many}`, made = r.rows.reduce((a, x) => a + x.generated, 0), moved = r.rows.reduce((a, x) => a + x.moved, 0);
    const read = new Set(r.c.units.filter((u) => u.added || u.removed).map((u) => u.path)), blank = r.c.files.filter((f) => !read.has(f.path) && (f.oldSha !== f.newSha || f.oldMode !== f.newMode)).length;
    const more = [...(made ? [n(made, "generated line", "generated lines")] : []), ...(moved ? [n(moved, "moved line", "moved lines")] : []), ...(blank ? [n(blank, "file without text changes", "files without text changes")] : [])];
    await tell("success", `Small PR: ${n(lines, "line", "lines")} to read${more.length ? `, not counting ${more.join(" and ").replace(/ and (?=.* and )/, ", ")}` : ""}`, src.head);
    return "too small to split";
  }
  const next = snapshot(r.c, r.plan.pieces, r.approvals), key = (x: Review) => JSON.stringify([x.head, x.pieces.map((p) => p.edits.map((e) => e.print))]);
  const state: State = { review: next, by, shown: old && !changedBy && key(old.review) === key(next) ? old.shown : now().toISOString(), last };
  const body = render(r, url, state, notes, mergeCheck);
  if (mine) await api("PATCH", `/repos/${repo}/issues/comments/${mine.id}`, { body }); else await api("POST", `/repos/${repo}/issues/${number}/comments`, { body });
  const all = r.rows.length, done = r.rows.filter((x) => x.review?.state === "approved").length, sent = r.rows.filter((x) => x.review?.state === "waiting").length;
  if (done === all && orphans(next).length) await tell("pending", "An approved piece was taken out. To confirm that, comment /tranche approve 1", src.head);
  else await tell(done === all ? "success" : sent ? "failure" : "pending", `${done} of ${all} piece${all === 1 ? "" : "s"} approved${sent ? `, ${sent} need${sent === 1 ? "s" : ""} changes` : ""}`, src.head);
  log(`${all} pieces, ${done} approved`);
  return mine ? "updated" : "posted";
}

/** A merge queue tries PRs on a branch of its own, and wants the check on that commit too. It's green when it's green on every PR in there. */
export async function queue({ api, repo, group, server = "https://github.com", wait = (ms) => new Promise<void>((ok) => { setTimeout(ok, ms); }) }: { api: Api; repo: string; group: { head_sha: string; head_ref: string }; server?: string; wait?: (ms: number) => Promise<void> }): Promise<string> {
  const tell = (state: "success" | "pending" | "failure" | "error", said: string, number?: number) => api("POST", `/repos/${repo}/statuses/${group.head_sha}`, { state, description: said.slice(0, 140), context: CHECK, ...(number ? { target_url: `${server}/${repo}/pull/${number}` } : {}) });
  try {
    // The branch is called gh-readonly-queue/main/pr-12-<the commit it starts from>. That commit is the end of the branch ahead of it, if there is one.
    const parse = (ref: string) => { const m = ref.match(/^refs\/heads\/(gh-readonly-queue\/.+\/)pr-(\d+)-([0-9a-f]{40,64})$/); if (!m) throw new Error(`Tranche doesn't know this kind of queue branch: ${ref}`); return { queue: m[1], number: Number(m[2]), base: m[3] }; };
    const last = parse(group.head_ref), ahead = new Map<string, ReturnType<typeof parse>>(), prs = [last.number];
    for (let page = 1, more = true; more; page++) {
      const got: { ref: string; object: { sha: string } }[] = await api("GET", `/repos/${repo}/git/matching-refs/heads/${last.queue.split("/").map(encodeURIComponent).join("/")}pr-?per_page=100&page=${page}`);
      for (const x of got) ahead.set(x.object.sha, parse(x.ref));
      more = got.length === 100;
    }
    for (let at = ahead.get(last.base); at && !prs.includes(at.number); at = ahead.get(at.base)) prs.push(at.number);
    for (const number of prs) {
      for (let tries = 1; ; tries++) {
        const pr = await api("GET", `/repos/${repo}/pulls/${number}`);
        if (pr.merged) break;
        let now: { state: string; description: string | null } | undefined;
        for (let page = 1, more = true; more && !now; page++) { const got: any[] = await api("GET", `/repos/${repo}/commits/${pr.head.sha}/statuses?per_page=100&page=${page}`); now = got.find((x) => x.context === CHECK); more = got.length === 100; }
        if (now?.state === "success") break;
        // Another run may be reading this PR right now.
        if ((!now || now.state === "pending") && tries < 4) { await wait(10_000); continue; }
        await tell("failure", `#${number} can't merge yet: ${now?.description || "it has no Tranche check"}`, number);
        return `#${number} isn't ready`;
      }
    }
    await tell("success", prs.length === 1 ? `#${prs[0]} passed the check` : `All ${prs.length} PRs here passed the check`, prs[0]);
    return `${prs.length} in the queue, all ready`;
  } catch (e) { await tell("error", "Tranche couldn't check this merge queue. The run's log says why").catch(() => {}); throw e; }
}

/** GitHub's API. A short outage is waited out, because a run that dies can leave an old green check behind. */
export function github(env: NodeJS.ProcessEnv, fetch = globalThis.fetch, wait = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); })): Api {
  return async (method, path, body) => {
    // Sending a comment or a reaction again could post it twice.
    const again = method !== "POST" || path === "/graphql" || path.includes("/statuses/");
    for (let tries = 1; ; tries++) {
      let why: string, pause = 1000 * 3 ** (tries - 1);
      try {
        const r = await fetch(path === "/graphql" ? env.GITHUB_GRAPHQL_URL! : `${env.GITHUB_API_URL}${path}`, { method, headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "tranche" }, body: body === undefined ? undefined : JSON.stringify(body) });
        if (r.ok) return r.status === 204 ? undefined : await r.json();
        const said = (await r.text()).slice(0, 300), slow = r.status === 429 || (r.status === 403 && /rate limit/i.test(said));
        why = `GitHub said ${r.status} for ${method} ${path}: ${said}`;
        if (slow) pause = Math.min(60, Number(r.headers.get("retry-after")) || 20) * 1000;
        else if (r.status < 500) tries = Infinity;
      } catch (e) { why = `couldn't reach GitHub for ${method} ${path}: ${(e as Error).message}`; }
      if (!again || tries >= 4) throw new Error(why);
      await wait(pause);
    }
  };
}

export async function main() {
  const env = process.env, event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH!, "utf8")), number = event.pull_request?.number ?? (event.issue?.pull_request ? event.issue.number : undefined);
  if (!number && !event.merge_group) return console.log("Not a pull request, so there is nothing to do.");
  const min = env.TRANCHE_MIN_LINES?.trim(), check = env.TRANCHE_MERGE_CHECK?.trim() || "false";
  if (min && !/^\d+$/.test(min)) throw new Error(`min-lines has to be a whole number, such as 300, not "${min}".`);
  if (!/^(true|false)$/.test(check)) throw new Error(`merge-check has to be true or false, not "${check}".`);
  const mergeCheck = check === "true";
  if (mergeCheck && !min) throw new Error("merge-check needs min-lines, so Tranche knows which PRs are small enough to skip.");
  // With pull_request, GitHub doesn't let runs for forks take a green check back, and skips commits that say [skip ci].
  if (mergeCheck && env.GITHUB_EVENT_NAME === "pull_request") throw new Error("merge-check needs `pull_request_target` in the workflow file instead of `pull_request`. See https://github.com/tranchehq/tranche/blob/main/docs/github.md");
  // GitHub drops a waiting run when a newer one arrives. So with the merge check on, every run does everything, in case it replaced one that mattered.
  if (!mergeCheck && event.comment && !forUs(event.comment.body)) return console.log("Not a Tranche command.");
  const api = github(env);
  // Without the merge check there's nothing to say about a queue.
  if (event.merge_group) return console.log(mergeCheck ? await queue({ api, repo: env.GITHUB_REPOSITORY!, group: event.merge_group, server: env.GITHUB_SERVER_URL }) : "Nothing to check in a merge queue.");
  try { console.log(await run({ api, repo: env.GITHUB_REPOSITORY!, number, server: env.GITHUB_SERVER_URL, ...(min ? { minLines: Number(min) } : {}), mergeCheck })); }
  catch (e) {
    // GitHub never lets a run started by a fork or by Dependabot write anything. Failing would only put a red cross on the PR.
    const from = event.pull_request?.head?.repo?.full_name;
    if (mergeCheck || !event.pull_request || (from === env.GITHUB_REPOSITORY && env.GITHUB_ACTOR !== "dependabot[bot]") || !/said 403/.test((e as Error).message)) {
      if (/said 403 for POST \S*\/statuses\//.test((e as Error).message)) throw new Error("GitHub doesn't let this workflow set the merge check. Add `statuses: write` under `permissions` in the workflow file.");
      throw e;
    }
    console.log("This PR comes from a fork or from Dependabot, so GitHub doesn't let this run comment. Someone with write access can comment /tranche on the PR instead.");
  }
}
