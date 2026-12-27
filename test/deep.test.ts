import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../src/action.ts";
import type { Piece } from "../src/plan.ts";
import { readAgain, readPrompts } from "../src/plan.ts";
import { analyze } from "../src/report.ts";
import { approve, snapshot } from "../src/review.ts";
import { change } from "./helper.ts";

const long = Array.from({ length: 900 }, (_, i) => `line ${i}\n`).join("");
const setup = () => change({ "a.txt": "top\n" + "same\n".repeat(20) + "far away\n" }, { "a.txt": "new top\n" + "same\n".repeat(20) + "far away\n", "long.txt": long, "package-lock.json": "{}\n" });
const pieces = (c: ReturnType<typeof setup>): Piece[] => c.units.map((u) => ({ title: `T ${u.path}`, purpose: "p", risk: "low", reason: "r", units: [u.id] }));
const source = (c: ReturnType<typeof setup>) => ({ repo: c.repo, base: c.base, head: c.head, title: "t", label: "t-1" });

test("a deep read gets every line of a long file, and the rest of an edited one", async () => {
  const c = setup(), got: string[] = [];
  await analyze(source(c), { ask: async () => pieces(c), read: async (p) => { got.push(p); return { risk: "low", bugs: [] }; } });
  assert.equal(got.length, 2, "a lockfile isn't read"); const a = got.find((p) => p.includes("new top"))!, b = got.find((p) => p.includes("line 1\n"))!;
  assert.match(b, /line 899/); assert.doesNotMatch(b, /more lines/); assert.match(a, /far away/); assert.doesNotMatch(a, /line 5\b/, "other pieces stay out");
});

test("a piece that's too long for one request is read in parts", () => {
  const big = "x".repeat(99) + "\n", c = change({ "a.txt": "a\n" }, { "one.txt": big.repeat(2000), "two.txt": big.repeat(2000) }), all: Piece = { title: "T", purpose: "", risk: "low", reason: "", units: c.units.map((u) => u.id) };
  const got = readPrompts("t", [all], 0, c.units, new Map()); assert.equal(got.length, 2); assert.match(got[0], /one\.txt/); assert.match(got[1], /two\.txt/);
});

test("possible bugs are listed, can only raise the risk, and a failed read is admitted", async () => {
  const c = setup(), r = await analyze(source(c), { ask: async () => pieces(c), read: async (p) => { if (p.includes("line 1\n")) throw new Error("no answer"); return { risk: "high", bugs: [{ where: "a.txt", problem: "loses @sam's\n# data <b>" }, { where: "x", problem: " " }] }; } });
  assert.match(r.md, /\*\*Possible bugs:\*\*\n\n- a\.txt: loses @sam's # data <b>\n\n/); assert.match(r.md, /Piece \d couldn't be read in full/); assert.equal(r.rows.find((x) => x.paths[0] === "a.txt")!.level, "careful");
  const said = render(r, "https://github.com/o/r/pull/1", { review: snapshot(c, r.plan.pieces), by: "sam", shown: "", last: 0 }, []); assert.match(said, /Possible bugs/); assert.doesNotMatch(said, /@sam's|<b>\n/, "the AI's words can't ping people or add formatting");
  assert.deepEqual((await readAgain(pieces(c), [[], [], []], async () => { throw new Error("never asked"); }, 4, () => "", () => {})).missed, []);
});

test("possible bugs are kept for the next look, and marked as old once the piece changes", async () => {
  const c = setup(), first = await analyze(source(c), { ask: async () => pieces(c), read: async () => ({ risk: "low", bugs: [{ where: "f", problem: "breaks" }] }) }), before = snapshot(c, first.plan.pieces);
  assert.match((await analyze(source(c), { before, reuse: true })).md, /\*\*Possible bugs:\*\*\n\n- f: breaks/);
  const p = before.pieces.map((x) => ({ ...x, read: "an earlier version" })); assert.match((await analyze(source(c), { before: { ...before, pieces: p }, reuse: true })).md, /\*\*Possible bugs, found before the last changes:\*\*/);
});

test("a deep read is only done when asked, and never twice for the same code", async () => {
  const c = setup(), asked: string[] = [], read = async (p: string) => { asked.push(p.match(/^\d+\. (.*) \(this one\)$/m)![1]); return { risk: "low", bugs: [] }; };
  const plain = await analyze(source(c), { ask: async () => pieces(c) }); assert.doesNotMatch(plain.md, /in full/); assert.match(plain.md, /only saw the start of 1 long edit/);
  const n = plain.plan.pieces.findIndex((p) => p.title === "T a.txt") + 1, before = approve(snapshot(c, plain.plan.pieces), [n], "me", "2026-01-01T00:00:00Z");
  const deep = await analyze(source(c), { before, reuse: true, read }); assert.deepEqual(asked, ["T long.txt"], "an approved piece is skipped"); assert.match(deep.md, /AI read 1 of 3 pieces in full/); assert.doesNotMatch(deep.md, /only saw the start/);
  await analyze(source(c), { before: snapshot(c, deep.plan.pieces, before.approvals), reuse: true, read }); assert.equal(asked.length, 1, "already read");
});

test("a piece that couldn't be read is tried again", async () => {
  const c = setup(); let n = 0; const first = await analyze(source(c), { ask: async () => pieces(c), read: async () => { n++; throw new Error("no answer"); } });
  assert.equal(n, 2); await analyze(source(c), { before: snapshot(c, first.plan.pieces), reuse: true, read: async () => { n++; return { risk: "low", bugs: [] }; } }); assert.equal(n, 4);
});

test("a failed second look keeps what the first one found", async () => {
  const p = { title: "T", purpose: "p", risk: "low", reason: "r", units: ["u1"], bugs: ["f: breaks"], read: "an earlier version" }, fail = async () => { throw new Error("no answer"); };
  const r = await readAgain([p], [["x"]], fail, 1, () => "now", () => {}); assert.deepEqual(r, { pieces: [p], missed: [1] });
});
