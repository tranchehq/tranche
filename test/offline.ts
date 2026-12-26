// Run by choice.test.ts with everything but this computer blocked. It does a whole review against a stand-in model.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const outside = await new Promise<string>((ok) => { const s = connect({ host: "1.1.1.1", port: 443, timeout: 5000 }, () => { s.destroy(); ok("open"); }); s.on("error", (e) => ok((e as NodeJS.ErrnoException).code ?? "error")); s.on("timeout", () => { s.destroy(); ok("timeout"); }); });

const prompts: string[] = [];
const server = createServer((req, res) => {
  let s = ""; req.on("data", (d) => (s += d)).on("end", () => {
    if (req.url === "/api/show") return void res.end(JSON.stringify({ model_info: { "x.context_length": 100_000 } }));
    const p: string = JSON.parse(s).messages[0].content; prompts.push(p);
    const answer = p.includes("has pushed again") ? { advice: [{ piece: 1, risk: "low", reason: "fresh advice" }] } : { pieces: [{ title: "Only part", purpose: "p", risk: "low", reason: "first advice", units: ["u1"] }] };
    res.end(JSON.stringify({ message: { content: JSON.stringify(answer) }, done: true, done_reason: "stop" }) + "\n");
  });
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));

const dir = mkdtempSync(join(tmpdir(), "tranche-offline-")), repo = join(dir, "repo"), rule = join(dir, "policy.json"), home = join(dir, "home");
mkdirSync(repo); writeFileSync(rule, JSON.stringify({ ai: "ollama", host: `127.0.0.1:${(server.address() as AddressInfo).port}`, model: "m" }));
const run = (cmd: string, ...args: string[]) => new Promise<string>((ok) => {
  const p = spawn(cmd, args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TRANCHE_HOME: home, TRANCHE_POLICY: rule, OLLAMA_HOST: "https://example.com" } });
  let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); p.on("error", (e) => ok(String(e))); p.on("close", () => ok(out));
});
const git = (...args: string[]) => run("git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args), tranche = (...args: string[]) => run(process.execPath, join(import.meta.dirname, "..", "src", "cli.ts"), ...args);
const save = async (s: string) => { writeFileSync(join(repo, "a.txt"), s); await git("add", "-A"); await git("commit", "-qm", "x"); };
await git("init", "-qb", "main"); await save("a\n"); await git("checkout", "-qb", "f"); await save("SECRET one\n");
const first = await tranche("main..f"), changes = await tranche("changes", "main..f", "1", "--note", "n"); await save("SECRET two\n");
const second = await tranche("main..f"), other = await tranche("main..f", "--ai", "claude"), where = await tranche("where");
server.close();
console.log(JSON.stringify({ outside, first, changes, second, other, where, prompts: prompts.length, log: readFileSync(join(home, "requests.jsonl"), "utf8") }));
