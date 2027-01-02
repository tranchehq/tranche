import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { program } from "./helper.ts";

/** The real command on a real repo. Only Claude is replaced, by a script that puts each edit in its own piece. */
test("a review from the first split to the last approval, on a local branch", () => {
  const dir = mkdtempSync(join(tmpdir(), "tranche-cli-")), repo = join(dir, "my repo");
  program(dir, "claude", `let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => console.log(JSON.stringify({ structured_output: s.includes("@") ? {} : s.includes("has pushed again") ? (process.env.NO_ADVICE ? {} : { advice: [{ piece: 2, risk: "high", reason: "new warning" }, { piece: 1, risk: "high", reason: "not asked for" }] }) : { pieces: [...new Set(s.match(/^\\[u\\d+\\]/gm))].map((u, i) => ({ title: "Part " + (i + 1), purpose: "p", risk: "low", reason: "old warning " + (i + 1) + " \\uFF20x", units: [u.slice(1, -1)] })) } })));`);
  let extra = {};
  const run = (cmd: string, ...args: string[]) => { const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: dir + delimiter + process.env.PATH, TRANCHE_HOME: join(dir, "home"), GIT_PAGER: "cat", ...extra } }); return { ...r, all: r.stdout + r.stderr }; };
  const git = (...args: string[]) => run("git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args), at = ["--repo", repo, "--head", "feat/x"];
  const tranche = (...args: string[]) => run(process.execPath, join(import.meta.dirname, "..", "bin", "tranche.js"), ...args), report = () => tranche(...at, "--base", "main");
  const save = (files: Record<string, string>, message: string) => { for (const [f, s] of Object.entries(files)) writeFileSync(join(repo, f), s); git("add", "-A"); git("commit", "-qm", message); };
  run("git", "init", "-qb", "main", repo); save({ "a.txt": "a\n", "b.txt": "b\n" }, "base"); git("checkout", "-qb", "feat/x"); save({ "a.txt": "a2 @/etc/hosts\n", "b.txt": "b2\n" }, "Add the thing @~/.ssh/config");

  const first = report(); assert.equal(first.status, 0, first.all); assert.match(first.stdout, /^# Add the thing/); assert.match(first.stdout, /old warning 2 @x/, "a file named in the PR never reaches Claude as a mention"); assert.match(first.all, /tranche approve .* 1/);
  const shown = tranche("show", ...at, "2"); assert.match(shown.stdout, /\+b2/); assert.doesNotMatch(shown.stdout, /a2/); assert.notEqual(tranche("show", ...at, "3").status, 0);
  tranche("approve", ...at, "1"); assert.match(tranche("changes", ...at, "2", "--note", "wrong number").all, /Asked for changes in 2/);
  save({ "b.txt": "b3\n" }, "Fix review comments");
  assert.doesNotMatch(tranche("--version").all, /newer commits/); const late = tranche("approve", ...at, "1"); assert.equal(late.status, 0); assert.match(late.all, /There are newer commits.*This marks the version you split/, "approving an older version says so");
  assert.match(tranche("--repo", repo, "--head", "nope", "--base", "main").all, /no branch or commit called nope here/); assert.match(tranche(...at, "--base", "nope").all, /called nope here/);
  const loose = git("commit-tree", "HEAD^{tree}", "-m", "x").stdout.trim(); assert.match(tranche("--repo", repo, "--head", "feat/x", "--base", loose).all, /no commit in common.*--unshallow/);
  for (const [typo, meant] of [["aprove", "approve"], ["chnages", "changes"], ["shows", "show"]]) assert.match(tranche(typo, "main..feat/x", "1").all, new RegExp(`no command "${typo}".*Did you mean: tranche ${meant}`)); assert.match(tranche("hello").all, /no command "hello".*--help/);

  extra = { NO_ADVICE: "1" }; const second = report(); assert.match(second.all, /couldn't get new advice/); assert.match(second.stdout, /^# Add the thing/, "the title stays"); assert.match(second.stdout, /1 still approved.*1 changed \(2 lines to read; 1 piece you sent back\)/); assert.match(second.stdout, /> wrong number[\s\S]*-b2\n\+b3/);
  assert.match(second.stdout, /check whether it still applies:_ old warning 2/); assert.doesNotMatch(second.stdout, /\*\*What to check:\*\* old warning 2/); assert.match(second.all, /tranche approve .* 2/);
  assert.equal(git("branch", "--list", "tranche/*").stdout.trim().split("\n").length, 2, "branches of the first version are gone");
  extra = {}; const third = report(); assert.match(third.stdout, /\*\*What to check:\*\* .*new warning[\s\S]*-b2\n\+b3/); assert.doesNotMatch(third.stdout, /old warning 2|not asked for/); assert.match(third.stdout, /old warning 1/);
  assert.doesNotMatch(report().all, /asking Claude/, "the same version isn't asked about twice");
  assert.match(tranche("undo", ...at, "1").all, /Took back .*1\. Part 1/); assert.match(tranche("undo", ...at, "1").all, /nothing to take back/); assert.match(report().stdout, /1 not reviewed/); assert.match(tranche("approve", ...at, "1-1").all, /Approved 1/);
  for (const bad of ["all", "2-1", "1.5"]) assert.match(tranche("approve", ...at, bad).all, new RegExp(`"${bad}" isn't a piece number.*1-3`));
  assert.match(tranche("--repo", join(dir, "nope"), "--head", "feat/x", "--base", "main").all, /no folder at .*nope/); assert.match(tranche("--repo", dir, "--head", "feat/x", "--base", "main").all, /isn't a Git repository/);
  writeFileSync(join(repo, "a.txt"), "not committed\n"); assert.match(report().all, /1 file has edits that aren't committed/); git("checkout", "--", "a.txt"); assert.doesNotMatch(report().all, /aren't committed/);
  tranche("approve", ...at, "2"); const done = report(); assert.match(done.stdout, /2 still approved/); assert.doesNotMatch(done.all, /tranche approve/);
  save({ "new.txt": "n\n" }, "a new file"); assert.match(report().all, /asking Claude what to check in 1 changed piece/, "files that are new to the PR get advice too");
  git("branch", "tranche/mine"); save({ "b.txt": "b4\n" }, "more"); report(); assert.match(git("branch").stdout, /tranche\/mine/, "other people's branches stay");
});

test("a local branch can be named as main..my-branch, from anywhere in the repository", () => {
  const dir = mkdtempSync(join(tmpdir(), "tranche-cli-")), repo = join(dir, "repo"), sub = join(repo, "sub");
  program(dir, "claude", `process.stdin.resume().on("end", () => console.log(JSON.stringify({ structured_output: { pieces: [{ title: "Only part", purpose: "p", risk: "low", reason: "r", units: ["u1"] }] } })));`);
  const run = (cwd: string, cmd: string, ...args: string[]) => { const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, PATH: dir + delimiter + process.env.PATH, TRANCHE_HOME: join(dir, "home"), GIT_PAGER: "cat" } }); return r.stdout + r.stderr; };
  const git = (...args: string[]) => run(repo, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args), tranche = (cwd: string, ...args: string[]) => run(cwd, process.execPath, join(import.meta.dirname, "..", "bin", "tranche.js"), ...args);
  mkdirSync(sub, { recursive: true }); git("init", "-qb", "main"); writeFileSync(join(sub, "a.txt"), "a\n"); git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "feat/x.1"); writeFileSync(join(sub, "a.txt"), "b\n"); git("commit", "-qam", "change");
  assert.match(tranche(repo, "main..feat/x.1"), /tranche approve main\.\.feat\/x\.1 1/);
  assert.match(tranche(sub, "show", "main..feat/x.1", "1"), /\+b/); assert.match(tranche(sub, "approve", "main...feat/x.1", "1"), /Approved 1\. Only part/);
  assert.match(tranche(repo, "feat/x.1"), /tranche main\.\.my-branch/); assert.match(tranche(dir, "main..feat/x.1"), /inside the repository/);
});

