import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAUDE_MODEL, isHere, ollamaUrl, record, type Choice } from "./choice.ts";
import { withInput } from "./git.ts";
import { tool } from "./tools.ts";

export type Schema = { type?: string; required?: string[]; properties?: Record<string, Schema>; items?: Schema; minItems?: number; enum?: string[] };

/** The AI answered, but not with anything that can be used, so asking for something else may not help. */
export class NoAnswer extends Error {}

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
  /** Where the object that starts at `at` ends. Brackets inside its strings don't count. */
  const close = (at: number) => { let deep = 0, quoted = false; for (let i = at; i < text.length; i++) { const c = text[i]; if (quoted) { if (c === "\\") i++; else if (c === '"') quoted = false; } else if (c === '"') quoted = true; else if (c === "{") deep++; else if (c === "}" && !--deep) return i + 1; } return text.length; };
  for (let at = text.indexOf("{"), tries = 0; at >= 0 && tries < 50; at = text.indexOf("{", at + 1), tries++) {
    try { const x = JSON.parse(text.slice(at, close(at))); if (fits(x, schema)) return x; } catch { /* try the next one */ }
  }
  throw new NoAnswer("the answer wasn't in the right format");
}
const asJson = (prompt: string, schema: Schema) => `${prompt}\n\nReply with only one JSON object, with no other text, that matches this JSON schema:\n${JSON.stringify(schema)}`;

/** Runs a program in an empty folder with the prompt as its input, and gives back what it printed. */
const run = (cmd: string, args: string[], prompt: string) => new Promise<{ out: string; err: string }>((ok, fail) => {
  const [bin, before] = tool(cmd), cwd = mkdtempSync(join(tmpdir(), "tranche-ai-")), end = () => { try { rmSync(cwd, { recursive: true, force: true }); } catch { /* still open in the program on Windows */ } };
  const p = withInput(noMentions(prompt), (stdin) => spawn(bin, [...before, ...args], { cwd, timeout: 300_000, stdio: [stdin, "pipe", "pipe"] }));
  let out = "", err = "";
  p.stdout!.setEncoding("utf8").on("data", (d) => (out += d)); p.stderr!.setEncoding("utf8").on("data", (d) => (err += d));
  p.on("error", (e) => { end(); fail(e); }); p.on("close", (_, killed) => { end(); if (killed) fail(new Error(`${cmd} was stopped because it took more than 5 minutes. Try again, or use a smaller PR.`)); else ok({ out, err }); });
});

async function claude({ model }: Choice, prompt: string, schema: Schema): Promise<unknown> {
  const { out, err } = await run("claude", ["-p", "--model", model || CLAUDE_MODEL, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--output-format", "json", "--json-schema", JSON.stringify(schema)], prompt);
  let usable = true;
  try { const r = JSON.parse(out); spent.usd += r.total_cost_usd ?? 0; if (!r.structured_output || !fits(r.structured_output, schema)) { usable = !!r.is_error; throw new Error(r.result || "it wasn't in the right format."); } return mentions(r.structured_output); }
  catch (e) { throw new (usable ? Error : NoAnswer)(`Claude gave no usable answer: ${(e as Error).message} ${err.slice(0, 300)}`); }
}

async function copilot({ model }: Choice, prompt: string, schema: Schema): Promise<unknown> {
  const off = ["--available-tools=none", "--deny-tool=shell,write,read,url,memory", "--disable-builtin-mcps", "--no-custom-instructions", "--no-ask-user"];
  const { out, err } = await run("copilot", ["-s", "--no-color", "--stream=off", "--no-auto-update", ...off, ...(model ? [`--model=${model}`] : [])], asJson(prompt, schema));
  try { return mentions(readJson(out, schema)); }
  catch (e) { throw new (err.trim() ? Error : NoAnswer)(`Copilot gave no usable answer: ${(err.trim() || (e as Error).message).slice(0, 400)}`); }
}

/** Calls Ollama and hands over each line of its answer. Unlike `fetch`, it doesn't give up on a slow computer. */
const ollamaCall = (base: URL, path: string, body: unknown, line: (x: any) => void) => new Promise<void>((ok, fail) => {
  const url = new URL(path, base), read = (s: string) => { const x = JSON.parse(s); if (x.error) throw new Error(x.error); line(x); };
  const req = (url.protocol === "https:" ? https : http)(url, { method: "POST", agent: false, headers: { "content-type": "application/json" } }, (res) => {
    let rest = "";
    res.setEncoding("utf8").on("data", (d) => { try { const ls = (rest + d).split("\n"); rest = ls.pop()!; ls.filter(Boolean).forEach(read); } catch (e) { fail(e); req.destroy(); } });
    res.on("end", () => { try { if (rest.trim()) read(rest); ok(); } catch (e) { fail(e); } }).on("error", fail);
  });
  req.on("error", (e) => fail(new Error(isHere(url) && (e as NodeJS.ErrnoException).code === "ECONNREFUSED" ? `Ollama isn't running at ${url.origin}. Open the Ollama app, or run: ollama serve. To install it: https://ollama.com/download` : `can't reach the AI at ${url.origin}: ${e.message}`)));
  req.end(JSON.stringify(body));
});

const REPLY = 4096;
async function ollama({ model, host }: Choice, prompt: string, schema: Schema): Promise<unknown> {
  const at = ollamaUrl(host);
  if (!model) throw new Error("Set TRANCHE_MODEL to the open model you want to use. To see the ones you have, run: ollama list");
  let room = 0;
  await ollamaCall(at, "/api/show", { model }, (x) => {
    // These look local, but Ollama sends the prompt to its own servers.
    if (x.remote_host || x.remote_model || /[:-]cloud$/.test(model)) throw new Error(`${model} runs on Ollama's own servers. Choose a model that has been downloaded.`);
    room = Number(Object.entries(x.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1] ?? 0);
  });
  // By default Ollama quietly drops whatever doesn't fit, so ask for enough room, or stop.
  const text = asJson(prompt, schema), size = Math.ceil(Buffer.byteLength(text) / 2.5) + REPLY;
  if (room && size > room) throw new NoAnswer(`This PR is too big for ${model}. It needs room for about ${size} tokens, and the model has ${room}.`);
  let out = "", why = "";
  await ollamaCall(at, "/api/chat", { model, messages: [{ role: "user", content: text }], format: schema, think: false, options: { num_ctx: size, num_predict: REPLY, temperature: 0 } }, (x) => { out += x.message?.content ?? ""; why = x.done_reason ?? why; });
  if (why === "length") throw new NoAnswer(`${model} ran out of room before it finished its answer.`);
  return readJson(out, schema);
}

const none = async (): Promise<unknown> => { throw new Error("no AI is used, so there's nothing to ask."); };
const ASK = { claude, copilot, ollama, none };
export async function askAi<T>(c: Choice, prompt: string, schema: Schema): Promise<T> { record(c, prompt); return (await ASK[c.ai](c, prompt, schema)) as T; }
