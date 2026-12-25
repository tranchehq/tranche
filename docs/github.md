# Use Tranche on GitHub

Tranche comments a review plan on big pull requests, and your team approves pieces by replying.

## Set it up

1. Create a key in the [Claude Console](https://platform.claude.com) and set a spending limit there.
2. In your repository, go to **Settings → Secrets and variables → Actions** and add it as `ANTHROPIC_API_KEY`.
3. Add this file as `.github/workflows/tranche.yml`:

```yaml
name: Tranche

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  issue_comment:
    types: [created]

permissions:
  contents: read
  pull-requests: write

jobs:
  review-plan:
    if: github.event_name == 'pull_request' || (github.event.issue.pull_request && startsWith(github.event.comment.body, '/tranche'))
    runs-on: ubuntu-latest
    timeout-minutes: 15
    concurrency:
      group: tranche-${{ github.event.pull_request.number || github.event.issue.number }}
    steps:
      - uses: tranchehq/tranche@main
        with:
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

It starts working on comments once that file is on your default branch.

## Commands

| Comment | What it does |
| --- | --- |
| `/tranche approve 1 3` | Approves pieces 1 and 3 |
| `/tranche` | Makes or refreshes the plan, even on a small or draft PR |
| `/tranche replan` | Asks Claude for a new split and keeps the approvals |

## What counts as an approval

- Only people with write access can approve, and nobody can approve their own PR.
- An approval covers the version shown when the comment was posted. If the plan had just changed, Tranche asks you to look again.
- Edited comments don't count.
- It doesn't replace GitHub's own approval, and it doesn't block merging.

## Safety

- Tranche reads the PR's changes but never runs its code.
- The changes are sent to Claude with your API key. Claude has no tools during the split.
- It needs permission to read code and to comment on pull requests, and nothing else.
- PRs from forks can't use your key. Someone with write access can comment `/tranche` to run it on one.
- Approvals are stored inside Tranche's comment. Anyone who can edit that comment could change them.

## Cost

Claude is used once per PR, and again only for `/tranche replan`. Pushes and approvals don't use it. Two test PRs of about 600 lines cost $0.12 and $0.16 each. Bigger PRs cost more.

## Options

| Option | Default | |
| --- | --- | --- |
| `min-lines` | `300` | Ignore PRs with fewer changed lines |
| `model` | `sonnet` | Claude model to use |

`tranche.json` is read from the branch the PR merges into, so a PR can't change its own rules.
