import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { github, hasPlan, pack, parseCommand, planComment, queue, run, safe, unpack, type Api } from "../src/action.ts";
import { git } from "../src/git.ts";
import { approve, snapshot } from "../src/review.ts";
import { readChange } from "../src/units.ts";
import { change } from "./helper.ts";

const L = (n: string, x = "") => Array.from({ length: 200 }, (_, i) => `${n}${i} = ${i}${i === 5 ? x : ""}\n`).join("");
const BOT = { login: "github-actions[bot]", type: "Bot" }, T0 = Date.parse("2026-01-01T00:00:00Z"), at = (s: number) => new Date(T0 + s * 1000).toISOString().replace(".000", "");

/** A pretend GitHub holding one PR, two files, and whatever people comment. */
function world() {
  const c = change({ "k.txt": "k\n" }, { "a.py": L("a"), "b.py": L("b") });
  const w = { c, base: c.base, head: c.head, clock: 0, comments: [] as any[], reactions: [] as string[], editor: { login: "github-actions", __typename: "Bot" } as any, draft: false, minLines: undefined as number | undefined, check: false, statuses: [] as any[], twins: [] as any[], ref: "fix", broken: false, flaky: false, left: "" };
  const api: Api = async (method, path, body: any) => {
    if (path.endsWith("/permission") && w.flaky) { w.flaky = false; throw new Error(`GitHub said 502 for ${path}`); }
    if (path.endsWith("/permission") && path.includes(`/${w.left}/`)) return { permission: "read" };
    if (path.endsWith("/permission")) return { permission: { sam: "write", ann: "admin", dev: "write" }[path.split("/").at(-2)!] ?? "read" };
    if (path.endsWith("/reactions")) return void w.reactions.push(body.content);
    if (path === "/graphql") return w.editor === "broken" ? { errors: [{ message: "no" }] } : { data: { node: { editor: w.editor } } };
    if (path.includes("/statuses/")) return void w.statuses.push({ sha: path.split("/").at(-1), ...body });
    if (path.includes("/pulls?")) return w.twins.slice((Number(path.split("page=").at(-1)) - 1) * 100).slice(0, 100);
    if (method === "PATCH") return void (w.comments.find((x) => path.endsWith(`/${x.id}`)).body = body.body);
    if (method === "POST") return void w.comments.push({ id: 1000 + w.comments.length, node_id: "n", body: body.body, user: BOT, created_at: at(w.clock), updated_at: at(w.clock) });
    if (path.includes("/comments?")) return path.endsWith("page=1") ? w.comments : [];
    return { state: "open", user: { login: "dev" }, draft: w.draft, additions: 400, deletions: 0, head: { sha: w.head, ref: w.ref } };
  };
  const plan = (order = ["u1", "u2"]) => planComment(snapshot(c, order.map((u) => ({ title: `Piece ${u}`, purpose: "p", risk: "low", reason: "r", units: [u] }))));
  const say = (login: string, body: string, s: number, more = {}) => w.comments.push({ id: 1000 + w.comments.length, body, user: { login, type: "User" }, created_at: at(s), updated_at: at(s), ...more });
  const go = (s: number) => { w.clock = s; return run({ api, repo: "o/r", number: 1, minLines: w.minLines, mergeCheck: w.check, now: () => new Date(T0 + s * 1000), log() {}, fetch: () => { if (w.broken) throw new Error("boom"); return { repo: w.c.repo, base: w.base, head: w.head, title: "t", label: "r-1" }; } }); };
  const push = (files: Record<string, string>) => {
    git(c.repo, ["read-tree", c.head]);
    for (const [p, s] of Object.entries(files)) git(c.repo, ["update-index", "--add", "--cacheinfo", `100644,${git(c.repo, ["hash-object", "-w", "--stdin"], s).trim()},${p}`]);
    w.head = git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-p", c.base, "-m", "x"]).trim();
  };
  say("dev", plan(), -1);
  return { w, say, go, push, plan, report: () => w.comments.find((x) => x.user === BOT)?.body as string };
}

test("a team approves in comments, and a push only reopens what it touched", async () => {
  const { w, say, go, push, report } = world();
  assert.equal(await go(0), "posted"); assert.match(report(), /review this in 2 pieces/);
  say("sam", "/tranche approve 1", 60); say("ann", "/tranche approve 2", 61);
  assert.equal(await go(62), "updated"); assert.match(report(), /2 of 2 pieces approved/); assert.match(report(), /by sam on 2026-01-01/);
  push({ "b.py": L("b", " + 1") });
  await go(120); assert.match(report(), /1 of 2 pieces approved/); assert.match(report(), /2 new of 200 .*🔁 Changed/);
  assert.equal(w.comments.filter((x) => x.user === BOT).length, 1);
  await go(130); assert.match(report(), /1 of 2/);
});

