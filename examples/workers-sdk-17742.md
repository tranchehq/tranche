# [autoconfig] Support client-rendered Angular CLI apps in cf

https://github.com/cloudflare/workers-sdk/pull/17742

**+596 -52 in 16 files → 5 pieces**

## 1. Patch build-info to read the Angular plugin skip from project env

🟡 Normal review · **14 lines to review**, 7 generated · 3 files · @ant-approval-bot

Patch `@netlify/build-info` so the Netlify Angular runtime plugin can be skipped through the project's environment as well as `process.env`.

**What to check:** This patches a third-party dependency, so check that the patched line matches version 11.3.1, that `this.project.getEnv` exists there, and that the lockfile patch hash matches.

- `patches/@netlify__build-info@11.3.1.patch`
- `pnpm-lock.yaml`
- `pnpm-workspace.yaml`

Branch: `tranche/workers-sdk-17742/1`

## 2. Share the static output directory check between frameworks

🟡 Normal review · **22 lines to review**, 14 moved unchanged · 2 files · @ant-approval-bot

Move the Next.js export directory check into `static.ts` as `isStaticOutputDirectory` so Angular can reuse it, without changing its behavior.

**What to check:** Check that the moved function body is identical apart from its name and export, and that both Next.js call sites use the new name.

- `packages/autoconfig/src/frameworks/next-static-export.ts`
- `packages/autoconfig/src/frameworks/static.ts`

Branch: `tranche/workers-sdk-17742/2`

## 3. Let frameworks support cf only for detected static sites

🟡 Normal review · **36 lines to review** · 5 files · @ant-approval-bot

Add a `"static"` level of cf support, pass the detected static site and Worker entry point through, and let a static site supply its own build command.

**What to check:** Check that only `true`, or `"static"` with a detected site, passes validation, and that the static site's build command taking priority does not change other frameworks.

- `packages/autoconfig/src/details/index.ts`
- `packages/autoconfig/src/frameworks/framework-class.ts`
- `packages/autoconfig/src/frameworks/index.ts`
- `packages/autoconfig/src/run.ts`
- `packages/autoconfig/tests/frameworks/cf-configuration-support.test.ts`

Branch: `tranche/workers-sdk-17742/3`

## 4. Detect client-rendered Angular apps that cf can serve statically

🔴 Careful review · **452 lines to review** · 4 files · @ant-approval-bot

Add Angular static site detection and configuration, with its tests, while cf setup for Angular stays disabled.

**What to check:** Check that SSR, prerendering, server builds, multi-project workspaces and existing Workers are all rejected, and that the build-info environment override applies only to the cf target (this piece exceeds 300 lines, mostly tests).

- `packages/autoconfig/src/details/framework-detection.ts`
- `packages/autoconfig/src/frameworks/all-frameworks.ts`
- `packages/autoconfig/src/frameworks/angular.ts`
- `packages/autoconfig/tests/frameworks/angular.test.ts`

Branch: `tranche/workers-sdk-17742/4`

## 5. Enable cf setup for client-rendered Angular apps

🟡 Normal review · **89 lines to review** · 4 files · @ant-approval-bot

Mark Angular as supporting cf for static sites, with end-to-end tests and the release note.

**What to check:** This turns on writing configuration into users' projects, so check that the deploy script, single-page application routing and unchanged `angular.json` are what users should get.

- `.changeset/quiet-clouds-roll.md`
- `packages/autoconfig/src/frameworks/all-frameworks.ts`
- `packages/autoconfig/tests/frameworks/cf-configuration-support.test.ts`
- `packages/autoconfig/tests/run.test.ts`

Branch: `tranche/workers-sdk-17742/5`

## Checks

- ✅ All 47 edits are used exactly once, and the last step is byte-for-byte the original PR (tree `2d4f3ed0fd09`).
- ✅ After every step, the 12 Python/JavaScript/TypeScript files in this PR parse, define the names they use, and only import names that exist.
- ⚪ 4 files were not checked for working after each step (no support for that file type yet).
- ⚪ The project's own tests were not run.
