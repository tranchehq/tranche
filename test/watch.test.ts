import assert from "node:assert/strict";
import { test } from "node:test";
import { look, type Hub } from "../src/watch.ts";

test("watch handles your big PRs once each, and leaves the rest alone", async () => {
  const pr = (number: number, more = {}) => ({ number, draft: false, head: "h1", author: "me", reviewers: [] as string[], ...more });
  const prs = [pr(1), pr(2, { author: "bob" }), pr(3, { author: "bob", reviewers: ["me"] }), pr(4, { draft: true }), pr(5), pr(6), pr(7)], done: number[] = [];
  const h: Hub = { me: "me", open: () => prs, lines: (n) => (n === 5 ? 10 : 400), planned: (n) => n === 6 };
  const seen = new Set<string>(), go = () => look(h, seen, 300, async (n) => { done.push(n); if (n === 1) throw new Error("no plan"); }, () => {});
  await go(); assert.deepEqual(done, [1, 3, 7], "one failure doesn't stop the others");
  await go(); assert.deepEqual(done, [1, 3, 7], "nothing repeats, not even failures");
  prs[0].head = "h2"; prs[3].draft = false; await go(); assert.deepEqual(done, [1, 3, 7, 1, 4], "a new version or a finished draft gets a look");
});
