import { sameProgram } from "./check.ts";
import type { Step } from "./units.ts";

export type Level = "cleared" | "quick" | "normal" | "careful";
export type Config = { careful?: string[] };
const CAREFUL = ["(^|/)migrations/", "\\.sql$", "(^|[/_.-])(auth|oauth|authentication|permissions?|billing|payments?|security|secrets?|crypto|encryption)([/_.-]|$)", "^\\.github/workflows/"];
const TEST = /(^|\/)(tests?|__tests__|fixtures|testutils)\/|\.(test|spec)\.|(^|\/)test_/;
const DOC = /(^|\/)(docs\/.*\.(md|rst|txt)|(README|CHANGELOG|CONTRIBUTING)(\.\w+)?)$/i;

export function judge(before: Step, after: Step, ai: { risk: string; reason: string }, removed: (p: string) => number, cfg: Config = {}): { level: Level; why: string } {
  const files = [...after.contents].filter(([p, s]) => before.contents.get(p) !== s);
  const inert = files.every(([p, s]) => DOC.test(p) || sameProgram(p, before.contents.get(p) ?? null, s));
  if (files.length && inert) return { level: "cleared", why: "Proven: only comments, formatting or docs changed" };
  const rules = [...CAREFUL, ...(cfg.careful ?? [])].map((r) => new RegExp(r, "i"));
  const hit = files.find(([p]) => !TEST.test(p) && rules.some((r) => r.test(p)));
  if (hit) return { level: "careful", why: `Touches a sensitive path: ${hit[0]}. ${ai.reason}` };
  if (files.length && files.every(([p]) => TEST.test(p)) && files.every(([p]) => removed(p) === 0)) return { level: "quick", why: "Only adds tests, no production code" };
  return ai.risk === "high" ? { level: "careful", why: ai.reason } : { level: "normal", why: ai.reason };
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
