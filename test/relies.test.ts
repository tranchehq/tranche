import assert from "node:assert/strict";
import { before, test } from "node:test";
import { named, remapped } from "../src/links.ts";
import { prepare } from "../src/langs.ts";
import { finder, implied, MANY, tooMany, unfollowed } from "../src/relies.ts";

type Repo = Record<string, string>;
before(() => prepare(["a.go", "a.rs", "a.java", "a.cs", "a.cc", "a.php", "a.rb"]));
/** Whether the first file relies on `changed`, by the text alone. */
const relies = (repo: Repo, changed: string) => { const path = Object.keys(repo)[0]; return finder({ files: () => Object.keys(repo), text: (p) => repo[p] ?? null, ready() {} })(path, repo[path], [changed]).length === 1; };
const yes = (name: string, repo: Repo, changed = Object.keys(repo)[1]) => assert.ok(relies(repo, changed), name);
const no = (name: string, repo: Repo, changed = Object.keys(repo)[1]) => assert.ok(!relies(repo, changed), name);

test("Java names are followed by their package, however they're written", () => {
  const u = { "x/u/U.java": "package x.u;\npublic class U { public static int k() { return 1; } }\n" }, a = (imports: string, body: string) => ({ "x/a/A.java": `package x.a;\n${imports}\nclass A { int a() { return ${body}; } }\n`, ...u });
  yes("import", a("import x.u.U;", "U.k()")); yes("wildcard", a("import x.u.*;", "U.k()")); yes("static", a("import static x.u.U.k;", "k()")); yes("static wildcard", a("import static x.u.U.*;", "k()")); yes("written out", a("", "x.u.U.k()"));
  no("the same class name in another package", { ...a("import x.z.U;", "U.k()") }); no("a wildcard that isn't used", a("import x.u.*;", "1"));
});

test("Go packages are followed by their full path", () => {
  const mod = { "go.mod": "module e.co/m\n" }, a = (imports: string, body: string, o: Repo) => ({ "a/a.go": `package a\n\nimport ${imports}\n\n${body}\n`, ...o, ...mod });
  const fn = { "u/u.go": "package u\n\nfunc U() int { return 1 }\n" }, method = { "u/m.go": "package u\n\nfunc (T) M() int { return 1 }\n" };
  yes("a function", a(`"e.co/m/u"`, "func A() int { return u.U() }", fn)); yes("another name", a(`x "e.co/m/u"`, "func A() int { return x.U() }", fn)); yes("a dot import", a(`. "e.co/m/u"`, "func A() int { return U() }", fn)); yes("a blank import", a(`_ "e.co/m/u"`, "func A() {}", fn));
  yes("a method in another file than its type", a(`"e.co/m/u"`, "func A(t u.T) int { return t.M() }", method)); yes("the module's own folder", a(`"e.co/m"`, "func A() int { return m.U() }", { "u.go": "package m\n\nfunc U() int { return 1 }\n" }));
  no("a folder with the same name", a(`"e.co/other/u"`, "func A() int { return u.U() }", fn)); no("a function it doesn't call", a(`"e.co/m/u"`, "func A() int { return u.V() }", fn)); no("another package's tests", a(`"e.co/m/u"`, "func A() int { return u.U() }", { "u/u_test.go": "package u\n\nfunc U() {}\n" }));
});

