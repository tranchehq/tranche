# How Tranche works

Claude suggests the split. Plain code checks it.

## Splitting a PR

1. Code breaks the PR into its smallest separate edits.
2. Claude groups and orders them. It has no tools and only sees the diff.
3. Code checks that every edit is used exactly once and that the final piece matches the original PR byte for byte.
4. For Python, JavaScript and TypeScript, code also checks that each piece parses and doesn't use names before they exist. Pieces that fail are joined.
5. If a piece is over 300 lines and can be divided, Claude gets one more try. The new split is kept only if it passes the same checks.

## After another push

Once you've approved pieces, the next report keeps the same pieces and marks each one. This part doesn't use Claude:

- **Still approved**: the edits, the lines around them, the rest of those files, and any files they import directly (Python, JavaScript and TypeScript only) are all unchanged.
- **Check again**: the edits are the same, but one of those files changed.
- **Changed**: shows only what differs from the version you approved.
- **Not reviewed yet**

An approval covers the version in the last report, not anything pushed since. `--replan` asks Claude for a new split and keeps your approvals.

## Review levels

- **Cleared**: code proves that nothing but comments, formatting or docs changed. Works for Python, JavaScript, TypeScript, Rust and Go. Claude can't clear anything. This is rare in real PRs.
- **Quick look**: only new tests, only generated files, only doc comments, or code moved without edits.
- **Normal review**
- **Careful review**: a sensitive path, a workflow that can write, publish or use secrets, a changed workflow command, or a high risk according to Claude.

Lockfiles, snapshots and generated files aren't counted as lines to review. Moved lines aren't either, but only if they're exact copies moved between files.

## Options

| Option | What it does |
| --- | --- |
| `--repo ../my-repo --base main --head my-branch` | Uses a local branch instead of a GitHub PR |
| `--check "npm test"` | Runs a command on every piece. This runs the PR's code on your machine, so only use it on code you trust. |
| `--replan` | Asks Claude for a new split and keeps your approvals |

- To mark more paths as sensitive, add a `tranche.json` where you run it: `{ "careful": ["^src/ledger/"] }`
- `TRANCHE_MODEL` changes the Claude model. The default is `sonnet`.
- Reports, downloads and approvals are saved in `~/.tranche`. `TRANCHE_HOME` changes that folder.
- Each piece also becomes a local Git branch, named in the report.

## Limits

- Other languages aren't checked for working after each piece.
- A new file, or one unbroken edit, can't be divided between pieces.
- Splits and review levels can vary between runs.
- Approvals are saved in `~/.tranche/reviews/` on your computer. To share them with your team, [use Tranche on GitHub](github.md).
- "Still approved" doesn't follow indirect links between files, or imports in other languages.
- Your own tests don't run unless you pass `--check`.
