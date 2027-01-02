import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "../src/git.ts";
import { linker, named } from "../src/links.ts";
import { change, type Files } from "./helper.ts";

const SELECT = "export const pick = 1;\nexport default 2;\n";
/** What the first file relies on when `changed` files change. */
const follow = (files: Files, changed: string[], from = Object.keys(files)[0]) => { const c = change({}, files); return linker(c.repo, c.head)([from], changed); };
const hits = (name: string, files: Files, changed = "ui/select.ts") => assert.deepEqual([...follow(files, [changed]).used.keys()], [changed], name);
const misses = (name: string, files: Files, changed = "ui/select.ts") => assert.deepEqual(follow(files, [changed]), { used: new Map(), unsure: [] }, name);
const alias = `{ // comments are allowed\n "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"], "ui-kit": ["ui/index.ts"] } } }`;

test("a change behind an index file is seen, however it's passed along", () => {
  const via = (index: string, use = `import { pick } from "./ui";`, more: Files = {}) => ({ "a.ts": use, "ui/index.ts": index, "ui/select.ts": SELECT, "ui/other.ts": "export const other = 1;\n", ...more });
  hits("named", via(`export { pick } from "./select";`));
  hits("in an object", via(`import { pick } from "./select";\nexport const api = { pick };`, `import { api } from "./ui";`));
  hits("in a default object", via(`import { pick } from "./select";\nexport default { nested: { pick } } as const;`, `import api from "./ui";`));
  hits("in a named object", via(`import { pick } from "./select";\nconst api = { pick };\nexport { api };`, `import { api } from "./ui";`));
  hits("star", via(`export * from "./select";`));
  hits("renamed", via(`export { default as pick } from "./select.js";`));
  hits("import, then export", via(`import { pick as p } from "./select";\nexport { p as pick };`));
  hits("default", via(`import S from "./select";\nexport default S;`, `import UI from "./ui";`));
  hits("namespace", via(`export * as pick from "./select";`));
  hits("wrapped", via(`import { pick as p } from "./select";\nexport const pick = memo(p);`));
  hits("by property", via(`import * as s from "./select";\nexport const pick = s.pick;`));
  hits("merged into an object", via(`import { pick } from "./select";\nexport const api = Object.assign({}, { pick });`, `import { api } from "./ui";`));
  hits("CommonJS, by property", { "a.js": `const { pick } = require("./ui");`, "ui/index.js": `const s = require("./select");\nexports.pick = s.pick;`, "ui/select.js": "exports.pick = 1;" }, "ui/select.js");
  hits("CommonJS, in an object", { "a.js": `const { pick } = require("./ui");`, "ui/index.js": `const s = require("./select");\nmodule.exports = { pick: s.pick, other() {} };`, "ui/select.js": "exports.pick = 1;" }, "ui/select.js");
  misses("only used inside a function", via(`import { pick } from "./select";\nexport const run = () => 1;\nconst x = pick;`, `import { run } from "./ui";`));
  hits("lazy", via(`export const pick = lazy(() => import("./select"));`));
  hits("two index files", via(`export * from "./more";`, undefined, { "ui/more/index.ts": `export * from "../select";` }));
  hits("a loop", via(`export * from "./more";`, undefined, { "ui/more.ts": `export * from "./index";\nexport * from "./select";` }));
  hits("everything", via(`export { pick } from "./select";`, `import * as ui from "./ui";`));
  hits("CommonJS", via("", `const { pick } = require("./lib");`, { "lib.js": `const { pick } = require("./ui/select");\nmodule.exports = { pick };` }));
  assert.equal(follow(via(`export * from "./select";`), ["ui/select.ts"]).used.get("ui/select.ts"), "ui/index.ts");
  misses("another name", via(`export { pick } from "./select";\nexport { other } from "./other";`, `import { other } from "./ui";`));
  misses("used inside, not passed along", via(`import p from "./select";\nexport const pick = p + 1;`));
});

