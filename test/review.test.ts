import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "../src/git.ts";
import type { Piece } from "../src/plan.ts";
import { approve, edits, regroup, snapshot, statuses } from "../src/review.ts";
import { buildStep, readChange, type Change } from "../src/units.ts";
import { change, type Files } from "./helper.ts";

const body = (n: string) => Array.from({ length: 30 }, (_, i) => `${n}${i} = ${i}\n`);
const put = (n: string, at: number, line: string) => { const b = body(n); b[at] = line; return b.join(""); };
const START: Files = { "a.py": body("a").join(""), "b.py": body("b").join(""), "use.py": "from a import a0\n" + body("u").join("") };
const FIRST: Files = { "a.py": put("a", 5, "a5 = 'new'\n"), "b.py": put("b", 5, "b5 = 'new'\n"), "use.py": "from a import a0\n" + put("u", 20, "u20 = a0\n") };

/** The same repository after another push. `base` files are changed on the main branch too, like a rebase. */
function push(c: Change, after: Files, base: Files = {}): Change {
  const save = (files: Files) => {
    git(c.repo, ["read-tree", "--empty"]);
    for (const [p, s] of Object.entries(files)) if (s !== null) git(c.repo, ["update-index", "--add", "--cacheinfo", `100644,${git(c.repo, ["hash-object", "-w", "--stdin"], String(s)).trim()},${p}`]);
    return git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-m", "x"]).trim();
  };
  return readChange(c.repo, save({ ...START, ...base }), save({ ...START, ...base, ...FIRST, ...after }));
}
const byFile = (c: Change): Piece[] => [...new Set(c.units.map((u) => u.path))].map((title) => ({ title, purpose: "", risk: "low", reason: "", units: c.units.filter((u) => u.path === title).map((u) => u.id) }));
const now = (c: Change, r: ReturnType<typeof snapshot>) => {
  const pieces = regroup(c, r), s = statuses(c, pieces, buildStep(c, new Set(c.units.map((u) => u.id))).contents, r.approvals);
  assert.deepEqual(pieces.flatMap((p) => p.units).sort(), c.units.map((u) => u.id).sort(), "every edit is in exactly one piece");
  const state: Record<string, string | undefined> = Object.fromEntries(pieces.map((p, i) => [p.title, s.pieces[i].state]));
  return { state, gone: s.gone, all: s.pieces };
};
const start = () => { const c = change(START, FIRST); return { c, r: approve(snapshot(c, byFile(c)), [1, 2, 3], "Sam", "2026-01-02T00:00:00Z") }; };

test("approvals stay when nothing changed, and only for approved pieces", () => {
  const { c } = start(), r = approve(snapshot(c, byFile(c)), [2], "Sam", "2026-01-02T00:00:00Z"), s = now(c, r);
  assert.equal(s.state["a.py"], "unreviewed"); assert.equal(s.state["b.py"], "approved"); assert.equal(s.state["use.py"], "unreviewed");
  assert.throws(() => approve(r, [4], "Sam", ""), /1 to 3/); assert.throws(() => approve(r, [NaN], "Sam", ""), /1 to 3/); assert.throws(() => approve(r, [], "Sam", ""), /1 to 3/);
});

test("a push only reopens what it touched, plus code that imports it", () => {
  const { c, r } = start(), s = now(push(c, { "a.py": put("a", 5, "a5 = 'evil'\n") }), r);
  assert.equal(s.state["a.py"], "changed"); assert.equal(s.state["b.py"], "approved"); assert.equal(s.state["use.py"], "recheck");
  assert.equal(s.all[0].fresh.length, 1); assert.equal(s.all[0].fresh[0].lines, 2);
});

test("a second edit in an approved file reopens that piece and shows only the new edit", () => {
  const { c, r } = start(), b = body("b"); b[5] = "b5 = 'new'\n"; b[25] = "b25 = 'extra'\n";
  const s = now(push(c, { "b.py": b.join("") }), r);
  assert.equal(s.state["b.py"], "changed"); assert.equal(s.state["a.py"], "approved"); assert.deepEqual(s.all[1].fresh.map((f) => f.unit.newStart), [26]);
});

