import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, visible } from "../src/git.ts";
import { generatedFiles } from "../src/kinds.ts";
import { analyze } from "../src/report.ts";
import { approve, snapshot, unread } from "../src/review.ts";
import { isTest, judge } from "../src/risk.ts";
import { buildStep, readChange, type Change } from "../src/units.ts";
import { change, verdict } from "./helper.ts";

const rate = (c: Change) => judge(buildStep(c, new Set()), buildStep(c, new Set(c.units.map((u) => u.id))), { risk: "low", reason: "" }, { units: c.units, generated: generatedFiles(c) }).level;
const one = async (_: string, ids: string[]) => [{ title: "All", purpose: "p", risk: "low", reason: "r", units: ids }];
const report = (c: Change) => analyze({ repo: c.repo, base: c.base, head: c.head, title: "T", label: "x" }, { ask: one });

for (const [name, path, a, b] of [
  ["a line break that ends a return", "a.js", "function f(x) {\n  return x\n}\n", "function f(x) {\n  return\n  x\n}\n"],
  ["a line break that moves an operator", "a.ts", "a\n++b\n", "a++\nb\n"],
  ["the program that runs a script", "a.js", "#!/usr/bin/env node\nx()\n", "#!/usr/bin/env -S node --import=./b.js\nx()\n"],
  ["a comment the compiler obeys", "a.tsx", "/** @jsx h */\nx();\n", "/** @jsx other */\nx();\n"],
  ["a check that gets switched off", "a.py", "x = 1\n", "x = 1  # nosec\n"],
  ["a Go check that gets switched off", "a.go", "package a\nvar x = 1\n", "package a\nvar x = 1 //nolint:gosec\n"],
  ["an encoding that hides code in a comment", "a.py", "x = 1\n", "# coding: utf_7\n# +AAo-import os\nx = 1\n"],
  ["more of a comment under such an encoding", "a.py", "# coding: utf_7\nx = 1\n", "# coding: utf_7\n# +AAo-import os\nx = 1\n"],
  ["packages listed under docs", "docs/requirements.txt", "sphinx\n", "sphinx\nother\n"],
] as const) test(`not proven safe: ${name}`, () => assert.notEqual(verdict({ [path]: a }, { [path]: b }).level, "cleared"));

test("comments and formatting are still proven safe", () => {
  for (const [path, a, b] of [["a.js", "f( 1,\n 2)\n", "// why\nf(1, 2)\n"], ["a.ts", "/** Old. */\nexport const a = 1;\n", "/** New. */\nexport const a = 1;\n"], ["a.py", "\ufeffx = 1\n", "\ufeffx = 1  # one\n"], ["a.py", "x = 'Á 👍'\n", "# é\nx = 'Á 👍'\n"], ["a.py", "# coding: utf-8\nx = 1\n", "# coding: utf-8\n# one\nx = 1\n"], ["a.js", "f()\r\n", "// why\r\nf()\r\n"]] as const) assert.equal(verdict({ [path]: a }, { [path]: b }).level, "cleared", b);
});

test("a run permission, link or submodule is never proven safe by the text around it", async (t) => {
  const repoWith = (mode: string, was: string, now: string, path: string) => {
    const c = change({ "README.md": "a\n" }, {}), g = (...a: string[]) => git(c.repo, a).trim(), put = (m: string, sha: string, p: string) => g("update-index", "--add", "--cacheinfo", `${m},${sha},${p}`), blob = (s: string) => git(c.repo, ["hash-object", "-w", "--stdin"], s).trim();
    put(mode, was || blob("old"), path); g("commit", "-qm", "a"); const base = g("rev-parse", "HEAD"); put(mode, now || blob("/etc/passwd"), path); put("100644", blob("b\n"), "README.md"); g("commit", "-qm", "b");
    return readChange(c.repo, base, g("rev-parse", "HEAD"));
  };
  const module = repoWith("160000", "1".repeat(40), "2".repeat(40), "lib");
  assert.equal(rate(module), "normal"); assert.match((await report(module)).md, /`lib`/, "a submodule can be reviewed");
  assert.equal(rate(repoWith("120000", "", "", "docs/x.md")), "normal");
  if (process.platform === "win32") return t.diagnostic("run permissions can't be set on Windows");
  assert.equal(rate(change({ "README.md": "a\n", "run.sh": "x\n" }, { "README.md": "b\n" }, (d) => chmodSync(join(d, "run.sh"), 0o755))), "normal");
});

