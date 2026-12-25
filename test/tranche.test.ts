import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../src/git.ts";
import { buildStep, readChange } from "../src/units.ts";
import { coverage, makePlan, newProblems, buildSteps, type Piece } from "../src/plan.ts";
import { basicCheckLines, sameProgram } from "../src/check.ts";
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
  const s = (o: Record<string, string>) => ({ tree: "", contents: new Map(Object.entries(o)) }), ai = { risk: "low", reason: "" };
  assert.equal(judge(s({ "a.py": "x=1" }), s({ "a.py": "x=1 # c" }), ai, () => 0).level, "cleared");
  assert.equal(judge(s({ "a.py": "x=1" }), s({ "a.py": "x=2" }), ai, () => 0).level, "normal");
  assert.equal(judge(s({ "src/auth/a.py": "x=1" }), s({ "src/auth/a.py": "x=2" }), ai, () => 0).level, "careful");
  assert.equal(judge(s({ "tests/a.py": "x=1" }), s({ "tests/a.py": "x=1\ny=2" }), ai, () => 1).level, "normal");
});

test("CODEOWNERS: last match wins", () => {
  const f = "* @all\n/src/ @src\n/src/a/*.py @py # note\n*.md @docs\n";
  assert.deepEqual([owners(f, "x.js"), owners(f, "src/b/c.py"), owners(f, "src/a/c.py"), owners(f, "src/a/d.md")], [["@all"], ["@src"], ["@py"], ["@docs"]]);
});

test("unsupported languages never get a green tick", () => {
  assert.doesNotMatch(basicCheckLines(["a.rs", "b.go"]).join(), /✅/);
  assert.match(basicCheckLines(["a.py", "b.go"]).join(), /✅.*the 1 .*⚪ 1 file was/s);
});
