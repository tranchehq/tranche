import { accessSync, appendFileSync, constants, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA } from "./setup.ts";

/** What can suggest splits and write advice. None of them get tools, so text inside a PR can't make them do anything. */
export const AIS = ["claude", "copilot", "ollama", "none"] as const;
export type Ai = (typeof AIS)[number];
export const LABEL: Record<Ai, string> = { claude: "Claude", copilot: "GitHub Copilot", ollama: "an open model", none: "no AI" };
/** Which AI to use. `lock` is the file that decided it, and `about` is what it's asked about, for the log. */
export type Choice = { ai: Ai; model?: string; host?: string; lock?: string; about?: string };

/** Where a company's rule lives. It's outside anything a person's own account can normally change. */
export const RULE = process.platform === "win32" ? "C:\\ProgramData\\tranche\\policy.json" : "/etc/tranche/policy.json";

export function ollamaUrl(host = ""): URL {
  const u = new URL(/^https?:\/\//.test(host) ? host : `http://${host.startsWith(":") || !host ? "127.0.0.1" : ""}${host}`);
  if (!u.port && u.protocol === "http:" && !/:80\b/.test(host)) u.port = "11434";
  if (u.hostname === "0.0.0.0") u.hostname = "127.0.0.1";
  return u;
}
export const isHere = (u: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);

/** Reads a company's rule. Anything wrong with it stops Tranche, so a typo can't switch the lock off. */
function readRule(file: string): Choice {
  const bad = (why: string) => new Error(`your company's rule in ${file} ${why}, so nothing was sent. Ask whoever set it up to fix it.`);
  let text: string, r: any;
  try { text = readFileSync(file, "utf8"); } catch { throw bad("can't be read"); }
  try { r = JSON.parse(text); } catch { throw bad("isn't valid JSON"); }
  if (!r || typeof r !== "object" || !AIS.includes(r.ai)) throw bad(`needs "ai" to be one of ${AIS.join(", ")}`);
  for (const [k, v] of Object.entries(r)) if (!["ai", "host", "model"].includes(k) || typeof v !== "string" || !v) throw bad(`has something wrong with "${k}"`);
  if (r.host && r.ai !== "ollama") throw bad(`can only set "host" for ollama`);
  if (r.host) try { ollamaUrl(r.host); } catch { throw bad(`has a "host" that isn't an address`); }
  return { ai: r.ai, model: r.model, host: r.host, lock: file };
}

/** The company's rule if there is one, and otherwise what this person picked. */
export function choose(flag?: string, env: NodeJS.ProcessEnv = process.env, rule = RULE): Choice {
  const picked = flag || env.TRANCHE_AI || "";
  if (picked && !AIS.includes(picked as Ai)) throw new Error(`choose one of these for --ai: ${AIS.join(", ")}`);
  // TRANCHE_POLICY is for trying a rule out. It can't replace the real one.
  const file = existsSync(dirname(rule)) ? rule : env.TRANCHE_POLICY;
  if (!file) return { ai: (picked || "claude") as Ai, model: env.TRANCHE_MODEL || undefined, host: env.OLLAMA_HOST || undefined };
  const r = readRule(file);
  // Sending nothing is always allowed.
  if (picked === "none") return { ai: "none", lock: file };
  if (picked && picked !== r.ai) throw new Error(`your company only allows ${LABEL[r.ai]} here (set in ${file}), so ${LABEL[picked as Ai]} can't be used.`);
  // Without a host, a rule means the model on this computer, whatever OLLAMA_HOST says.
  return { ...r, model: r.model ?? (env.TRANCHE_MODEL || undefined) };
}

/** The model Claude Code is asked to use when nobody chose one. */
export const CLAUDE_MODEL = "sonnet";
export const LOG = join(DATA, "requests.jsonl");
/** The program this AI needs. An open model is reached over the network. */
export const program = (c: Choice) => (c.ai === "ollama" || c.ai === "none" ? [] : [c.ai]);
/** Where a request goes, in words. */
export const target = (c: Choice) => c.ai === "claude" ? "Anthropic, through Claude Code" : c.ai === "copilot" ? "GitHub Copilot" : c.ai === "none" ? "nobody, because no AI is used" : `${ollamaUrl(c.host).origin} ${isHere(ollamaUrl(c.host)) ? "(this computer)" : "(another computer)"}`;

/** Notes a request before it's sent, without any code. If that fails, nothing is sent. */
export function record(c: Choice, prompt: string, file = LOG, now = new Date()) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify({ when: now.toISOString(), about: c.about, ai: c.ai, to: target(c), model: c.model ?? (c.ai === "claude" ? CLAUDE_MODEL : c.ai === "copilot" ? "chosen by Copilot" : undefined), bytes: Buffer.byteLength(prompt), rule: c.lock }) + "\n", { mode: 0o600 });
}

/** What `tranche where` prints. */
export function where(c: Choice, file = LOG): string {
  const mine = c.lock && [c.lock, dirname(c.lock)].some((f) => { try { accessSync(f, constants.W_OK); return true; } catch { return false; } });
  const last = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").slice(-10).map((l) => { let r; try { r = JSON.parse(l); } catch { return "  (a line that can't be read)"; } return `  ${r.when.slice(0, 16).replace("T", " ")}  ${r.about ?? ""}  ${r.bytes} bytes  to ${r.to}`; }) : [];
  return [
    `Code is sent to: ${target(c)}`, ...(c.ai === "none" ? [] : [`Model: ${c.model ?? (c.ai === "ollama" ? "not chosen yet" : c.ai === "claude" ? `${CLAUDE_MODEL}, unless you set TRANCHE_MODEL` : "whichever Copilot picks")}`]),
    c.lock ? `Locked by: ${c.lock}` : "Not locked: --ai, TRANCHE_AI and OLLAMA_HOST can change this.",
    ...(mine ? ["Warning: your account can change that file, so it isn't really locked for you."] : []),
    "", last.length ? `Latest requests, from ${file}:` : "Nothing has been sent yet.", ...last,
  ].join("\n");
}
