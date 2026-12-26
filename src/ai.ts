import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withInput } from "./git.ts";

/** What can suggest splits and write advice. None of them get tools, so text inside a PR can't make them do anything. */
export const AIS = ["claude", "copilot", "ollama"] as const;
export type Ai = (typeof AIS)[number];
export const LABEL: Record<Ai, string> = { claude: "Claude", copilot: "GitHub Copilot", ollama: "an open model" };

export type Schema = { type?: string; required?: string[]; properties?: Record<string, Schema>; items?: Schema; minItems?: number; enum?: string[] };

/** What this run cost at API prices, as Claude Code reports it. */
export const spent = { usd: 0 };

/**
 * Claude Code adds the contents of any file named like @this/path to the prompt, even with every tool off, and Copilot can too. A PR
 * could use that to read files on the reviewer's computer, so the sign is swapped for a lookalike on the way in and back on the way out.
 */
export const noMentions = (s: string) => s.replaceAll("@", "\uFF20");
const mentions = <T>(x: T): T => JSON.parse(JSON.stringify(x).replaceAll("\uFF20", "@"));

/** Whether an answer has the shape that was asked for. Copilot doesn't promise that. */
export function fits(x: any, s: Schema): boolean {
  if (s.enum) return s.enum.includes(x);
  if (s.type === "array") return Array.isArray(x) && x.length >= (s.minItems ?? 0) && x.every((y) => fits(y, s.items!));
  if (s.type === "object") return !!x && typeof x === "object" && (s.required ?? []).every((k) => k in x) && Object.entries(s.properties ?? {}).every(([k, p]) => !(k in x) || fits(x[k], p));
  return s.type === "integer" ? Number.isInteger(x) : typeof x === s.type;
}

/** The JSON in an answer that may have words or a code fence around it. */
export function readJson(text: string, schema: Schema): unknown {
  const end = text.lastIndexOf("}") + 1;
  for (let at = text.indexOf("{"), tries = 0; at >= 0 && tries < 50; at = text.indexOf("{", at + 1), tries++) {
    try { const x = JSON.parse(text.slice(at, end)); if (fits(x, schema)) return x; } catch { /* try the next one */ }
  }
  throw new Error("the answer wasn't in the right format");
}
const asJson = (prompt: string, schema: Schema) => `${prompt}\n\nReply with only one JSON object, with no other text, that matches this JSON schema:\n${JSON.stringify(schema)}`;

/** Runs a program in an empty folder with the prompt as its input, and gives back what it printed. */
const run = (cmd: string, args: string[], prompt: string) => new Promise<{ out: string; err: string }>((ok, fail) => {
  const cwd = mkdtempSync(join(tmpdir(), "tranche-ai-")), end = () => { try { rmSync(cwd, { recursive: true, force: true }); } catch { /* still open in the program on Windows */ } };
  const p = withInput(noMentions(prompt), (stdin) => spawn(cmd, args, { cwd, timeout: 300_000, stdio: [stdin, "pipe", "pipe"] }));
  let out = "", err = "";
  p.stdout!.on("data", (d) => (out += d)); p.stderr!.on("data", (d) => (err += d));
  p.on("error", (e) => { end(); fail(e); }); p.on("close", () => { end(); ok({ out, err }); });
});