test("every changed line is read, whatever ends it", () => {
  const text = (a: string, b: string, set = "") => { const c = change({ "a.cs": a }, { "a.cs": b }); if (set) git(c.repo, ["config", set, "5"]); return readChange(c.repo, c.base, c.head).units.map((u) => u.text); };
  assert.deepEqual(text("x\r\n", "x\r\nint a;\r\nint b;\r\n"), ["+int a;\r\n+int b;\r\n"]);
  assert.deepEqual(text("x\n", "x\n# ok\rimport os\r@@ -1 +1 @@\ny\n"), ["+# ok\rimport os\r@@ -1 +1 @@\n+y\n"]);
  assert.equal(text("1\n2\n3\n", "1x\n2\n3x\n", "diff.interHunkContext").length, 2, "the reader's own Git settings don't matter");
});

test("text from a PR can't hide or repaint anything, and file names stay readable", async () => {
  assert.equal(visible("a\r\nb\rc\x1b[2J\td\u202ee é 👍\n"), "a\nb\u240dc\u241b[2J\td<U+202E>e é 👍\n");
  assert.equal(visible("is\u200bAdmin user\u200d \u{e0041} 👩\u200d💻"), "is<U+200B>Admin user<U+200D> <U+E0041> 👩\u200d💻", "nothing hides in a name, and emoji stay whole");
  const { md } = await report(change({ "é.txt": "a\n" }, { "é.txt": "b\n" })); assert.match(md, /- `é\.txt`/);
  assert.match((await report(change({}, { "long.txt": "x\n".repeat(400) }))).md, /only saw the start of 1 long edit/); assert.doesNotMatch(md, /only saw/);
});

test("code nested too deeply to compare doesn't stop the review", async () => {
  const deep = (n: number) => "1 + ".repeat(n) + "1";
  const c = change({ "a.py": "x = 1\n", "a.ts": "x = 1\n", "a.go": "package a\n", "a.java": "class A {}\n" }, { "a.py": `x = ${deep(6000)}\n`, "a.ts": `x = ${deep(6000)}\n`, "a.go": `package a\nvar x = ${deep(20000)}\n`, "a.java": `class A { int x = ${deep(20000)}; }\n` });
  assert.match((await report(c)).md, /used exactly once/); assert.equal(rate(c), "normal");
});

test("after a push, files from Windows show just their new lines", async () => {
  const file = (...own: string[]) => ["a", "b", "c", "d", "e", ...own, "f"].map((l) => l + "\r\n").join("");
  const c = change({ "a.cs": file() }, { "a.cs": file("one", "two", "three") }), first = snapshot(c, (await report(c)).plan.pieces);
  writeFileSync(join(c.repo, "a.cs"), file("one", "TWO", "three")); git(c.repo, ["commit", "-qam", "x"]);
  const r = await analyze({ repo: c.repo, base: c.base, head: git(c.repo, ["rev-parse", "HEAD"]).trim(), title: "T", label: "x" }, { before: approve(first, [1], "me", "2026-01-01T00:00:00Z"), reuse: true });
  assert.equal(unread(r.review!.pieces[0]), 2); assert.match(r.md, /\n one\n-two\n\+TWO\n three\n/);
});

test("test files are known by their name in every common language", () => {
  for (const p of ["a_test.go", "a_test.py", "src/a_test.odin", "a_spec.rb", "src/CartTest.java", "CartTests.cs", "a.test.ts", "test_a.py", "src/a/tests.rs", "app/tests.py"]) assert.ok(isTest(p), p);
  for (const p of ["src/Latest.java", "contest.py", "src/attestation.ts", "Test.java", "a_tester.go", "latest.cs", "src/contests.rs"]) assert.ok(!isTest(p), p);
});
