# Tranche

Turns one oversized pull request into an ordered review plan: smaller pieces, what to check in each, and proof that nothing was lost.

Early prototype. It reads from GitHub and works locally; it never pushes or comments.

**See what it makes:** [a Cloudflare PR in 5 pieces](examples/workers-sdk-17742.md), or [all examples](examples/README.md).

## Use

Needs Node 22.18+, Git, Python 3, the [GitHub CLI](https://cli.github.com) and [Claude Code](https://claude.com/claude-code), both signed in.

```sh
npm install
node src/cli.ts https://github.com/owner/repo/pull/123
node src/cli.ts --repo ../my-repo --base main --head my-branch
```

Reports are saved in `reports/`. Each piece also becomes a local branch.

`--check "npm test"` runs a command on every piece. This runs the PR's code on your machine, so only use it on code you trust.

To mark more paths as sensitive, add a `tranche.json` where you run it: `{ "careful": ["^src/ledger/"] }`

## How it works

1. Code breaks the PR into its smallest separate edits.
2. Claude groups and orders them. It has no tools and only sees the diff.
3. Code checks that every edit is used exactly once and that the final piece matches the original PR byte for byte.
4. For Python, JavaScript and TypeScript, code also checks that each piece parses and doesn't use names before they exist. Pieces that fail are joined.
5. If a piece is over 300 lines and can be divided, Claude gets one more try. The new split is kept only if it passes the same checks.

Review levels:

- **Cleared**: code proves that nothing but comments, formatting or docs changed. Works for Python, JavaScript, TypeScript, Rust and Go. Claude can't clear anything. This is rare in real PRs.
- **Quick look**: only new tests, only generated files, only doc comments, or code moved without edits.
- **Normal review**
- **Careful review**: a sensitive path, a workflow that can write, publish or use secrets, a changed workflow command, or a high risk according to Claude.

Lockfiles, snapshots and generated files aren't counted as lines to review. Moved lines aren't either, but only if they're exact copies moved between files.

## Limits

- Other languages aren't checked for working after each piece.
- A new file, or one unbroken edit, can't be divided between pieces.
- Splits and review levels can vary between runs.
- Your own tests don't run unless you pass `--check`.

## Develop

```sh
npm test
npm run typecheck
```
