import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, test } from "node:test";
import { gapFinder, prepare, reliesOn } from "../src/langs.ts";

type Files = Record<string, string | null>;
/** Files as [before, after] the PR. `extra` files are not part of it. `build` must fail exactly when the check finds a gap. */
type Project = { files: Record<string, [string | null, string | null]>; extra?: Record<string, string>; needs: string; build: string };

const PROJECTS: Record<string, Project> = {
  Go: {
    needs: "go version", build: "go vet ./...",
    extra: { "go.mod": "module example.com/app\n\ngo 1.21\n", "lib/keep.go": "package lib\n\nfunc Keep() string { return \"Twice Limit\" }\n" },
    files: {
      "lib/math.go": ["package lib\n\nfunc Old(n int) int { return n }\n", "package lib\n\nconst Limit = 3\n\ntype Box struct{ Width int }\n\nfunc (b Box) Area() int { return b.Width * Limit }\n\nfunc Twice(n int) int { return n * 2 }\n"],
      "main.go": ["package main\n\nimport (\n\t\"fmt\"\n\n\t\"example.com/app/lib\"\n)\n\nfunc main() {\n\tlimit := lib.Keep() // Twice\n\tfmt.Println(limit, lib.Old(1))\n}\n", "package main\n\nimport (\n\t\"fmt\"\n\t\"strings\"\n\n\t\"example.com/app/lib\"\n)\n\nfunc main() {\n\tb := lib.Box{Width: lib.Twice(2)}\n\tfmt.Println(strings.ToUpper(helper()), b.Area())\n}\n"],
      "helper.go": [null, "package main\n\nfunc helper() string { return \"x\" }\n"],
      "helper_test.go": [null, "package main\n\nimport \"testing\"\n\nfunc TestHelper(t *testing.T) {\n\tif helper() != \"x\" {\n\t\tt.Fatal(\"no\")\n\t}\n}\n"],
    },
  },
  Rust: {
    needs: "rustc --version", build: "rustc --edition 2021 --crate-type lib -A warnings --emit metadata -o out.rmeta src/lib.rs",
    extra: { "src/keep.rs": "pub fn keep() -> u8 { 1 }\n" },
    files: {
      "src/lib.rs": ["mod keep;\nmod shape;\nmod user;\n", "mod keep;\nmod shape;\nmod user;\nmod extra;\n"],
      "src/extra.rs": [null, "pub fn bonus() -> u8 { crate::keep::keep() }\n"],
      "src/shape.rs": ["pub fn old() -> u8 { 1 }\n", "pub const LIMIT: u8 = 3;\npub struct Square { pub width: u8 }\nimpl Square {\n    pub fn make(width: u8) -> Self { Self { width } }\n    pub fn area(&self) -> u8 { self.width * LIMIT }\n}\npub enum Kind { Flat, Round }\n"],
      "src/user.rs": ["use crate::shape::old;\npub fn run() -> u8 { let area = old(); area }\n", "use crate::shape::{Kind, Square};\npub fn run() -> u8 {\n    let k = Kind::Flat;\n    match k { Kind::Flat => Square::make(2).area(), Kind::Round => 0 }\n}\n"],
    },
  },
  Java: {
    needs: "javac -version", build: "javac -d out $(find . -name '*.java')",
    extra: { "app/Keep.java": "package app;\npublic class Keep { public static int keep() { return 1; } }\n" },
    files: {
      "lib/Shape.java": [null, "package lib;\npublic class Shape {\n  public static final int LIMIT = 3;\n  private final int width;\n  public Shape(int width) { this.width = width; }\n  public int area() { return width * LIMIT; }\n}\n"],
      "lib/Extra.java": [null, "package lib;\npublic class Extra { public static int more() { return 1; } }\n"],
      "app/Star.java": ["package app;\nclass Star { }\n", "package app;\nimport java.util.*;\nimport lib.*;\nclass Star { List<String> x; int y = Extra.more(); }\n"],
      "app/Mode.java": ["package app;\nenum Mode { OLD }\n", "package app;\nenum Mode { FAST, SLOW }\n"],
      "app/Main.java": ["package app;\npublic class Main { static Mode go() { int area = Keep.keep(); return Mode.OLD; } }\n", "package app;\nimport lib.Shape;\npublic class Main {\n  static Mode go() { Shape s = new Shape(2); return s.area() > Shape.LIMIT ? Mode.FAST : Mode.SLOW; }\n}\n"],
    },
  },
  "C#": {
    needs: "dotnet --version", build: "dotnet build --nologo -v q",
    extra: { "app.csproj": "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net$(BundledNETCoreAppTargetFrameworkVersion)</TargetFramework></PropertyGroup></Project>\n", "Keep.cs": "namespace App;\npublic static class Keep { public static int Value() => 1; }\n" },
    files: {
      "Shape.cs": [null, "namespace App;\npublic class Shape {\n  public const int Limit = 3;\n  public int Width { get; set; }\n  public int Area() { return Width * Limit; }\n}\n"],
      "Mode.cs": ["namespace App;\npublic enum Mode { Old }\n", "namespace App;\npublic enum Mode { Fast, Slow }\n"],
      "Main.cs": ["namespace App;\npublic class Runner { public Mode Go() { int area = Keep.Value(); return Mode.Old; } }\n", "using System.Linq;\nnamespace App;\npublic class Runner {\n  public Mode Go() { var s = new Shape { Width = 2 }; return s.Area() > Shape.Limit ? Mode.Fast : Mode.Slow; }\n}\n"],
    },
  },
  "C++": {
    needs: "c++ --version", build: "c++ -std=c++17 -fsyntax-only src/*.cpp",
    extra: { "src/keep.h": "#pragma once\ninline int keep() { return 1; }\n" },
    files: {
      "src/shape.h": [null, "#pragma once\n#define LIMIT 3\nstruct Shape {\n  int width;\n  int area() const;\n};\nint twice(int n);\nenum class Kind { Flat, Round };\n"],
      "src/shape.cpp": [null, "#include \"shape.h\"\nint Shape::area() const { return width * LIMIT; }\nint twice(int n) { return n * 2; }\n"],
      "src/old.h": ["#pragma once\nint old(int n);\n", null],
      "src/main.cpp": ["#include \"keep.h\"\n#include \"old.h\"\nint main() { int area = keep(); return old(area); }\n", "#include <vector>\n#include \"shape.h\"\nint main() {\n  Shape s{twice(2)};\n  std::vector<int> v{s.area()};\n  Kind k = Kind::Flat;\n  return k == Kind::Round ? v[0] : s.width;\n}\n"],
    },
  },
  PHP: {
    needs: "php --version", build: "php main.php && php full.php",
    extra: { "load.php": "<?php\nspl_autoload_register(function ($c) { $f = str_replace('\\\\', '/', $c) . '.php'; if (is_file($f)) require $f; });\n" },
    files: {
      "Lib/Shape.php": [null, "<?php\nnamespace Lib;\nclass Shape {\n  const LIMIT = 3;\n  public function __construct(public int $width) {}\n  public function area(): int { return $this->width * self::LIMIT; }\n  public static function make(int $w): self { return new self($w); }\n}\n"],
      "Lib/Mode.php": ["<?php\nnamespace Lib;\nclass Mode { const OLD = 1; }\n", "<?php\nnamespace Lib;\nclass Mode { const FAST = 2; }\n"],
      "full.php": ["<?php\nnamespace App;\nrequire_once 'load.php';\n\\strlen('a');\n", "<?php\nnamespace App;\nrequire_once 'load.php';\necho (new \\Lib\\Shape(2))->area(), \\strlen('a');\n"],
      "main.php": ["<?php\nrequire 'load.php';\nuse Lib\\Mode;\n$area = Mode::OLD;\necho strtoupper('area');\n", "<?php\nrequire 'load.php';\nuse Lib\\{Mode, Shape};\n$s = Shape::make(2);\necho $s->area() + Shape::LIMIT + Mode::FAST;\n"],
    },
  },
  Ruby: {
    needs: "ruby --version", build: "ruby main.rb",
    extra: { "keep.rb": "module App\n  class Keep\n    def self.value; 1; end\n  end\nend\n" },
    files: {
      "shape.rb": [null, "module App\n  class Shape\n    LIMIT = 3\n    attr_reader :width\n    def initialize(width)\n      @width = width\n    end\n\n    def area\n      width * LIMIT\n    end\n  end\nend\n"],
      "mode.rb": ["def old_mode\n  1\nend\n", "def fast_mode\n  2\nend\n"],
      "main.rb": ["require_relative 'keep'\nrequire_relative 'mode'\narea = App::Keep.value\nputs area + old_mode\n", "require_relative 'keep'\nrequire_relative 'mode'\nrequire_relative 'shape'\ns = App::Shape.new(2)\nputs s.area + App::Shape::LIMIT + fast_mode + [1].first\n"],
    },
  },
};