test("Rust paths are followed through modules and what they hand on", () => {
  const lib = "pub mod u;\npub mod a;\npub mod w;\npub use u::u as uu;\npub const LIMIT: i32 = 1;\n", U = "pub fn u() -> i32 { 1 }\n", base = { "Cargo.toml": `[package]\nname = "my-crate"\n`, "src/lib.rs": lib, "src/w.rs": "pub use crate::u::*;\n" };
  const a = (src: string, path = "src/a.rs") => ({ [path]: src, "src/u.rs": U, ...base });
  yes("a path", a("fn a() { crate::u::u(); }")); yes("a wildcard", a("use crate::u::*;\nfn a() { u(); }")); yes("a renamed re-export", a("use crate::uu;\nfn a() { uu(); }")); yes("two steps", a("use crate::w::u;\nfn a() { u(); }")); yes("a group", a("use crate::{u::{u as x}, w};\nfn a() { x(); }"));
  yes("the crate's own name", a("use my_crate::u::u;\n#[test]\nfn a() { u(); }", "tests/t.rs")); yes("a constant in lib.rs", a("fn a() -> i32 { crate::LIMIT }"), "src/lib.rs");
  no("a wildcard that isn't used", a("use crate::u::*;\nfn a() {}")); no("lib.rs, when it only leads to the module", a("fn a() { crate::u::u(); }"), "src/lib.rs"); no("the same function in another module", { "src/a.rs": "use crate::u;\nfn a() { u::new(); }", "src/z.rs": "pub fn new() {}", "src/u.rs": "pub fn new() {}", ...base });
  yes("super in a tests file", { "src/x/tests.rs": "use super::*;\n#[test]\nfn t() { u(); }", "src/x/mod.rs": `${U}mod tests;\n`, ...base }); yes("a method added in another file", { "src/a.rs": "use crate::u::T;\nfn a(t: T) { t.m(); }", "src/i.rs": "use crate::u::T;\nimpl T { pub fn m(&self) {} }", "src/u.rs": "pub struct T;", ...base }); yes("a macro", { "src/a.rs": "fn a() { m!(); }", "src/mac.rs": "macro_rules! m { () => { 1 } }", ...base });
});

test("C# extension methods, C++ files behind a header, and files in the top folder", () => {
  const ext = { "U.cs": "namespace X.E;\npublic static class Ext { public static int Twice(this int i) => i * 2; }\n" };
  yes("extension", { "A.cs": "using X.E;\nclass A { int G() => 3.Twice(); }\n", ...ext }); yes("using static", { "A.cs": "using static X.E.Ext;\nclass A { int G() => F(); }\n", ...ext }); no("neither", { "A.cs": "class A { int G() => 3; }\n", ...ext });
  yes("behind a header", { "a.cc": `#include "u.h"\nint a() { return U().f(); }\n`, "u.cc": `#include "u.h"\nint U::f() { return 1; }\n` }); no("another function", { "a.cc": `#include "u.h"\nint a() { return U().g(); }\n`, "u.cc": `#include "u.h"\nint U::f() { return 1; }\n` });
  assert.deepEqual(named("a.php", "<?php $c = require __DIR__ . '/c.php';", ["c.php"]), ["c.php"]); assert.deepEqual(named("a.sh", ". ./u.sh\n", ["u.sh", "b.sh"]), ["u.sh"]); assert.deepEqual(named("Dockerfile", "COPY run.sh /\n", ["run.sh"]), ["run.sh"]);
  assert.deepEqual(named(".github/workflows/c.yml", "uses: ./.github/actions/x\n", [".github/actions/x/action.yml", ".github/actions/xy/action.yml"]), [".github/actions/x/action.yml"]);
});

test("files that reach others without an import", () => {
  const it = (path: string, src: string, o: string, was = "a", now = "b", isModule = false) => implied(path, src, o, () => [was, now], isModule);
  assert.ok(it("a/a.go", "//go:embed t/*.txt\nvar f embed.FS", "a/t/x.txt")); assert.ok(it("a/a.go", "//go:embed all:t\n", "a/t/x/y")); assert.ok(!it("a/a.go", "//go:embed t/*.txt\n", "a/t/x.md"));
  assert.ok(it("tests/x/test_a.py", "def test_a(client): pass", "tests/conftest.py", "", "def client(): return 1")); assert.ok(!it("tests/test_a.py", "def test_a(db): pass", "tests/conftest.py", "", "def client(): return 1")); assert.ok(it("tests/test_a.py", "", "conftest.py", "", "@fixture(autouse=True)\ndef x(): pass"));
  assert.ok(it("app/a.py", "", "app/__init__.py", "X = 1", "X = 2")); assert.ok(it("b.py", "from app.u import u", "app/__init__.py", "X = 1", "X = 2")); assert.ok(!it("app/a.py", "", "app/__init__.py", `from .u import u\n__all__ = ["u"]`, `from .u import (\n  u, v\n)\n__all__ = [\n  "u",\n  "v",\n]`), "only what the package hands on");
  assert.ok(it("s/a.test.ts", `jest.mock("./u")`, "s/__mocks__/u.ts")); assert.ok(!it("s/a.test.ts", `import "./u"`, "s/__mocks__/u.ts")); assert.ok(it("s/a.test.ts", "", "s/__snapshots__/a.test.ts.snap"));
  assert.ok(it("s/a.ts", "const a = G", "s/t.d.ts", "declare const G: number", "declare const G: string")); assert.ok(!it("s/a.ts", "const a = G", "s/t.d.ts", "export const G: number", "export const G: string"));
  assert.ok(it("app/a.py", `render("mail/i.html")`, "app/templates/mail/i.html")); assert.ok(!it("app/a.py", `render("i.html")`, "app/templates/mail/i.html"));
  assert.ok(it("a.js", `require("./lib/x")`, "lib", "", "", true)); assert.ok(!it("a.js", "library.x", "lib", "", "", true));
  const paths = (to: string) => `{"compilerOptions":{"paths":{"@/*":["${to}/*"],"b":["b"]}}}`; assert.ok(remapped("s/a.ts", `import "@/u"`, "tsconfig.json", () => [paths("src"), paths("alt")])); assert.ok(!remapped("s/a.ts", `import "b"`, "tsconfig.json", () => [paths("src"), paths("alt")]));
});

