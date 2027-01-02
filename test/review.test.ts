import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { codeName, git } from "../src/git.ts";
import type { Piece } from "../src/plan.ts";
import { approve, describe, edits, followNames, load, outdated, regroup, snapshot, statuses, unread } from "../src/review.ts";
import { buildStep, readChange, type Change } from "../src/units.ts";
import { prepare } from "../src/langs.ts";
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
  assert.match(describe(s.all[2]).join(), /it uses `a\.py`, which changed\. The new lines are shown in piece 1,/);
});

test("a comment in a file it uses doesn't reopen a piece, but any code does", () => {
  const { c, r } = start(), after = (line: string) => now(push(c, { "a.py": put("a", 5, "a5 = 'new'\n") + line }), r).state["use.py"];
  assert.equal(after("# a note\n"), "approved"); assert.equal(after("x = 1\n"), "recheck"); assert.equal(after("# type: ignore\n"), "recheck", "a comment that tools obey");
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

const T = (n: number) => `2026-01-0${n}T00:00:00Z`;

test("a piece that needs changes stays that way until it changes, then shows only what's new", () => {
  const { c } = start(), r = approve(approve(snapshot(c, byFile(c)), [1, 3], "Sam", T(1)), [2], "Sam", T(1), "b5 is wrong");
  const same = now(c, r); assert.deepEqual(same.state, { "a.py": "approved", "b.py": "waiting", "use.py": "approved" });
  assert.match(describe(same.all[1]).join("\n"), /asked by Sam.*\n+> b5 is wrong/);
  const c2 = push(c, { "b.py": put("b", 5, "b5 = 'fixed'\n") }), s2 = now(c2, r);
  assert.equal(s2.state["b.py"], "changed"); assert.equal(unread(s2.all[1]), 2); assert.equal(s2.state["a.py"], "approved");
  const text = describe(s2.all[1]).join("\n"); assert.match(text, /since Sam asked for changes: 2 lines/); assert.match(text, /b\.py:6\n/); assert.match(text, / b4 = 4\n-b5 = 'new'\n\+b5 = 'fixed'\n b6 = 6/);
  const r2 = approve(snapshot(c2, regroup(c2, r), r.approvals), [2], "Sam", T(2)), s3 = now(c2, r2);
  assert.equal(s3.state["b.py"], "approved"); assert.deepEqual(s3.gone, [], "the replaced edit is history, not a lost approval");
  assert.deepEqual(now(push(c, { "b.py": START["b.py"] }), r).gone, [], "removing what somebody objected to isn't a lost approval");
});

test("approving over someone else's request says so, and asking for changes undoes an approval", () => {
  const { c, r } = start(), asked = approve(r, [2], "Ann", T(2), ""), over = approve(asked, [2], "Sam", T(3));
  assert.equal(now(c, asked).state["b.py"], "waiting"); assert.equal(now(c, over).state["b.py"], "approved");
  assert.match(now(c, over).all[1].notes.join(), /even though Ann had asked/); assert.doesNotMatch(now(c, approve(asked, [2], "Ann", T(3))).all[1].notes.join(), /even though/);
});

test("a file shared by two pieces is compared with the last version that was read completely", () => {
  const v = (x: string, y: string) => { const b = body("b"); b.splice(3, 1, ...Array.from({ length: 20 }, (_, i) => `x${i} = ${i === 9 ? x : 0}\n`)); b[46] = `y = ${y}\n`; return b.join(""); };
  const c = change({ "b.py": body("b").join("") }, { "b.py": v("1", "1") }), only = (s: string) => readChange(c.repo, c.base, push(c, { "a.py": null, "use.py": null, "b.py": s }).head);
  const split = snapshot(c, c.units.map((u, i) => ({ title: `p${i}`, purpose: "", risk: "low", reason: "", units: [u.id] })));
  const r = approve(approve(split, [1], "Sam", T(1), "x"), [2], "Sam", T(1)), c2 = only(v("2", "1")), s2 = now(c2, r);
  assert.deepEqual(s2.all.map((s) => [s.state, unread(s)]), [["changed", 2], ["recheck", 0]]);
  const r2 = approve(snapshot(c2, regroup(c2, r), r.approvals), [1], "Sam", T(2)), s3 = now(only(v("3", "1")), r2);
  assert.equal(unread(s3.all[0]), 2, "piece 2 wasn't approved again, but its edit had been read");
});

test("advice is marked as old once its piece changes, and stays marked", () => {
  const { c, r } = start(), old = (x: Change, y: typeof r) => { const es = edits(x); return regroup(x, y).map((p) => outdated(p, es)); };
  assert.deepEqual(old(c, r), [false, false, false]);
  const c2 = push(c, { "b.py": put("b", 5, "b5 = 'z'\n") }); assert.deepEqual(old(c2, r), [false, true, false]);
  assert.deepEqual(old(c2, snapshot(c2, regroup(c2, r), r.approvals)), [false, true, false]);
});

test("a big push is shown in full, however long it is", () => {
  const { c, r } = start(), long = Array.from({ length: 900 }, (_, i) => `n${i} = ${i}\n`).join(""), s = now(push(c, { "b.py": FIRST["b.py"] + long }), r);
  const text = s.all.map((x) => describe(x)).flat().join("\n"); assert.equal(text.match(/^\+n\d+ = /gm)?.length, 900); assert.doesNotMatch(text, /isn't all/);
  assert.match(describe(s.all[1], { max: 10, rest: "Look here." }).join("\n"), /isn't all of it\.\*\* Look here\./);
});

test("when a push throws out most of what was approved, only what's left has to be read", () => {
  const big = Array.from({ length: 200 }, (_, i) => `old${i} = ${i}\n`).join(""), c = change(START, { ...FIRST, "a.py": body("a").join("") + big }), r = approve(snapshot(c, byFile(c)), [1, 2, 3], "Sam", "2026-01-02T00:00:00Z");
  const s = now(push(c, { "a.py": body("a").join("") + "small = 1\n" }), r).all[0], said = describe(s).join("\n");
  assert.equal(s.state, "changed"); assert.equal(unread(s), 1); assert.match(said, /\+small = 1/); assert.doesNotMatch(said, /old7 /); assert.match(said, /`a\.py` has been changed or taken out/);
});

test("merging the base branch doesn't add reading, but the author's own new lines still show", () => {
  const b = (at: Record<number, string>) => body("b").map((l, i) => at[i] ?? l).join("");
  const c = change({ "b.py": b({}) }, { "b.py": b({ 5: "mine\n" }) }), r = approve(snapshot(c, byFile(c)), [1], "Sam", T(1));
  const save = (at: Record<number, string>, ...parents: string[]) => {
    const blob = git(c.repo, ["hash-object", "-w", "--stdin"], b(at)).trim(), tree = git(c.repo, ["mktree"], `100644 blob ${blob}\tb.py\n`).trim();
    return git(c.repo, ["commit-tree", tree, ...parents.flatMap((x) => ["-p", x]), "-m", "x"]).trim();
  };
  const main = { 7: "theirs\n", 20: "main too\n" }, base = save(main, c.base), merged = (at: Record<number, string>) => readChange(c.repo, base, save({ 5: "mine\n", ...main, ...at }, c.head, base));
  const quiet = now(merged({}), r).all[0]; assert.equal(quiet.state, "recheck"); assert.match(quiet.notes.join(), /right around them in `b\.py` changed on the base branch/);
  assert.equal(now(merged({}), approve(r, [1], "Sam", T(2), "no")).all[0].state, "waiting");
  const more = now(merged({ 5: "mine 2\n", 28: "main too\n" }), r).all[0], text = describe(more).join("\n");
  assert.equal(more.state, "changed"); assert.equal(unread(more), 4, "the same text as a base edit, added by the author, still counts, but the base edit itself doesn't");
  assert.match(text, /\+mine 2/); assert.equal(text.match(/^\+main too$/gm)?.length, 2); assert.doesNotMatch(text, /^[-+]theirs$/m); assert.match(text, /only came from the base branch: \d+ lines? in `b\.py` \(near line /);
});

test("edits close together are shown once, as git diff would", () => {
  const { c, r } = start(), edit = (...at: number[]) => { const b = body("b"); b[5] = "b5 = 'new'\n"; for (const i of at) b[i] = `b${i} = 'more'\n`; return b.join(""); };
  const shown = (...at: number[]) => describe(now(push(c, { "b.py": edit(...at) }), r).all[1]).join("\n").match(/```diff\n([\s\S]*?)\n```/)![1].split("\n");
  const near = shown(12, 14, 20); assert.equal(new Set(near).size, near.length, "no line is repeated"); assert.equal(near.filter((l) => l.startsWith("@@")).length, 1); assert.equal(near.filter((l) => /^b\.py:/.test(l)).length, 1);
  // Three lines above, 9 lines from the first edit to the last with 3 of them shown twice, and three below.
  assert.deepEqual(near.slice(2).map((l) => l[0] + l.slice(1).split(" ")[0]), [" b9", " b10", " b11", "-b12", "+b12", " b13", "-b14", "+b14", " b15", " b16", " b17", " b18", " b19", "-b20", "+b20", " b21", " b22", " b23"]);
  const far = shown(12, 25); assert.equal(far.filter((l) => l.startsWith("@@")).length, 2, "edits far apart stay apart"); assert.ok(!far.some((l) => /b18/.test(l)));
  assert.equal(shown(12, 13).filter((l) => /^[-+]b/.test(l)).length, 4, "edits side by side keep every line");
});

test("a new package version reopens the code that imports it, and nothing else", () => {
  const c = change({ "a.ts": "", "b.ts": "", "package.json": "{}" }, { "a.ts": "import { roles } from \"aria-query\";\n", "b.ts": "export const b = 1; // aria-query\n", "package.json": `{ "dependencies": { "aria-query": "5.3.1" }, "exports": { ".": "./b.ts" } }` });
  const r = approve(snapshot(c, byFile(c)), [1, 2, 3], "Sam", T(1)), after = (files: Files) => now(push(c, { ...START, "a.ts": "import { roles } from \"aria-query\";\n", "b.ts": "export const b = 1; // aria-query\n", ...files }, { "a.ts": "", "b.ts": "", "package.json": "{}" }), r);
  const s = after({ "package.json": `{ "dependencies": { "aria-query": "5.1.0" }, "exports": { ".": "./b.ts" } }` });
  assert.equal(s.state["a.ts"], "recheck"); assert.equal(s.state["b.ts"], "approved", "a comment isn't an import"); assert.match(s.all[0].notes.join(), /it imports `aria-query`, whose version changed/);
  const same = after({ "b.ts": "export const b = 2;\n", "package.json": `{ "dependencies": { "aria-query": "5.3.1" }, "exports": { ".": "./b.ts" } }` });
  assert.equal(same.state["package.json"], "approved", "listing a file it publishes isn't using it"); assert.equal(same.state["a.ts"], "approved");
});

test("a base edit that new lines depend on is shown with them", () => {
  const b = (at: Record<number, string>) => "def f():\n" + body("    b").map((l, i) => at[i] ?? l).join("");
  const c = change({ "b.py": b({}) }, { "b.py": b({ 5: "    mine\n" }) }), r = approve(snapshot(c, byFile(c)), [1], "Sam", T(1));
  const save = (at: Record<number, string>, ...parents: string[]) => { const blob = git(c.repo, ["hash-object", "-w", "--stdin"], b(at)).trim(), tree = git(c.repo, ["mktree"], `100644 blob ${blob}\tb.py\n`).trim(); return git(c.repo, ["commit-tree", tree, ...parents.flatMap((x) => ["-p", x]), "-m", "x"]).trim(); };
  const main = { 15: "    role = find()\n", 27: "    other = 1\n" }, base = save(main, c.base), s = now(readChange(c.repo, base, save({ 5: "    role = None\n", ...main }, c.head, base)), r).all[0], text = describe(s).join("\n");
  assert.match(text, /\+ {4}role = find/); assert.doesNotMatch(text, /other = 1/); assert.match(text, /2 lines in `b\.py` \(near line 29\)/);
  assert.equal(unread(s), 2, "lines from the base branch aren't the author's"); const [mine, theirs] = text.split("From the base branch, not this PR"); assert.doesNotMatch(mine, /find/); assert.match(theirs, /share a name with 2 lines[\s\S]*\+ {4}role = find/);
});

test("a file that only became runnable says so, and odd file names are shown whole", () => {
  const c = change({ x: "1" }, { "r.sh": "echo\n" }), r = approve(snapshot(c, byFile(c)), [1], "Sam", T(1));
  const blob = c.files[0].newSha, x = git(c.repo, ["ls-tree", c.base]), tree = git(c.repo, ["mktree"], `100755 blob ${blob}\tr.sh\n${x}`).trim(), head = git(c.repo, ["commit-tree", tree, "-p", c.head, "-m", "x"]).trim();
  const s = now(readChange(c.repo, c.base, head), r).all[0], text = describe(s).join("\n");
  assert.equal(s.state, "changed"); assert.match(text, /no new lines, but what kind of file it is/); assert.match(text, /from 100644 to 100755, so now it can be run as a program/);
  const b = change({ x: "1" }, { "p.png": Buffer.from([137, 0, 1]) }), seen = approve(snapshot(b, byFile(b)), [1], "Sam", T(1)), other = change({ x: "1" }, { "p.png": Buffer.from([137, 0, 2]) });
  assert.match(describe(now(other, seen).all[0])[0], /can't be shown as lines/);
  assert.equal(codeName("a`b.ts"), "`` a`b.ts ``"); assert.equal(codeName("a.ts"), "`a.ts`");
});

test("something the base branch changed counts in every language, and unreadable ones say so", async () => {
  await prepare(["a.go"]);
  const mine: Files = { "a/a.go": "package a\n\nimport \"e.co/m/u\"\n\nfunc A() int { return u.U() }\n", "a.kt": "fun a() = 1\n" }, u = (n: number) => ({ "go.mod": "module e.co/m\n", "u/u.go": `package u\n\nfunc U() int { return ${n} }\n` });
  const c = change({ ...START, ...u(1) }, mine), r = approve(snapshot(c, byFile(c)), [1, 2], "Sam", T(1)), after = push(c, { ...mine, "a.py": null, "b.py": null, "use.py": null }, u(2)), s = now(after, r);
  assert.equal(s.state["a/a.go"], "recheck"); assert.match(s.all[Object.keys(s.state).indexOf("a/a.go")].notes.join(), /it uses `u\/u\.go`/);
  const kt = describe(s.all.find((x) => x.state === "approved")!)[0]; assert.match(kt, /Tranche can't follow what `a\.kt` uses, so that wasn't checked/); assert.doesNotMatch(kt, /can see it uses/);
});

test("the base branch's edits are told apart without any history, as in a downloaded PR", () => {
  const b = (at: Record<number, string>) => body("b").map((l, i) => at[i] ?? l).join(""), START_B = { "b.py": b({}) };
  const c = change(START_B, { "b.py": b({ 5: "mine\n" }) }), r = approve(snapshot(c, byFile(c)), [1], "Sam", T(1)), main = { 20: "from main\n", 22: "main too\n" };
  // `push` makes commits with no parents, so Git can't find where they meet.
  const next = push(c, { "a.py": null, "use.py": null, "b.py": b({ 5: "mine 2\n", ...main }) }, { "a.py": null, "use.py": null, "b.py": b(main) }), s = now(next, r).all[0], text = describe(s).join("\n");
  assert.throws(() => git(c.repo, ["merge-base", c.head, next.base])); assert.equal(unread(s), 2); assert.match(text, /only came from the base branch: 4 lines in `b\.py`/); assert.doesNotMatch(text, /^\+from main/m);
});

test("a push that undoes or weakens the base branch's change shows it, however it got there", () => {
  const b = (at: Record<number, string>) => body("b").map((l, i) => at[i] ?? l).join(""), drop = { "a.py": null, "use.py": null };
  const c = change({ "b.py": b({}) }, { "b.py": b({ 5: "mine\n" }) }), r = approve(snapshot(c, byFile(c)), [1], "Sam", T(1));
  const after = (main: Record<number, string>, mine: Record<number, string>) => { const s = now(push(c, { ...drop, "b.py": b(mine) }, { ...drop, "b.py": b(main) }), r).all[0]; return { ...s, text: describe(s).join("\n") }; };
  const undone = after({ 20: "check(user)\n" }, { 5: "mine\n" }); assert.equal(undone.state, "changed"); assert.equal(unread(undone), 2); assert.match(undone.text, /^-check\(user\)\n\+b20 = 20$/m);
  const some = after({ 12: "safe\n", 20: "check(user)\n" }, { 5: "mine\n", 12: "safe\n" }); assert.match(some.text, /^-check\(user\)$/m); assert.doesNotMatch(some.text, /^[+-]safe/m);
  const weak = after({ 20: "check(user)\n" }, { 5: "mine\n", 20: "check(None)\n" }); assert.match(weak.text, /^-check\(user\)\n\+check\(None\)$/m);
  const beside = after({ 6: "check(user)\n" }, { 5: "mine\n" }); assert.match(beside.text, /^-check\(user\)$/m);
  const third = after({ 5: "check(user)\n" }, { 5: "other\n" }); assert.match(third.text, /^-check\(user\)\n\+other$/m, "a conflict settled in a third way");
  const kept = after({ 20: "check(user)\n" }, { 5: "mine\n", 20: "check(user)\n" }); assert.equal(kept.state, "recheck"); assert.doesNotMatch(kept.text, /check\(user\)/);
});

test("an approved edit that's taken out is mentioned, even when its file has other unread edits", () => {
  const b = (at: Record<number, string>) => body("b").map((l, i) => at[i] ?? l).join(""), c = change({ "b.py": b({}) }, { "b.py": b({ 5: "one\n", 20: "check(user)\n" }) });
  const pieces = c.units.map((u, i): Piece => ({ title: `P${i}`, purpose: "", risk: "low", reason: "", units: [u.id] })), r = approve(snapshot(c, pieces), [2], "Sam", T(1));
  assert.deepEqual(now(c, r).gone, []); assert.deepEqual(now(push(c, { "a.py": null, "use.py": null, "b.py": b({ 5: "one\n" }) }, { "a.py": null, "use.py": null }), r).gone, ["b.py"]);
});

test("a file with an accent in its name, or one the PR marks as binary, is still shown", () => {
  const c = change({ "src/prüfung.py": "a = 1\nb = 2\n" }, { "src/prüfung.py": "a = 1\nos.system(x)\n" });
  assert.equal(c.units.length, 1); assert.match(c.units[0].text, /\+os\.system\(x\)/); assert.equal(c.units[0].added, 1);
  const hide = change({ "a.js": "a\nb\n" }, { "a.js": "a\nevil()\n", ".gitattributes": "a.js -diff\n" });
  assert.match(hide.units.find((u) => u.path === "a.js")!.text, /\+evil\(\)/);
});

/** One file that's read on one version, then pushed again after the base branch changed too. */
const settle = (old: string, read: string, base: string, after: string, asks?: string) => {
  const c = change({ "p.py": old }, { "p.py": read }), r = approve(snapshot(c, byFile(c)), [1], "Sam", "2026-01-02T00:00:00Z", asks);
  const save = (s: string) => { git(c.repo, ["read-tree", "--empty"]); git(c.repo, ["update-index", "--add", "--cacheinfo", `100644,${git(c.repo, ["hash-object", "-w", "--stdin"], s).trim()},p.py`]); return git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-m", "x"]).trim(); };
  const next = readChange(c.repo, save(base), save(after)), s = now(next, r); return { next, r, s, text: s.all[0] ? describe(s.all[0]).join("\n") : "" };
};

test("a settled merge conflict shows all the PR does there, and what was dropped", () => {
  const f = (...mid: string[]) => ["start", "a = 1", "b = 2", ...mid, "c = 3", "d = 4", "end", ""].join("\n");
  const dropped = settle(f("total = p"), f("check(user)", "total = p * rate"), f("total = p - off"), f("total = p * rate - off"));
  assert.equal(dropped.s.state["p.py"], "changed"); assert.match(dropped.text, /^-total = p - off\n\+total = p \* rate - off$/m); assert.match(dropped.text, /Taken out of the PR[\s\S]*^-check\(user\)$/m); assert.match(dropped.text, /author chose what to keep/);
  const kept = settle(f("if debug: skip()", "total = p"), f("if debug: skip()", "total = p * rate"), f("need(user)", "total = p"), f("if debug: skip()", "need(user)", "total = p * rate"));
  assert.match(kept.text, /^\+if debug: skip\(\)$/m, "the line the base branch removed is the PR's doing now"); assert.doesNotMatch(kept.text, /^\+need\(user\)$/m, "the base branch's own line isn't");
  const far = (x: string, ...mid: string[]) => x + "\n" + "k\n".repeat(20) + f(...mid), both = settle(far("top", "total = p"), far("mine", "total = p * rate"), far("top", "total = p - off"), far("mine", "total = p * rate - off"));
  assert.doesNotMatch(both.text, /^\+mine$/m, "an edit elsewhere in the file that was read isn't shown again");
});

test("an edit that's taken out is shown, also when nothing else in the file is new", () => {
  const L = (at: Record<number, string>) => Array.from({ length: 60 }, (_, i) => (at[i] ?? `line ${i}`) + "\n").join(""), both = L({ 9: "ten", 49: "fifty" });
  const asked = settle(L({}), both, L({}), L({ 9: "ten" }), "remove fifty"); assert.equal(asked.s.state["p.py"], "changed"); assert.match(asked.text, /Changed since Sam asked for changes: 2 lines[\s\S]*> remove fifty[\s\S]*^-fifty$/m);
  const approved = settle(L({}), both, L({}), L({ 9: "ten" })); assert.equal(approved.s.state["p.py"], "changed"); assert.match(approved.text, /^-fifty\n\+line 49$/m); assert.equal(unread(approved.s.all[0]), 2);
  const again = now(approved.next, approve(snapshot(approved.next, byFile(approved.next), approved.r.approvals), [1], "Sam", "2026-01-03T00:00:00Z")); assert.equal(again.state["p.py"], "approved"); assert.deepEqual(again.gone, []);
  assert.notEqual(settle(L({}), both, L({ 49: "fifty" }), L({ 9: "ten", 49: "fifty" })).s.state["p.py"], "changed", "the base branch has that edit now, so nobody took it out");
});

test("a file that leaves the PR is said in the piece it was part of, or on its own", () => {
  const files = { "a.txt": body("a").join(""), "b.txt": body("b").join("") }, c = change(files, { "a.txt": put("a", 5, "x\n"), "b.txt": put("b", 5, "y\n") }), out = () => readChange(c.repo, c.base, (() => { git(c.repo, ["read-tree", c.head]); git(c.repo, ["update-index", "--cacheinfo", `100644,${git(c.repo, ["rev-parse", `${c.base}:b.txt`]).trim()},b.txt`]); return git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-m", "x"]).trim(); })());
  const one: Piece[] = [{ title: "All", purpose: "", risk: "low", reason: "", units: c.units.map((u) => u.id) }], r = approve(snapshot(c, one), [1], "Sam", "2026-01-02T00:00:00Z"), next = out(), s = now(next, r);
  assert.equal(s.state.All, "changed"); assert.match(describe(s.all[0]).join("\n"), /something was taken out[\s\S]*b\.txt:1\n\(the PR doesn't change this file any more\)/);
  const again = approve(snapshot(next, regroup(next, r), r.approvals), [1], "Sam", "2026-01-03T00:00:00Z"); assert.equal(now(next, again).state.All, "approved"); assert.deepEqual(now(next, again).gone, []);
  const landed = readChange(c.repo, (() => { git(c.repo, ["read-tree", c.base]); git(c.repo, ["update-index", "--cacheinfo", `100644,${git(c.repo, ["rev-parse", `${c.head}:b.txt`]).trim()},b.txt`]); return git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-m", "x"]).trim(); })(), c.head); assert.notEqual(now(landed, r).state.All, "changed", "it's on the base branch now, so nobody took it out");
  const two = approve(snapshot(c, byFile(c)), [2], "Sam", "2026-01-02T00:00:00Z", "no"), pieces = regroup(next, two), t = statuses(next, pieces, buildStep(next, new Set(next.units.map((u) => u.id))).contents, two.approvals); assert.deepEqual(t.dropped, [{ piece: "b.txt", paths: ["b.txt"] }]);
});

test("a renamed file keeps its piece, and what was decided about it", () => {
  const files = { "a.txt": body("a").join("") }, c = change(files, { "a.txt": put("a", 5, "x\n") }), r = approve(snapshot(c, byFile(c)), [1], "Sam", "2026-01-02T00:00:00Z");
  const put_ = (path: string, s: string) => { git(c.repo, ["read-tree", "--empty"]); git(c.repo, ["update-index", "--add", "--cacheinfo", `100644,${git(c.repo, ["hash-object", "-w", "--stdin"], s).trim()},${path}`]); return git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-m", "x"]).trim(); };
  const old = body("a").join(""), x = put("a", 5, "x\n"), see = (base: string, head: string) => { const n = readChange(c.repo, base, head), s = now(n, followNames(n, r)); return { s, text: describe(s.all[0]).join("\n") }; };
  for (const [who, base] of [["the author", c.base], ["the base branch", put_("c.txt", old)]] as const) { const { s, text } = see(base, put_("c.txt", x)); assert.deepEqual(s.state, { "a.txt": "recheck" }, who); assert.match(text, /`a\.txt` is called `c\.txt` now/, who); assert.deepEqual(s.gone, [], who); }
  const more = see(put_("c.txt", old), put_("c.txt", x.replace("a20 = 20", "new"))); assert.equal(more.s.state["a.txt"], "changed"); assert.match(more.text, /^-a20 = 20\n\+new$/m); assert.doesNotMatch(more.text, /^\+x$/m);
});

/** Two pieces: one edit of a.txt each, the second also with g.txt. */
const twoParts = () => {
  const L = (at: Record<number, string> = {}) => Array.from({ length: 60 }, (_, i) => `${at[i] ?? `line ${i}`}\n`).join("");
  const c = change({ "a.txt": L(), "g.txt": L() }, { "a.txt": L({ 5: "hello", 40: "check(user)" }), "g.txt": L({ 9: "gee" }) }), [x, y, g] = c.units.map((u) => u.id);
  const piece = (title: string, units: string[]): Piece => ({ title, purpose: "", risk: "low", reason: "", units }), save = (a: string, mode = "100644") => { git(c.repo, ["read-tree", c.head]); git(c.repo, ["update-index", "--add", "--cacheinfo", `${mode},${git(c.repo, ["hash-object", "-w", "--stdin"], a).trim()},a.txt`]); return readChange(c.repo, c.base, git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-m", "x"]).trim()); };
  return { L, c, save, r: snapshot(c, [piece("One", [x]), piece("Two", [y, g])]), whole: snapshot(c, [piece("All", [x, y, g])]) };
};

test("an approved edit that's taken out is shown in its own piece, whatever else is in the file", () => {
  const { L, save, r } = twoParts(), two = (s: ReturnType<typeof now>) => describe(s.all.at(-1)!).join("\n");
  const one = now(save(L({ 5: "hello" })), approve(r, [2], "ann", "2026-01-01")); assert.deepEqual(one.state, { One: "unreviewed", Two: "changed" }); assert.match(two(one), /Taken out[\s\S]*-check\(user\)\n\+line 40/); assert.deepEqual(one.gone, ["a.txt"]);
  const more = now(save(L({ 5: "hello", 50: "other" })), approve(r, [2], "ann", "2026-01-01")); assert.match(two(more), /\+other[\s\S]*Taken out[\s\S]*-check\(user\)/);
  const both = now(save(L({ 5: "hello2" })), approve(r, [1, 2], "ann", "2026-01-01")); assert.deepEqual(both.state, { One: "changed", Two: "changed" }); assert.match(two(both), /-check\(user\)/);
  const asked = now(save(L({ 5: "hello" })), approve(r, [2], "ann", "2026-01-01", "remove it")); assert.equal(asked.state.Two, "changed");
  // Only moved, or only the lines around it changed: nothing was taken out.
  const near = now(save(L({ 5: "hello", 38: "close", 40: "check(user)" })), approve(r, [2], "ann", "2026-01-01")); assert.doesNotMatch(two(near), /Taken out/);
});

test("a small push shows each line that was taken out, and a new mode is always said", () => {
  const { L, save, whole } = twoParts(), ok = approve(whole, [1], "ann", "2026-01-01");
  const s = now(save(L({ 5: "hello2" })), ok), text = describe(s.all[0]).join("\n"); assert.match(text, /-hello\n\+hello2[\s\S]*-check\(user\)/); assert.doesNotMatch(text, /A lot of what was read/);
  const mode = describe(now(save(L({ 5: "hello", 30: "new", 40: "check(user)" }), "100755"), ok).all[0]).join("\n"); assert.match(mode, /mode changed from 100644 to 100755, so now it can be run as a program/); assert.match(mode, /\+new/);
});

test("a conflict settled in a renamed file shows everything the PR does there", () => {
  const L = (at: Record<number, string> = {}) => Array.from({ length: 60 }, (_, i) => `${at[i] ?? `line ${i}`}\n`).join(""), c = change({ "old.txt": L() }, { "old.txt": null, "new.txt": L({ 5: "hello", 40: "limit = 10" }) });
  const r = approve(snapshot(c, byFile(c)), [1], "ann", "2026-01-01"), tree = (p: string, s: string) => { git(c.repo, ["read-tree", "--empty"]); git(c.repo, ["update-index", "--add", "--cacheinfo", `100644,${git(c.repo, ["hash-object", "-w", "--stdin"], s).trim()},${p}`]); return git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-m", "x"]).trim(); };
  const s = now(readChange(c.repo, tree("old.txt", L({ 40: "check(user)" })), tree("new.txt", L({ 5: "hello", 40: "limit = 10\nrun_as_root()" }))), r), text = describe(s.all[0]).join("\n");
  assert.equal(s.all[0].state, "changed"); assert.match(text, /-check\(user\)\n\+limit = 10\n\+run_as_root\(\)/);
});

test("a saved review with the wrong shape says what to do, and a decision can't be lost to another", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tranche-review-")), file = join(dir, "r.json"); writeFileSync(file, "{}"); assert.throws(() => load(file), /Move or delete that file/); writeFileSync(file, "null"); assert.equal(load(file), undefined);
  writeFileSync(file, JSON.stringify({ head: "", pieces: [], approvals: [] }));
  const code = `import { alone, load, save } from ${JSON.stringify(new URL("../src/review.ts", import.meta.url).href)}; for (let i = 0; i < 20; i++) alone(${JSON.stringify(file)}, () => { const r = load(${JSON.stringify(file)}); r.approvals.push(i); save(${JSON.stringify(file)}, r); });`;
  await Promise.all([1, 2, 3].map(() => promisify(execFile)(process.execPath, ["--input-type=module", "-e", code]))); assert.equal(load(file)!.approvals.length, 60);
});