async function claude(prompt: string, schema: Schema): Promise<unknown> {
  const { out, err } = await run("claude", ["-p", "--model", process.env.TRANCHE_MODEL || "sonnet", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--output-format", "json", "--json-schema", JSON.stringify(schema)], prompt);
  try { const r = JSON.parse(out); spent.usd += r.total_cost_usd ?? 0; if (!r.structured_output) throw new Error(r.result); return mentions(r.structured_output); }
  catch (e) { throw new Error(`Claude gave no usable answer: ${(e as Error).message} ${err.slice(0, 300)}`); }
}

async function copilot(prompt: string, schema: Schema): Promise<unknown> {
  const model = process.env.TRANCHE_MODEL, off = ["--available-tools=none", "--deny-tool=shell,write,read,url,memory", "--disable-builtin-mcps", "--no-custom-instructions", "--no-ask-user"];
  const { out, err } = await run("copilot", ["-s", "--no-color", "--stream=off", "--no-auto-update", ...off, ...(model ? [`--model=${model}`] : [])], asJson(prompt, schema));
  try { return mentions(readJson(out, schema)); }
  catch (e) { throw new Error(`Copilot gave no usable answer: ${(err.trim() || (e as Error).message).slice(0, 400)}`); }
}

export function ollamaUrl(host = process.env.OLLAMA_HOST || ""): URL {
  const u = new URL(/^https?:\/\//.test(host) ? host : `http://${host || "127.0.0.1"}`);
  if (!u.port && u.protocol === "http:" && !/:80\b/.test(host)) u.port = "11434";
  if (u.hostname === "0.0.0.0") u.hostname = "127.0.0.1";
  return u;
}

/** Calls Ollama and hands over each line of its answer. Unlike `fetch`, it doesn't give up on a slow computer. */
const ollamaCall = (path: string, body: unknown, line: (x: any) => void) => new Promise<void>((ok, fail) => {
  const url = new URL(path, ollamaUrl()), read = (s: string) => { const x = JSON.parse(s); if (x.error) throw new Error(x.error); line(x); };
  const req = (url.protocol === "https:" ? https : http)(url, { method: "POST", agent: false, headers: { "content-type": "application/json" } }, (res) => {
    let rest = "";
    res.setEncoding("utf8").on("data", (d) => { try { const ls = (rest + d).split("\n"); rest = ls.pop()!; ls.filter(Boolean).forEach(read); } catch (e) { fail(e); req.destroy(); } });
    res.on("end", () => { try { if (rest.trim()) read(rest); ok(); } catch (e) { fail(e); } }).on("error", fail);
  });
  req.on("error", (e) => fail((e as NodeJS.ErrnoException).code === "ECONNREFUSED" ? new Error(`Ollama isn't running at ${url.origin}. Open the Ollama app, or run: ollama serve`) : e));
  req.end(JSON.stringify(body));
});

const REPLY = 4096;
async function ollama(prompt: string, schema: Schema): Promise<unknown> {
  const model = process.env.TRANCHE_MODEL;
  if (!model) throw new Error("Set TRANCHE_MODEL to the open model you want to use. To see the ones you have, run: ollama list");
  let room = 0;
  await ollamaCall("/api/show", { model }, (x) => {
    // These look local, but Ollama sends the prompt to its own servers.
    if (x.remote_host || x.remote_model || /[:-]cloud$/.test(model)) throw new Error(`${model} runs on Ollama's servers, not on your computer. Choose a model you've downloaded.`);
    room = Number(Object.entries(x.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1] ?? 0);
  });
  // By default Ollama quietly drops whatever doesn't fit, so ask for enough room, or stop.
  const text = asJson(prompt, schema), size = Math.ceil(Buffer.byteLength(text) / 2.5) + REPLY;
  if (room && size > room) throw new Error(`This PR is too big for ${model}. It needs room for about ${size} tokens, and the model has ${room}.`);
  let out = "", why = "";
  await ollamaCall("/api/chat", { model, messages: [{ role: "user", content: text }], format: schema, think: false, options: { num_ctx: size, num_predict: REPLY, temperature: 0 } }, (x) => { out += x.message?.content ?? ""; why = x.done_reason ?? why; });
  if (why === "length") throw new Error(`${model} ran out of room before it finished its answer.`);
  return readJson(out, schema);
}

const ASK = { claude, copilot, ollama };
export const askAi = async <T>(ai: Ai, prompt: string, schema: Schema) => (await ASK[ai](prompt, schema)) as T;