before(() => prepare(["a.go", "a.rs", "a.java", "a.cs", "a.cpp", "a.php", "a.rb"]));
const has = (cmd: string) => spawnSync(cmd, { shell: true, stdio: "ignore" }).status === 0;

for (const [name, p] of Object.entries(PROJECTS)) test(`${name}: the check agrees with the real compiler on every mix of old and new files`, async (t) => {
  const paths = Object.keys(p.files), side = (i: 0 | 1) => new Map(paths.map((f) => [f, p.files[f][i]]));
  const find = gapFinder(side(0), side(1)), real = (!process.env.CI || !!process.env.TRANCHE_ALL_LANGS) && has(p.needs);
  // The CI job for languages has every toolchain, so a missing one is a mistake and not a reason to skip.
  assert.ok(real || !process.env.TRANCHE_ALL_LANGS, `${name} isn't installed`);
  if (!real) t.diagnostic(`${name} wasn't compiled here, so only the check itself ran`);
  assert.deepEqual([...find(side(0))], []); assert.deepEqual([...find(side(1))], []);
  let broken = 0;
  for (let mix = 0; mix < 2 ** paths.length; mix++) {
    const state = new Map(paths.map((f, i) => [f, p.files[f][(mix >> i) & 1]])), gaps = [...find(state)];
    if (gaps.length) broken++;
    if (!real) continue;
    const dir = mkdtempSync(join(tmpdir(), "langs-"));
    try {
      for (const [f, s] of [...Object.entries(p.extra ?? {}), ...state]) if (s !== null) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), s); }
      const r = spawnSync(p.build, { cwd: dir, shell: true, encoding: "utf8" });
      assert.equal(r.status === 0, !gaps.length, `new: ${paths.filter((_, i) => (mix >> i) & 1).join(", ") || "nothing"}\nfound: ${gaps.join("; ") || "nothing"}\ncompiler: ${(r.stdout + r.stderr).slice(0, 1500)}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  assert.ok(broken >= 2, "the project should have mixes that can't work");
});

test("an approved piece is linked to the files whose code it names", () => {
  const go: Files = { "a/a.go": "package a\n\nfunc F() int { return G() }\n", "a/g.go": "package a\n\nfunc G() int { return 1 }\n", "b/b.go": "package b\n\nfunc G() int { return 2 }\n" };
  assert.deepEqual(reliesOn("a/a.go", ["a/g.go", "b/b.go"], new Map(Object.entries(go))), ["a/g.go"]);
  const java: Files = { "x/A.java": "package x;\nimport y.B;\nclass A { int m(B b) { return b.size(); } }\n", "y/B.java": "package y;\npublic class B { public int size() { return 1; } }\n", "y/C.java": "package y;\npublic class C { public int size() { return 1; } }\n" };
  assert.deepEqual(reliesOn("x/A.java", ["y/B.java", "y/C.java"], new Map(Object.entries(java))), ["y/B.java"]);
  const cpp: Files = { "s/a.cpp": "#include \"b.h\"\nint x;\n", "s/b.h": "int y;\n", "s/c.h": "int z;\n" };
  assert.deepEqual(reliesOn("s/a.cpp", ["s/b.h", "s/c.h"], new Map(Object.entries(cpp))), ["s/b.h"]);
});

test("a type placeholder like T isn't code from another file", () => {
  const no = (a: string, src: string, b: string, other: string) => assert.deepEqual(reliesOn(a, [b], new Map([[a, src], [b, other]])), [], a);
  no("a.h", "template <typename T>\nstruct box { T x; };\ntemplate <typename T> T id(T v);\n", "b.cpp", "struct T { int q; };\n");
  no("a.cs", "class Box<T> { T x; T Go(T v) => v; }", "b.cs", "class T {}"); no("a.java", "class Box<T> { T x; T go(T v) { return v; } }", "b.java", "class T {}");
  no("a.go", "package p\ntype Box[T any] struct { x T }\nfunc Id[T any](v T) T { return v }\n", "b.go", "package p\ntype T struct{}\n");
});
