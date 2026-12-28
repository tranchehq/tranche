import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { python, tool } from "./tools.ts";

/** Downloads, reports and approvals live outside the install, so updating never deletes them. */
export const DATA = process.env.TRANCHE_HOME || join(homedir(), ".tranche");

export type Tool = "git" | "gh" | "claude" | "copilot" | "python3";
type Run = (cmd: string, args: string[]) => { ok: boolean; missing: boolean; out: string };
const run: Run = (cmd, args) => {
  let start; try { start = cmd === "python3" ? python() : tool(cmd); } catch { return { ok: false, missing: true, out: "" }; }
  const r = spawnSync(start[0], [...start[1], ...args], { encoding: "utf8", timeout: 20_000 });
  return { ok: r.status === 0, missing: (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT", out: r.stdout ?? "" };
};
const INSTALL: Record<Tool, string> = {
  git: "Install Git: https://git-scm.com/downloads",
  gh: "Install the GitHub CLI: https://cli.github.com, then run: gh auth login",
  claude: "Install Claude Code: https://claude.com/claude-code, then run: claude auth login. Or use another AI: --ai copilot or --ai ollama. To split without AI: --ai none",
  copilot: "Install GitHub Copilot CLI: npm install -g @github/copilot, then run: copilot login",
  python3: "Install Python 3: https://www.python.org/downloads (used to check Python files)",
};

/** What the user has to do before Tranche can run. Empty when everything is ready. */
export function missing(tools: Tool[], go: Run = run): string[] {
  return tools.flatMap((t) => {
    if (go(t, ["--version"]).missing) return [INSTALL[t]];
    if (t === "gh" && !go("gh", ["auth", "token", "--hostname", "github.com"]).ok) return ["Sign in to GitHub: gh auth login"];
    // Older versions can't report this, so only a clear "no" counts.
    if (t === "claude" && /"loggedIn":\s*false/.test(go("claude", ["auth", "status"]).out)) return ["Sign in to Claude: claude auth login"];
    return [];
  });
}

const ready = new Set<Tool>();
export function need(tools: Tool[]) {
  const todo = missing([...new Set(tools)].filter((t) => !ready.has(t))); if (!todo.length) tools.forEach((t) => ready.add(t));
  if (todo.length) throw new Error(`a few things are needed first:\n${todo.map((t) => `  - ${t}`).join("\n")}`);
}
