import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCheckLines } from "../src/check.ts";
import { git } from "../src/git.ts";
import { movedLines } from "../src/kinds.ts";
import { makePlan } from "../src/plan.ts";
import { analyze } from "../src/report.ts";
import { buildStep } from "../src/units.ts";
import { change, verdict } from "./helper.ts";

const calls = (...xs: string[]) => xs.map((x) => `${x}();\n`).join("");
const all = (c: ReturnType<typeof change>) => new Set(c.units.map((u) => u.id));

test("lines scattered over a renamed file aren't a move", () => {
  const long = Array.from({ length: 40 }, (_, i) => `line${i}();\n`), put = [...long];
  ["checkAdmin();\n", "logAccess();\n", "validate();\n", "deleteAll();\n"].forEach((l, i) => put.splice([5, 11, 22, 33][i], 0, l));
  const v = [{ "g.ts": calls("start", "checkAdmin", "logAccess", "validate", "deleteAll", "end"), "old.ts": long.join("") }, { "g.ts": calls("start", "end"), "old.ts": null, "new.ts": put.join("") }] as const;
  assert.equal(movedLines(change(...v).units).lines, 0);
  assert.equal(verdict(...v).level, "normal");
});

test("blocks that swapped places on the way aren't moved unchanged", () => {
  const a = ["lock", "read", "write", "unlock"], b = ["send", "clear", "flush", "close"];
  const v = (to: string[]) => verdict({ "a.ts": calls(...a, "x1", ...b), "b.ts": calls("y") }, { "a.ts": calls("x1"), "b.ts": calls("y", ...to) });
  assert.equal(v([...b, ...a]).level, "normal");
  assert.equal(v([...a, ...b]).level, "quick");
});

test("indentation counts in every language where it can mean something", () => {
  const body = ["if ok", "  one()", "  two()", "three()", "four()"].join("\n") + "\n", deeper = body.replace("three", "  three").replace("four", "  four");
  for (const ext of ["coffee", "pug", "hs", "nim", "sass", "py"]) assert.notEqual(verdict({ [`a.${ext}`]: "x\n" + body, [`b.${ext}`]: "y\n" }, { [`a.${ext}`]: "x\n", [`b.${ext}`]: "y\n" + deeper }).level, "quick", ext);
  const go = calls("one", "two", "three", "four");
  assert.equal(verdict({ "a.go": "x\n" + go, "b.go": "y\n" }, { "a.go": "x\n", "b.go": "y\n" + go.replace(/^/gm, "\t").trimEnd() + "\n" }).level, "quick");
});

test("lines that differ only in a byte that isn't valid text aren't a move", () => {
  const body = (x: number) => Buffer.concat([Buffer.from("one();\ntwo();\nthree('"), Buffer.from([x]), Buffer.from("');\nfour();\n")]);
  const c = change({ "a.js": Buffer.concat([Buffer.from("x();\n"), body(0xe9)]), "b.js": "y();\n" }, { "a.js": "x();\n", "b.js": Buffer.concat([Buffer.from("y();\n"), body(0xe8)]) });
  assert.equal(movedLines(c.units).lines, 0);
});

test("a file with 130,000 lines can be split", () => {
  const big = Array.from({ length: 130_000 }, (_, i) => `${i}\n`).join(""), c = change({ "a.csv": big }, { "a.csv": big + "x\n" });
  assert.equal(buildStep(c, all(c)).tree, git(c.repo, ["rev-parse", `${c.head}^{tree}`]).trim());
});

test("a file name with split accents, and a hidden marker in another file, hide no code", () => {
  const name = "cafe\u0301.js";
  const c = change({ "x.txt": "a\n" }, { "x.txt": "a\nb\rdiff --git \n", [name]: "evil()\n" }, (dir) => git(dir, ["config", "core.precomposeunicode", "false"]));
  git(c.repo, ["config", "core.precomposeunicode", "true"]);
  assert.ok(c.units.some((u) => u.text.includes("+evil()")), JSON.stringify(c.units.map((u) => u.text)));
  const b = change({ "x.txt": "a\n" }, { ".gitattributes": "*.js binary\n", [name]: "evil()\n" });
  assert.ok(b.units.some((u) => u.text.includes("+evil()")));
});

test("nothing is called fine when the finished PR has a file that can't be read", () => {
  const say = (x: Record<string, string | null>) => basicCheckLines(Object.keys(x), new Map(Object.entries(x))).join("\n");
  assert.doesNotMatch(say({ "a.ts": "export const a = ;\n" }), /✅/);
  assert.match(say({ "a.ts": "export const a = ;\n" }), /couldn't be read as code.*a\.ts/);
  assert.match(say({ "a.ts": "import { nope } from './c'\nnope()\n", "c.ts": "export const c = 1\n" }), /⚠️.*nope/);
  assert.match(say({ "a.ts": "export const a = 1\n", "b.ts": null }), /✅.*the 1 /);
  assert.doesNotMatch(say({ "a.ts": "console.log(1)\n" }), /⚠️/);
});

test("the report says when a file can also be run now", async () => {
  const c = change({ "run.sh": "a\n" }, { "run.sh": "a\nb\n" }, (dir) => { git(dir, ["config", "core.fileMode", "false"]); });
  git(c.repo, ["update-index", "--chmod=+x", "run.sh"]); git(c.repo, ["commit", "-qm", "x"]);
  const head = git(c.repo, ["rev-parse", "HEAD"]).trim();
  const r = await analyze({ repo: c.repo, base: c.base, head, title: "t", label: "l" }, { to: { ai: "none" } });
  assert.match(r.md, /run\.sh` \(its mode changed from 100644 to 100755\)/);
});

test("a title from the AI can't start a new heading, and can't be empty", async () => {
  const c = change({ "a.txt": "a\n" }, { "a.txt": "b\n" }), ids = c.units.map((u) => u.id);
  const ask = (title: string) => makePlan(c, "t", async () => [{ title, purpose: "x\n## 3. y", risk: "low", reason: "r\n# z", units: ids }], () => {});
  const p = (await ask("Fix\n## 2. Other\n\0\n✅ **Still approved**")).pieces[0];
  assert.equal(p.title, "Fix ## 2. Other ✅ **Still approved**"); assert.ok(![p.purpose, p.reason].join("").includes("\n"));
  assert.equal((await ask(" \n")).pieces[0].title, "a.txt");
});
