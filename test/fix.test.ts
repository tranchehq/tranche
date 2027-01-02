import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fixMessage, outside, runFix, saveFix } from "../src/fix.ts";
import { git } from "../src/git.ts";
import type { Unit } from "../src/units.ts";
import { change, program } from "./helper.ts";

const body = (n: string) => Array.from({ length: 40 }, (_, i) => `${n}${i}\n`);
const put = (n: string, at: number, s: string) => { const b = body(n); b[at] = s; return b.join(""); };
const whole = (c: ReturnType<typeof change>, sent: string) => { const of = (p: string) => c.units.filter((u) => u.path === p), all = [...new Set(c.units.map((u) => u.path))].map((p, i) => ({ number: i + 1, approved: p !== sent, units: of(p), path: p })); const s = all.find((p) => p.path === sent)!; return { sent: [{ number: s.number, title: "T", said: ["wrong"], units: s.units }], all }; };

test("a fix is made on a copy, and anything outside the piece is named", async () => {
  const c = change({ "a.txt": body("a").join(""), "b.txt": body("b").join("") }, { "a.txt": put("a", 5, "new a\n"), "b.txt": put("b", 5, "new b\n") }), w = whole(c, "a.txt");
  const go = (edit: (dir: string) => void) => runFix(c.repo, c.head, "p", "Address review: x\n", async (_, dir) => { edit(dir); return "done\x1b[2J"; });
  const good = await go((d) => writeFileSync(join(d, "a.txt"), put("a", 5, "fixed a\n"))); assert.equal(good.said, "done\u241b[2J", "no control codes reach the terminal");
  assert.deepEqual(outside(c.repo, c.head, good.commit!, w), []); assert.equal(git(c.repo, ["rev-parse", `${good.commit}^`]).trim(), c.head); assert.match(readFileSync(join(c.repo, "a.txt"), "utf8"), /new a/, "the real files haven't changed"); assert.equal(git(c.repo, ["status", "--porcelain"]), "");
  const wide = await go((d) => { writeFileSync(join(d, "a.txt"), put("a", 5, "fixed a\n").replace("a30\n", "sneaky\n")); writeFileSync(join(d, "b.txt"), put("b", 5, "other b\n")); writeFileSync(join(d, "c.txt"), "c\n"); });
  assert.deepEqual(outside(c.repo, c.head, wide.commit!, w).filter((x) => !x.small).map((x) => x.text).sort(), ["`a.txt`: line 31", "`b.txt`: line 6, in piece 2, which you approved", "`c.txt`: a new file"]);
  assert.equal((await go(() => {})).commit, undefined); assert.equal(saveFix(c.repo, "x", good.commit!), "tranche-fix/x"); assert.equal(saveFix(c.repo, "x", wide.commit!), "tranche-fix/x-2", "an earlier fix is kept");
});

test("only added tests and small additions nearby are listed quietly", async () => {
  const t = "test/a.test.ts", c = change({ "a.txt": body("a").join(""), "b.txt": body("b").join(""), [t]: body("t").join(""), "ok.test.ts": body("k").join("") }, { "a.txt": put("a", 5, "new a\n"), "ok.test.ts": put("k", 5, "new k\n") }), w = whole(c, "a.txt");
  const see = async (files: Record<string, string>) => { const r = await runFix(c.repo, c.head, "p", "m\n", async (_, d) => { for (const [p, s] of Object.entries(files)) writeFileSync(join(d, p), s); return ""; }); return outside(c.repo, c.head, r.commit!, w).map((x) => `${x.small ? "small" : "WARN"} ${x.text}`); };
  const a = (at: number, s: string) => put("a", 5, "new a\n").replace(`a${at}\n`, s);
  assert.deepEqual(await see({ "a.txt": a(20, "a20\nconst\n"), [t]: put("t", 9, "t9\ncheck\n"), "new.test.ts": "x\n" }), ["small `a.txt`: line 22", "small `new.test.ts`: a new file", "small `test/a.test.ts`: line 11"]);
  assert.deepEqual(await see({ "a.txt": a(20, "a20\n" + "x\n".repeat(11)) }), ["WARN `a.txt`: line 22"], "a big addition");
  assert.deepEqual(await see({ "b.txt": put("b", 9, "b9\nx\n") }), ["WARN `b.txt`: line 11"], "another file");
  assert.deepEqual(await see({ [t]: put("t", 9, "") }), ["WARN `test/a.test.ts`: line 9"], "a check taken out of a test");
  assert.deepEqual(await see({ "ok.test.ts": put("k", 5, "new k\nskip\n") }), ["WARN `ok.test.ts`: line 7, in piece 2, which you approved"], "approved tests");
});