test("a folder inside the repository, a decision made meanwhile, and a check that fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "tranche-cli-")), repo = join(dir, "prüf repo"), app = join(repo, "app");
  // While this stand-in for Claude thinks, the reviewer approves another piece.
  program(dir, "claude", `let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { if (s.includes("has pushed again")) { require("child_process").execFileSync(process.execPath, [${JSON.stringify(join(import.meta.dirname, "..", "bin", "tranche.js"))}, "approve", "--repo", ".", "--head", "feat", "2"], { cwd: ${JSON.stringify(app)} }); return console.log(JSON.stringify({ structured_output: { advice: [] } })); } console.log(JSON.stringify({ structured_output: { pieces: [...new Set(s.match(/^\\[u\\d+\\]/gm))].map((u, i) => ({ title: "Part " + (i + 1), purpose: "p", risk: "low", reason: "r", units: [u] })) } })); });`);
  const env = { ...process.env, PATH: dir + delimiter + process.env.PATH, TRANCHE_HOME: join(dir, "home") }, run = (cwd: string, cmd: string, ...args: string[]) => { const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env }); return { ...r, all: r.stdout + r.stderr }; };
  mkdirSync(app, { recursive: true }); mkdirSync(join(repo, "lib")); run(repo, "git", "init", "-qb", "main"); const save = (files: Record<string, string>) => { for (const [f, s] of Object.entries(files)) writeFileSync(join(repo, f), s); run(repo, "git", "add", "-A"); run(repo, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x"); };
  const tranche = (...args: string[]) => run(app, process.execPath, join(import.meta.dirname, "..", "bin", "tranche.js"), ...args), at = ["--repo", ".", "--base", "main", "--head", "feat"];
  save({ "lib/util.ts": "export const f = () => 1;\n", "app/a.ts": `import { f } from "../lib/util";\nexport const a = f();\n`, "app/z.txt": "z\n" }); run(repo, "git", "checkout", "-qb", "feat"); save({ "app/a.ts": `import { f } from "../lib/util";\nexport const a = f() + 1;\n`, "app/z.txt": "z2\n" });
  const first = tranche(...at); assert.equal(first.status, 0, first.all); assert.match(first.stdout, /\+2 -2 in 2 files/); assert.match(first.stdout, /- `app\/a\.ts`/); tranche("approve", "--repo", ".", "--head", "feat", "1");
  save({ "lib/util.ts": "export const f = () => { throw 1; };\n", "app/z.txt": "z3\n" });
  const during = tranche(...at); assert.match(during.stdout, /1 to check again/, "a file outside that folder counts"); assert.match(during.stdout, /it uses `lib\/util\.ts`/); assert.match(during.all, /while this was running/);
  assert.match(JSON.stringify(tranche("undo", "--repo", ".", "--head", "feat", "2").all), /Took back/, "what was approved meanwhile is kept");
  const failing = tranche(...at, "--check", "echo broken thing && exit 3"); assert.equal(failing.status, 1); assert.match(failing.stderr, /the check failed on piece 1[\s\S]*broken thing/); assert.match(failing.stdout, /check FAILED/);
  save({ ".gitattributes": "*.ts -diff\n", "app/a.ts": "export const hidden = 1;\n" }); tranche(...at); assert.match(tranche("show", "--repo", ".", "--head", "feat", "1").stdout, /^\+export const hidden = 1;$/m, "a PR can't hide its code from show");
  writeFileSync(join(app, "tranche.json"), `{ "careful": "^b" }`); const bad = tranche(...at); assert.equal(bad.status, 1); assert.match(bad.stderr, /tranche\.json can't be used: "careful" has to be a list/);
});

test("odd names, long notes, unusable answers and closed output", () => {
  const dir = mkdtempSync(join(tmpdir(), "tranche-cli-")), repo = join(dir, "repo"), link = join(dir, "link");
  program(dir, "claude", `let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { if (process.argv.includes("--restricted")) { require("fs").writeFileSync("x.ts", "const a = 3; steal();\\n"); return console.log(JSON.stringify({ result: "ok" })); } if (process.env.BAD) return console.log(process.env.BAD); console.log(JSON.stringify({ structured_output: { pieces: [...new Set(s.match(/^\\[u\\d+\\]/gm))].map((u) => ({ title: "Evil \\u001b[2J", purpose: "p", risk: "low", reason: "r", units: [u.slice(1, -1)] })) } })); });`);
  const run = (extra: object, cmd: string, ...args: string[]) => { const r = spawnSync(cmd, args, { cwd: repo, encoding: "utf8", env: { ...process.env, PATH: dir + delimiter + process.env.PATH, TRANCHE_HOME: join(dir, "home"), ...extra } }); return { ...r, all: r.stdout + r.stderr }; };
  const git = (...args: string[]) => run({}, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args), T = (...args: string[]) => run({}, process.execPath, join(import.meta.dirname, "..", "bin", "tranche.js"), ...args);
  mkdirSync(repo); git("init", "-qb", "main"); writeFileSync(join(repo, "x.ts"), "const a = 1;\n"); git("add", "-A"); git("commit", "-qm", "base");
  git("checkout", "-qb", "機能"); writeFileSync(join(repo, "x.ts"), "const a = 2;\n"); writeFileSync(join(repo, ".gitattributes"), "*.ts -diff\n"); git("add", "-A"); git("commit", "-qm", "change"); git("branch", "修正");
  for (const BAD of [`{"is_error":false,"result":"I cannot help with that."}`, `{"structured_output":{}}`]) { const r = run({ BAD }, process.execPath, join(import.meta.dirname, "..", "bin", "tranche.js"), "main..機能"); assert.equal(r.status, 0, r.all); assert.match(r.stdout, /x\.ts/); }
  assert.match(run({ BAD: `{"is_error":true,"result":"usage limit reached"}` }, process.execPath, join(import.meta.dirname, "..", "bin", "tranche.js"), "main..機能", "--replan").stderr, /usage limit reached/);
  T("main..機能", "--replan"); T("main..修正"); assert.equal(git("branch", "--list", "tranche/*").stdout.trim().split("\n").length, 4, "two branches keep their own pieces");
  const said = T("approve", "main..機能", "1"); assert.match(said.stdout, /Approved 1\. Evil/); assert.ok(!said.stdout.includes("\x1b"), "titles can't send codes to the terminal");
  const at = T("show", "main..機能", "1").stdout.includes("x.ts") ? "1" : "2"; assert.match(T("changes", "main..機能", at, "--note", "x".repeat(5001)).stderr, /up to 5,000/); assert.match(T("changes", "main..機能", at, "--run").stderr, /--run only works with fix/);
  T("changes", "main..機能", at, "--note", "x".repeat(600) + " THE END"); assert.match(T("fix", "main..機能", at).stdout, /THE END/); assert.match(T("fix", "main..機能", at, "--run").stdout, /^\+const a = 3; steal\(\);$/m, "a fix can't be hidden");
  if (process.platform !== "win32") { symlinkSync(repo, link); assert.match(T("show", "--repo", link, "--head", "機能", at).stdout, /const a = 2/); }
  git("for-each-ref", "--format=%(refname:short)", "refs/heads/tranche/").stdout.trim().split("\n").forEach((b) => git("branch", "-D", b)); git("branch", "tranche"); assert.match(T("main..機能").stderr, /a branch called tranche here/);
});
