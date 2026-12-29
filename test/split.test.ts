import assert from "node:assert/strict";
import { test } from "node:test";
import { NoAnswer } from "../src/ai.ts";
import { choose, target } from "../src/choice.ts";
import { git } from "../src/git.ts";
import { generatedFiles } from "../src/kinds.ts";
import { prepare } from "../src/langs.ts";
import { coverage, makePlan, type Piece } from "../src/plan.ts";
import { analyze } from "../src/report.ts";
import { nameOf, splitByFile } from "../src/split.ts";
import { change, type Files } from "./helper.ts";

const many = (n: number, s: string) => Array.from({ length: n }, (_, i) => `// ${s} ${i}\n`).join("");
/** The files of each piece, in order. */
const split = async (before: Files, after: Files) => {
  const c = change(before, after); await prepare(c.files.flatMap((f) => [f.path, f.oldPath ?? f.path]));
  const ps = splitByFile(c, generatedFiles(c)); assert.deepEqual(coverage(ps, c.units), []);
  return ps.map((p) => [...new Set(c.units.filter((u) => p.units.includes(u.id)).map((u) => u.path))].sort());
};

test("without AI, a file stays with its tests and comes after what it relies on", async () => {
  assert.deepEqual(await split({ x: "" }, { "a/use.ts": 'import { b } from "../z/lib.js";\nexport const a = b;\n' + many(200, "a"), "z/lib.ts": "export const b = 1;\n" + many(200, "z"), "test/lib.test.ts": 'import { b } from "../z/lib.js";\nb;\n' }), [["test/lib.test.ts", "z/lib.ts"], ["a/use.ts"]]);
  assert.deepEqual(await split({ x: "" }, { "a/use.py": "from z.lib import b\n" + "a = b\n".repeat(200), "z/lib.py": "b = 1\n".repeat(200) }), [["z/lib.py"], ["a/use.py"]]);
  assert.deepEqual(await split({ "go.mod": "module m\n" }, { "a/a.go": 'package a\n\nimport "m/z"\n\nfunc A() int { return z.B() }\n' + many(200, "a"), "z/z.go": "package z\n\nfunc B() int { return 1 }\n" + many(200, "z") }), [["z/z.go"], ["a/a.go"]]);
});

test("without AI, a test goes with the code it uses, not with another file of the same name", async () => {
  assert.deepEqual(await split({ x: "" }, { "act.yml": "a: 1\n", "src/act.ts": "export const b = 1;\n" + many(290, "a"), "test/act.test.ts": 'import { b } from "../src/act.js";\nb;\n' }), [["act.yml"], ["src/act.ts", "test/act.test.ts"]]);
  assert.deepEqual(await split({ x: "" }, { "act.yml": "a: 1\n", "src/act.ts": many(290, "a"), "test/act.test.ts": "1;\n" }), [["act.yml"], ["src/act.ts", "test/act.test.ts"]], "by its name and kind when it imports nothing");
});

test("without AI, a file is only deleted once nothing uses it", async () => {
  const old = "export const b = 1;\n" + many(200, "old");
  assert.deepEqual(await split({ "a/old.ts": old, "z/use.ts": 'import { b } from "../a/old.js";\nb;\n' + many(200, "u") }, { "a/old.ts": null, "z/use.ts": many(200, "new") }), [["z/use.ts"], ["a/old.ts"]]);
});

test("without AI, small neighbours share a piece, and files made by a tool go with their source", async () => {
  assert.deepEqual(await split({ x: "" }, { "a/1.txt": "1\n", "a/2.txt": "2\n", "b/big.txt": "x\n".repeat(290), "package.json": "{}\n", "package-lock.json": "{}\n".repeat(900) }), [["a/1.txt", "a/2.txt"], ["b/big.txt"], ["package-lock.json", "package.json"]]);
  assert.equal((await split({ x: "" }, Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`d${i}/f.txt`, "x\n"])))).length, 1, "40 tiny files aren't 40 pieces");
});

const FILES: [Files, Files] = [{ "a.ts": "export const a = 1;\n", "b.ts": "export const b = 1;\n" }, { "a.ts": "export const a = 2;\n", "b.ts": "export const b = 2;\n" }];
test("an AI that gives no usable split doesn't stop the review, but one that can't be reached does", async () => {
  const c = change(...FILES), full = git(c.repo, ["rev-parse", `${c.head}^{tree}`]).trim(), bad: Piece[] = [{ title: "t", purpose: "", risk: "low", reason: "", units: ["u1"] }];
  for (const [ask, why] of [[async () => bad, /didn't give a split/], [async () => { throw new NoAnswer("nonsense"); }, /didn't give a split/]] as const) {
    const p = await makePlan(c, "t", ask, () => {}); assert.equal(p.steps.at(-1)!.tree, full); assert.match(String(p.byFile), why);
  }
  await assert.rejects(makePlan(c, "t", async () => { throw new Error("Ollama isn't running"); }, () => {}), /isn't running/);
});

test("a report without AI asks nobody, and says there's no advice", async () => {
  const c = change(...FILES), no = async () => { throw new Error("asked an AI"); };
  const { md, rows } = await analyze({ repo: c.repo, base: c.base, head: c.head, title: "T", label: "x" }, { to: { ai: "none" }, advise: no, read: no });
  assert.match(md, /Split by file, without AI\./); assert.match(md, /no advice on what to check/); assert.doesNotMatch(md, /written by AI|\*\*What to check:\*\*|only saw/); assert.equal(rows.length, 1);
});

test("using no AI is allowed even where a company picked one, since nothing is sent", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs"), { join } = await import("node:path"), dir = mkdtempSync(join((await import("node:os")).tmpdir(), "tranche-choice-")), rule = join(dir, "policy.json"); writeFileSync(rule, '{"ai":"ollama"}');
  assert.equal(choose("none", {}, rule).ai, "none"); writeFileSync(rule, '{"ai":"none"}'); assert.throws(() => choose("claude", {}, rule), /only allows no AI/); assert.match(target(choose(undefined, {}, rule)), /nobody/);
});

test("without AI, a piece is named after its most changed file", () => {
  const c = change({ x: "" }, { "a/big.ts": "1;\n2;\n", "a/b/c.ts": "1;\n", "a/big.test.ts": "1;\n2;\n3;\n", "z.txt": "z\n" }), of = (...ps: string[]) => nameOf(c, c.units.filter((u) => ps.includes(u.path)).map((u) => u.id));
  assert.equal(of("a/big.ts"), "a/big.ts"); assert.equal(of("a/big.ts", "a/big.test.ts"), "a/big.ts and its tests"); assert.equal(of("a/big.ts", "a/b/c.ts"), "big.ts and 1 more file in a"); assert.equal(of("a/big.ts", "a/b/c.ts", "z.txt"), "a/big.ts and 2 more files");
});
