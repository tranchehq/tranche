import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";

/** The real command on a real repo. Only Claude is replaced, by a script that puts each edit in its own piece. */
test("a review from the first split to the last approval, on a local branch", () => {
  const dir = mkdtempSync(join(tmpdir(), "tranche-cli-")), bin = join(dir, "claude"), repo = join(dir, "my repo");
  writeFileSync(bin, `#!/usr/bin/env node
let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => console.log(JSON.stringify({ structured_output: { pieces: [...new Set(s.match(/^\\[u\\d+\\]/gm))].map((u, i) => ({ title: "Part " + (i + 1), purpose: "p", risk: "low", reason: "old warning " + (i + 1), units: [u.slice(1, -1)] })) } })));`);
  chmodSync(bin, 0o755);
  const run = (cmd: string, ...args: string[]) => { const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: dir + delimiter + process.env.PATH, TRANCHE_HOME: join(dir, "home"), GIT_PAGER: "cat" } }); return { ...r, all: r.stdout + r.stderr }; };
  const git = (...args: string[]) => run("git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args), at = ["--repo", repo, "--head", "feat/x"];
  const tranche = (...args: string[]) => run(process.execPath, join(import.meta.dirname, "..", "bin", "tranche.js"), ...args), report = () => tranche(...at, "--base", "main");
  const save = (files: Record<string, string>, message: string) => { for (const [f, s] of Object.entries(files)) writeFileSync(join(repo, f), s); git("add", "-A"); git("commit", "-qm", message); };
  run("git", "init", "-qb", "main", repo); save({ "a.txt": "a\n", "b.txt": "b\n" }, "base"); git("checkout", "-qb", "feat/x"); save({ "a.txt": "a2\n", "b.txt": "b2\n" }, "Add the thing");

  const first = report(); assert.equal(first.status, 0, first.all); assert.match(first.stdout, /^# Add the thing/); assert.match(first.stdout, /old warning 2/); assert.match(first.all, /tranche approve .* 1/);
  const shown = tranche("show", ...at, "2"); assert.match(shown.stdout, /\+b2/); assert.doesNotMatch(shown.stdout, /a2/); assert.notEqual(tranche("show", ...at, "3").status, 0);
  tranche("approve", ...at, "1"); assert.match(tranche("changes", ...at, "2", "--note", "wrong number").all, /Asked for changes in 2/);
  save({ "b.txt": "b3\n" }, "Fix review comments");

  const second = report(); assert.match(second.stdout, /^# Add the thing/, "the title stays"); assert.match(second.stdout, /1 still approved.*1 changed \(2 lines to read, 1 after a request to verify\)/); assert.match(second.stdout, /> wrong number[\s\S]*-b2\n\+b3/);
  assert.match(second.stdout, /check whether it still applies:_ old warning 2/); assert.doesNotMatch(second.stdout, /\*\*Review:\*\* old warning 2/); assert.match(second.all, /tranche approve .* 2/);
  assert.equal(git("branch", "--list", "tranche/*").stdout.trim().split("\n").length, 2, "branches of the first version are gone");
  tranche("approve", ...at, "2"); const done = report(); assert.match(done.stdout, /2 still approved/); assert.doesNotMatch(done.all, /tranche approve/);
  git("branch", "tranche/mine"); save({ "b.txt": "b4\n" }, "more"); report(); assert.match(git("branch").stdout, /tranche\/mine/, "other people's branches stay");
});
