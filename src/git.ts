import { execFileSync } from "node:child_process";

const ENV = {
  ...process.env, GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "tranche", GIT_AUTHOR_EMAIL: "tranche@localhost",
  GIT_COMMITTER_NAME: "tranche", GIT_COMMITTER_EMAIL: "tranche@localhost",
};

/** Output is latin1 so file bytes survive a round trip unchanged. */
export function git(repo: string, args: string[], input?: string, env: Record<string, string> = {}): string {
  return execFileSync("git", ["-C", repo, ...args], {
    input: input === undefined ? undefined : Buffer.from(input, "latin1"),
    env: { ...ENV, ...env }, maxBuffer: 1 << 29, stdio: ["pipe", "pipe", "pipe"],
  }).toString("latin1");
}
export const utf8 = (s: string) => Buffer.from(s, "latin1").toString("utf8");
export const latin1 = (s: string) => Buffer.from(s, "utf8").toString("latin1");
