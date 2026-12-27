import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { onWindows, quote } from "../src/tools.ts";

test("on Windows, programs come from PATH and never from the current folder", () => {
  const top = mkdtempSync(join(tmpdir(), "tranche-tools-")), a = join(top, "a"), b = join(top, "b"), here = process.cwd();
  mkdirSync(join(a, "node_modules", "x"), { recursive: true }); mkdirSync(b); writeFileSync(join(b, "git.exe"), ""); writeFileSync(join(top, "evil.exe"), "");
  const shim = (name: string, to: string, body = `"%_prog%"  "%dp0%\\node_modules\\x\\${to}" %*`) => { writeFileSync(join(a, `${name}.cmd`), `@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n${body}\r\n`); writeFileSync(join(a, "node_modules", "x", to), ""); };
  shim("claude", "claude.exe", `"%dp0%\\node_modules\\x\\claude.exe"   %*`); shim("copilot", "cli.js"); shim("older", "old.js", `"%~dp0\\node.exe"  "%~dp0\\node_modules\\x\\old.js" %*`); writeFileSync(join(a, "odd.cmd"), "echo hi");
  const path = [".", "", a, `"${b}"`].join(delimiter), go = (n: string) => onWindows(n, path, "NODE");
  assert.deepEqual(go("git"), [join(b, "git.exe"), []]); assert.deepEqual(go("claude"), [join(a, "node_modules", "x", "claude.exe"), []]); assert.deepEqual(go("copilot"), ["NODE", [join(a, "node_modules", "x", "cli.js")]]);
  assert.deepEqual(go("older"), ["NODE", [join(a, "node_modules", "x", "old.js")]]);
  assert.throws(() => go("odd"), /can't find odd/, "other scripts would need a shell");
  try { process.chdir(top); assert.throws(() => go("evil"), { code: "ENOENT" }); } finally { process.chdir(here); }
});

test("a branch name can't add to a command people copy", () => {
  assert.deepEqual(["feat/x", "a b;c", "it's"].map((s) => quote(s, false)), ["feat/x", "'a b;c'", "'it'\\''s'"]);
  assert.deepEqual(["feat/x", "C:\\my code", "a&calc", "it's", "a:b"].map((s) => quote(s, true)), ["feat/x", '"C:\\my code"', '"a&calc"', '"it\'s"', '"a:b"']);
  for (const bad of ['a"&calc', "$(calc)", "`calc", "%PATH%", "a\u201d;calc", "a!b"]) assert.equal(quote(bad, true), "NAME-WITH-SYMBOLS");
});
