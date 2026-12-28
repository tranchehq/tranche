import { sameButDocs, sameProgram } from "./check.ts";
import { utf8 } from "./git.ts";
import { movedLines, type Generated } from "./kinds.ts";
import type { Step, Unit } from "./units.ts";

export type Level = "cleared" | "quick" | "normal" | "careful";
export type Config = { careful?: string[] };
/** Reads a project's tranche.json. A mistake in it is said, since a rule that quietly does nothing is worse than none. */
export function readConfig(text: string): Config {
  const bad = (why: string) => new Error(`tranche.json can't be used: ${why}`);
  let x: Config; try { x = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { throw bad((e as Error).message); }
  if (!x || typeof x !== "object" || Array.isArray(x)) throw bad("it has to be an object, like { \"careful\": [\"^billing/\"] }");
  if (x.careful !== undefined && !(Array.isArray(x.careful) && x.careful.every((p) => typeof p === "string"))) throw bad('"careful" has to be a list of patterns, like ["^billing/"]');
  for (const p of x.careful ?? []) try { new RegExp(p, "i"); } catch { throw bad(`${JSON.stringify(p)} isn't a valid pattern`); }
  return x;
}
const CAREFUL = ["(^|/)migrations/", "\\.sql$", "(^|[/_.-])(auth|oauth|authentication|permissions?|billing|payments?|security|secrets?|crypto|encryption)([/_.-]|$)"];
const TEST = /(^|\/)(tests?|__tests__|fixtures|testutils)\/|\.(test|spec)\.|(^|\/)test[-_]|_(test|spec)\.\w+$|(^|\/)tests\.(rs|py)$|[a-z0-9]Tests?\.(java|kt|cs|swift|scala|php)$/;
export const isTest = (path: string) => TEST.test(path);
const DOC = /(^|\/)(docs\/.*\.(md|rst)|(README|CHANGELOG|CONTRIBUTING)(\.(md|rst|txt|adoc))?)$/i;

// A workflow edit is sensitive when the workflow can publish or write, or when the edit itself adds access or outside code.
const WORKFLOW = /^\.github\/(workflows|actions)\//;
const POWER = /\b(permissions|pull_request_target|id-token|secrets)\b|\buses:|\brun:|\$\{\{[^}]*github\.event\.|\b(publish|deploy|push|release)\b/i;
const CAN_WRITE = /:\s*write\b|write-all|id-token|pull_request_target|secrets\.(?!GITHUB_TOKEN)|secrets:\s*inherit|secrets\[|\b(publish|deploy)\b|docker push|--push|push:\s*true/i;
// A workflow without top-level `permissions` gets the repository's default token, which may be able to write.
const LIVE = /^\.github\/workflows\/.*\.ya?ml$/;
// A `#` line inside a `run:` command still counts: `${{ }}` is expanded there before the shell sees it.
const inRun = (line: string, ran: Record<"-" | "+", Set<string>>) => ran[line[0] as "-" | "+"].has(line.slice(1).trim());
const changed = (text: string, ran: Record<"-" | "+", Set<string>>) => text.split("\n").filter((l) => /^[-+]/.test(l) && (!/^[-+]\s*#/.test(l) || inRun(l, ran)));

/** Every line of every `run:` command, including the later lines of a multi-line one. */
function runLines(src: string): Set<string> {
  const out = new Set<string>();
  let depth = -1;
  for (const l of src.split("\n")) {
    const indent = l.search(/\S/), key = l.match(/^([\s-]*)run:/);
    if (indent < 0) continue;
    if (key) depth = key[1].length;
    else if (indent <= depth) depth = -1;
    if (depth >= 0) out.add(l.trim());
  }
  return out;
}

export type Facts = { units: Unit[]; generated: Map<string, Generated>; cfg?: Config };

export function judge(before: Step, after: Step, ai: { risk: string; reason: string }, { units, generated, cfg = {} }: Facts): { level: Level; why: string } {
  const files = [...after.contents].filter(([p, s]) => before.contents.get(p) !== s).map(([p]) => p);
  const inert = (p: string) => DOC.test(p) || sameProgram(p, before.contents.get(p) ?? null, after.contents.get(p) ?? null);
  // A run permission, link or submodule can change without the text changing, so nothing is proven then.
  const plain = files.length > 0 && !units.some((u) => u.special);
  if (plain && files.every(inert)) return { level: "cleared", why: "Proven: only comments, formatting or docs changed" };
  const rules = [...CAREFUL, ...(cfg.careful ?? [])].map((r) => new RegExp(r, "i"));
  const hit = files.find((p) => !TEST.test(p) && !inert(p) && rules.some((r) => r.test(p)));
  if (hit) return { level: "careful", why: `Touches a sensitive path: ${utf8(hit)}. ${ai.reason}` };
  if (ai.risk === "high") return { level: "careful", why: ai.reason };
  if (plain && files.every((p) => DOC.test(p) || sameButDocs(p, before.contents.get(p) ?? null, after.contents.get(p) ?? null))) return { level: "quick", why: `Proven: no code changed, only comments and documentation. ${ai.reason}` };
  const writes = (p: string) => [before, after].some((s) => {
    const src = s.contents.get(p);
    return src != null && (CAN_WRITE.test(src) || (LIVE.test(p) && !/^permissions:/m.test(src)));
  });
  const power = units.find((u) => {
    if (!WORKFLOW.test(u.path)) return false;
    const was = utf8(before.contents.get(u.oldPath ?? u.path) ?? ""), now = utf8(after.contents.get(u.path) ?? "");
    const ran = { "-": runLines(was), "+": runLines(now) };
    // A rename can switch a workflow on without changing a line, so then the whole file is new.
    const edits = changed(u.kind === "renamed" && !LIVE.test(u.oldPath!) ? now.split("\n").map((l) => "+" + l).join("\n") : u.text, ran);
    return edits.length && (writes(u.path) || edits.some((l) => POWER.test(l) || inRun(l, ran)));
  });
  if (power) return { level: "careful", why: `${utf8(power.path)} can write, publish or use secrets, or this changes what it runs. ${ai.reason}` };
  // Lockfiles are written by a tool but decide which outside code runs, so they never get a quick look.
  if (plain && files.every((p) => generated.has(p) && generated.get(p) !== "lockfile")) return { level: "quick", why: "Only generated files. Regenerate them to confirm" };
  if (plain && files.every((p) => TEST.test(p) || generated.get(p) === "snapshot") && units.every((u) => !u.removed)) return { level: "quick", why: "Only adds tests, no production code" };
  const mv = movedLines(units);
  // Binary, mode and rename-only changes have no lines for `movedLines` to count.
  if (plain && mv.lines && !mv.rest && units.every((u) => u.kind !== "file" && u.text !== "(no text diff)")) return { level: "quick", why: `All ${mv.lines} lines were moved without edits; only imports changed around them. ${ai.reason}` };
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
