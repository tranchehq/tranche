import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "../src/git.ts";
import { generatedFiles } from "../src/kinds.ts";
import { judge } from "../src/risk.ts";
import { buildStep, readChange } from "../src/units.ts";

/** `null` deletes a file. Files left out of `after` stay as they were. */
export type Files = Record<string, string | Buffer | null>;

export function change(before: Files, after: Files, tweak = (_: string) => {}) {
  const dir = mkdtempSync(join(tmpdir(), "tranche-test-"));
  git(dir, ["init", "-q"]); git(dir, ["config", "core.autocrlf", "false"]);
  const save = (fs: Files) => {
    for (const [p, s] of Object.entries(fs)) {
      if (s === null) { rmSync(join(dir, p)); continue; }
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), s);
    }
    git(dir, ["add", "-A"]); git(dir, ["commit", "-qm", "x", "--allow-empty"]);
    return git(dir, ["rev-parse", "HEAD"]).trim();
  };
  const base = save(before); tweak(dir); const head = save(after);
  return readChange(dir, base, head);
}

export function verdict(before: Files, after: Files, risk = "low") {
  const c = change(before, after);
  return judge(buildStep(c, new Set()), buildStep(c, new Set(c.units.map((u) => u.id))), { risk, reason: "" }, { units: c.units, generated: generatedFiles(c) });
}

/** Puts a stand-in program in a folder. On Windows it's installed the way npm does it. */
export function program(dir: string, name: string, js: string) {
  const file = join(dir, process.platform === "win32" ? `${name}.cjs` : name);
  writeFileSync(file, `#!/usr/bin/env node\n${js}`); chmodSync(file, 0o755);
  if (process.platform === "win32") writeFileSync(join(dir, `${name}.cmd`), `@ECHO off\r\n"%~dp0\\node.exe"  "%~dp0\\${name}.cjs" %*\r\n`);
}
