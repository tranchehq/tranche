# Move Rust and Turbopack CI jobs to Vercel CI

https://github.com/vercel/next.js/pull/103620

**+494 -251 in 7 files → 2 pieces**

## 1. Prepare the Vercel CI Rust container for more job types

🟡 Normal review · **123 lines to review** · 1 file · no listed owner

Extend run-rust.sh so jobs can request a Node version, Go, nextest, Miri, Python or Chromium before any new job depends on them.

**Review:** Existing callers of run-rust.sh get this change immediately, so check that the defaults (Node 24, the same apt packages, pnpm available) still hold and verify the pinned Go and nextest checksums.

- `scripts/vercel-ci/run-rust.sh`

Branch: `tranche/next.js-103620/1`

## 2. Move Rust and Turbopack jobs from GitHub Actions to Vercel CI

🔴 Careful review · **622 lines to review** · 6 files · no listed owner

Add the Vercel CI tasks and remove the matching GitHub Actions jobs in one cutover, so the move exceeds the size target but coverage is never dropped or duplicated between pieces.

**Review:** Compare each removed job with its replacement for lost tests or features (such as the old `test-cargo-unit-ci` flags), missing turbo inputs, docs deploy credentials, and merge gating, including checks that no longer appear in `needs`.

- `.github/workflows/build_and_test.yml`
- `.github/workflows/test-turbopack-rust-bench-test.yml`
- `package.json`
- `scripts/vercel-ci/run-rust-ci.sh`
- `scripts/wasi-test-host/README.md`
- `turbo.json`

Branch: `tranche/next.js-103620/2`

## Checks

- ✅ All 18 edits are used exactly once, and the last step is byte-for-byte the original PR (tree `509b6676df8e`).
- ⚪ 7 files were not checked for working after each step (no support for that file type yet).
- ⚪ The project's own tests were not run.
