import assert from "node:assert/strict";
import { test } from "node:test";
import { importsMoved, isPackageList, movedPackages } from "../src/packages.ts";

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
  moved("Cargo.lock", (v) => `[[package]]\r\nname = "serde"\r\nversion = "${v}"\r\nsource = "registry+https://github.com/rust-lang/crates.io-index"\r\n`, ["serde"]);
  // The project's own version is in there too, and says nothing that its code doesn't.
  moved("Cargo.lock", (v) => `[[package]]\nname = "mine"\nversion = "${v}"\ndependencies = [\n "a",\n]\n\n[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "registry+x"\n`, []);
  moved("uv.lock", (v) => `[[package]]\nname = "mine"\nversion = "${v}"\nsource = { editable = "." }\n\n[[package]]\nname = "a"\nversion = "${v}"\nsource = { registry = "https://pypi.org/simple" }\n`, ["a"]);
  moved("Gemfile", (v) => `gem "rails", "${v}"\ngem 'b'\n`, ["rails"]);
  moved("Gemfile.lock", (v) => `GEM\n  specs:\n    rails (${v})\n      b (= 1)\n`, ["rails"]);
  moved("package.json", (v) => `{"pnpm":{"overrides":{"a>@b/c@^1":"${v}"}},"overrides":{"d":"${v}"}}`, ["d", "@b/c"]);
  moved("package-lock.json", (v) => `{"packages":{"node_modules/a":{"version":"1.0.0","resolved":"git+ssh://git@github.com/x/a.git#${v}"}}}`, ["a"]);
  moved("pyproject.toml", (v) => `[project]\ndependencies = [\n  "requests (>=${v},<9.0)"\n]\n`, ["requests"]);
  moved("go.mod", (v) => `module a\n\nrequire github.com/a/b v1.2.3\n\nreplace github.com/a/b v1.2.3 => github.com/fork/b v${v}\n`, ["github.com/a/b"]);
  moved("requirements/base.txt", (v) => `a==${v}\nb @ git+https://github.com/x/b@${v}\n`, ["a", "b"]);
  moved("Pipfile.lock", (v) => `{"default":{"a":{"version":"==${v}"},"b":{"version":"==1"}}}`, ["a"]);
  moved("setup.py", (v) => `setup(install_requires=["a>=${v}", 'b==1'])`, ["a"]); moved("setup.cfg", (v) => `[options]\ninstall_requires =\n  a==${v}\n  b==1\n`, ["a"]);
  moved("environment.yml", (v) => `dependencies:\n  - conda-forge::a=${v}\n  - pip:\n    - b==${v}\n    - c==1\n`, ["a", "b"]);
  moved("Cargo.toml", (v) => `[dependencies.a]\nversion = "${v}"\nfeatures = ["x"]\n\n[dependencies.b]\nversion = "1"\n`, ["version", "a"]);
  moved("Cargo.lock", (v) => `[[package]]\nname = "a"\nversion = "1.0.0"\nsource = "git+https://github.com/x/a#${v}"\n`, ["a"]);
  moved("Gemfile.lock", (v) => `GIT\n  remote: https://github.com/x/a\n  revision: ${v}\n  specs:\n    a (1.0)\n\n`, ["a"]);
  moved("pom.xml", (v) => `<project><properties><a.version>${v}</a.version></properties><dependencies><dependency><groupId>g.a</groupId><artifactId>a</artifactId><version>\${a.version}</version></dependency><dependency><groupId>g.b</groupId><artifactId>b</artifactId><version>1</version></dependency></dependencies></project>`, ["g.a:a"]);
  moved("app/build.gradle.kts", (v) => `val aVersion = "${v}"\ndependencies {\n  implementation("g.a:a:$aVersion")\n  implementation("g.b:b:1")\n}`, ["g.a:a"]);
  moved("gradle/libs.versions.toml", (v) => `[versions]\na = "${v}"\n\n[libraries]\na = { module = "g.a:a", version.ref = "a" }\nb = "g.b:b:1"\nc = { group = "g.c", name = "c", version = "${v}" }\n`, ["g.a:a", "g.c:c"]);
  moved("A.csproj", (v) => `<Project><ItemGroup><PackageReference Include="A" Version="${v}" /><PackageReference Include="B"><Version>${v}</Version></PackageReference><PackageReference Include="C" Version="1" /></ItemGroup></Project>`, ["A", "B"]);
  moved("composer.lock", (v) => `{"packages":[{"name":"a/a","version":"${v}"},{"name":"b/b","version":"1"}]}`, ["a/a"]);
  assert.deepEqual(["patches/a@1.0.0.patch", "patches/@a+b+1.0.0.patch", "patches/@a__b@1.0.0.patch", ".yarn/patches/a-npm-1.0.0-abc.patch"].map((p) => movedPackages(p, null, "x")[0]), ["a", "@a/b", "@a/b", "a"]); assert.ok(!isPackageList("fixes/a.patch"));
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
  assert.ok(uses("x.rb", "Faraday.get(1)", "Gemfile", "faraday")); assert.ok(uses("x.rb", "WillPaginate::X", "Gemfile", "will_paginate")); assert.ok(!uses("x.rb", "x = faraday", "Gemfile", "faraday"));
  assert.ok(uses("x.py", "import yaml", "requirements/base.txt", "PyYAML"), "a package imported by another name, from a list in its own folder"); assert.ok(!uses("x.py", "import yaml2", "requirements.txt", "PyYAML"));
  assert.ok(uses("x.tsx", `import x from "react"`, "package.json", "@types/react")); assert.ok(uses("x.ts", `import x from "@a/b"`, "package.json", "@types/a__b"));
  const java = (from: string, name: string) => uses("app/src/A.java", `import ${from};`, "gradle/libs.versions.toml", name);
  assert.ok(java("com.google.common.collect.Lists", "com.google.guava:guava")); assert.ok(java("org.junit.Test", "junit:junit")); assert.ok(java("lombok.Data", "org.projectlombok:lombok")); assert.ok(java("com.fasterxml.jackson.databind.ObjectMapper", "com.fasterxml.jackson.core:jackson-databind"));
  assert.ok(!java("org.apache.kafka.X", "org.apache.commons:commons-lang3")); assert.ok(!java("java.util.List", "com.google.guava:guava"));
  assert.ok(uses("x.cs", "using Newtonsoft.Json.Linq;", "Directory.Packages.props", "Newtonsoft.Json")); assert.ok(!uses("x.cs", "using System;", "A.csproj", "Newtonsoft.Json"));
  assert.ok(uses("x.php", "use GuzzleHttp\\Client;", "composer.lock", "guzzlehttp/guzzle")); assert.ok(uses("x.php", "use Symfony\\Component\\HttpFoundation\\Request;", "composer.json", "symfony/http-foundation")); assert.ok(!uses("x.php", "use Symfony\\Component\\HttpFoundation\\Request;", "composer.json", "symfony/console"));
});

