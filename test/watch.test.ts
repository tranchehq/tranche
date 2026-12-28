import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { look, type Hub } from "../src/watch.ts";
import { program } from "./helper.ts";

test("watch handles your big PRs once each, and leaves the rest alone", async () => {
  const pr = (number: number, more = {}) => ({ number, draft: false, head: "h1", author: "me", reviewers: [] as string[], ...more });
  const prs = [pr(1), pr(2, { author: "bob" }), pr(3, { author: "bob", reviewers: ["me"] }), pr(4, { draft: true }), pr(5), pr(6), pr(7)], done: number[] = [];
  const h: Hub = { me: "me", open: () => prs, lines: (n) => (n === 5 ? 10 : 400), planned: (n) => n === 6 };
  const seen = new Set<string>(), go = () => look(h, seen, 300, async (n) => { done.push(n); if (n === 1) throw new Error("no plan"); }, () => {});
  await go(); assert.deepEqual(done, [1, 3, 7], "one failure doesn't stop the others");
  await go(); assert.deepEqual(done, [1, 3, 7], "nothing repeats, not even failures");
  prs[0].head = "h2"; prs[3].draft = false; await go(); assert.deepEqual(done, [1, 3, 7, 1, 4], "a new version or a finished draft gets a look");
});

// GitHub's own tool is an .exe on Windows, which a script can't stand in for.
test("watching a PR you've started to review keeps what you decided", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "tranche-watch-")), up = join(dir, "up"), url = "https://github.com/o/r/pull/1", bin = join(import.meta.dirname, "..", "bin", "tranche.js");
  const git = (...args: string[]) => spawnSync("git", ["-C", up, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).stdout.trim(), save = (x: string) => { for (const f of ["a.txt", "b.txt"]) writeFileSync(join(up, f), f + x + "\n"); git("add", "-A"); git("commit", "-qm", "x"); return git("rev-parse", "HEAD"); };
  spawnSync("git", ["init", "-q", up]); git("config", "uploadpack.allowFilter", "true"); git("config", "uploadpack.allowAnySHA1InWant", "true"); const base = save("1"), head = save("2");
  program(dir, "claude", `let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => console.log(JSON.stringify({ structured_output: { pieces: [...new Set(s.match(/^\\[u\\d+\\]/gm))].map((u, i) => ({ title: "Part " + (i + 1), purpose: "p", risk: "low", reason: "r", units: [u] })) } })));`);
  program(dir, "gh", `const [, path = "", , jq = ""] = process.argv.slice(2), pr = { number: 1, draft: false, head: ${JSON.stringify(head)}, author: "me", reviewers: [] };
    console.log(path === "user" ? "me" : path.includes("pulls?state=open") ? JSON.stringify(pr) : path.includes("/compare/") ? ${JSON.stringify(base)} : path.endsWith("/pulls/1") ? (jq.includes("additions") ? 999 : jq === ".head.sha" ? pr.head : JSON.stringify({ title: "T", base: ${JSON.stringify(base)}, head: pr.head })) : path.includes("comments?") ? "" : "ok");`);
  const env = { ...process.env, PATH: dir + delimiter + process.env.PATH, TRANCHE_HOME: join(dir, "home"), GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${up.replaceAll("\\", "/")}.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/o/r" };
  const tranche = (...args: string[]) => { const r = spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: "utf8", env }); return r.stdout + r.stderr; };
  assert.match(tranche(url), /→ 2 pieces/); assert.match(tranche("approve", url, "1"), /Approved 1/);
  const p = spawn(process.execPath, [bin, "watch", "o/r"], { cwd: dir, env }); let out = "";
  await new Promise<void>((ok) => { const see = (d: Buffer) => { out += d; if (/shared at|skipped|couldn't/.test(out)) ok(); }; p.stderr.on("data", see); p.stdout.on("data", see); p.on("close", () => ok()); }); p.kill();
  assert.match(out, /#1: 2 pieces, shared at/); assert.match(tranche("show", url, "1"), /\+a\.txt2/); assert.match(tranche(url), /1 still approved/);
});
