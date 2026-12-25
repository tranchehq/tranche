import { sameButDocs, sameProgram } from "./check.ts";
import { movedLines, type Generated } from "./kinds.ts";
import type { Step, Unit } from "./units.ts";

export type Level = "cleared" | "quick" | "normal" | "careful";
export type Config = { careful?: string[] };
const CAREFUL = ["(^|/)migrations/", "\\.sql$", "(^|[/_.-])(auth|oauth|authentication|permissions?|billing|payments?|security|secrets?|crypto|encryption)([/_.-]|$)"];
const TEST = /(^|\/)(tests?|__tests__|fixtures|testutils)\/|\.(test|spec)\.|(^|\/)test[-_]/;
const DOC = /(^|\/)(docs\/.*\.(md|rst|txt)|(README|CHANGELOG|CONTRIBUTING)(\.\w+)?)$/i;

// A workflow edit is sensitive when the workflow can publish or write, or when the edit itself adds access or outside code.
const WORKFLOW = /^\.github\/(workflows|actions)\//;
const POWER = /\b(permissions|pull_request_target|id-token|secrets)\b|\buses:|\b(publish|deploy|push|release)\b/i;
const CAN_WRITE = /:\s*write\b|write-all|id-token|pull_request_target|secrets\.(?!GITHUB_TOKEN)|\b(publish|deploy)\b|docker push|--push|push:\s*true/i;
const changed = (u: Unit) => u.text.split("\n").filter((l) => /^[-+]/.test(l) && !/^[-+]\s*#/.test(l));

export type Facts = { units: Unit[]; generated: Map<string, Generated>; cfg?: Config };

export function judge(before: Step, after: Step, ai: { risk: string; reason: string }, { units, generated, cfg = {} }: Facts): { level: Level; why: string } {
  const files = [...after.contents].filter(([p, s]) => before.contents.get(p) !== s).map(([p]) => p);
  const inert = (p: string) => DOC.test(p) || sameProgram(p, before.contents.get(p) ?? null, after.contents.get(p) ?? null);
  if (files.length && files.every(inert)) return { level: "cleared", why: "Proven: only comments, formatting or docs changed" };
  if (files.length && files.every((p) => inert(p) || sameButDocs(p, before.contents.get(p) ?? null, after.contents.get(p) ?? null))) return { level: "quick", why: `Proven: no code changed, only comments and documentation. ${ai.reason}` };
  const rules = [...CAREFUL, ...(cfg.careful ?? [])].map((r) => new RegExp(r, "i"));
  const hit = files.find((p) => !TEST.test(p) && !generated.has(p) && !inert(p) && rules.some((r) => r.test(p)));
  if (hit) return { level: "careful", why: `Touches a sensitive path: ${hit}. ${ai.reason}` };
  const writes = (p: string) => [before, after].some((s) => CAN_WRITE.test(s.contents.get(p) ?? ""));
  const power = units.find((u) => WORKFLOW.test(u.path) && changed(u).length && (writes(u.path) || changed(u).some((l) => POWER.test(l))));
  if (power) return { level: "careful", why: `${power.path} can publish, use secrets or run outside actions. ${ai.reason}` };
  if (ai.risk === "high") return { level: "careful", why: ai.reason };
  // Lockfiles are written by a tool but decide which outside code runs, so they never get a quick look.
  if (files.length && files.every((p) => generated.has(p) && generated.get(p) !== "lockfile")) return { level: "quick", why: "Only generated files. Regenerate them to confirm" };
  if (files.length && files.every((p) => TEST.test(p) || generated.get(p) === "snapshot") && units.every((u) => !u.removed)) return { level: "quick", why: "Only adds tests, no production code" };
  const mv = movedLines(units);
  if (mv.lines && !mv.rest) return { level: "quick", why: `All ${mv.lines} lines were moved without edits; only imports changed around them. ${ai.reason}` };
  return { level: "normal", why: ai.reason };
}

/** GitHub semantics: the last matching line wins. */
export function owners(codeowners: string, path: string): string[] {
  let found: string[] = [];
  for (const raw of codeowners.split("\n")) {
    const [pat, ...who] = raw.replace(/(^|\s)#.*/, "").trim().split(/\s+/);
    if (!pat) continue;
    const body = pat.replace(/^\//, "").replace(/\/$/, "");
    const rx = body.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/|\*\*|\*|\?/g, (m) => ({ "**/": "(.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" })[m]!);
    const anchored = pat.startsWith("/") || body.includes("/");
    const tail = pat.endsWith("/") ? "/.*" : /\/\*$/.test(pat) ? "" : "(/.*)?";
    if (new RegExp(`^${anchored ? "" : "(.*/)?"}${rx}${tail}$`).test(path)) found = who;
  }
  return found;
}