test("the copy has no Git folder and no working links, and links survive the fix", async () => {
  const c = change({ "a.txt": "a\n" }, { "a.txt": "b\n" }); git(c.repo, ["update-index", "--add", "--cacheinfo", `120000,${git(c.repo, ["hash-object", "-w", "--stdin"], "/etc/hosts").trim()},link`]); git(c.repo, ["commit", "-qm", "link"]); const head = git(c.repo, ["rev-parse", "HEAD"]).trim();
  let saw = {}; const r = await runFix(c.repo, head, "p", "m\n", async (_, d) => { saw = { git: existsSync(join(d, ".git")), link: lstatSync(join(d, "link")).isSymbolicLink() }; writeFileSync(join(d, "a.txt"), "c\n"); return ""; });
  assert.deepEqual(saw, { git: false, link: false }); assert.equal(git(c.repo, ["diff", "--name-only", head, r.commit!]).trim(), "a.txt"); assert.match(git(c.repo, ["ls-tree", r.commit!, "link"]), /^120000/);
  await assert.rejects(runFix(c.repo, head, "p", "m\n", async (_, d) => { mkdirSync(join(d, "sub")); git(join(d, "sub"), ["init", "-q"]); git(join(d, "sub"), ["commit", "-qm", "x", "--allow-empty"]); return ""; }), /repository inside/);
  await assert.rejects(runFix(c.repo, head, "p", "m\n", async (_, d) => { mkdirSync(join(d, "sub")); git(join(d, "sub"), ["init", "-q"]); return ""; }), /couldn't be saved, so it was dropped/);
  const made = await runFix(c.repo, head, "p", "m\n", async (_, d) => { writeFileSync(join(d, ".gitignore"), "*.log\n"); writeFileSync(join(d, "new.log"), "x\n"); return ""; }); assert.match(git(c.repo, ["ls-tree", "--name-only", made.commit!]), /new\.log/, "a new file counts even if .gitignore would skip it");
});

test("the message says what's wrong and where, without any code", () => {
  const u = { path: "a`\n.txt", kind: "edit", newStart: 5, newCount: 3, text: "SECRET" } as Unit, s = fixMessage("Add x", [{ number: 2, title: "Part", said: ["breaks when empty"], units: [u, { ...u, newStart: 20, newCount: 1 }] }]);
  assert.match(s, /1\. breaks when empty\n {3}Part of the change: Part\n {3}- `a\.txt`: lines 5-7, line 20/); assert.doesNotMatch(s, /SECRET/);
});

test("sending a piece back, from the command to the next report", () => {
  const dir = mkdtempSync(join(tmpdir(), "tranche-fix-cli-")), repo = join(dir, "repo");
  program(dir, "claude", `const fs = require("fs"); let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
  if (process.argv.includes("--restricted")) { fs.writeFileSync(${JSON.stringify(join(dir, "asked"))}, s + process.argv.join(" ")); fs.writeFileSync("b.txt", "fixed\\n"); if (process.env.WIDE) fs.writeFileSync("a.txt", "a3\\n"); return console.log(JSON.stringify({ result: "Fixed it." })); }
  console.log(JSON.stringify({ structured_output: s.includes("has pushed again") ? { advice: [] } : { pieces: [1, 2].map((n) => ({ title: "Part " + n, purpose: "p", risk: "low", reason: "r", units: ["u" + n] })) } })); });`);
  const run = (extra: object, cmd: string, ...args: string[]) => { const r = spawnSync(cmd, args, { cwd: repo, encoding: "utf8", env: { ...process.env, PATH: dir + delimiter + process.env.PATH, TRANCHE_HOME: join(dir, "home"), ...extra } }); return { ...r, all: r.stdout + r.stderr }; };
  const git = (...args: string[]) => run({}, "git", ...args), T = (extra: object, ...args: string[]) => run(extra, process.execPath, join(import.meta.dirname, "..", "src", "cli.ts"), ...args);
  mkdirSync(repo); git("init", "-qb", "main"); git("config", "user.name", "Sam"); git("config", "user.email", "s@example.com");
  const save = (a: string, b: string) => { writeFileSync(join(repo, "a.txt"), a); writeFileSync(join(repo, "b.txt"), b); git("add", "-A"); git("commit", "-qm", "Add x"); };
  save("a\n", "b\n"); git("checkout", "-qb", "feat/x"); save("a2\n", "b2\n"); const X = "main..feat/x";
  T({}, X); assert.match(T({}, "fix", X).all, /Nothing is waiting for changes/);
  const ok = (r: { status: number | null; stderr: string }) => { assert.equal(r.status, 0, r.stderr); assert.equal(r.stderr, "", "nothing runs after the decision is saved"); };
  ok(T({}, "approve", X, "1"));
  assert.match(T({}, "changes", X, "2", "--fix").all, /say what's wrong/); ok(T({}, "changes", X, "2", "--note", "breaks @home"));
  const told = T({}, "fix", X); assert.match(told.stdout, /"Add x"[\s\S]*1\. breaks @home[\s\S]*`b\.txt`: line 1/); assert.match(told.stderr, /--run/); assert.match(T({}, "fix", X, "1").all, /isn't waiting/); assert.match(T({ TRANCHE_AI: "copilot" }, "fix", X, "--run").all, /only Claude/);
  const wide = T({ WIDE: "1" }, "fix", X, "--run"); assert.match(wide.stdout, /`a\.txt`: line 1, in piece 1, which you approved/); assert.match(readFileSync(join(dir, "asked"), "utf8"), /breaks \uFF20home[\s\S]*--tools Read,Edit,Write,Glob,Grep /);
  const done = T({}, "changes", X, "2", "--note", "still broken", "--fix"); assert.equal(done.status, 0, done.all); assert.match(done.stdout, /Fixed it\.[\s\S]*-b2\n\+fixed[\s\S]*only changed code in the pieces you sent back[\s\S]*git merge --ff-only tranche-fix\/feat-x-2/);
  assert.equal(git("log", "-1", "--format=%an %s", "tranche-fix/feat-x-2").stdout.trim(), "Sam Address review: still broken"); assert.equal(git("status", "--porcelain").stdout, "");
  git("merge", "-q", "--ff-only", "tranche-fix/feat-x-2"); assert.match(T({}, "fix", X).all, /has changed since the last report/); const next = T({}, X).stdout; assert.match(next, /1 still approved.*1 changed \(2 lines to read; 1 piece you sent back\)/); assert.doesNotMatch(next, /changed since then too/);
  T({}, "changes", X, "2", "--note", "no"); save("a9\n", "b9\n"); assert.match(T({}, X).stdout, /You sent back piece 2, but piece 1 changed since then too \(2 lines to read\)/);
});

test("a fix that reaches approved lines or removes the file is named, even right beside the piece", async () => {
  const lines = body("a"); lines[4] = "five\n"; lines[9] = "ten\n";
  const c = change({ "a.txt": body("a").join("") }, { "a.txt": lines.join("") }), all = c.units.map((u, i) => ({ number: i + 1, approved: i === 1, units: [u] })), w = { sent: [{ number: 1, title: "T", said: ["wrong"], units: all[0].units }], all };
  const see = async (edit: (d: string) => void) => { const r = await runFix(c.repo, c.head, "p", "m\n", async (_, d) => { edit(d); return ""; }); return outside(c.repo, c.head, r.commit!, w).map((x) => `${x.small ? "small" : "WARN"} ${x.text}`); };
  const wrote = (from: number, to: number, s: string) => (d: string) => { const b = [...lines]; b.splice(from, to - from, s); writeFileSync(join(d, "a.txt"), b.join("")); };
  assert.deepEqual(await see(wrote(4, 5, "fixed\n")), []); assert.deepEqual(await see(wrote(4, 8, "fixed\n")), [], "a few lines around it are expected");
  assert.deepEqual(await see(wrote(4, 10, "all new\n")), ["WARN `a.txt`: line 5, in piece 2, which you approved"]);
  assert.match((await see((d) => rmSync(join(d, "a.txt"))))[0], /^WARN `a\.txt`: deleted, in piece 2, which you approved/);
});

test("the copy has every file, and only what the AI changed is saved", async () => {
  const c = change({ "in/a.txt": "a\n", "out/b.txt": "b\n", "w.txt": "w\r\n" }, { "out/b.txt": "b2\n", ".gitattributes": "*.txt text\n" });
  git(c.repo, ["sparse-checkout", "set", "--cone", "in"]);
  const go = (edit: (d: string) => void) => runFix(c.repo, c.head, "p", "m\n", async (_, d) => { edit(d); return ""; });
  const r = await go((d) => { assert.equal(readFileSync(join(d, "out/b.txt"), "utf8"), "b2\n"); writeFileSync(join(d, "out/b.txt"), "b3\n"); });
  assert.equal(git(c.repo, ["diff", "--name-only", c.head, r.commit!]).trim(), "out/b.txt"); assert.equal((await go(() => {})).commit, undefined, "line endings stay as they are");
});
