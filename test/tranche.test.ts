import assert from "node:assert/strict";
import { chmodSync, renameSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../src/git.ts";
import { buildStep } from "../src/units.ts";
import { coverage, makePlan, newProblems, buildSteps, type Piece } from "../src/plan.ts";
import { basicCheckLines, sameButDocs, sameProgram } from "../src/check.ts";
import { generatedFiles, movedLines } from "../src/kinds.ts";
import { judge, owners, readConfig } from "../src/risk.ts";
import { change, verdict } from "./helper.ts";

const tree = (c: ReturnType<typeof change>) => git(c.repo, ["rev-parse", `${c.head}^{tree}`]).trim();
const piece = (units: string[], title = "p"): Piece => ({ title, purpose: "", risk: "low", reason: "", units });
const L = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}\n`);

test("every ordering of edits ends at the exact original tree", () => {
  const after = L(40); after[0] = "first\n"; after.splice(10, 2); after.splice(20, 0, "in\n", "in2\n"); after[after.length - 1] = "no newline é";
  const c = change({ "a.txt": L(40).join(""), "gone.txt": "bye\n", "bin": Buffer.from([0, 255, 1]), "old name.txt": L(30).join(""), "run.sh": "x\n" },
    { "a.txt": after.join(""), "gone.txt": null, "bin": Buffer.from([0, 254, 2]), "new é.txt": "crlf\r\n" }, (d) => { renameSync(join(d, "old name.txt"), join(d, "moved.txt")); chmodSync(join(d, "run.sh"), 0o755); });
  assert.ok(c.units.length >= (process.platform === "win32" ? 8 : 9), "Windows files have no run permission to change");
  const ids = c.units.map((u) => u.id);
  assert.equal(buildStep(c, new Set()).tree, git(c.repo, ["rev-parse", `${c.base}^{tree}`]).trim());
  for (let r = 0; r < 12; r++) {
    const order = [...ids].sort(() => Math.random() - 0.5), used = new Set<string>();
    for (const id of order) { used.add(id); const s = buildStep(c, used); if (used.size < ids.length) assert.notEqual(s.tree, tree(c)); else assert.equal(s.tree, tree(c)); }
  }
});

test("coverage reports missing, repeated and invented edits", () => {
  const c = change({ a: "1\n", b: "1\n" }, { a: "2\n", b: "2\n" });
  assert.deepEqual(coverage([piece(["u1"]), piece(["u2"])], c.units), []);
  assert.equal(coverage([piece(["u1", "u1", "u9"])], c.units).length, 3);
});

test("catches a step that uses code before it exists (Python and TypeScript)", () => {
  for (const [lib, use, libAfter, useAfter] of [
    ["lib.py", "use.py", "def a(): pass\n\n\ndef b(): pass\n", "from lib import b\n\nb()\n"],
    ["lib.ts", "use.ts", "export const a = 1;\n\n\nexport const b = 2;\n", "import {b} from './lib';\n\nb;\n"],
  ]) {
    const c = change({ [lib]: libAfter.split("\n")[0] + "\n", [use]: "\n" }, { [lib]: libAfter, [use]: useAfter });
    const of = (p: string) => c.units.filter((u) => u.path === p).map((u) => u.id);
    assert.deepEqual(newProblems(c, buildSteps(c, [piece(of(lib)), piece(of(use))])).flat(), []);
    assert.match(newProblems(c, buildSteps(c, [piece(of(use)), piece(of(lib))]))[0].join(), /does not define it yet/);
  }
});

test("catches a missing import inside one file", () => {
  for (const [f, before, after] of [["m.py", "x = 1\n\ny = 2\n", "import os\nx = 1\n\ny = os.sep\n"], ["m.tsx", "const x = 1;\n\nconst y = 2;\n", "import {q} from 'q';\nconst x = 1;\n\nconst y = q;\n"]]) {
    const c = change({ [f]: before }, { [f]: after });
    assert.equal(c.units.length, 2);
    assert.match(newProblems(c, buildSteps(c, [piece(["u2"]), piece(["u1"])]))[0].join(), /undefined name/);
  }
});

test("a stubborn bad plan is joined into pieces that stand alone; an incomplete one is replaced", async () => {
  const c = change({ "lib.py": "a = 1\n", "use.py": "\n" }, { "lib.py": "a = 1\nb = 2\n", "use.py": "from lib import b\n" });
  const id = (p: string) => c.units.find((u) => u.path === p)!.id;
  const plan = await makePlan(c, "t", async () => [piece([id("use.py")]), piece([id("lib.py")])], () => {});
  assert.equal(plan.pieces.length, 1); assert.equal(plan.merged, 1); assert.equal(plan.steps.at(-1)!.tree, tree(c));
  const instead = await makePlan(c, "t", async () => [piece(["u1"])], () => {}); assert.ok(instead.byFile); assert.equal(instead.steps.at(-1)!.tree, tree(c));
});

test("a piece that is too big gets one more try, kept only if it helps and still works", async () => {
  const def = (n: string) => L(200).map((_, i) => `${n}${i} = ${i}\n`).join("");
  const c = change({ "a.txt": "x\n" }, { "lib.py": def("a"), "use.py": "from lib import a0\n" + def("b") }), id = (p: string) => c.units.find((u) => u.path === p)!.id;
  const run = async (second: () => Piece[]) => { let n = 0; const p = await makePlan(c, "t", async () => (n++ ? second() : [piece(["u1", "u2"])]), () => {}); assert.equal(p.steps.at(-1)!.tree, tree(c)); return [p.pieces.length, n]; };
  assert.deepEqual(await run(() => [piece([id("lib.py")]), piece([id("use.py")])]), [2, 2]);
  assert.deepEqual(await run(() => [piece([id("use.py")]), piece([id("lib.py")])]), [1, 2]);
  assert.deepEqual(await run(() => [piece(["u1"])]), [1, 2]);
  assert.deepEqual(await run(() => { throw new Error("offline"); }), [1, 2]);
});

test("only proof clears a piece; the AI cannot", () => {
  assert.ok(sameProgram("a.py", "x = 1  # a\n", "x = 1\n\n# b\n"));
  assert.ok(!sameProgram("a.py", "x = 1\n", "x = 2\n"));
  assert.ok(sameProgram("a.tsx", "const a = <b>hi</b>; // x\n", "const a =\n  <b>hi</b>;\n"));
  assert.ok(!sameProgram("a.tsx", "const a = <b>hi</b>;\n", "const a = <b>ho</b>;\n"));
  const level = (path: string, before: string, after: string, risk = "low") => verdict({ [path]: before }, { [path]: after }, risk).level;
  assert.equal(level("a.py", "x=1\n", "x=1 # c\n"), "cleared");
  assert.equal(level("a.py", "x=1\n", "x=2\n"), "normal");
  assert.equal(level("auth.py", "x=1\n", "x=2\n"), "careful");
  assert.equal(level("auth.py", "x=1\n", "x=1 # c\n"), "cleared");
  assert.equal(level("test_a.py", "x=1\n", "x=1\ny=2\n"), "quick");
  assert.equal(level("test_a.py", "x=1\n", "x=2\n"), "normal");
  assert.equal(level("a.snap", "1\n", "2\n"), "quick");
  assert.equal(level("a.snap", "1\n", "2\n", "high"), "careful");
  assert.equal(level("yarn.lock", "1\n", "2\n"), "normal");
});

test("a workflow is sensitive for what it changes, not where it lives", () => {
  const units = (text: string) => [{ id: "u1", path: ".github/workflows/a.yml", kind: "edit", added: 1, removed: 1, text, oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 } as const];
  const publishes = (x: string) => ({ tree: "", contents: new Map([[".github/workflows/a.yml", x + "\n  with:\n    push: true\n"]]) });
  assert.equal(judge(publishes("a"), publishes("b"), { risk: "low", reason: "" }, { units: units("-  TAG: a\n+  TAG: b\n"), generated: new Map() }).level, "careful");
  const s = (x: string) => ({ tree: "", contents: new Map([[".github/workflows/a.yml", "permissions: read-all\n" + x]]) });
  const lv = (text: string) => judge(s("a"), s("b"), { risk: "low", reason: "" }, { units: units(text), generated: new Map() }).level;
  assert.equal(lv("-  skip: a\n+  skip: a,b\n"), "normal");
  assert.equal(lv("+# permissions are fine\n"), "normal");
  for (const l of ["+  permissions: write-all", "+  - uses: x/y@v1", "+  token: ${{ secrets.X }}", "-  on: pull_request_target", "+  run: npm publish"]) assert.equal(lv(l), "careful", l);
});

test("moved code: exact copies count, one edited line does not pass as a move", () => {
  const body = ["def f(a):", "    b = a + 1", "    c = b * 2", "    d = c - 3", "    return d"].join("\n") + "\n";
  const exact = change({ "a.py": "x = 1\n" + body, "b.py": "y = 1\n" }, { "a.py": "from b import f\nx = 1\n", "b.py": "y = 1\n" + body });
  assert.deepEqual(movedLines(exact.units), { lines: 5, rest: 0 });
  assert.equal(verdict({ "a.py": "x = 1\n" + body, "b.py": "y = 1\n" }, { "a.py": "from b import f\nx = 1\n", "b.py": "y = 1\n" + body }).level, "quick");
  const edited = verdict({ "a.py": "x = 1\n" + body, "b.py": "y = 1\n" }, { "a.py": "from b import f\nx = 1\n", "b.py": "y = 1\n" + body.replace("- 3", "- 4") });
  assert.equal(edited.level, "normal");
  assert.equal(verdict({ "a.py": "x = 1\n" }, { "a.py": "x = 1\n" + body }).level, "normal");
});

test("a Go file counts as generated by Go's own marker, only before any code", () => {
  const top = "// Copyright\n\n" + "// words\n".repeat(20), mark = "\n// Code generated by protoc-gen-go. DO NOT EDIT.\n", go = "package a\n";
  const kind = (src: string) => generatedFiles(change({ "a.go": src }, { "a.go": src + "var x = 1\n" })).get("a.go");
  assert.equal(kind(top + mark + go), "generated");
  assert.equal(kind(top + go + mark), undefined);
  assert.equal(kind(top + "// Never edit: Code generated by x. DO NOT EDIT.\n" + go), undefined);
});

test("generated files: lockfiles, snapshots, headers and .gitattributes", () => {
  const c = change({ ".gitattributes": "api/* linguist-generated\nhand.go -linguist-generated\n", api: "" }, { api: null });
  assert.equal(generatedFiles(c).size, 0);
  const header = "// Code generated by protoc. DO NOT EDIT.\n";
  const d = change({ k: "1\n", "x.pb.go": header, ".gitattributes": "z.ts linguist-generated=true\n", "z.ts": "a\n" }, { k: "2\n", "x.pb.go": header + "x\n", "go.sum": "a\n", "t.ambr": "a\n", "z.ts": "b\n", "new.pb.go": header });
  assert.deepEqual(Object.fromEntries(generatedFiles(d)), { "x.pb.go": "generated", "go.sum": "lockfile", "t.ambr": "snapshot", "z.ts": "generated" });
});

test("CODEOWNERS: last match wins", () => {
  const f = "* @all\n/src/ @src\n/src/a/*.py @py # note\n*.md @docs\n";
  assert.deepEqual([owners(f, "x.js"), owners(f, "src/b/c.py"), owners(f, "src/a/c.py"), owners(f, "src/a/d.md")], [["@all"], ["@src"], ["@py"], ["@docs"]]);
  const start = performance.now(); owners(`${"a*".repeat(20)}b @x`, "a".repeat(80)); assert.ok(performance.now() - start < 2000, "many stars don't take long");
});

test("unsupported languages never get a green tick", () => {
  assert.doesNotMatch(basicCheckLines(["a.kt", "b.swift"]).join(), /✅/);
  assert.match(basicCheckLines(["a.py", "b.swift"]).join(), /✅.*the 1 .*⚪ 1 file was/s);
});

test("Rust and Go: comments are ignored, but strings, doc comments and directives are not", () => {
  assert.ok(sameProgram("a.rs", "let x = 1; // a\n", "// b\nlet x = 1; /* c /* d */ */\n"));
  assert.ok(sameProgram("a.rs","fn f<'a>(x: &'a str) {} // it's\nlet q = '\"'; // z\n", "fn f<'a>(x: &'a str) {}\nlet q = '\"';\n"));
  for (const [a, b] of [
    ['let x = "// a";\n', 'let x = "// b";\n'], ['let x = r#"\n// "a"\n"#;\n', 'let x = r#"\n// "b"\n"#;\n'], ['let x = r#"\n  a"#;\n', 'let x = r#"\na"#;\n'],
    ["let q = '\"'; let y = 1; // \"\n", "let q = '\"'; let y = 2; // \"\n"], ["let x = 1;\n", "// let x = 1;\n"], ["let q = '\\''; f(1);\n", "let q = '\\''; f(2);\n"],
  ]) assert.ok(!sameProgram("a.rs", a, b), a);
  assert.ok(!sameProgram("a.rs","/// a\nfn f() {}\n", "/// b\nfn f() {}\n"));
  assert.ok(sameButDocs("a.rs", "/// a\nfn f() {}\n", "/// b\nfn f() {}\n"));
  assert.ok(!sameButDocs("a.rs", "/// a\nfn f() {}\n", "/// b\nfn g() {}\n"));
  assert.ok(sameProgram("a.go", "x := 1 // a\n", "x := 1\n"));
  assert.ok(!sameProgram("a.go", "x := `\n// a`\n", "x := `\n// b`\n"));
  assert.ok(!sameProgram("a.go", "//go:build linux\npackage a\n", "//go:build darwin\npackage a\n"));
  assert.ok(!sameProgram("a.go","// #define A 1\nimport \"C\"\n", "// #define A 2\nimport \"C\"\n"));
});

test("a file that became a folder is counted once, and the reader's own Git settings don't matter", () => {
  const c = change({ conf: "a\nb\n", "z.txt": "z\n" }, { conf: null, "conf/x": "1\n2\n", "conf/y": "3\n", "z.txt": "zz\n" }, (d) => { git(d, ["config", "diff.orderFile", "/no/such/file"]); git(d, ["config", "diff.ignoreSubmodules", "all"]); });
  assert.deepEqual(c.units.map((u) => [u.path, u.added, u.removed]), [["conf", 0, 2], ["conf/x", 2, 0], ["conf/y", 1, 0], ["z.txt", 1, 1]]); assert.equal(buildStep(c, new Set(c.units.map((u) => u.id))).tree, tree(c));
});

test("a mistake in tranche.json is named", () => {
  assert.deepEqual(readConfig('\uFEFF{ "careful": ["^b/"] }'), { careful: ["^b/"] }); assert.deepEqual(readConfig("{}"), {});
  for (const [text, why] of [["{", /tranche\.json can't be used/], ["[]", /has to be an object/], ['{"careful":"^b"}', /list of patterns/], ['{"careful":["("]}', /"\(" isn't a valid pattern/]] as const) assert.throws(() => readConfig(text), why);
});