test("other ways to load a file count too", () => {
  for (const use of [`await import("./ui/select")`, `require("./ui/select")`, `import "./ui/select"`, `import s = require("./ui/select");`, `type T = typeof import("./ui/select")`, `vi.mock("./ui/select")`, `new Worker(new URL("./ui/select.ts", import.meta.url))`, `import(built ? "./dist/x" : "./ui/select")`, "import(`./ui/${name}`)", `import("./ui/" + name)`, `import.meta.glob("./ui/*.ts")`]) hits(use, { "a.ts": use, "ui/select.ts": SELECT });
  hits("a Vue page", { "a.vue": `<template><p/></template>\n<script setup lang="ts">\nimport { pick } from "./ui/select";\n</script>`, "ui/select.ts": SELECT });
  hits("a stylesheet", { "a.ts": `import "./a.css";`, "a.css": "p {}" }, "a.css");
  misses("text that isn't a path", { "a.ts": `const x = "ui/select", y = "#fff", z = "@/nothing";`, "ui/select.ts": SELECT });
});

test("shortcut paths and workspace packages are followed", () => {
  const files = (use: string, more: Files = {}) => ({ "app/a.ts": use, "ui/select.ts": SELECT, "ui/index.ts": `export * from "./select";`, ...more });
  hits("@/", files(`import { pick } from "@/ui/select";`, { "tsconfig.json": alias }));
  hits("@/ and an index file", files(`import { pick } from "@/ui";`, { "tsconfig.json": alias }));
  hits("a whole name", files(`import { pick } from "ui-kit";`, { "tsconfig.json": alias }));
  hits("baseUrl", files(`import { pick } from "ui/select";`, { "tsconfig.json": alias }));
  hits("no config", files(`import { pick } from "@/ui/select";`));
  const pkg = (json: string) => ({ "app/a.ts": `import { pick } from "@acme/ui";`, "app/package.json": `{"dependencies":{"@acme/ui":"workspace:*"}}`, "packages/ui/package.json": json, "packages/ui/src/index.ts": `export * from "./select";`, "packages/ui/src/select.ts": SELECT });
  hits("built package", pkg(`{"name":"@acme/ui","main":"dist/index.js"}`), "packages/ui/src/select.ts");
  hits("exports", pkg(`{"name":"@acme/ui","exports":{".":{"import":"./src/index.ts"}}}`), "packages/ui/src/select.ts");
  misses("an outside package with a similar path", { "a.ts": `import x from "next/router";`, "package.json": `{"dependencies":{"next":"1"}}`, "src/router.ts": SELECT }, "src/router.ts");
});

