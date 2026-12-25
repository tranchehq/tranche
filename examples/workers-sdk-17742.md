# [autoconfig] Support client-rendered Angular CLI apps in cf

https://github.com/cloudflare/workers-sdk/pull/17742

**+596 -52 in 16 files → 5 pieces**

## 1. Move the output directory check into the shared static module

🟡 Normal review · **22 lines to review**, 14 moved unchanged · 2 files · @ant-approval-bot

Move the Next.js export directory check to static.ts and rename it isStaticOutputDirectory so Angular can reuse it.

**Review:** Check that the moved function body is identical to the removed one and that both Next.js call sites use the new name.

- `packages/autoconfig/src/frameworks/next-static-export.ts`
- `packages/autoconfig/src/frameworks/static.ts`

Branch: `tranche/workers-sdk-17742/1`

## 2. Patch Netlify build-info to read the Angular skip flag

🟡 Normal review · **14 lines to review**, 7 generated · 3 files · @ant-approval-bot

Patch @netlify/build-info so NETLIFY_ANGULAR_PLUGIN_SKIP can be set through the project environment as well as process.env.

**Review:** This patches third-party detection code, so check that the fallback to process.env is kept and that the patch still applies where the published package is installed.

- `patches/@netlify__build-info@11.3.1.patch`
- `pnpm-lock.yaml`
- `pnpm-workspace.yaml`

Branch: `tranche/workers-sdk-17742/2`

## 3. Let cf support a framework only for detected static sites

🟡 Normal review · **30 lines to review** · 4 files · @ant-approval-bot

Add a "static" level of cf support that passes validation only when a static site has been detected, with a matching error message.

**Review:** Check that "static" is never treated as full support, especially in the strict === true comparisons, since this gate decides which projects cf may modify.

- `packages/autoconfig/src/details/index.ts`
- `packages/autoconfig/src/frameworks/index.ts`
- `packages/autoconfig/src/run.ts`
- `packages/autoconfig/tests/frameworks/cf-configuration-support.test.ts`

Branch: `tranche/workers-sdk-17742/3`

## 4. Detect client-rendered Angular apps that can deploy as static sites

🔴 Careful review · **458 lines to review** · 6 files · @ant-approval-bot

Add Angular static site detection, its build command and output directory, and tests, while cf support for Angular stays switched off.

**Review:** Check that SSR, prerendered, multi-project and existing-Worker setups are all rejected, because a false match could replace a server app with static assets; also check the changed build-info environment for cf.

- `packages/autoconfig/src/details/framework-detection.ts`
- `packages/autoconfig/src/details/index.ts`
- `packages/autoconfig/src/frameworks/all-frameworks.ts`
- `packages/autoconfig/src/frameworks/angular.ts`
- `packages/autoconfig/src/frameworks/framework-class.ts`
- `packages/autoconfig/tests/frameworks/angular.test.ts`

Branch: `tranche/workers-sdk-17742/4`

## 5. Enable cf setup for client-rendered Angular apps

🔴 Careful review · **89 lines to review** · 4 files · @ant-approval-bot

Mark Angular as supported by cf for detected static sites, with end-to-end tests and a changeset.

**Review:** This turns the feature on for users, so check that setup leaves Angular files unchanged and produces the right deploy script, output directory and single-page application routing.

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
