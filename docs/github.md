# Use Tranche with your team

One person splits the PR on their computer. The rest happens on the pull request: teammates approve pieces by commenting, and Tranche updates the plan after every push.

GitHub never needs an AI login or API key. AI is only used on the computer of whoever splits the PR, through [the AI they choose](how-it-works.md#choosing-the-ai).

## Set it up

Add this file as `.github/workflows/tranche.yml` on your default branch:

```yaml
name: Tranche

on:
  pull_request:
    types: [synchronize, reopened]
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
```

## Use it

```sh
tranche https://github.com/owner/repo/pull/123        # split it and read the plan
tranche share https://github.com/owner/repo/pull/123  # put the plan on the PR
```

| Comment on the PR | What it does |
| --- | --- |
| `/tranche approve 1 3` | Approves pieces 1 and 3. `1-3` works too. |
| `/tranche changes 2: what to fix` | Asks for changes in piece 2. After the next push, the plan shows only what's new in it. |
| `/tranche` | Refreshes the plan |

To take a decision back, delete the comment that made it. If Tranche can't read a command, the plan says so. Don't write anything after the numbers of an approval: it could be a condition, so it isn't counted.

GitHub doesn't let a push to a fork update the plan. On a PR from a fork, comment `/tranche` after a push.

## Make it automatic

```sh
tranche watch owner/repo
```

While this is running, Tranche checks the repository every minute. When you open a PR of 300 or more lines, or are asked to review one, it splits it and shares the plan. `--min-lines 500` changes the size.

- It uses your own AI login, on your computer, so it stops when your computer sleeps or you close it. It catches up when you start it again.
- It leaves other people's PRs alone unless they ask you to review. Each teammate can run their own.
- It skips drafts and PRs that already have a plan.

## New splits

For a new split, run `tranche --replan` with the link, then `tranche share` again. Approvals of unchanged edits are kept.

## What counts as an approval

- Only people with write access can share a plan or approve, and nobody can approve their own PR.
- An approval covers the version shown when the comment was posted. If the plan had just changed, Tranche asks you to look again.
- The latest decision on a piece counts. If someone approves a piece after a teammate asked for changes, the plan says so.
- Edited comments don't count. If someone edits or deletes the comment they approved with, that approval stops counting the next time the plan updates.
- It doesn't replace GitHub's own approval, and it doesn't block merging.

## Safety

- Tranche reads the PR's changes but never runs its code. Splitting sends them to the AI you choose, including when `watch` does it.
- It needs permission to read code and to comment on pull requests, and nothing else.
- The plan's wording comes from whoever shared it, and the plan shows their name. Tranche checks the edits itself, so a plan can't hide any.
- Approvals are stored inside Tranche's comment. If anyone else edits it, Tranche clears the approvals the next time it runs, and says who did it. Until then, the edited comment is what people see, so comment `/tranche` to check. Someone who can change the repository's workflows could still post as the same bot.
- PRs from forks don't update by themselves after a push. Comment `/tranche` to refresh them.

`tranche.json` is read from the branch the PR merges into, so a PR can't change its own rules.
