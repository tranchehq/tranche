# Tranche

Turns one oversized pull request into an ordered review plan: smaller pieces, what to check in each, and proof that nothing was lost. Approve it piece by piece, and after another push, re-review only what changed.

Early prototype. It reads from GitHub and works locally; it never pushes or comments.

**See what it makes:** [a Cloudflare PR in 5 pieces](examples/workers-sdk-17742.md), [the same PR after another push](examples/workers-sdk-17742-second-look.md), or [all examples](examples/README.md).

## Use

1. Install [Node](https://nodejs.org) 22.18 or newer, Git, the [GitHub CLI](https://cli.github.com) and [Claude Code](https://claude.com/claude-code). You also need Python 3 for PRs with Python files.
2. Sign in to both: `gh auth login` and `claude auth login`.
3. Install Tranche: `npm install -g github:tranchehq/tranche`

Then give it a pull request. If anything is missing, it tells you what to run.

```sh
tranche https://github.com/owner/repo/pull/123
tranche --repo ../my-repo --base main --head my-branch
```

Approve pieces as you review them, then run the same link again after a push:

```sh
tranche approve https://github.com/owner/repo/pull/123 1 3
tranche https://github.com/owner/repo/pull/123
```

Splitting a PR sends its changes to Claude through your own Claude Code login, so check that you're allowed to share the code. It uses the Sonnet model unless you set `TRANCHE_MODEL`.

Reports are saved in `~/.tranche/reports/`. Each piece also becomes a local branch.

`--check "npm test"` runs a command on every piece. This runs the PR's code on your machine, so only use it on code you trust.

To mark more paths as sensitive, add a `tranche.json` where you run it: `{ "careful": ["^src/ledger/"] }`

## How it works

1. Code breaks the PR into its smallest separate edits.
2. Claude groups and orders them. It has no tools and only sees the diff.
3. Code checks that every edit is used exactly once and that the final piece matches the original PR byte for byte.
4. For Python, JavaScript and TypeScript, code also checks that each piece parses and doesn't use names before they exist. Pieces that fail are joined.
5. If a piece is over 300 lines and can be divided, Claude gets one more try. The new split is kept only if it passes the same checks.

After you approve pieces, the next report keeps the same pieces and marks each one. This part doesn't use Claude:

- **Still approved**: the edits, the lines around them, the rest of those files, and any files they import directly (Python, JavaScript and TypeScript only) are all unchanged.
- **Check again**: the edits are the same, but one of those files changed.
- **Changed**: shows only what differs from the version you approved.
- **Not reviewed yet**

An approval covers the version in the last report, not anything pushed since. `--replan` asks Claude for a new split and keeps your approvals.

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
- Approvals are saved in `~/.tranche/reviews/` on your computer. They aren't shared with your team or posted to GitHub.
- "Still approved" doesn't follow indirect links between files, or imports in other languages.
- Your own tests don't run unless you pass `--check`.

## Develop

```sh
npm install
node src/cli.ts <PR link>
npm test
npm run typecheck
```

## License

[MIT](LICENSE)
