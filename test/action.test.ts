import assert from "node:assert/strict";
import { test } from "node:test";
import { pack, parseCommand, run, safe, unpack, type Api } from "../src/action.ts";
import { git } from "../src/git.ts";
import type { Piece } from "../src/plan.ts";
import { change } from "./helper.ts";

const L = (n: string, x = "") => Array.from({ length: 200 }, (_, i) => `${n}${i} = ${i}${i === 5 ? x : ""}\n`).join("");
const BOT = { login: "github-actions[bot]", type: "Bot" }, T0 = Date.parse("2026-01-01T00:00:00Z"), at = (s: number) => new Date(T0 + s * 1000).toISOString().replace(".000", "");

/** A pretend GitHub holding one PR, two files, and whatever people comment. */
function world() {
  const c = change({ "k.txt": "k\n" }, { "a.py": L("a"), "b.py": L("b") });
  const w = { head: c.head, clock: 0, asked: 0, draft: false, comments: [] as any[], reactions: [] as string[] };
  const api: Api = async (method, path, body: any) => {
    if (path.endsWith("/permission")) return { permission: { sam: "write", ann: "admin", dev: "write" }[path.split("/").at(-2)!] ?? "read" };
    if (path.endsWith("/reactions")) return void w.reactions.push(body.content);
    if (method === "PATCH") return void (w.comments.find((x) => path.endsWith(`/${x.id}`)).body = body.body);
    if (method === "POST") return void w.comments.push({ id: 1000 + w.comments.length, body: body.body, user: BOT, created_at: at(w.clock), updated_at: at(w.clock) });
    if (path.includes("/comments?")) return path.endsWith("page=1") ? w.comments : [];
    return { state: "open", draft: w.draft, additions: 400, deletions: 0, user: { login: "dev" } };
  };
  const ask = async (): Promise<Piece[]> => { w.asked++; return ["u1", "u2"].map((u) => ({ title: `Piece ${u}`, purpose: "p", risk: "low", reason: "r", units: [u] })); };
  const say = (login: string, body: string, s: number, more = {}) => w.comments.push({ id: 1000 + w.comments.length, body, user: { login, type: "User" }, created_at: at(s), updated_at: at(s), ...more });
  const go = (s: number, minLines = 300) => { w.clock = s; return run({ api, repo: "o/r", number: 1, minLines, ask, now: () => new Date(T0 + s * 1000), log() {}, fetch: () => ({ repo: c.repo, base: c.base, head: w.head, title: "t", label: "r-1" }) }); };
  const push = (files: Record<string, string>) => {
    git(c.repo, ["read-tree", c.head]);
    for (const [p, s] of Object.entries(files)) git(c.repo, ["update-index", "--add", "--cacheinfo", `100644,${git(c.repo, ["hash-object", "-w", "--stdin"], s).trim()},${p}`]);
    w.head = git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-p", c.base, "-m", "x"]).trim();
  };
  return { w, say, go, push, report: () => w.comments.find((x) => x.user === BOT)?.body as string };
}

test("a team approves in comments, and a push only reopens what it touched", async () => {
  const { w, say, go, push, report } = world();
  assert.equal(await go(0), "posted"); assert.match(report(), /review this in 2 pieces/);
  say("sam", "/tranche approve 1", 60); say("ann", "/tranche approve 2", 61);
  assert.equal(await go(62), "updated"); assert.match(report(), /2 of 2 pieces approved/); assert.match(report(), /by sam on 2026-01-01/);
  push({ "b.py": L("b", " + 1") });
  await go(120); assert.match(report(), /1 of 2 pieces approved/); assert.match(report(), /🔁 Changed \(2 lines\)/);
  assert.equal(w.asked, 1, "only the first split needs Claude"); assert.equal(w.comments.filter((x) => x.user === BOT).length, 1);
  await go(130); assert.match(report(), /1 of 2/);
});

test("approvals that shouldn't count don't", async () => {
  const cases: [string, string, number, object, RegExp][] = [
    ["stranger", "/tranche approve 1", 60, {}, /only people with write access/],
    ["dev", "/tranche approve 1", 60, {}, /approve your own PR/],
    ["sam", "/tranche approve 1", 60, { updated_at: at(70) }, /edited/],
    ["sam", "/tranche approve 1", 5, {}, /changed around the same time/],
    ["sam", "/tranche approve 9", 60, {}, /1 to 2/],
  ];
  for (const [who, body, s, more, why] of cases) {
    const { w, say, go, report } = world(); await go(0); say(who, body, s, more); await go(90);
    assert.match(report(), why); assert.match(report(), /review this in 2 pieces/); assert.deepEqual(w.reactions, ["confused"]);
  }
});

test("a comment posted before the latest version was shown can't approve it", async () => {
  const { say, go, push, report } = world(); await go(0);
  push({ "b.py": L("b", " + 1") }); await go(100); say("sam", "/tranche approve 2", 105); await go(110);
  assert.match(report(), /changed around the same time/); assert.match(report(), /review this in 2 pieces/);
});

test("nobody can forge a report, and small or draft PRs stay quiet until asked", async () => {
  const { w, say, go, report } = world(); await go(0); say("sam", "/tranche approve 1", 60); await go(61);
  const forged = report(); w.comments.length = 0; say("stranger", forged, 70);
  await go(80); assert.match(report(), /review this in 2 pieces/);
  const quiet = world(); assert.equal(await quiet.go(0, 1000), "skipped"); quiet.say("stranger", "/tranche", 1); quiet.w.draft = true;
  quiet.say("sam", "/tranche", 2); assert.equal(await quiet.go(3, 1000), "posted");
});

test("commands, hidden state and outside text are read strictly", () => {
  assert.deepEqual(parseCommand("/tranche approve 1, 3"), { kind: "approve", numbers: [1, 3] });
  assert.deepEqual(parseCommand(" /tranche \n")?.kind, "run"); assert.equal(parseCommand("/tranche replan")?.kind, "replan");
  for (const s of ["/tranche approve", "/tranche approve all", "please /tranche", "> /tranche approve 1", "/tranche approve 1\nnot really", "/tranches"]) assert.equal(parseCommand(s), undefined, s);
  assert.equal(unpack("hello"), undefined); assert.equal(unpack("<!-- tranche:v1 AAAA -->"), undefined);
  const s = { review: { head: "h", pieces: [], approvals: [] }, shown: "x", last: 3 }; assert.deepEqual(unpack(pack(s) + "\nmore"), s);
  const t = safe("hi @team <img src=x> [a](https://evil.example) #12 `@keep|x`");
  assert.ok(!/@team|<img|(?<!\\)\]|https:\/\/|#12/.test(t)); assert.ok(t.includes("`@keep\\|x`"));
});