test("the same edit in a different place is not the approved edit", () => {
  const { c, r } = start(), b = body("b"); b.splice(20, 0, "b5 = 'new'\n"); b.splice(5, 1);
  assert.equal(now(push(c, { "b.py": b.join("") }), r).state["b.py"], "changed");
});

test("rebasing keeps approvals unless main changed the same file or something it imports", () => {
  const { c, r } = start();
  assert.deepEqual(now(push(c, {}, { "other.py": "x = 1\n" }), r).state, { "a.py": "approved", "b.py": "approved", "use.py": "approved" });
  const main = ["top = 1\n", ...body("b")].join(""), mine = ["top = 1\n", ...body("b")]; mine[6] = "b5 = 'new'\n";
  assert.equal(now(push(c, { "b.py": mine.join("") }, { "b.py": main }), r).state["b.py"], "recheck");
});

test("an approved edit that disappears is reported", () => {
  const { c, r } = start(), s = now(push(c, { "b.py": START["b.py"] }), r);
  assert.deepEqual(s.gone, ["b.py"]); assert.equal(s.state["b.py"], undefined);
});

test("new files land in their own piece, and a changed one shows only its difference", () => {
  const { c, r } = start(), one = push(c, { "new.py": body("n").join("") }), s = now(one, r);
  assert.equal(s.state["Added since this PR was split"], "unreviewed"); assert.equal(s.state["a.py"], "approved");
  const r2 = approve(snapshot(one, regroup(one, r), r.approvals), [4], "Sam", "2026-01-03T00:00:00Z"), s2 = now(push(c, { "new.py": put("n", 3, "n3 = 'x'\n") }), r2);
  assert.equal(s2.state["Added since this PR was split"], "changed"); assert.equal(s2.all[3].fresh[0].lines, 2);
});

test("a missing old version never counts as approved, and repeated edits stay distinct", () => {
  const { c, r } = start(), lost = { ...r, approvals: r.approvals.map((a) => ({ ...a, head: "0123456789012345678901234567890123456789" })) };
  assert.equal(now(c, lost).state["b.py"], "recheck");
  const same = Array.from({ length: 40 }, () => "x\n"), two = [...same]; two.splice(30, 0, "y\n"); two.splice(10, 0, "y\n");
  const d = change({ "t.txt": same.join("") }, { "t.txt": two.join("") }), ps = [...edits(d).values()].map((e) => e.print);
  assert.equal(new Set(ps).size, ps.length); assert.equal(ps.length, 2);
});

test("a tweak inside a big approved edit shows only the tweak, unless part of the file was never approved", () => {
  const big = Array.from({ length: 50 }, (_, i) => `n${i} = 1\n`), v1 = body("b"), v2 = body("b"), t = [...big];
  t[20] = "n20 = 2\n"; v1.splice(10, 0, ...big); v1[0] = "b0 = 'x'\n"; v2.splice(10, 0, ...t); v2[0] = "b0 = 'x'\n";
  const c = change({ "b.py": body("b").join("") }, { "b.py": v1.join("") }), [first, second] = c.units.map((u) => u.id);
  const next = readChange(c.repo, c.base, push(c, { "a.py": null, "use.py": null, "b.py": v2.join("") }).head);
  const split = snapshot(c, [["one", first], ["two", second]].map(([title, u]) => ({ title, purpose: "", risk: "low", reason: "", units: [u] })));
  const read = (ns: number[]) => { const r = approve(split, ns, "Sam", "2026-01-02T00:00:00Z"), ps = regroup(next, r); return statuses(next, ps, new Map(), r.approvals).pieces.map((p) => [p.state, p.fresh.reduce((a, f) => a + f.lines, 0)]); };
  assert.deepEqual(read([1, 2]).slice(0, 2), [["recheck", 0], ["changed", 2]]);
  assert.deepEqual(read([2]).slice(0, 2), [["unreviewed", 0], ["changed", 50]]);
});
