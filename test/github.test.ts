import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setUp, workflow, type Api } from "../src/github.ts";

const plain = { minLines: 300, mergeCheck: false }, no = (stderr: string) => { throw Object.assign(new Error("Command failed"), { stderr }); };
/** A repository that's ready to set up. Each test changes one answer. */
function hub(answers: Record<string, () => string> = {}) {
  const calls: { what: string; data: any }[] = [];
  const all: Record<string, () => string> = {
    "GET repos/o/r": () => JSON.stringify({ full: "o/r", branch: "main", push: true, archived: false }), "GET contents": () => no("gh: Not Found (HTTP 404)"), "GET pulls": () => "",
    "GET user": () => "HTTP/2.0 200 OK\r\nX-Oauth-Scopes: repo, workflow\r\n\r\n{}", "GET git/ref/heads/main": () => "abc", "POST git/refs": () => "ok", "PUT contents": () => "ok", "POST pulls": () => "https://github.com/o/r/pull/7", "DELETE git/refs/heads/add-tranche": () => "", ...answers,
  };
  const api: Api = (args, input) => {
    const path = args[0].replace(/\?.*/, "").replace(/^repos\/o\/r\//, "").replace(/^contents\/.*/, "contents"), what = `${args.includes("-X") ? args[args.indexOf("-X") + 1] : "GET"} ${path}`;
    if (!what.startsWith("GET")) calls.push({ what, data: input && JSON.parse(input) });
    assert.ok(all[what], `unexpected call: ${what}`); return all[what]();
  };
  return { api, calls, did: () => calls.map((c) => c.what) };
}

test("the workflows are the ones in the guide", () => {
  const blocks = [...readFileSync(join(import.meta.dirname, "..", "docs", "github.md"), "utf8").replaceAll("\r\n", "\n").matchAll(/^( *)```yaml\n([\s\S]*?)^ *```$/gm)].map(([, pad, s]) => s.replace(new RegExp(`^${pad}`, "gm"), ""));
  assert.deepEqual(blocks, [workflow(plain), workflow({ ...plain, mergeCheck: true })]);
  assert.match(workflow({ ...plain, minLines: 50 }), /min-lines: 50\n/);
});

test("setup opens a PR and never writes to the main branch", () => {
  const h = hub(); assert.deepEqual(setUp("https://github.com/o/r.git", { minLines: 500, mergeCheck: true }, h.api), { url: "https://github.com/o/r/pull/7", isNew: true });
  assert.deepEqual(h.did(), ["POST git/refs", "PUT contents", "POST pulls"]);
  const [ref, file, pr] = h.calls.map((c) => c.data);
  assert.deepEqual(ref, { ref: "refs/heads/add-tranche", sha: "abc" }); assert.equal(file.branch, "add-tranche"); assert.equal(Buffer.from(file.content, "base64").toString(), workflow({ minLines: 500, mergeCheck: true }));
  assert.equal(pr.base, "main"); assert.match(pr.body, /500 or more lines[\s\S]*check named/);
});

test("setup changes nothing when it can't finish, and says why", () => {
  const stops = (answers: Record<string, () => string>, why: RegExp, name = "o/r", o = plain) => { const h = hub(answers); assert.throws(() => setUp(name, o, h.api), why); assert.deepEqual(h.did(), []); };
  const repo = (x: object) => ({ "GET repos/o/r": () => JSON.stringify({ full: "o/r", branch: "main", push: true, archived: false, ...x }) });
  for (const bad of ["", "r", "o/r/pull/1", "https://example.com/o/r"]) stops({}, /which repository/, bad);
  for (const minLines of [0, -1, 1.5, NaN]) stops({}, /whole number/, "o/r", { ...plain, minLines });
  stops({ "GET repos/o/r": () => no("gh: Not Found (HTTP 404)") }, /can't find o\/r/); stops({ "GET repos/o/r": () => no("error connecting to api.github.com") }, /couldn't look at o\/r: error connecting/);
  stops(repo({ push: false }), /write access/); stops(repo({ archived: true }), /archived/);
  stops({ "GET contents": () => no("gh: Server Error (HTTP 502)") }, /HTTP 502/, "o/r");
  stops({ "GET user": () => "X-Oauth-Scopes: gist, repo\r\n\r\n{}" }, /gh auth refresh -h github\.com -s workflow/); stops({ "GET git/ref/heads/main": () => no("gh: Git Repository is empty. (HTTP 409)") }, /no commits yet/);
});

test("setup leaves an existing setup alone", () => {
  const there = hub({ "GET contents": () => "sha" }), open = hub({ "GET pulls": () => "https://github.com/o/r/pull/3" });
  assert.deepEqual(setUp("o/r", plain, there.api), { url: "https://github.com/o/r/blob/main/.github/workflows/tranche.yml", isNew: false }); assert.deepEqual(setUp("o/r", plain, open.api), { url: "https://github.com/o/r/pull/3", isNew: false });
  assert.deepEqual([...there.did(), ...open.did()], []);
});

test("setup cleans up its own branch, and never someone else's", () => {
  const taken = hub({ "POST git/refs": () => no("gh: Reference already exists (HTTP 422)") }); assert.throws(() => setUp("o/r", plain, taken.api), /already has a branch called add-tranche/); assert.deepEqual(taken.did(), ["POST git/refs"]);
  const file = hub({ "PUT contents": () => no("gh: Not Found (HTTP 404)") }); assert.throws(() => setUp("o/r", plain, file.api), /nothing was changed/); assert.equal(file.did().at(-1), "DELETE git/refs/heads/add-tranche");
  const pr = hub({ "POST pulls": () => no("gh: Validation Failed (HTTP 422)") }); assert.throws(() => setUp("o/r", plain, pr.api), /compare\/main\.\.\.add-tranche/);
  // A token that doesn't list its scopes is given the chance.
  assert.equal(setUp("o/r", plain, hub({ "GET user": () => "HTTP/2.0 200 OK\r\n\r\n{}" }).api).isNew, true);
});
