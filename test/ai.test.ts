import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { Schema } from "../src/ai.ts";
import { program } from "./helper.ts";

// Set before anything is loaded, so tests don't write in the real log.
process.env.TRANCHE_HOME = mkdtempSync(join(tmpdir(), "tranche-ai-home-"));
const { askAi, readJson } = await import("../src/ai.ts"), { askFor } = await import("../src/plan.ts"), { ollamaUrl } = await import("../src/choice.ts");

const SCHEMA: Schema = { type: "object", required: ["pieces"], properties: { pieces: { type: "array", minItems: 1, items: { type: "object", required: ["title", "risk"], properties: { title: { type: "string" }, risk: { enum: ["low", "high"] } } } } } };
const GOOD = { pieces: [{ title: "Use {braces}", risk: "low" }] };

test("an answer is only used if it has the right shape", () => {
  assert.deepEqual(readJson(`Sure {here}:\n\`\`\`json\n${JSON.stringify(GOOD, null, 2)}\n\`\`\``, SCHEMA), GOOD);
  assert.deepEqual(readJson(`${JSON.stringify({ ...GOOD, note: 'a "}" and a \\ {' })} That's {all}.`, SCHEMA), { ...GOOD, note: 'a "}" and a \\ {' }, "brackets after the answer, or inside its text");
  for (const bad of ["", "no json", "{", JSON.stringify({ pieces: [] }), JSON.stringify({ pieces: [{ title: 1, risk: "low" }] }), JSON.stringify({ pieces: [{ title: "x", risk: "huge" }] }), JSON.stringify({ pieces: [{ title: "x" }] })]) assert.throws(() => readJson(bad, SCHEMA), /right format/, bad);
});

test("Copilot gets the prompt with every tool off, and can't be pointed at files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tranche-ai-test-")), path = process.env.PATH;
  // Answers with what it was given, so the test can look at it.
  program(dir, "copilot", `let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { if (s.includes("FAIL")) return console.error("Error: No authentication information found."); console.log("Here you go:\\n" + JSON.stringify({ pieces: [{ title: JSON.stringify({ s, args: process.argv.slice(2), files: require("fs").readdirSync(".") }), risk: "low" }] })); });`);
  process.env.PATH = dir + delimiter + path;
  try {
    const { pieces } = await askAi<{ pieces: { title: string }[] }>({ ai: "copilot" }, "read @/etc/hosts", SCHEMA), got = JSON.parse(pieces[0].title);
    assert.match(got.s, /read @\/etc\/hosts/, "the sign is put back in the answer"); assert.match(got.s, /JSON schema/); assert.deepEqual(got.files, []);
    for (const a of ["--available-tools=none", "--disable-builtin-mcps", "--no-custom-instructions"]) assert.ok(got.args.includes(a), a);
    assert.ok(!got.args.some((a: string) => /allow/.test(a)));
    await assert.rejects(askAi({ ai: "copilot" }, "FAIL", SCHEMA), /Copilot gave no usable answer: Error: No authentication/);
  } finally { process.env.PATH = path; }
});

test("an open model gets enough room, and prompts stay on this computer", async () => {
  const asked: any[] = [], models: Record<string, object> = { small: { model_info: { "x.context_length": 5000 } }, big: { model_info: { "x.context_length": 100_000 } }, "big:cloud": {}, hidden: { remote_host: "https://ollama.com" } };
  let why = "stop";
  const server = createServer((req, res) => {
    let s = ""; req.on("data", (d) => (s += d)).on("end", () => {
      const b = JSON.parse(s);
      if (req.url === "/api/show") return void res.end(JSON.stringify(models[b.model] ?? { error: `model '${b.model}' not found` }));
      asked.push(b); const text = JSON.stringify(GOOD);
      res.write(JSON.stringify({ message: { content: text.slice(0, 9) } }) + "\n" + JSON.stringify({ message: { content: text.slice(9) } }).slice(0, 12));
      setTimeout(() => res.end(JSON.stringify({ message: { content: text.slice(9) } }).slice(12) + "\n" + JSON.stringify({ done: true, done_reason: why }) + "\n"), 20);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`, ask = (model: string, prompt = "x".repeat(5000)) => askAi({ ai: "ollama", model, host }, prompt, SCHEMA);
  try {
    assert.deepEqual(await ask("big"), GOOD); assert.ok(asked[0].options.num_ctx > 6000, "the default would cut the prompt short"); assert.deepEqual(asked[0].format, SCHEMA);
    await assert.rejects(ask("small"), /too big for small/); await assert.rejects(ask("nope"), /not found/); await assert.rejects(ask(""), /TRANCHE_MODEL/);
    await assert.rejects(ask("big:cloud"), /Ollama's own servers/); await assert.rejects(ask("hidden"), /Ollama's own servers/); assert.equal(asked.length, 1, "nothing was sent to them");
    why = "length"; await assert.rejects(ask("big"), /ran out of room/);
    server.close(); server.closeAllConnections(); await assert.rejects(ask("big"), /isn't running/);
  } finally { server.close(); }
});

test("extra words around an edit's name are dropped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tranche-ai-test-")), path = process.env.PATH;
  program(dir, "copilot", `process.stdin.resume().on("end", () => console.log(JSON.stringify({ pieces: [{ title: "t", purpose: "p", risk: "low", reason: "r", units: ["[u1] edit a.go (+1 -0)", "u22", "u3 (b.go)", "other"] }] })));`);
  process.env.PATH = dir + delimiter + path;
  try { assert.deepEqual((await askFor({ ai: "copilot" })("p", []))[0].units, ["u1", "u22", "u3", "other"]); } finally { process.env.PATH = path; }
});

test("Ollama's address is read the way Ollama reads it", () => {
  for (const [host, url] of [["", "http://127.0.0.1:11434"], ["0.0.0.0", "http://127.0.0.1:11434"], ["box:9000", "http://box:9000"], ["http://box:80", "http://box"], ["https://ai.example.com", "https://ai.example.com"]]) assert.equal(ollamaUrl(host).origin, url);
});