test("a language Tranche can't read isn't passed off as checked", () => {
  for (const p of ["a.kt", "a.swift", "a.ex", "a.sh", "Dockerfile", ".github/workflows/ci.yml"]) assert.ok(unfollowed(p), p);
  for (const p of ["a.ts", "a.py", "a.go", "a.rb", "README.md", "a.json", "a.yml", "logo.png", "LICENSE", ".gitignore", "a.css"]) assert.ok(!unfollowed(p), p);
});

test("a huge merge reads only the files that look related, and says so", () => {
  const read: string[] = [], others = [...Array.from({ length: MANY + 1 }, (_, i) => `z/Z${i}.java`), "x/u/User_Name.java"], src = "package x.a;\nimport x.u.User_Name;\nclass A { User_Name u; }\n";
  const find = finder({ files: () => others, ready: (ps) => read.push(...ps), text: (p) => (p.startsWith("z/") ? "package z;\nclass Z {}\n" : "package x.u;\npublic class User_Name {}\n") });
  assert.deepEqual(find("x/a/A.java", src, others), ["x/u/User_Name.java"]); assert.deepEqual(read, ["x/u/User_Name.java"]); assert.ok(tooMany("x/a/A.java", others)); assert.ok(!tooMany("x/a/A.java", others.slice(5))); assert.ok(!tooMany("a.ts", others));
});

test("methods and types are followed when nothing imports them by name", () => {
  const go = { "s/server.go": "package s\n\ntype Server struct{ store *Store }\n" }, handle = (call: string) => ({ "s/handle.go": `package s\n\nfunc (s *Server) Handle(x int) bool {\n\treturn ${call}\n}\n` });
  const check = { "s/check.go": "package s\n\nfunc (s *Server) validate(x int) bool { return true }\n" }, store = { "s/store.go": "package s\n\ntype Store struct{}\n\nfunc (s *Store) Save(x int) bool { return true }\n" };
  yes("Go, the same type", { ...handle("s.validate(x)"), ...check, ...go }); yes("Go, through a field", { ...handle("s.store.Save(x)"), ...store, ...go }); no("Go, two types have it", { ...handle("s.other.Save(x)"), ...store, "s/more.go": "package s\n\nfunc (m *More) Save() {}\n", ...go }); no("Go, not called", { ...handle("true"), ...check, ...go });
  yes("C# partial", { "B.cs": "partial class A { bool Go() => Ok(); }\n", "A.cs": "partial class A { bool Ok() => true; }\n" }); no("C# partial, not used", { "B.cs": "partial class A { bool Go() => true; }\n", "A.cs": "partial class A { bool Ok() => true; }\n" });
  yes("C++, another file name", { "m.cpp": `#include "s.h"\nvoid r(S& s) { s.go(); }\n`, "s_go.cpp": `#include "s.h"\nvoid S::go() {}\n` });
  const mail = { "M.php": "<?php\nnamespace App\\Services;\nclass Mailer {}\n" }, php = (body: string) => ({ "U.php": `<?php\nnamespace App\\Web;\n${body}\n`, ...mail });
  yes("PHP in full", php("new \\App\\Services\\Mailer();")); yes("PHP, an imported namespace", php("use App\\Services;\nnew Services\\Mailer();")); no("PHP, another namespace", php("new \\Other\\Mailer();"));
});

