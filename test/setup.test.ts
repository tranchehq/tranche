import assert from "node:assert/strict";
import { test } from "node:test";
import { missing } from "../src/setup.ts";

test("missing tools and logins each get one clear instruction", () => {
  const fake = (o: Record<string, Partial<{ ok: boolean; missing: boolean; out: string }>>) => (cmd: string, args: string[]) => ({ ok: true, missing: false, out: "", ...o[`${cmd} ${args[0]}`] });
  assert.deepEqual(missing(["git", "gh", "claude", "python3"], fake({})), []);
  assert.match(missing(["gh"], fake({ "gh --version": { missing: true } }))[0], /cli\.github\.com/);
  assert.match(missing(["gh"], fake({ "gh auth": { ok: false } }))[0], /gh auth login/);
  assert.match(missing(["claude"], fake({ "claude auth": { ok: false, out: '{ "loggedIn": false }' } }))[0], /claude auth login/);
  assert.deepEqual(missing(["claude"], fake({ "claude auth": { ok: false, out: "unknown command" } })), []);
});
