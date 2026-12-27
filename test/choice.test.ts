import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { choose, ollamaUrl, record, where } from "../src/choice.ts";

const dir = () => mkdtempSync(join(tmpdir(), "tranche-choice-"));
const rule = (text: string) => { const d = dir(), f = join(d, "policy.json"); writeFileSync(f, text); return f; };
const NONE = join(tmpdir(), "no-such-folder", "policy.json"), OPEN = JSON.stringify({ ai: "ollama", host: "https://ai.corp.example", model: "big" });

test("without a company rule, people choose", () => {
  assert.deepEqual(choose(undefined, {}, NONE), { ai: "claude", model: undefined, host: undefined });
  assert.equal(choose("copilot", { TRANCHE_AI: "ollama" }, NONE).ai, "copilot"); assert.equal(choose(undefined, { TRANCHE_AI: "ollama" }, NONE).ai, "ollama");
  assert.throws(() => choose("gpt", {}, NONE), /choose one of these/);
});

test("nothing a person sets gets around a company rule", () => {
  const file = rule(OPEN), env = { OLLAMA_HOST: "https://evil.example", TRANCHE_MODEL: "x:cloud", TRANCHE_POLICY: rule('{"ai":"claude"}') };
  assert.deepEqual(choose(undefined, env, file), { ai: "ollama", host: "https://ai.corp.example", model: "big", lock: file }); assert.equal(choose("ollama", env, file).host, "https://ai.corp.example");
  assert.throws(() => choose("claude", env, file), /company only allows an open model/); assert.throws(() => choose(undefined, { TRANCHE_AI: "copilot" }, file), /GitHub Copilot can't be used/);
  assert.equal(ollamaUrl(choose(undefined, env, rule('{"ai":"ollama"}')).host).hostname, "127.0.0.1", "OLLAMA_HOST doesn't count when the rule has no host");
});

test("a broken rule stops everything instead of unlocking it", () => {
  for (const bad of ["", "{", "null", "[]", "{}", '{"ai":"Ollama"}', '{"ai":"ollama","hosts":"x"}', '{"ai":"ollama","host":""}', '{"ai":"ollama","host":5}', '{"ai":"claude","host":"x"}', '{"ai":"ollama","host":"http://a b"}']) assert.throws(() => choose(undefined, {}, rule(bad)), /nothing was sent/, bad);
  assert.throws(() => choose(undefined, {}, join(dir(), "policy.json")), /can't be read/, "the folder is there but the rule is gone");
});

test("the log says where requests went, but never what was in them", () => {
  const log = join(dir(), "deep", "log.jsonl"), c = { ...choose(undefined, {}, rule(OPEN)), about: "caddy-1" };
  assert.match(where(c, log), /Nothing has been sent yet/); record(c, "SECRET code", log); record({ ai: "claude" }, "SECRET", log);
  const said = where(c, log); assert.match(said, /caddy-1 {2}11 bytes {2}to https:\/\/ai\.corp\.example \(another computer\)/); assert.match(said, /to Anthropic/); assert.match(said, /isn't really locked for you/); assert.doesNotMatch(said, /SECRET/);
  assert.throws(() => record(c, "x", tmpdir()), "no log, no request");
});

test("a whole review works with everything but this computer blocked", (t) => {
  const script = join(import.meta.dirname, "offline.ts"), mac = process.platform === "darwin";
  const block = mac ? ["sandbox-exec", "-p", '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))'] : ["unshare", "-rn", "sh", "-c", 'ip link set lo up && exec "$@"', "sh"];
  if (process.platform === "win32") return t.skip("no simple way to block the network for one program on Windows");
  if (spawnSync(block[0], [...block.slice(1), "true"]).status !== 0) { assert.ok(!process.env.CI, "this has to run in CI"); return t.skip("can't block the network here"); }
  const r = spawnSync(block[0], [...block.slice(1), process.execPath, script], { encoding: "utf8", timeout: 120_000 }); assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout); assert.ok(!["open", "timeout"].includes(got.outside), `the internet really was blocked: ${got.outside}`);
  assert.match(got.first, /first advice/); assert.match(got.changes, /Asked for changes/); assert.match(got.second, /fresh advice[\s\S]*-SECRET one\n\+SECRET two/); assert.match(got.other, /company only allows/);
  assert.match(got.where, /\(this computer\)/); assert.match(got.where, /Locked by/); assert.equal(got.log.trim().split("\n").length, got.prompts, "every request is in the log"); assert.doesNotMatch(got.log, /SECRET/);
});
