# Move Rust and Turbopack CI jobs to Vercel CI

https://github.com/vercel/next.js/pull/103620

**+494 -251 in 7 files → 4 pieces**

## 1. Extend the Rust CI container runner for more job types

🟡 Normal review · **123 lines to review** · 1 file · no listed owner

Teach run-rust.sh to pass through new settings and install the tools, Node versions and Docker options that the migrated jobs need.

**What to check:** Check that existing callers of run-rust.sh behave the same with no new variables set, especially the conditional apt installs, Node and pnpm setup, pinned download checksums and global git config.

- `scripts/vercel-ci/run-rust.sh`

Branch: `tranche/next.js-103620/1`

## 2. Add the Rust and Turbopack CI job script

🟡 Normal review · **142 lines to review** · 2 files · no listed owner

Add run-rust-ci.sh with one case for each job being moved, and point the WASI test host README to it.

**What to check:** Compare each case with its GitHub job for matching commands, excludes, features and Node version, particularly `turbo-tasks-fs/ci` in place of `test-cargo-unit-ci` and the split bench runs.

- `scripts/vercel-ci/run-rust-ci.sh`
- `scripts/wasi-test-host/README.md`

Branch: `tranche/next.js-103620/2`

## 3. Register the Rust and Turbopack jobs with Vercel CI

🟡 Normal review · **238 lines to review** · 2 files · no listed owner

Add the package scripts and turbo tasks so Vercel CI runs the new jobs alongside the existing GitHub ones.

**What to check:** Check that each task's inputs cover every file it reads, since a gap could reuse a stale passing result, and that passThroughEnv has any credentials the rustdoc deploy needs.

- `package.json`
- `turbo.json`

Branch: `tranche/next.js-103620/3`

## 4. Remove the replaced GitHub Actions Rust and Turbopack jobs

🔴 Careful review · **242 lines to review** · 2 files · no listed owner

Delete the old workflow jobs, their entries in dependent job lists and the unused bench workflow.

**What to check:** Merge only after the Vercel CI jobs have passed and are required checks, because otherwise failing Rust code could merge, and confirm the rustdoc deployment still happens.

- `.github/workflows/build_and_test.yml`
- `.github/workflows/test-turbopack-rust-bench-test.yml`

Branch: `tranche/next.js-103620/4`

## Checks

- ✅ All 18 edits are used exactly once, and the last step is byte-for-byte the original PR (tree `509b6676df8e`).
- ⚪ 7 files were not checked for working after each step (no support for that file type yet).
- ⚪ The project's own tests were not run.