test("asking for changes is remembered, so the next push shows only the fix", async () => {
  const { w, say, go, push, report } = world(); await go(0);
  say("sam", "/tranche changes 2: line 5 is wrong @ann <b>", 60); await go(61);
  assert.match(report(), /🔴 Needs changes/); assert.match(report(), /asked by sam/); assert.match(report(), /line 5 is wrong/); assert.ok(!/@ann|<b> *\n/.test(report()));
  push({ "b.py": L("b", " + 1") }); await go(120);
  assert.match(report(), /2 new of 200 .*🔁 Changed after a request/); assert.match(report(), /Changed since sam asked for changes: 2 lines/); assert.match(report(), /check whether it still applies/);
  say("ann", "/tranche approve 2", 180); await go(181);
  assert.match(report(), /1 of 2 pieces approved/); assert.equal(w.reactions.at(-1), "+1");
});

test("every new line is shown when it fits, and there's a link to the rest when it doesn't", async () => {
  const more = (n: number, wide: number) => L("b") + Array.from({ length: n }, (_, i) => `new${i} = "${"x".repeat(wide)}"\n`).join("") + "last = 1\n";
  for (const [n, wide, all] of [[300, 5, true], [600, 300, false]] as const) {
    const { w, say, go, push, report } = world(); await go(0); say("sam", "/tranche approve 2", 60); await go(61); const seen = w.head;
    push({ "b.py": more(n, wide) }); await go(120);
    assert.equal(report().includes("+last = 1"), all); assert.equal(/isn't all of it|don't fit here/.test(report()), !all); assert.match(report(), new RegExp(`${n + 1} lines to read`));
    if (!all) assert.ok(report().includes(`/files/${seen}..${w.head})`));
  }
});

test("approvals that shouldn't count don't", async () => {
  const cases: [string, string, number, object, RegExp][] = [
    ["stranger", "/tranche approve 1", 60, {}, /only people with write access/],
    ["dev", "/tranche approve 1", 60, {}, /approve your own PR/],
    ["sam", "/tranche approve 1", 60, { updated_at: at(70) }, /edited/],
    ["sam", "/tranche approve 1", 5, {}, /changed around the same time/],
    ["sam", "/tranche approve 9", 60, {}, /1 to 2/],
    ["dev", "/tranche changes 1: no", 60, {}, /review your own PR/],
    ["stranger", "/tranche changes 1: no", 60, {}, /only people with write access/],
  ];
  for (const [who, body, s, more, why] of cases) {
    const { w, say, go, report } = world(); await go(0); say(who, body, s, more); await go(90);
    assert.match(report(), why); assert.match(report(), /review this in 2 pieces/); assert.deepEqual(w.reactions, ["+1", "confused"]);
  }
});

test("a comment posted before the latest version was shown can't approve it", async () => {
  const { say, go, push, report } = world(); await go(0);
  push({ "b.py": L("b", " + 1") }); await go(100); say("sam", "/tranche approve 2", 105); await go(110);
  assert.match(report(), /changed around the same time/); assert.match(report(), /review this in 2 pieces/);
});

test("nobody can forge a report, and nothing is posted until someone with access shares a plan", async () => {
  const { w, say, go, plan, report } = world(); await go(0); say("sam", "/tranche approve 1", 60); await go(61);
  const forged = report(); w.comments.length = 0; say("stranger", forged, 70); say("stranger", plan(), 71); say("stranger", "/tranche", 72);
  assert.equal(await go(80), "no plan shared yet"); assert.equal(report(), undefined);
  say("ann", plan(), 90); assert.equal(await go(91), "posted"); assert.match(report(), /review this in 2 pieces/); assert.match(report(), /shared by ann/);
});