test("a package with other contents under the same version number counts as changed", () => {
  const lock = (v: object) => JSON.stringify({ packages: { "node_modules/jose": { version: "4.0.0", ...v } } }), moved = (a: object, b: object) => movedPackages("package-lock.json", lock(a), lock(b)).join();
  const npm = { resolved: "https://registry.npmjs.org/jose.tgz", integrity: "sha512-A" };
  assert.equal(moved(npm, { ...npm, integrity: "sha512-B" }), "jose"); assert.equal(moved(npm, { resolved: "https://evil.example/jose.tgz" }), "jose", "a checksum that was taken out"); assert.equal(moved(npm, { resolved: "https://evil.example/jose.tgz", integrity: "sha1-C" }), "jose");
  assert.equal(moved(npm, { ...npm, resolved: "https://mirror.example/jose.tgz" }), "", "the same contents from another place"); assert.equal(moved({ ...npm, integrity: "sha1-C" }, npm), "", "a better checksum"); assert.equal(moved(npm, npm), "");
});

test("a package list that can't be read isn't taken for one that didn't change", () => {
  const a = `{"dependencies":{"jose":"^4.0.0"}}`, b = `{"dependencies":{"jose":"^5.0.0"}}`;
  for (const bom of ["\uFEFF", "\xEF\xBB\xBF"]) { assert.deepEqual(movedPackages("package.json", bom + a, bom + b), ["jose"]); assert.deepEqual(movedPackages("package.json", a, bom + a), []); }
  assert.deepEqual(movedPackages("package.json", a, "{ oops"), ["jose"]); assert.deepEqual(movedPackages("package.json", "{", "{ oops"), []);
});
