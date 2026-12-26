# [autoconfig] Support client-rendered Angular CLI apps in cf

https://github.com/cloudflare/workers-sdk/pull/17742

**+596 -52 in 16 files → 6 pieces**

**Your review: ✅ 3 still approved · 🟠 2 to check again · 🔁 1 changed (9 lines) · ⚪ 0 not reviewed**

## 1. Move static output directory check into the static module

🟡 Normal review · **22 lines to review**, 14 moved unchanged · 2 files · @ant-approval-bot

✅ **Still approved** by a reviewer on 2026-12-25. Nothing in it changed.

Move the Next.js output directory check into `static.ts` as `isStaticOutputDirectory` so Angular can reuse it, with no behaviour change.

**What to check:** Check that the moved function body is identical apart from its name and export, including the `.next` and `.cloudflare` exclusions.

- `packages/autoconfig/src/frameworks/next-static-export.ts`
- `packages/autoconfig/src/frameworks/static.ts`

Branch: `tranche/local-afc37f37/1`

## 2. Patch build-info so its Angular skip flag can be set per project

🟡 Normal review · **14 lines to review**, 7 generated · 3 files · @ant-approval-bot

✅ **Still approved** by a reviewer on 2026-12-25. Nothing in it changed.

Patch `@netlify/build-info` to read `NETLIFY_ANGULAR_PLUGIN_SKIP` from the project environment as well as `process.env`.

**What to check:** Check that `this.project.getEnv` exists in version 11.3.1, that the `process.env` fallback still works, and that the lockfile patch hash matches.

- `patches/@netlify__build-info@11.3.1.patch`
- `pnpm-lock.yaml`
- `pnpm-workspace.yaml`

Branch: `tranche/local-afc37f37/2`

## 3. Allow frameworks to support cf only for static sites

🟡 Normal review · **30 lines to review** · 4 files · @ant-approval-bot

✅ **Still approved** by a reviewer on 2026-12-25. Nothing in it changed.

Add a `"static"` value for `supportsCf` and pass the detected static site into target validation, before any framework uses it.

**What to check:** Check that every `supportsCf` consumer treats `"static"` correctly rather than as merely truthy, and that no framework's current behaviour changes.

- `packages/autoconfig/src/details/index.ts`
- `packages/autoconfig/src/frameworks/index.ts`
- `packages/autoconfig/src/run.ts`
- `packages/autoconfig/tests/frameworks/cf-configuration-support.test.ts`

Branch: `tranche/local-afc37f37/3`

## 4. Prepare static site plumbing and Angular config types

🟡 Normal review · **41 lines to review** · 3 files · @ant-approval-bot

🟠 **Check again:** these edits are the same as when you approved them, but other parts of `packages/autoconfig/src/frameworks/angular.ts` changed.

Let a static site supply its own build command, pass the Worker entry point when details are edited, and widen the `angular.json` types ahead of Angular detection.

**What to check:** Check that passing `wranglerMain` on edited details does not change other frameworks unexpectedly, and that the new `architect` assertion cannot fail for projects Wrangler sets up today.

- `packages/autoconfig/src/details/index.ts`
- `packages/autoconfig/src/frameworks/angular.ts`
- `packages/autoconfig/src/frameworks/framework-class.ts`

Branch: `tranche/local-afc37f37/4`

## 5. Detect client-rendered Angular apps as static sites for cf

🔴 Careful review · **417 lines to review** · 4 files · @ant-approval-bot

🔁 **Changed since you approved it: 9 lines to read**

```diff
packages/autoconfig/src/frameworks/angular.ts:2
(this edit is the same; the code right around it changed)

packages/autoconfig/src/frameworks/angular.ts:4
@@ -4 +4 @@ import { readFile, writeFile } from "node:fs/promises";
-import { basename, normalize, posix, resolve } from "node:path";
+import { basename, join, posix, resolve } from "node:path";

packages/autoconfig/src/frameworks/angular.ts:25
@@ -101 +101 @@ export class Angular extends Framework {
-			(browser !== "" && !isStaticOutputDirectory(browser))
+			(browser !== "" && browser !== "." && !isStaticOutputDirectory(browser))

packages/autoconfig/src/frameworks/angular.ts:161
@@ -179 +179 @@ function hasRootIndex(
-	if (normalize(output) === "index.html") {
+	if (join(".", output) === "index.html") {

packages/autoconfig/tests/frameworks/angular.test.ts:48
@@ -91,0 +92 @@ describe("Angular static site detection", () => {
+		{ input: "src/shell.html", output: "/index.html" },
@@ -149,0 +151 @@ describe("Angular static site detection", () => {
+		{ outputPath: { base: "site", browser: "." }, expected: "site" },
@@ -224,0 +227 @@ describe("Angular static site detection", () => {
+		{ options: { outputPath: { base: "site", browser: ".." } } },
```

Add Angular static site detection, its Worker settings and the build-info environment wiring, with tests, while cf still rejects Angular.

**What to check:** Check that SSR, server, prerender, multi-project and existing-Worker setups are never classified as static and that Wrangler-target detection is unchanged (over 300 lines because the single 252-line test unit stays with the code it tests).

- `packages/autoconfig/src/details/framework-detection.ts`
- `packages/autoconfig/src/frameworks/all-frameworks.ts`
- `packages/autoconfig/src/frameworks/angular.ts`
- `packages/autoconfig/tests/frameworks/angular.test.ts`

Branch: `tranche/local-afc37f37/5`

## 6. Enable cf setup for client-rendered Angular CLI apps

🟡 Normal review · **89 lines to review** · 4 files · @ant-approval-bot

🟠 **Check again:** these edits are the same as when you approved them, but it imports `packages/autoconfig/src/frameworks/angular.ts`, which changed.

Mark Angular as supporting static sites on cf, with end-to-end tests and a changeset.

**What to check:** Check that this switch exposes only detected static apps to cf setup, and that the resulting deploy script, output directory and single-page routing are correct without editing `angular.json`.

- `.changeset/quiet-clouds-roll.md`
- `packages/autoconfig/src/frameworks/all-frameworks.ts`
- `packages/autoconfig/tests/frameworks/cf-configuration-support.test.ts`
- `packages/autoconfig/tests/run.test.ts`

Branch: `tranche/local-afc37f37/6`

## Checks

- ✅ All 47 edits are used exactly once, and the last step is byte-for-byte the original PR (tree `2d4f3ed0fd09`).
- ✅ After every step, the 12 Python/JavaScript/TypeScript files in this PR parse, define the names they use, and only import names that exist.
- ⚪ 4 files were not checked for working after each step (no support for that file type yet).
- ⚪ The project's own tests were not run.