test("a new plan keeps approvals of the same edits, but can't be approved before it's shown", async () => {
  const { say, go, plan, report } = world(); await go(0); say("sam", "/tranche approve 1", 60); await go(61);
  say("ann", plan(["u2", "u1"]), 100); say("sam", "/tranche approve 1", 101); await go(102);
  assert.match(report(), /weren't shown yet/); assert.match(report(), /\| 1 \| Piece u2 .*Not reviewed/); assert.match(report(), /\| 2 \| Piece u1 .*✅ Approved/);
});

test("a plan can't leave edits out or bring its own approvals", async () => {
  const { w, say, go, report } = world(); w.comments.length = 0;
  const bad = { head: "x", pieces: [{ title: "Only this", purpose: "", risk: "none", reason: "", edits: [] }], approvals: [{ print: "p" }] };
  say("sam", planComment(bad as any), 1); await go(2);
  assert.match(report(), /Added since this PR was split.*400/); assert.match(report(), /one piece/); assert.deepEqual(unpack(report())!.review.approvals, []);
});

test("commands, hidden state and outside text are read strictly", () => {
  assert.deepEqual(parseCommand("/tranche approve 1, 3"), { kind: "approve", numbers: [1, 3] });
  assert.deepEqual(parseCommand("/tranche \n")?.kind, "run");
  assert.deepEqual(parseCommand("/tranche changes 1, 3: fix 2 things"), { kind: "changes", numbers: [1, 3], said: "fix 2 things" });
  assert.deepEqual(parseCommand("/tranche changes 2\nwhy\nnot"), { kind: "changes", numbers: [2], said: "why\nnot" });
  for (const [s, numbers] of [["1-3", [1, 2, 3]], ["1 - 2, 4", [1, 2, 4]], ["#1, #2 and 4", [1, 2, 4]], ["1 & 2", [1, 2]]] as const) assert.deepEqual(parseCommand(`/tranche approve ${s}`), { kind: "approve", numbers }, s);
  assert.deepEqual(parseCommand("/tranche changes 1 because 2 is wrong"), { kind: "changes", numbers: [1], said: "because 2 is wrong" }); assert.deepEqual(parseCommand("/tranche changes 2 10ms is slow"), { kind: "changes", numbers: [2], said: "10ms is slow" });
  for (const s of ["please /tranche", " /tranche approve 1", "\n/tranche approve 1", "> /tranche approve 1", "/tranches"]) assert.equal(parseCommand(s), undefined, s);
  // Anything else gets an answer, so nobody thinks it was counted.
  for (const s of ["/tranche approve", "/tranche approve all", "/tranche approve 3-1", "/tranche approve 1 but not 2", "/tranche approve 1\nnot really", "/tranche changes", "/tranche changes: 1", "/tranche undo 1", "/tranche plan\nhello"]) assert.equal(parseCommand(s)?.kind, "unknown", s);
  const t0 = Date.now(); parseCommand("/tranche approve 1" + " ".repeat(60_000) + "x"); parseCommand("/tranche changes " + "1 ".repeat(30_000) + "-"); assert.ok(Date.now() - t0 < 2000, "a strange comment doesn't take long");
  assert.equal(unpack("hello"), undefined); assert.equal(unpack("<!-- tranche:v1 AAAA -->"), undefined);
  const s = { review: { head: "h", pieces: [], approvals: [] }, by: "sam", shown: "x", last: 3 }; assert.deepEqual(unpack(pack(s) + "\nmore"), s);
  const t = safe("hi @team <img src=x> [a](https://evil.example) #12 `@keep|x`");
  assert.ok(!/@team|<img|(?<!\\)\]|https:\/\/|#12/.test(t)); assert.ok(t.includes("`@keep\\|x`"));
});

test("if anyone else edits Tranche's comment, the approvals are cleared and old commands can't be replayed", async () => {
  const { w, say, go, report } = world(); await go(0); say("sam", "/tranche approve 1", 60); await go(61);
  const mine = w.comments.find((x) => x.user === BOT), s = unpack(mine.body)!;
  mine.body = mine.body.replace(/^<!-- tranche:v1 [\w+/=]+ -->/, pack({ ...s, last: 0, shown: at(0), review: approve(s.review, [2], "sam", at(60)) })); w.editor = { login: "dev", __typename: "User" };
  await go(120); assert.match(report(), /dev edited this comment/); assert.match(report(), /review this in 2 pieces/); assert.equal(unpack(report())!.review.approvals.length, 0);
  w.editor = { login: "github-actions", __typename: "Bot" }; await go(130); assert.match(report(), /review this in 2 pieces/, "the old approval isn't read again");
  say("sam", "/tranche approve 1 2", 200); await go(201); assert.match(report(), /2 of 2 pieces approved/);
});

test("an approval lasts only as long as the comment behind it", async () => {
  const { w, say, go, report } = world(); await go(0); say("sam", "/tranche approve 1", 60); say("ann", "/tranche approve 2", 61); w.editor = "broken"; await go(62); assert.match(report(), /2 of 2/, "a failed check on the editor doesn't lose approvals");
  w.comments.find((x) => x.user.login === "sam").updated_at = at(70); await go(80); assert.match(report(), /1 of 2 pieces approved/); assert.match(report(), /sam's earlier decision no longer counts/);
  w.comments = w.comments.filter((x) => x.user.login !== "ann"); await go(90); assert.match(report(), /ann's earlier decision/); assert.match(report(), /review this in 2 pieces/);
});

test("a command that isn't understood gets an answer", async () => {
  const { w, say, go, report } = world(); await go(0);
  say("sam", "/tranche approve 1 LGTM `x`", 60); say("sam", "/tranche undo 1", 61); await go(62);
  assert.match(report(), /`\/tranche approve 1 LGTM x` wasn't counted: .*approve 1 3/); assert.match(report(), /delete the comment that made it/); assert.match(report(), /review this in 2 pieces/); assert.deepEqual(w.reactions.slice(-2), ["confused", "confused"]);
  await go(120); assert.doesNotMatch(report(), /wasn't counted/, "it's only said once");
});

test("a PR that ends up with no changes keeps its decisions, and a mistake in the project's rules is said", async () => {
  const { w, say, go, push, report } = world(); await go(0); say("sam", "/tranche approve 1", 60); await go(61); const first = w.head;
  w.head = git(w.c.repo, ["commit-tree", `${w.c.base}^{tree}`, "-p", w.c.base, "-m", "x"]).trim();
  assert.equal(await go(120), "nothing to review"); assert.match(report(), /this PR changes nothing/); assert.equal(unpack(report())!.review.approvals.length, 1);
  w.head = first; await go(180); assert.match(report(), /1 of 2 pieces approved/);
  const bad = world(); git(bad.w.c.repo, ["read-tree", bad.w.c.base]); git(bad.w.c.repo, ["update-index", "--add", "--cacheinfo", `100644,${git(bad.w.c.repo, ["hash-object", "-w", "--stdin"], '{"careful":["("]}').trim()},tranche.json`]);
  bad.w.base = git(bad.w.c.repo, ["commit-tree", git(bad.w.c.repo, ["write-tree"]).trim(), "-m", "x"]).trim(); await bad.go(0); assert.match(bad.report(), /own rules weren't used\. tranche\.json can't be used: "\(" isn't a valid pattern/);
  assert.ok(push);
});

test("a big PR is split by itself only where that's switched on, and not while it's a draft or mostly generated", async () => {
  const { w, go, report } = world(); w.comments.length = 0;
  assert.equal(await go(0), "no plan shared yet"); w.minLines = 500; assert.equal(await go(1), "no plan shared yet");
  w.minLines = 300; w.draft = true; assert.equal(await go(2), "no plan shared yet"); w.draft = false;
  assert.equal(await go(3), "posted"); assert.match(report(), /review this in 2 pieces/); assert.match(report(), /Split by file, without AI/); assert.doesNotMatch(report(), /written by AI|shared by|\*\*Check:/);
  const lock = change({ x: "" }, { "package-lock.json": "{}\n".repeat(400), "a.txt": "a\n" }); w.comments.length = 0; Object.assign(w, { base: lock.base, head: lock.head }); w.c.repo = lock.repo;
  assert.equal(await go(4), "too small to split"); assert.equal(report(), undefined);
});

test("anyone with write access can ask for a split, and nobody else", async () => {
  const { w, say, go, report } = world(); w.comments.length = 0;
  say("eve", "/tranche", 1); assert.equal(await go(2), "no plan shared yet"); assert.equal(report(), undefined);
  say("sam", "/tranche approve 1", 3); assert.equal(await go(4), "no plan shared yet");
  say("sam", "/tranche", 5); assert.equal(await go(6), "posted"); assert.match(report(), /0 of|review this in 2 pieces/); assert.match(report(), /weren't shown yet/, "an approval from before the pieces were shown doesn't count");
});

test("a split without AI is made again after a push until someone decides something, and an AI's split can replace it", async () => {
  const { w, say, go, push, plan, report } = world(); w.comments.length = 0; w.minLines = 300;
  await go(0); push({ "c.py": L("c") }); assert.equal(await go(20), "updated"); assert.match(report(), /review this in 3 pieces/); assert.doesNotMatch(report(), /Added since/); assert.equal(hasPlan(report(), true), false, "watch may still share an AI's split");
  say("sam", "/tranche approve 1", 60); await go(61); assert.match(report(), /1 of 3 pieces approved/); assert.equal(hasPlan(report(), true), true);
  push({ "c.py": L("c"), "d.py": L("d") }); await go(80); assert.match(report(), /1 of 4 pieces approved/); assert.match(report(), /Added since this PR was split/);
  say("dev", plan(), 90); await go(91); assert.match(report(), /Split shared by dev/); assert.match(report(), /✅ Approved/, "the approval of the same edits is kept");
});

const checked = () => { const x = world(); x.w.comments.length = 0; x.w.check = true; x.w.minLines = 300; return { ...x, now: () => { const s = x.w.statuses.at(-1); assert.equal(s.sha, x.w.head); assert.equal(s.context, "Tranche"); return `${s.state}: ${s.description}`; } }; };

test("the merge check turns green only when every piece is approved, and a push takes that back", async () => {
  const { w, say, go, push, now, report } = checked();
  await go(0); assert.equal(now(), "pending: 0 of 2 pieces approved"); assert.match(report(), /check turns green when every piece/);
  say("dev", "/tranche approve 1 2", 60); await go(61); assert.equal(now(), "pending: 0 of 2 pieces approved");
  say("sam", "/tranche approve 1", 120); say("ann", "/tranche changes 2: no", 121); await go(122); assert.equal(now(), "failure: 1 of 2 pieces approved, 1 needs changes");
  say("sam", "/tranche approve 2", 180); await go(181); assert.equal(now(), "success: 2 of 2 pieces approved");
  push({ "b.py": L("b", " + 1") }); await go(240); assert.equal(now(), "pending: 1 of 2 pieces approved");
  say("ann", "/tranche approve 2", 300); await go(301); assert.match(now(), /^success/);
  w.comments = w.comments.filter((x) => x.created_at !== at(300)); await go(360); assert.equal(now(), "pending: 1 of 2 pieces approved");
});

test("small PRs pass the merge check by the real line count, and drafts wait", async () => {
  const { w, go, now, push } = checked(); w.minLines = 401;
  assert.equal(await go(0), "too small to split"); assert.equal(now(), "success: Small PR: 400 lines to read"); assert.equal(w.comments.length, 0);
  // GitHub still says 400 lines here.
  push({ "c.py": L("c") }); assert.equal(await go(60), "posted"); assert.match(now(), /^pending: 0 of 3/);
  const d = checked(); d.w.draft = true; assert.equal(await d.go(0), "no plan shared yet"); assert.match(d.now(), /^pending: Waiting until this draft/);
  d.w.draft = false; d.w.head = d.w.base; await d.go(60); assert.equal(d.now(), "success: This PR changes nothing");
});

test("a green merge check can't be borrowed from another PR or outlive a failed run", async () => {
  const { w, go, now, say } = checked(); w.minLines = 1000; const twin = { number: 7, state: "open", head: { sha: w.head } };
  w.twins = [twin]; await go(0); assert.match(now(), /^pending: #7 has the same commits/);
  w.twins = [...Array.from({ length: 99 }, () => ({ ...twin, head: { sha: "other" } })), { ...twin, number: 1 }]; await go(1); assert.match(now(), /^success/);
  w.twins.push(twin); await go(2); assert.match(now(), /^pending: #7/);
  w.twins = []; for (const [ref, want] of [["deadbeef1", /^pending: This branch is named/], ["add-face", /^success/]] as const) { w.ref = ref; await go(3); assert.match(now(), want); }
  w.broken = true; await assert.rejects(go(2), /boom/); assert.match(now(), /^error/); assert.match(w.statuses.at(-2).description, /Reading the latest/); assert.equal(w.statuses.at(-2).state, "pending");
  const off = world(); await off.go(0); off.say("sam", "/tranche approve 1 2", 60); await off.go(61); assert.equal(off.w.statuses.length, 0);
});

test("what a small PR leaves out of its line count is said", async () => {
  const { go, now, push } = checked(); push({ "a.py": "a = 1\n", "x.wasm": "\0\0", "package-lock.json": "{\n}\n" });
  await go(0); assert.equal(now(), "success: Small PR: 201 lines to read, not counting 2 generated lines and 1 file without text changes");
  const block = Array.from({ length: 30 }, (_, i) => `value_${i} = compute(${i}, "some text")\n`).join(""), bin = (x: string) => Buffer.from("\0" + "abcdefgh\n".repeat(400) + x);
  const x = checked(), c = change({ "a.py": `one = 1\n${block}`, "b.py": "two = 2\n", "old.bin": bin("1"), "same.bin": bin("same") }, { "a.py": "one = 1\n", "b.py": `two = 2\n${block}`, "old.bin": null, "new.bin": bin("2"), "same.bin": null, "moved.bin": bin("same") });
  Object.assign(x.w, { c, base: c.base, head: c.head }); await x.go(0); assert.equal(x.now(), "success: Small PR: 0 lines to read, not counting 30 moved lines and 1 file without text changes");
});

test("approvals are stored in less room when a PR has very many edits, and nothing is lost", async () => {
  const many = (n: number, f = (i: number) => `x${i} = ${i}\n`) => Array.from({ length: n * 9 }, (_, i) => (i % 9 ? `k${i}\n` : f(i))).join("");
  const go = (n: number) => { const c = change({ "a.txt": many(n) }, { "a.txt": many(n, (i) => `y${i} = ${i}\n`), "b.txt": "b\n" }); return snapshot(c, [{ title: "A", purpose: "", risk: "low", reason: "", units: c.units.filter((u) => u.path === "a.txt").map((u) => u.id) }, { title: "B", purpose: "", risk: "low", reason: "", units: c.units.filter((u) => u.path === "b.txt").map((u) => u.id) }]); };
  const r = approve(go(800), [1], "sam", at(1)), state = { by: "x", shown: at(0), last: 1 };
  const moved = { ...r, approvals: [...approve(r, [2], "ann", at(2), "no").approvals.map((m) => (m.path === "a.txt" ? { ...m, at: m.at + (m.at > 3000 ? 5 : 3), blob: "older" } : m)), { ...r.approvals[0], print: "gone" }] };
  for (const review of [r, moved, { ...r, approvals: [] }]) assert.deepEqual(unpack(pack({ ...state, review }, true)), { ...state, review });
  assert.ok(pack({ ...state, review: moved }).length > 65_000); assert.ok(pack({ ...state, review: moved }, true).length < 50_000);
});

test("a PR with very many edits can still be approved, and one with too many says so", async () => {
  const many = (n: number, to = "x") => Array.from({ length: n * 9 }, (_, i) => (i % 9 ? `k${i}\n` : `${to}${i} = ${i}\n`)).join("");
  const { w, say, go, push, now } = checked(); push({ "a.txt": many(700) }); w.base = w.head; push({ "a.txt": many(700, "y") });
  await go(0); assert.equal(now(), "pending: 0 of 1 piece approved"); say("sam", "/tranche approve 1", 60); await go(61); assert.equal(now(), "success: 1 of 1 piece approved");
  push({ "a.txt": many(700, "y").replace("y0 = 0", "y0 = 1") }); await go(120); assert.equal(now(), "pending: 0 of 1 piece approved"); say("sam", "/tranche approve 1", 180); await go(181); assert.match(now(), /^success/);
  w.head = w.base; await go(240); assert.equal(now(), "success: This PR changes nothing"); assert.ok(w.comments.every((x) => x.body.length <= 65_000));
  const big = checked(); big.push({ "a.txt": many(1500) }); big.w.base = big.w.head; big.push({ "a.txt": many(1500, "y") }); await assert.rejects(big.go(0), /too many separate edits/); assert.match(big.now(), /^error: This PR has too many separate edits.*smaller PRs/);
});

test("sharing a new split can't hide that an approved edit was taken out", async () => {
  const old = "def ok(u):\n    return u.admin\n", safe = "def ok(u):\n    if u.banned:\n        return False\n    return u.admin\n";
  for (const more of ["", "last = 1\n"]) {
    const x = checked(), c = change({ "auth.py": old, "k.txt": "k\n" }, { "a.txt": L("a"), "auth.py": safe }), { w, say, go, now, report } = x; Object.assign(w, { c, base: c.base, head: c.head });
    const plan = (title: string) => { const n = readChange(c.repo, w.base, w.head); return planComment(snapshot(n, [{ title, purpose: "p", risk: "low", reason: "r", units: n.units.map((u) => u.id) }])); };
    const put = (files: Record<string, string>) => { git(c.repo, ["read-tree", c.head]); for (const [p, s] of Object.entries(files)) git(c.repo, ["update-index", "--add", "--cacheinfo", `100644,${git(c.repo, ["hash-object", "-w", "--stdin"], s).trim()},${p}`]); w.head = git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-p", c.base, "-m", "x"]).trim(); };
    say("dev", plan("One"), -1); await go(0); say("sam", "/tranche approve 1", 60); await go(61); assert.match(now(), /^success/);
    put({ "auth.py": old, "a.txt": L("a") + more }); await go(120); assert.match(now(), /^pending/);
    say("dev", plan("Two"), 180); await go(181); assert.match(now(), /^pending/); assert.match(report(), /doesn't change this file any more/); await go(200); assert.match(now(), /^pending/);
    say("dev", plan("Three"), 240); await go(241); assert.match(now(), /^pending/);
    say("sam", "/tranche approve 1", 300); await go(301); assert.match(now(), /^success/); await go(302); assert.match(now(), /^success/);
  }
});

test("a file name can't use hidden characters to look like another one", async () => {
  const { w, go, report } = checked(), c = change({ "k.txt": "k\n" }, { "safe\u202Egnp.sh": L("a"), "b\u200Bc.txt": L("b") }); Object.assign(w, { c, base: c.base, head: c.head });
  await go(0); assert.doesNotMatch(report(), /[\u202e\u200b]/); assert.match(report(), /safe<U\+202E>gnp\.sh/);
});

test("the merge check waits when a whole approved piece is taken out, until someone else confirms it", async () => {
  const { w, say, go, now, report } = checked(), c = w.c, drop = () => { git(c.repo, ["read-tree", c.head]); git(c.repo, ["update-index", "--force-remove", "b.py"]); w.head = git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-p", c.base, "-m", "x"]).trim(); };
  await go(0); say("sam", "/tranche approve 1 2", 60); await go(61); assert.match(now(), /^success/);
  drop(); await go(120); assert.match(now(), /^pending: An approved piece was taken out/); assert.match(report(), /no longer in the PR: `b\.py`\. Approving any piece confirms/);
  say("dev", "/tranche approve 1", 180); await go(181); assert.match(now(), /^pending: An approved/);
  say("ann", "/tranche approve 1", 240); await go(241); assert.equal(now(), "success: 1 of 1 piece approved"); await go(242); assert.match(now(), /^success/);
});

test("approved code that reached the base branch another way wasn't taken out", async () => {
  const { w, say, go, now, report } = checked(), c = w.c, tree = (from: string, drop: string, parent: string) => { git(c.repo, ["read-tree", from]); if (drop) git(c.repo, ["update-index", "--force-remove", drop]); return git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-p", parent, "-m", "x"]).trim(); };
  await go(0); say("sam", "/tranche approve 1 2", 60); await go(61); assert.match(now(), /^success/);
  // Only b.py lands on main, and the PR is brought up to date with it.
  git(c.repo, ["read-tree", c.base]); const id = git(c.repo, ["rev-parse", `${c.head}:b.py`]).trim(); git(c.repo, ["update-index", "--add", "--cacheinfo", `100644,${id},b.py`]);
  const main = git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-p", c.base, "-m", "x"]).trim(); w.base = main; w.head = tree(c.head, "", main);
  await go(120); assert.equal(now(), "success: 1 of 1 piece approved"); assert.doesNotMatch(report(), /no longer in the PR/);
});

test("approving again settles what was taken out, also without the merge check", async () => {
  const { w, say, go, report } = checked(), c = w.c; w.check = false;
  await go(0); say("sam", "/tranche approve 1 2", 60); await go(61);
  git(c.repo, ["read-tree", c.head]); git(c.repo, ["update-index", "--force-remove", "b.py"]); w.head = git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-p", c.base, "-m", "x"]).trim();
  await go(120); assert.match(report(), /no longer in the PR/); say("sam", "/tranche approve 1", 180); await go(181); assert.doesNotMatch(report(), /no longer in the PR/);
});

test("a stranger's comment can't stop or slow Tranche down", async () => {
  const { say, go, report } = world(); await go(0);
  const trap = gzipSync(JSON.stringify({ pieces: [{ edits: [{ at: { valueOf: 1, toString: 1 } }] }] })).toString("base64");
  say("stranger", `/tranche plan\n<!-- tranche:v1 ${trap} -->`, 50); say("stranger", "/tranche approve " + "0-9999 ".repeat(9000), 51); say("sam", "/tranche approve 1 2", 60);
  const start = performance.now(); assert.equal(parseCommand("/tranche approve " + "1-9999 ".repeat(9000).trim())!.kind, "unknown"); assert.ok(performance.now() - start < 1000);
  await go(61); assert.match(report(), /2 of 2 pieces approved/); assert.match(report(), /stranger's `\/tranche plan` wasn't counted: only people/);
  say("sam", `/tranche plan\n<!-- tranche:v1 ${trap} -->`, 70); await go(71);
});

test("when GitHub can't say who somebody is, their request isn't dropped", async () => {
  const { w, say, go, report } = world(); await go(0); say("sam", "/tranche changes 2: this deletes data", 60); w.flaky = true;
  await assert.rejects(go(61), /502/); await go(62); assert.match(report(), /this deletes data/); assert.match(report(), /Needs changes/);
});

test("someone who loses write access no longer counts", async () => {
  const { w, say, go, report } = world(); await go(0); say("sam", "/tranche approve 1", 60); say("ann", "/tranche approve 2", 61); await go(62); w.left = "ann"; await go(63);
  assert.match(report(), /1 of 2 pieces approved/); assert.match(report(), /ann's earlier decision no longer counts, because only people with write access/);
});

test("breaking what's stored clears approvals out loud, in the same comment", async () => {
  const { w, say, go, report } = world(); w.check = true; w.minLines = 300; await go(0); say("sam", "/tranche changes 1: no", 60); await go(61); assert.equal(w.statuses.at(-1).state, "failure");
  const c = w.comments.find((x) => x.user === BOT); c.body = " " + c.body; w.editor = { login: "ann", __typename: "User" }; w.minLines = 100_000; await go(70);
  assert.equal(w.comments.filter((x) => x.user === BOT).length, 1); assert.match(report(), /ann edited this comment.*cleared/); assert.notEqual(w.statuses.at(-1).state, "success");
});

test("capitals work, and a command with a typo gets an answer", () => {
  assert.deepEqual(parseCommand("/Tranche Approve 1 1 2"), { kind: "approve", numbers: [1, 2] }); assert.equal(parseCommand("/TRANCHE")?.kind, "run");
  for (const x of ["/tranche: approve 1", "/tranche-approve 1"]) assert.equal(parseCommand(x)?.kind, "unknown", x);
  assert.equal(parseCommand("/tranches"), undefined); assert.equal((parseCommand("/tranche x\r\r# 2 of 2") as any).said, "/tranche x");
});

test("a plan with many pieces can be shared, and titles show no stray backslashes", async () => {
  const c = change({ k: "" }, Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}.txt`, "a\n"])));
  assert.equal(parseCommand(planComment(snapshot(c, c.units.map((u) => ({ title: u.path, purpose: "", risk: "low", reason: "", units: [u.id] })))))!.kind, "plan");
  const { w, say, go, report } = world(); w.comments.length = 0; say("dev", planComment(snapshot(w.c, [{ title: "user_id_x.py", purpose: "", risk: "low", reason: "", units: ["u1", "u2"] }])), -1);
  await go(0); assert.match(report(), /<b>1\. user_id_x\.py<\/b>/); assert.match(report(), /\| user\\_id\\_x\.py \|/);
});

test("a short GitHub outage is waited out, and nothing is posted twice", async () => {
  const answers = (...codes: number[]) => { let n = 0; const waits: number[] = []; return { waits, calls: () => n, api: github({ GITHUB_API_URL: "https://x", GH_TOKEN: "t" }, async () => new Response("{}", { status: codes[n++] }), async (ms) => void waits.push(ms)) }; };
  const a = answers(502, 503, 200); await a.api("GET", "/a"); assert.deepEqual(a.waits, [1000, 3000]);
  const b = answers(502, 200); await assert.rejects(b.api("POST", "/repos/o/r/issues/1/comments", {}), /said 502/); assert.equal(b.calls(), 1);
  const d = answers(404, 200); await assert.rejects(d.api("GET", "/a"), /said 404/); assert.equal(d.calls(), 1);
  const e = answers(500, 500, 500, 500, 200); await assert.rejects(e.api("GET", "/a"), /said 500/); assert.equal(e.calls(), 4);
});

test("a push that goes beyond what was asked for is pointed out", async () => {
  const { say, go, push, report } = world(); await go(0);
  say("sam", "/tranche approve 1", 50); say("sam", "/tranche changes 2: fix line 5", 60); await go(61);
  push({ "b.py": L("b", " + 1") }); await go(120); assert.doesNotMatch(report(), /changed since then too/, "only what was asked");
  push({ "a.py": L("a", " + 1"), "b.py": L("b", " + 1") }); await go(180); assert.match(report(), /Changes were asked for in piece 2, but piece 1 changed since then too: 2 lines to read\./);
  push({ "b.py": L("b", " + 1"), "new.py": "x = 1\ny = 2\nz = 3\n" }); await go(240); assert.match(report(), /but piece 3 changed since then too: 3 lines to read\./);
});

test("in a merge queue, the check is green only when every PR in the group is", async () => {
  const sha = (n: number) => String(n).repeat(40), ref = (n: number, base: string) => `refs/heads/gh-readonly-queue/release/2.0/pr-${n}-${base}`;
  // #1 starts from the main branch, #2 from #1, and #3 from #2. #8 is in the same queue, but not under #3.
  const refs = [[1, sha(9)], [2, sha(1)], [3, sha(2)], [8, sha(7)]].map(([n, base]) => ({ ref: ref(n as number, base as string), object: { sha: sha(n as number) } }));
  const go = async (states: Record<number, string | undefined>, { merged = 0, late = 0, head = ref(3, sha(2)), broken = false } = {}) => {
    const said: any[] = []; let waits = 0;
    const api: Api = async (method, path, body: any) => {
      if (method === "POST") { assert.equal(path, `/repos/o/r/statuses/${sha(3)}`); return void said.push(body); }
      if (broken) throw new Error("GitHub said 502");
      if (path.includes("/matching-refs/")) { assert.match(path, /heads\/gh-readonly-queue\/release\/2\.0\/pr-\?/); return refs; }
      const n = Number(path.match(/\/(?:pulls|commits)\/h?(\d)/)![1]);
      if (path.includes("/pulls/")) return { merged: n === merged, head: { sha: `h${n}` } };
      const state = late && waits >= late ? "success" : states[n];
      return [{ context: "other", state: "failure" }, ...(state ? [{ context: "Tranche", state, description: "1 of 2 pieces approved" }, { context: "Tranche", state: "success" }] : [])];
    };
    const run = queue({ api, repo: "o/r", group: { head_sha: sha(3), head_ref: head }, wait: async () => { waits++; } });
    if (broken || !head.includes("/pr-")) await assert.rejects(run); else await run;
    assert.equal(said.length, 1); return `${said[0].state}: ${said[0].description}`;
  };
  const ok = { 1: "success", 2: "success", 3: "success" };
  assert.equal(await go(ok), "success: All 3 PRs here passed the check");
  assert.equal(await go({ ...ok, 1: "pending" }), "failure: #1 can't merge yet: 1 of 2 pieces approved");
  assert.equal(await go({ ...ok, 2: undefined }), "failure: #2 can't merge yet: it has no Tranche check");
  assert.match(await go({ ...ok, 1: "pending" }, { merged: 1 }), /^success/, "already merged on its own");
  assert.match(await go({ ...ok, 3: "pending" }, { late: 2 }), /^success/, "another run was still reading it");
  assert.match(await go(ok, { broken: true }), /^error/); assert.match(await go(ok, { head: "refs/heads/gh-readonly-queue/new-style" }), /^error/);
});
