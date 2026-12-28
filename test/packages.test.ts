import assert from "node:assert/strict";
import { test } from "node:test";
import { importsMoved, movedPackages } from "../src/packages.ts";

test("a version change is seen in every kind of package list", () => {
  const moved = (path: string, text: (v: string) => string, want: string[]) => { assert.deepEqual(movedPackages(path, text("1.0.0"), text("2.0.0")), want, path); assert.deepEqual(movedPackages(path, text("1.0.0"), text("1.0.0")), []); };
  moved("package.json", (v) => `{"name":"x","version":"${v}","dependencies":{"@a/b":"^${v}","c":"1"}}`, ["@a/b"]);
  moved("web/package-lock.json", (v) => `{"packages":{"":{"version":"${v}"},"node_modules/a":{"version":"${v}"},"node_modules/b/node_modules/c":{"version":"${v}"}}}`, ["a"]);
  moved("pnpm-lock.yaml", (v) => `importers:\n\n  .:\n    dependencies:\n      '@a/b':\n        specifier: ^1\n        version: ${v}(react@18.0.0)\n      c:\n        specifier: ^1\n        version: 1.1.1\n`, ["@a/b"]);
  moved("pnpm-workspace.yaml", (v) => `packages:\n  - x\ncatalog:\n  "@a/b": ^${v}\n`, ["@a/b"]);
  moved("yarn.lock", (v) => `"@a/b@^1", "@a/b@^1.1":\n  version "${v}"\n\nc@^1:\n  version "3.0.0"\n`, ["@a/b"]);
  moved("bun.lock", (v) => `{\n  "packages": {\n    "a": ["a@${v}", "", {}, "x"],\n  }\n}`, ["a"]);
  moved("requirements-dev.txt", (v) => `# x\nPyYAML[extra]==${v}\nb==1\n`, ["PyYAML"]);
  moved("pyproject.toml", (v) => `[project]\ndependencies = ["httpx>=${v}", "b>1"]\n`, ["httpx"]);
  moved("uv.lock", (v) => `[[package]]\nname = "httpx"\nversion = "${v}"\n`, ["httpx"]);
  moved("go.mod", (v) => `module x\n\nrequire (\n\tgithub.com/a/b v${v}\n\tgolang.org/x/net v0.1.0 // indirect\n)\n`, ["github.com/a/b"]);
  moved("Cargo.toml", (v) => `[dependencies]\nserde-json = { version = "${v}" }\nb = "1"\n`, ["serde-json"]);
  moved("Cargo.lock", (v) => `[[package]]\r\nname = "serde"\r\nversion = "${v}"\r\n`, ["serde"]);
  moved("Gemfile", (v) => `gem "rails", "${v}"\ngem 'b'\n`, ["rails"]);
  moved("Gemfile.lock", (v) => `GEM\n  specs:\n    rails (${v})\n      b (= 1)\n`, ["rails"]);
  assert.deepEqual(movedPackages("package.json", "{ broken", "{}"), []); assert.deepEqual(movedPackages("package.json", null, "{}"), []);
});

test("only files that import the package, below the list, count", () => {
  const uses = (path: string, src: string, list: string, name: string) => importsMoved(path, src, list, [name]).length === 1;
  for (const src of [`import x from "a-b";`, `import "a-b/style.css";`, `const x = require('a-b')`, `await import("a-b/x")`, `import {\n x\n} from 'a-b'`]) assert.ok(uses("src/x.ts", src, "package.json", "a-b"), src);
  assert.ok(!uses("src/x.ts", `import x from "a-bc";`, "package.json", "a-b")); assert.ok(!uses("src/x.ts", `const s = "a-b";`, "package.json", "a-b"));
  assert.ok(!uses("api/x.ts", `import x from "a-b";`, "web/package.json", "a-b"), "another project's list"); assert.ok(!uses("x.py", "import a", "package.json", "a"));
  assert.ok(uses("x.py", "import os, typing_extensions as t", "uv.lock", "Typing-Extensions")); assert.ok(uses("x.py", "from httpx.x import y", "uv.lock", "httpx")); assert.ok(!uses("x.py", "import httpx2", "uv.lock", "httpx"));
  assert.ok(uses("x.go", `import (\n\t"github.com/a/b/c"\n)`, "go.mod", "github.com/a/b")); assert.ok(!uses("x.go", `"github.com/a/bc"`, "go.mod", "github.com/a/b"));
  assert.ok(uses("x.rs", "use serde_json::Value;", "Cargo.lock", "serde-json")); assert.ok(!uses("x.rs", "crate::serde_json::x", "Cargo.lock", "serde-json"));
  assert.ok(uses("x.rb", `require "active_record/base"`, "Gemfile.lock", "active_record"));
});
