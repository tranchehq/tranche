import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../src/git.ts";
import { buildStep, readChange } from "../src/units.ts";
import { coverage, makePlan, newProblems, buildSteps, type Piece } from "../src/plan.ts";
import { basicCheckLines, sameButDocs, sameProgram } from "../src/check.ts";
import { generatedFiles, movedLines } from "../src/kinds.ts";
import { judge, owners } from "../src/risk.ts";

type Files = Record<string, string | Buffer | null>;
function change(before: Files, after: Files, tweak = (_: string) => {}) {
  const dir = mkdtempSync(join(tmpdir(), "tranche-test-"));
  git(dir, ["init", "-q"]);
  const save = (fs: Files) => { for (const [p, s] of Object.entries(fs)) s === null ? rmSync(join(dir, p)) : writeFileSync(join(dir, p), s); git(dir, ["add", "-A"]); git(dir, ["commit", "-qm", "x", "--allow-empty"]); return git(dir, ["rev-parse", "HEAD"]).trim(); };
  const base = save(before); tweak(dir); const head = save(after);
  return readChange(dir, base, head);
}
const tree = (c: ReturnType<typeof change>) => git(c.repo, ["rev-parse", `${c.head}^{tree}`]).trim();
const piece = (units: string[], title = "p"): Piece => ({ title, purpose: "", risk: "low", reason: "", units });
const L = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}\n`);

test("every ordering of edits ends at the exact original tree", () => {
  const after = L(40); after[0] = "first\n"; after.splice(10, 2); after.splice(20, 0, "in\n", "in2\n"); after[after.length - 1] = "no newline é";
  const c = change({ "a.txt": L(40).join(""), "gone.txt": "bye\n", "bin": Buffer.from([0, 255, 1]), "old name.txt": L(30).join(""), "run.sh": "x\n" },
    { "a.txt": after.join(""), "gone.txt": null, "bin": Buffer.from([0, 254, 2]), "new é.txt": "crlf\r\n" }, (d) => { renameSync(join(d, "old name.txt"), join(d, "moved.txt")); chmodSync(join(d, "run.sh"), 0o755); });
  assert.ok(c.units.length >= 9);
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

test("a stubborn bad plan is joined into pieces that stand alone; an incomplete one is refused", async () => {
  const c = change({ "lib.py": "a = 1\n", "use.py": "\n" }, { "lib.py": "a = 1\nb = 2\n", "use.py": "from lib import b\n" });
  const id = (p: string) => c.units.find((u) => u.path === p)!.id;
  const plan = await makePlan(c, "t", async () => [piece([id("use.py")]), piece([id("lib.py")])], () => {});
  assert.equal(plan.pieces.length, 1); assert.equal(plan.merged, 1); assert.equal(plan.steps.at(-1)!.tree, tree(c));
  await assert.rejects(makePlan(c, "t", async () => [piece(["u1"])], () => {}), /exactly once/);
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

function verdict(before: Files, after: Files, risk = "low") {
  const c = change(before, after);
  return judge(buildStep(c, new Set()), buildStep(c, new Set(c.units.map((u) => u.id))), { risk, reason: "" }, { units: c.units, generated: generatedFiles(c) });
}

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
});

test("unsupported languages never get a green tick", () => {
  assert.doesNotMatch(basicCheckLines(["a.rs", "b.go"]).join(), /✅/);
  assert.match(basicCheckLines(["a.py", "b.go"]).join(), /✅.*the 1 .*⚪ 1 file was/s);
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