test("paths to other folders are followed", () => {
  const hit = (path: string, src: string, o: string) => assert.deepEqual(named(path, src, [o]), [o], `${path} uses ${o}`), miss = (path: string, src: string, o: string) => assert.deepEqual(named(path, src, [o]), [], `${path} doesn't use ${o}`);
  hit("src/lib.rs", `const S: &str = include_str!("../schema.sql");`, "schema.sql"); hit("app/web/i.php", "require __DIR__ . '/../config.php';", "app/config.php"); hit("app/web/i.php", "require dirname(__DIR__) . '/config.php';", "app/config.php"); hit("lib/s/a.c", `#include "../t.inc"`, "lib/t.inc");
  hit("s/x/a.css", `@import "../base.css";`, "s/base.css"); hit("s/a.scss", "@use 'vars';", "s/_vars.scss"); hit("p/a/tsconfig.json", `{"extends":"../../tsconfig.base"}`, "tsconfig.base.json"); hit("api/main.yaml", "$ref: './pet.yaml#/Pet'", "api/pet.yaml"); hit("compose.yml", "    env_file: app.env\n", "app.env"); hit("app/u.py", `open(os.path.join(d, "data", "r.json"))`, "app/data/r.json");
  miss("src/a/lib.rs", `include_str!("../schema.sql")`, "schema.sql"); miss("s/a.scss", "@use 'vars';", "s/_other.scss"); miss("compose.yml", "    # about app.env\n", "app.env");
});

test("names a framework or another language makes up are followed", () => {
  const uses = (path: string, src: string, o: string, text = "") => implied(path, src, o, () => [text], false);
  yes("a PHP function outside any namespace", { "a.php": "<?php\nnamespace P;\nmoney_fmt(1);\n", "h.php": "<?php\nfunction money_fmt($x) { return 1; }\n" }); yes("a PHP constant", { "a.php": "<?php\nnamespace P;\necho MAX_ITEMS;\n", "h.php": "<?php\nconst MAX_ITEMS = 1;\n" });
  no("a PHP method of the same name", { "a.php": "<?php\nnamespace P;\n$x->money_fmt(1);\n", "h.php": "<?php\nfunction money_fmt($x) { return 1; }\n" });
  assert.ok(uses("p/A.java", "new B().go()", "q/B.kt")); assert.ok(uses("p/A.java", "UtilKt.go()", "q/Util.kt")); assert.ok(!uses("p/A.java", "new C()", "q/B.kt", "class B"));
  const m = "app/models/"; assert.ok(uses("app/models/order.rb", "has_many :line_items", m + "line_item.rb")); assert.ok(uses("app/models/order.rb", "has_many :categories", m + "category.rb")); assert.ok(!uses("app/models/order.rb", "has_many :line_items", m + "item.rb"));
  assert.ok(uses("app/controllers/users_controller.rb", "def show; end", "app/views/users/show.html.erb")); assert.ok(!uses("app/controllers/users_controller.rb", "def show; end", "app/views/posts/show.html.erb"));
  assert.ok(uses("app/C.php", "view('users.index')", "resources/views/users/index.blade.php")); assert.ok(uses("app/C.php", "config('billing.rate')", "config/billing.php")); assert.ok(!uses("app/C.php", "config('mail.rate')", "config/billing.php"));
  assert.ok(uses("C/HomeController.cs", "class HomeController { IActionResult I() => View(); }", "Views/Home/Index.cshtml")); assert.ok(!uses("C/HomeController.cs", "class HomeController { IActionResult I() => View(); }", "Views/Cart/Index.cshtml"));
});

/** Two files: whether the first one uses the second. */
const uses = (at: string, src: string, o: string, there: string, more: Record<string, string> = {}) => {
  const all: Record<string, string> = { [at]: src, [o]: there, ...more };
  return finder({ files: () => Object.keys(all), text: (p) => all[p] ?? null, ready() {} })(at, src, [o]).includes(o);
};