test("a link that can't be followed is said, not hidden", () => {
  const unsure = (files: Files, changed = "b.ts") => follow({ ...files, "b.ts": "1", "notes.md": "x" }, [changed]).unsure;
  assert.match(unsure({ "a.ts": "import(name)" })[0], /`a\.ts` loads code by a name that's only known when it runs/);
  assert.match(unsure({ "a.ts": `import x from "@/missing";` })[0], /`@\/missing`, which couldn't be traced/);
  assert.deepEqual(unsure({ "a.ts": "import(name)" }, "notes.md"), [], "only code can matter");
  assert.deepEqual(unsure({ "a.ts": `import x from "@/generated";`, "tsconfig.json": alias }), [], "the config says where it is, and it isn't in the repository");
  assert.match(follow({ "a.py": "import importlib\nimportlib.import_module(name)\n", "b.py": "x = 1\n" }, ["b.py"]).unsure[0], /only known when it runs/);
  assert.match(follow({ "a.py": "def (:\n", "b.py": "x = 1\n" }, ["b.py"]).unsure[0], /couldn't be read/);
});

test("Python packages that pass things along are followed", () => {
  const files = (use: string, init: string) => ({ "app.py": use, "ui/__init__.py": init, "ui/select.py": "pick = 1\n", "ui/other.py": "other = 1\n" });
  hits("named", files("from ui import pick\n", "from .select import pick\n"), "ui/select.py");
  hits("star", files("from ui import pick\n", "from .select import *\n"), "ui/select.py");
  hits("whole package", files("import ui\nui.pick\n", "from .select import pick\n"), "ui/select.py");
  hits("by name", files("import importlib\nimportlib.import_module('ui.select')\n", ""), "ui/select.py");
  misses("another name", files("from ui import other\n", "from .select import pick\nfrom .other import other\n"), "ui/select.py");
});

test("a Python name only counts as the project's own where it could be", () => {
  const pkg = { "app/__init__.py": "", "app/core/__init__.py": "" }, core = (n: string) => ({ ...pkg, [`app/core/${n}.py`]: "A = 1\n" });
  misses("Python's own module", { "app/a.py": "import logging\n", ...core("logging") }, "app/core/logging.py");
  misses("Python's own module, and a folder that isn't a package", { "app/a.py": "import logging\n", "tools/x/logging.py": "A = 1\n" }, "tools/x/logging.py");
  misses("a package from outside", { "app/a.py": "import redis\n", ...core("redis") }, "app/core/redis.py");
  hits("next to it", { "app/core/a.py": "import helper\n", ...core("helper") }, "app/core/helper.py");
  hits("by its full path", { "x/a.py": "from app.core.redis import A\n", ...core("redis") }, "app/core/redis.py");
  hits("swapped out in a test", { "t/test_a.py": "@patch('app.core.mail.send')\ndef test(): pass\n", ...core("mail") }, "app/core/mail.py");
  const lazy = follow({ "x/a.py": "from app import f\n", "app/__init__.py": "def __getattr__(name): return load(name)\nknown = 1\n", "app/b.py": "def f(): pass\n" }, ["app/b.py"]); assert.match(lazy.unsure.join(), /gets `f` from `app\/__init__\.py`/);
  misses("a name that's really there", { "x/a.py": "from app import known\n", "app/__init__.py": "def __getattr__(name): return load(name)\nknown = 1\n", "app/b.py": "def f(): pass\n" }, "app/b.py");
});

test("a deleted file and an odd file name are handled", () => {
  const c = change({}, { "a.ts": `import "./gone"; import "./caf\u00e9 bar";`, "caf\u00e9 bar.ts": "1" }), name = Buffer.from("caf\u00e9 bar.ts").toString("latin1");
  assert.deepEqual([...linker(c.repo, c.head)(["a.ts"], ["gone.ts", name]).used.keys()].sort(), [name, "gone.ts"].sort());
});

test("a file named by its path counts as used, in any language", () => {
  const uses = (path: string, src: string, other: string) => named(path, src, [other]).length === 1;
  assert.ok(uses("app/Make.php", "<?php\n$this->path('/stubs/view.inline.stub');", "app/stubs/view.inline.stub"));
  assert.ok(uses("snap/build.yaml", "command: snap/launch\n", "snap/launch")); assert.ok(uses("a/x.rb", `load "helper.data"`, "a/helper.data"));
  assert.ok(!uses("app/Make.php", "<?php\n$this->path('/stubs/view.stub');", "app/stubs/view.inline.stub")); assert.ok(!uses("a.sh", "run stubs/view.stub.bak", "stubs/view.stub"), "a longer name is another file");
  assert.ok(!uses("a/x.rb", `load "helper.data"`, "b/helper.data"), "same name in another folder"); assert.ok(!uses("docs/a.md", "see src/a.go", "src/a.go"), "documents only mention it");
  assert.ok(!uses("eslint.config.js", `export default [{ ignores: ["src/data.js"] }];`, "src/data.js"), "a linter only skips it");
  assert.ok(uses("package.json", `{ "scripts": { "x": "node scripts/x.js" } }`, "scripts/x.js")); assert.ok(!uses("package.json", `{ "exports": "./src/index.js" }`, "src/index.js"), "publishing isn't using");
  assert.ok(!uses("a.go", "package a\n// see src/b.go\n", "src/b.go"), "comments only mention it");
});

test("a build tool's own kind of import is followed by its path", () => {
  const at = (use: string) => ({ "src/a.ts": `import x from "${use}";`, "templates/jobs/select.ts": SELECT });
  hits("path after a colon", at("worker:jobs/select"), "templates/jobs/select.ts"); hits("relative", at("raw:../templates/jobs/select"), "templates/jobs/select.ts");
  misses("a plugin's own module", at("astro:content"), "templates/jobs/select.ts");
  for (const outside of ["node:fs/promises", "cloudflare:workers", "npm:left/pad"]) misses(outside, at(outside), "templates/jobs/select.ts");
  assert.equal(follow(at("worker:gone/thing"), ["templates/jobs/select.ts"]).unsure.length, 1, "a path that leads nowhere is said to be unsure");
});

test("imports are followed through symbolic links", () => {
  const c = change({}, { "a.ts": `import { pick } from "./lib/select";`, "b.ts": `import { pick } from "./one";`, "ui/select.ts": SELECT }), link = (to: string) => git(c.repo, ["hash-object", "-w", "--stdin"], to).trim();
  git(c.repo, ["read-tree", c.head]); for (const [p, to] of [["lib", "ui"], ["one.ts", "ui/select.ts"]]) git(c.repo, ["update-index", "--add", "--cacheinfo", `120000,${link(to)},${p}`]);
  const follow = linker(c.repo, git(c.repo, ["commit-tree", git(c.repo, ["write-tree"]).trim(), "-m", "x"]).trim());
  for (const p of ["a.ts", "b.ts"]) assert.deepEqual([...follow([p], ["ui/select.ts"]).used.keys()], ["ui/select.ts"], p);
});

test("index files that hand things on in other ways are looked through", () => {
  const at = (index: string, use = `const { pay } = require("./lib");`) => ({ "a.js": use, "lib/index.js": index, "lib/pay.js": "exports.pay = 1;" });
  for (const [name, index] of Object.entries({
    assign: `Object.assign(exports, require("./pay"));`, "assign with a name": `const p = require("./pay");\nObject.assign(module.exports, p);`, exportStar: `const tslib = require("tslib");\ntslib.__exportStar(require("./pay"), exports);`,
    getter: `Object.defineProperty(exports, "pay", { enumerable: true, get: () => require("./pay").pay });`, "what TypeScript writes": `var pay_1 = require("./pay");\nObject.defineProperty(exports, "pay", { enumerable: true, get: function () { return pay_1.pay; } });`,
    "taken apart": `import { api } from "./pay";\nexport const { pay } = api;`,
  })) hits(name, at(index), "lib/pay.js");
  misses("another name", at(`var pay_1 = require("./pay");\nObject.defineProperty(exports, "other", { get: function () { return pay_1.pay; } });`, `import { pay } from "./lib";`), "lib/pay.js");
});

test("a folder's package.json, a shared config elsewhere and a bare @name say where an import goes", () => {
  hits("main", { "a.js": `require("./lib");`, "lib/package.json": `{"main":"./main.js"}`, "lib/main.js": "1" }, "lib/main.js");
  const shared = { "src/a.ts": `import { x } from "$core";`, "src/core/index.ts": SELECT, "tsconfig.json": `{"extends":"./config/base"}` };
  hits("extends", { ...shared, "config/base.json": `{"compilerOptions":{"baseUrl":"..","paths":{"$core":["src/core/index.ts"]}}}` }, "src/core/index.ts");
  assert.doesNotThrow(() => follow({ ...shared, "config/base.json": `{"extends":"../tsconfig.json"}` }, ["src/core/index.ts"]), "two that extend each other");
  hits("@name", { "src/a.js": `import { x } from "@core";`, "src/core/index.js": "1" }, "src/core/index.js");
  assert.equal(follow({ "src/a.js": `import { x } from "@core";`, "src/other.js": "1" }, ["src/other.js"]).unsure.length, 1); assert.equal(follow({ "src/a.js": `const x = "@core";`, "src/other.js": "1" }, ["src/other.js"]).unsure.length, 0, "only text"); misses("text with the name of a file", { "src/a.js": `const x = "@core";`, "src/core/index.js": "1" }, "src/core/index.js");
  hits("import_module by another name", { "a.py": "from importlib import import_module as load\nload('app.pay')\n", "app/__init__.py": "", "app/pay.py": "x = 1\n" }, "app/pay.py");
});

test("a style sheet can load several others, with or without quotes", () => {
  const uses = (path: string, src: string, other: string) => named(path, src, [other]).length === 1;
  assert.ok(uses("css/main.scss", "@import 'vars', 'mix';", "css/_mix.scss")); assert.ok(uses("css/main.scss", "@import 'vars',\n  'mix';", "css/_mix.scss")); assert.ok(uses("css/main.css", "@import url(base.css);", "css/base.css")); assert.ok(uses("css/main.sass", "@import vars, mix\n.a\n  color: red", "css/_mix.sass"));
  assert.ok(!uses("css/main.scss", "@use 'vars' with ($x: 'mix');", "css/_mix.scss")); assert.ok(!uses("css/main.scss", "@import 'vars';\n.a { content: 'mix'; }", "css/_mix.scss"));
});

test("more ways to hand something on are looked through", () => {
  const T = (index: string, use: string, more: Files = {}): Files => ({ "a.ts": use, "ui/index.ts": index, "ui/select.ts": SELECT, ...more }), I = `import { pick } from "./select";\n`;
  hits("a constant in between", T(`${I}const Table = memo(pick);\nexport default Table;`, `import T from "./ui";`)); hits("an array", T(`${I}export const rules = [pick];`, `import { rules } from "./ui";`));
  hits("a choice", T(`${I}export const x = on ? pick : null;`, `import { x } from "./ui";`)); hits("a static part", T(`${I}export class Api { static pick = pick }`, `import { Api } from "./ui";`));
  hits("added later", T(`${I}export const Table = Root;\nTable.Row = pick;`, `import { Table } from "./ui";`)); hits("a type", T(`import { P } from "./select";\nexport type Q = P;`, `import { Q } from "./ui";`));
  const C = { "a.mjs": `import ui from "./ui.js";`, "sel.js": "exports.pick = 1;" };
  hits("a default import of CommonJS", { ...C, "ui.js": `const { pick } = require("./sel");\nmodule.exports = { pick };` }, "sel.js"); hits("part of a require", { ...C, "ui.js": `const pick = require("./sel").pick;\nmodule.exports = { pick };` }, "sel.js");
  hits("a glob from the top", { "src/a.ts": `import.meta.glob("/src/pages/*.ts");`, "src/pages/b.ts": "1;" }, "src/pages/b.ts");
});

test("a workspace package counts wherever it is, and under another name", () => {
  const at = (dir: string, dep: string, name = "@acme/kit") => ({ "app/a.ts": `import { pick } from "${name}";`, "app/package.json": JSON.stringify({ name: "app", dependencies: { [name]: dep } }), [`${dir}/package.json`]: `{"name":"@acme/kit","main":"src/index.ts"}`, [`${dir}/src/index.ts`]: SELECT });
  for (const dir of ["packages/kit", "packages/templates", "examples/kit"]) hits(dir, at(dir, "workspace:*"), `${dir}/src/index.ts`);
  hits("file:", at("packages/ui", "file:../packages/ui", "shared"), "packages/ui/src/index.ts"); hits("workspace alias", at("packages/ui", "workspace:@acme/kit@*", "ui"), "packages/ui/src/index.ts");
  misses("a made-up package for a test", at("test/fixtures/kit", "^4.0.0"), "test/fixtures/kit/src/index.ts");
  const loop = { "a.ts": `import "@/b";`, "b.ts": "1;", "tsconfig.json": `{"extends":[${Array(8).fill(`"./tsconfig.json"`).join()}],"compilerOptions":{"paths":{"@/*":["./*"]}}}` }, start = performance.now(); hits("a config that extends itself", loop, "b.ts"); assert.ok(performance.now() - start < 5000);
});

test("Python star imports are followed all the way, and so are other names", () => {
  hits("star of star", { "proj/a.py": "from .base import *\n", "proj/__init__.py": "", "proj/base.py": "from .common import *\n", "proj/common.py": "DEBUG = 1\n" }, "proj/common.py");
  hits("import_module with a package", { "app/a.py": "from importlib import import_module\nm = import_module('.pay', 'plugins')\n", "plugins/__init__.py": "", "plugins/pay.py": "x = 1\n" }, "plugins/pay.py");
  hits("another name", { "a.py": "from pkg import go\n", "pkg/__init__.py": "from .pay import pay\ngo = pay\n", "pkg/pay.py": "def pay(): pass\n" }, "pkg/pay.py");
});
