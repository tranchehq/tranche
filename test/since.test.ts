import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { git } from "../src/git.ts";
import { lastApproval } from "../src/since.ts";
import { change, program } from "./helper.ts";

const review = (id: number, by: string, state: string, when: string, commit: string | null = `c${id}`) => ({ id, by, state, commit, when });
test("the last approval on GitHub is found, even one that was dropped", () => {
  const api = (reviews: object[], events: object[] = []) => (args: string[]) => (args[0] === "user" ? "Me" : (args[0].includes("/events") ? events : reviews).map((x) => JSON.stringify(x)).join("\n"));
  const all = [review(1, "me", "APPROVED", "2026-01-01"), review(2, "me", "DISMISSED", "2026-01-03"), review(3, "me", "DISMISSED", "2026-01-04"), review(4, "sam", "APPROVED", "2026-01-05"), review(5, "me", "COMMENTED", "2026-01-06"), review(6, "me", "APPROVED", "2026-01-07", null)];
  // Review 3 asked for changes before it was dropped.
  const events = [{ id: 2, state: "approved" }, { id: 3, state: "changes_requested" }];
  assert.deepEqual(lastApproval(api(all, events), "o/r", "1"), { commit: "c2", when: "2026-01-03", by: "me", dropped: true });
  assert.deepEqual(lastApproval(api(all), "o/r", "1", "SAM"), { commit: "c4", when: "2026-01-05", by: "sam", dropped: false });
  assert.throws(() => lastApproval(api(all), "o/r", "1", "ann"), /ann hasn't approved this PR/); assert.throws(() => lastApproval(api([]), "o/r", "1"), /you haven't approved/);
});

test("only what changed since the approval on GitHub is shown, without AI or any setup", () => {
  const many = (n: string, x = "") => Array.from({ length: 60 }, (_, i) => `${n}${i} = ${i}${i === 30 ? x : ""}\n`).join("");
  const c = change({ "k.txt": "k\n" }, { "a.py": many("a"), "b.py": many("b") }), dir = mkdtempSync(join(tmpdir(), "tranche-since-")), home = join(dir, "home"), bare = join(home, "repos", "o__r.git");
  // The PR was rewritten after the approval, so the approved version isn't in its history.
  const push = (files: Record<string, string>) => { git(c.repo, ["read-tree", c.head]); for (const [p, s] of Object.entries(files)) git(c.repo, ["update-index", "--add", "--cacheinfo", `100644,${git(c.repo, ["hash-object", "-w", "--stdin"], s).trim()},${p}`]); return git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-p", c.base, "-m", "x"]).trim(); };
  git(c.repo, ["config", "uploadpack.allowAnySHA1InWant", "true"]); mkdirSync(bare, { recursive: true }); git(bare, ["init", "-q", "--bare"]); git(bare, ["remote", "add", "origin", c.repo]);
  const state = (head: string, reviews: object[]) => writeFileSync(join(dir, "state.json"), JSON.stringify({ head, reviews }));
  program(dir, "gh", `const s = JSON.parse(require("fs").readFileSync(${JSON.stringify(join(dir, "state.json"))})), p = process.argv[3] ?? "";
if (process.argv[2] !== "api") process.exit(0);
console.log(p === "user" ? "me" : p.includes("/pulls/1") && process.argv[5] === ".base.sha" ? "tip" : p.includes("/compare/") ? ${JSON.stringify(c.base)} : p.includes("/reviews") ? s.reviews.map((r) => JSON.stringify(r)).join("\\n") : p.includes("/events") ? JSON.stringify({ id: 1, state: "approved" }) : JSON.stringify({ title: "The PR", base: ${JSON.stringify(c.base)}, head: s.head }));`);
  const run = (...args: string[]) => { const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "bin", "tranche.js"), ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: dir + delimiter + process.env.PATH, TRANCHE_HOME: home } }); return { ...r, all: r.stdout + r.stderr }; };
  const url = "https://github.com/o/r/pull/1", dropped = [review(1, "me", "DISMISSED", "2026-01-03T00:00:00Z", c.head)];

  state(c.head, dropped); assert.match(run("since", url).stdout, /Nothing was pushed since you approved it on 2026-01-03, though GitHub dropped that approval/);
  state(push({ "b.py": many("b", " + 1"), "new.py": "x = 1\ny = 2\nz = 3\n" }), dropped);
  const sam = run("since", url, "--by", "me"); assert.equal(sam.status, 0, sam.all); assert.match(sam.all, /5 lines to read since me approved it/); assert.doesNotMatch(sam.all, /tranche approve/, "someone else's approval isn't kept here");
  const mine = run("since", url); assert.equal(mine.status, 0, mine.all); assert.match(mine.all, /5 lines to read since you approved it on 2026-01-03, which GitHub dropped, out of 123 in the PR/);
  assert.match(mine.stdout, /-b30 = 30\n\+b30 = 30 \+ 1/); assert.doesNotMatch(mine.stdout, /a30 = 30/); assert.doesNotMatch(mine.all, /asking Claude/);
  // From here it's a normal review.
  assert.match(run("since", url).all, /already approved or sent back parts of this PR in Tranche/); const open = mine.all.match(/tranche approve \S+ (\d)/)![1]; assert.match(run("approve", url, open).all, /^.*Approved \d\./s);
  git(c.repo, ["read-tree", c.head]); git(c.repo, ["update-index", "--force-remove", "a.py"]); const less = git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-p", c.base, "-m", "x"]).trim();
  state(less, dropped); assert.match(run("since", url, "--by", "me").all, /0 lines to read since me.*Edits that were approved are no longer in it, in 1 file: a\.py/);
  assert.match(run("since").all, /which pull request/); assert.match(run("since", "nope").all, /isn't a GitHub pull request link/); assert.match(run("since", url, "--deep").all, /doesn't work with since/); assert.match(run(url, "--by", "x").all, /--by only works with since/);
});