test("a name one function has of its own doesn't hide it from the others", async () => {
  await prepare(["a.go", "a.cs", "a.rb"]); const go = { "go.mod": "module e.co/m\n" };
  assert.ok(uses("m.go", "package m\nfunc a(limit int) int { return limit }\nfunc b() int { return limit + 3 }\n", "p.go", "package m\nconst limit = 1\n", go));
  assert.ok(uses("m.go", "package m\nfunc b() { config := config(); _ = config }\n", "p.go", "package m\nfunc config() int { return 1 }\n", go));
  assert.ok(!uses("m.go", "package m\nfunc a(limit int) int { return limit }\n", "p.go", "package m\nconst limit = 1\n", go), "only its own");
  assert.ok(uses("Line.cs", "namespace S;\npublic record Line(Product Product, int Qty);\n", "Product.cs", "namespace S;\npublic class Product { }\n"));
  assert.ok(uses("a.rb", "def q; pay = 3; end\ndef z; pay(2); end", "b.rb", "def pay(x); 1; end"));
});

test("routes, attributes, aliases and renamed crates are followed", async () => {
  await prepare(["a.go", "a.cs", "a.rs", "a.rb"]); const go = { "go.mod": "module e.co/m\n" };
  assert.ok(uses("m.go", `package m\ntype Srv struct{ mux *Mux }\nfunc (s *Srv) routes() { s.mux.HandleFunc("/pay", s.handlePay) }\n`, "p.go", "package m\nfunc (s *Srv) handlePay(w W) { }\n", go));
  assert.ok(uses("m.go", `package m\nimport "github.com/up/pay"\nfunc a() { pay.Go() }\n`, "fork/pay/p.go", "package pay\nfunc Go() { }\n", { "go.mod": "module e.co/m\nreplace github.com/up/pay => ./fork/pay\n", "fork/pay/go.mod": "module other.co/pay\n" }));
  assert.ok(uses("A.cs", "[RequireAdmin]\npublic class Orders { }", "B.cs", "public class RequireAdminAttribute { int x = 1; }"));
  assert.ok(uses("A.cs", "using O = X.B.Order;\nclass A { O o; }", "B.cs", "namespace X.B;\npublic class Order { int y = 1; }"));
  assert.ok(uses("lib/a.rb", "require 'acme/patches'\n", "lib/acme/patches.rb", "String.class_eval { def z; 1; end }")); assert.ok(!uses("lib/a.rb", "require 'json'\n", "lib/my_json.rb", "class X; def z; 1; end; end"));
  const rust = (use: string, cargo: string, app = "", at = "crates/core/src/lib.rs") => uses("app/src/main.rs", use, at, "pub fn pay() -> i32 { 1 }", { "app/Cargo.toml": `[package]\nname = "app"\n${app}`, "crates/core/Cargo.toml": cargo });
  assert.ok(rust("use pay_core::pay;\nfn main() { pay(); }", `[package]\nname = "acme-core"\n`, `[dependencies]\npay_core = { package = "acme-core", path = "../crates/core" }\n`));
  assert.ok(rust("use acme_core::pay;\nfn main() { pay(); }", `[package]\nauthors = ["x"]\nname = 'acme-core'\n`)); assert.ok(rust("use acme::pay;\nfn main() { pay(); }", `[package]\nname = "acme-core"\n[lib]\ncrate-type = ["cdylib"]\nname = "acme"\n`));
  assert.ok(rust("use acme_core::pay;\nfn main() { pay(); }", `[package]\nname = "acme-core"\n[lib]\npath = "lib.rs"\n`, "", "crates/core/lib.rs")); assert.ok(rust("extern crate acme_core as c;\nfn main() { c::pay(); }", `[package]\nname = "acme-core"\n`)); assert.ok(rust("fn main() { ::acme_core::pay(); }", `[package]\nname = "acme-core"\n`));
});

test("odd or hostile files can't hang or stop a review", async () => {
  await prepare(["a.rs", "a.go"]); const start = performance.now();
  uses("src/a.rs", `use crate::${"{b::".repeat(2000)}c${"}".repeat(2000)};`, "src/b.rs", "pub fn b() {}");
  assert.equal(implied("a.go", `//go:embed ${"*a".repeat(12)}x\n`, `${"a".repeat(80)}.txt`, () => ["x"], false), false); assert.ok(implied("a.go", "//go:embed web/*.html\n", "web/a.html", () => [""], false));
  assert.deepEqual(named("x/a.js", `import "../y/b.js";\nexport const wasm = "${"0123456789abcdef".repeat(20_000)}";\n`, ["z/b.js"]), []);
  implied("a.ts", "x", "t.d.ts", () => ["\n".repeat(200_000)], false); assert.ok(performance.now() - start < 5000);
});
