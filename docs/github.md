# Use Tranche with your team

When someone opens a big PR, Tranche comments with the pieces. Teammates approve them by commenting, and Tranche updates the comment after every push. Nobody has to install anything.

GitHub never needs an AI login or API key, because this split is made by file, without AI. For an AI's split with notes on what to check, one person [runs Tranche on their computer](#add-an-ais-notes), through [the AI they choose](how-it-works.md#choosing-the-ai).

## Set it up

With [Tranche installed](../README.md#get-started), run this. It opens a PR that adds one small file, and Tranche starts once you merge it.

```sh
tranche setup owner/repo
```

`--min-lines 500` changes how big a PR has to be, and `--merge-check` adds the [merge check](#block-merging-until-every-piece-is-approved).

Or add the file yourself, as `.github/workflows/tranche.yml` on your default branch:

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
          min-lines: 300
```

`min-lines` is how many lines to review a PR needs before Tranche splits it by itself. Generated files don't count, and drafts wait until they're ready. Without `min-lines`, Tranche waits until someone shares a split or comments `/tranche`.

## Block merging until every piece is approved

This adds a check named **Tranche** to PRs. It turns green when each piece is approved, and a push that changes a piece sets it back to waiting. PRs smaller than `min-lines` pass by themselves, and the check says how much it left out of that count, such as generated lines, moved lines or images.

1. Not set up yet? Run `tranche setup owner/repo --merge-check` and merge the PR. Otherwise, use this as the whole workflow file instead:

   ```yaml
   name: Tranche

   on:
     pull_request_target:
       types: [opened, synchronize, reopened, ready_for_review, edited]
     issue_comment:
       types: [created, edited, deleted]
     merge_group:
       types: [checks_requested]

   permissions:
     contents: read
     pull-requests: write
     statuses: write

   jobs:
     review-plan:
       if: github.event_name == 'pull_request_target' || github.event_name == 'merge_group' || (github.event.issue.pull_request && (startsWith(github.event.comment.body, '/tranche') || startsWith(github.event.changes.body.from, '/tranche')))
       runs-on: ubuntu-latest
       timeout-minutes: 15
       concurrency:
         group: tranche-${{ github.event.pull_request.number || github.event.issue.number || github.event.merge_group.head_sha }}
       steps:
         - uses: tranchehq/tranche@main
           with:
             min-lines: 300
             merge-check: true
   ```

   `pull_request_target` lets Tranche update the check on PRs from forks too. It gives the workflow write access on them, so **never add a step here that checks out or runs a PR's code.** Tranche only reads it.

2. Open a PR, so GitHub learns the check's name. Then, in the repository's settings, add a branch rule for your main branch, turn on **Require status checks to pass**, and add **Tranche**.

3. PRs that were already open have no check yet. Push to them or edit their title to start it. The same goes for PRs opened and commits pushed by a workflow using `GITHUB_TOKEN`, because GitHub doesn't start other workflows for those.

Before you turn it on:

- For private repositories, GitHub only offers required checks on its paid plans. Without that, the check still shows but doesn't block anything.
- You need at least two people with write access, because nobody can approve their own PR.
- Once a PR has been split, it needs approvals even if it gets smaller later. Commenting `/tranche` on a small PR splits it too.
- GitHub keeps checks on commits. If two open PRs end in the same commit, such as one fix going to two branches, both wait until one is closed. Give the second one its own commit instead. Anyone who can open a PR can cause this, so close PRs that only copy another one.
- If a push takes out a whole approved piece, the check waits until someone approves any piece again. The plan says which approved edits are gone.
- Until Tranche starts, usually within a minute, an old green check can still show after someone deletes an approval or changes the PR's target branch. If GitHub can't start the run at all, it stays that way, so look at the Actions tab if something seems off.
- A PR with many hundreds of separate edits can be too big for Tranche to keep track of. The check says so, and stays red until the PR is split.
- With GitHub's merge queue, the check also runs on the queue's own commits, and is green when it's green on every PR in there. That needs the `merge_group` lines above, so add them if your file is older and has none.
- It stops people from skipping a review by accident. It can't stop someone with write access who sets out to fake it, because GitHub lets them set checks and change workflows.

## Add an AI's notes

This replaces the split by file. Approvals of the same edits are kept.

```sh
tranche https://github.com/owner/repo/pull/123        # split it and read the plan
tranche share https://github.com/owner/repo/pull/123  # put the plan on the PR
```

## Review in comments

| Comment on the PR | What it does |
| --- | --- |
| `/tranche approve 1 3` | Approves pieces 1 and 3. `1-3` works too. |
| `/tranche changes 2: what to fix` | Asks for changes in piece 2. After the next push, the plan shows only what's new in it, and warns if pieces nobody sent back changed too. |
| `/tranche` | Refreshes the plan, or splits a PR that has none, whatever its size |

To take a decision back, delete the comment that made it. If Tranche can't read a command, the plan says so. Don't write anything after the numbers of an approval: it could be a condition, so it isn't counted.

GitHub doesn't let Tranche comment by itself on PRs from forks or Dependabot. Comment `/tranche` to start, and again after a push. With the [merge check](#block-merging-until-every-piece-is-approved) on, it can.

## Share AI splits automatically

```sh
tranche watch owner/repo
```

While this is running, Tranche checks the repository every minute. When you open a PR of 300 or more lines, or are asked to review one, it splits it and shares the plan. `--min-lines 500` changes the size.

- It uses your own AI login, on your computer, so it stops when your computer sleeps or you close it. It catches up when you start it again.
- It leaves other people's PRs alone unless they ask you to review. Each teammate can run their own.
- It skips drafts and PRs that already have a plan. A split made without AI only counts as one after someone has approved or sent back a piece.

## New splits

Until someone approves a piece or asks for changes, a split made without AI is made again after every push. After that, and for a shared split, the pieces stay the same.

For a new split, run `tranche --replan` with the link, then `tranche share` again. Approvals of unchanged edits are kept.

## What counts as an approval

- Only people with write access can share a plan, ask for one or approve, and nobody can approve their own PR. If someone loses write access, their earlier decisions stop counting the next time Tranche runs.
- Someone who pushes commits to another person's PR can still approve it, including their own part.
- An approval covers the version shown when the comment was posted. If the plan had just changed, Tranche asks you to look again.
- The latest decision on a piece counts. If someone approves a piece after a teammate asked for changes, the plan says so.
- Edited comments don't count. If someone edits or deletes the comment they approved with, that approval stops counting the next time the plan updates.
- It doesn't replace GitHub's own approval. It blocks merging only if you [turn that on](#block-merging-until-every-piece-is-approved).

## Safety

- Tranche reads the PR's changes but never runs its code. Splitting sends them to the AI you choose, including when `watch` does it.
- It needs permission to read code and to comment on pull requests. The merge check also needs permission to set statuses. It needs nothing else.
- A shared plan's wording comes from whoever shared it, and the plan shows their name. Tranche checks the edits itself, so a plan can't hide any.
- Approvals are stored inside Tranche's comment. If anyone else edits it, Tranche clears the approvals the next time it runs, and says who did it. Until then, the edited comment is what people see, so comment `/tranche` to check. Someone who can change the repository's workflows could still post as the same bot.

`tranche.json` is read from the branch the PR merges into, so a PR can't change its own rules.
