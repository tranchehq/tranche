import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DATA } from "./setup.ts";
import { tool } from "./tools.ts";

const ENV = {
  ...process.env, GIT_TERMINAL_PROMPT: "0", /* It would win over -U0. */ GIT_DIFF_OPTS: "",
  GIT_AUTHOR_NAME: "tranche", GIT_AUTHOR_EMAIL: "tranche@localhost",
  GIT_COMMITTER_NAME: "tranche", GIT_COMMITTER_EMAIL: "tranche@localhost",
};

/**
 * Starts a program that reads `input` from a private temporary file. With a pipe, about 1 in 400 calls froze for
 * good on macOS: the program had read everything, but Node never closed its end.
 */
export function withInput<T>(input: string | Buffer, start: (stdin: number) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "tranche-in-"));
  try {
    writeFileSync(join(dir, "in"), input, { mode: 0o600 });
    const fd = openSync(join(dir, "in"), "r");
    try { return start(fd); } finally { closeSync(fd); }
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* still open in the program on Windows */ } }
}

/** The user's own settings that would change what a diff lists. */
const PLAIN = ["-c", "diff.orderFile=/dev/null", "-c", "diff.ignoreSubmodules=none", "-c", "diff.submodule=short"];
/** Some people tell Git to refuse repositories without a working folder. The ones Tranche downloads are like that. */
const OWN = ["-c", "safe.bareRepository=all"];
/** Output is latin1 so file bytes survive a round trip unchanged. */
export function git(repo: string, args: string[], input?: string, env: Record<string, string> = {}): string {
  const run = (stdin: number | "ignore") => execFileSync(tool("git")[0], ["-C", repo, ...PLAIN, ...(repo.startsWith(DATA) ? OWN : []), ...args], { env: { ...ENV, ...env }, maxBuffer: 1 << 29, stdio: [stdin, "pipe", "pipe"] }).toString("latin1");
  return input === undefined ? run("ignore") : withInput(Buffer.from(input, "latin1"), run);
}
/** A diff for a person to read. The code's own .gitattributes could call it binary, which would hide it, so Git reads them from an empty folder. */
export const readable = (repo: string, from: string, to: string) => visible(utf8(git(repo, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", from, to], undefined, { GIT_ATTR_SOURCE: git(repo, ["mktree"], "").trim() })));
/**
 * Text from a PR that's safe to print. Escape codes can repaint a terminal, a lone carriage return can hide what's before it, and
 * direction marks can make code read differently from how it runs. Characters with no width can hide in a name. They're shown as symbols instead.
 */
export const visible = (s: string) => s.replace(/\r+(?=\n|$)/g, "").replace(/[\0-\x08\x0b-\x1f\x7f-\x9f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]|(?<=\w)[\u200c\u200d]|[\u200c\u200d](?=\w)/gu, (c) => { const n = c.codePointAt(0)!; return n < 32 ? String.fromCharCode(0x2400 + n) : `<U+${n.toString(16).toUpperCase().padStart(4, "0")}>`; });
/** A file name as code in Markdown. One with a backtick in it needs a longer fence, or part of the name would be lost. */
export const codeName = (path: string) => {
  const s = visible(utf8(path).replace(/[\r\n]+/g, " ")), most = Math.max(0, ...(s.match(/`+/g) ?? []).map((x) => x.length)), pad = most ? " " : "";
  return "`".repeat(most + 1) + pad + s + pad + "`".repeat(most + 1);
};
export const utf8 = (s: string) => Buffer.from(s, "latin1").toString("utf8");
export const latin1 = (s: string) => Buffer.from(s, "utf8").toString("latin1");
/** A path as an argument for Git. Paths are held as bytes, and arguments are text, so "prüfung.py" would otherwise match nothing. */
export const literal = (path: string) => `:(literal)${utf8(path)}`;
