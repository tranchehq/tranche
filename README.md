<p align="center">
  <a href="examples/workers-sdk-17742-second-look.md"><img src="brand/hero.svg" width="830" alt="Tranche on a 648-line Cloudflare pull request after another push: three pieces still approved, two to check again, one with 9 lines to read"></a>
</p>

<p align="center"><sub>From a <a href="examples/workers-sdk-17742-second-look.md">real report</a>. The first round of approvals was simulated for the demo.</sub></p>

<h3 align="center">Review big AI-written pull requests piece by piece.<br>After the next push, re-review only what changed.</h3>

<p align="center">
  <a href="https://github.com/tranchehq/tranche/actions/workflows/test.yml"><img src="https://github.com/tranchehq/tranche/actions/workflows/test.yml/badge.svg?branch=main" alt="Test status"></a>
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="docs/github.md">For teams</a> ·
  <a href="examples/README.md">Examples</a> ·
  <a href="docs/how-it-works.md">How it works</a>
</p>

## What it does

- **Splits a huge PR** into smaller pieces, in the order you should review them
- **Tells you what to check** in each piece, and how careful to be
- **Proves nothing was lost:** together, the pieces match the original PR exactly
- **Remembers what you've read,** approved or not, so after a push you only read what's new

Tranche is an early prototype. Use it [on GitHub with your team](#use-it-with-your-team), or [on your own computer](#get-started).

## Get started

Nothing is posted to GitHub unless you run `tranche setup`, `tranche share` or `tranche watch`.

You need [Node](https://nodejs.org) 22.18+, Git, the [GitHub CLI](https://cli.github.com) and [Claude Code](https://claude.com/claude-code) ([or another AI](#choose-the-ai)), plus Python 3.8+ for PRs with Python files. If something is missing or not signed in, Tranche tells you what to run.

It runs on macOS, Linux and Windows. Windows support is new, so please [report anything odd](https://github.com/tranchehq/tranche/issues).

```sh
npm install -g tranche-cli
```

To try it without installing anything, use the [demo](https://tranchehq.github.io/demo.html).

**1. Split a PR**

```sh
tranche https://github.com/owner/repo/pull/123
```

This usually takes about a minute. It prints the pieces in order, with what to check in each.

**Want it to look harder?** Add `--deep`, and the AI reads every piece again just to look for bugs. It uses 3 to 5 times as much of your AI plan and takes about twice as long, so save it for changes that matter. In a small test on 7 PRs, it named 32 of 171 real bugs, compared with 6 without it.

```sh
tranche https://github.com/owner/repo/pull/123 --deep
```

**2. Read each piece, then approve it or ask for changes**

```sh
tranche show https://github.com/owner/repo/pull/123 1
tranche approve https://github.com/owner/repo/pull/123 1 3
tranche changes https://github.com/owner/repo/pull/123 2 --note "max_length is skipped"
```

**Send it back to the AI.** Add `--fix`, and Claude fixes the piece on a branch of its own. You see only what it changed, and a warning if it touched code you didn't send back. Tests and a few added lines nearby are listed more quietly. It can't run commands or push.

```sh
tranche changes https://github.com/owner/repo/pull/123 2 --note "max_length is skipped" --fix
```

Using another AI? `tranche fix https://github.com/owner/repo/pull/123` prints a message you can paste into it. [How fixes work](docs/how-it-works.md#sending-a-piece-back)

**Already approved it on GitHub?** This shows only what changed after that, even if GitHub dropped your approval. It uses no AI, and nobody has to set anything up. Add `--by their-name` to compare with someone else's approval.

```sh
tranche since https://github.com/owner/repo/pull/123
```

**Reviewing a local branch?** Use `main..my-branch` in place of the link, from inside the repository:

```sh
tranche main..my-branch
tranche approve main..my-branch 1
```

This adds local branches named `tranche/...` to your repository, one for each piece. It doesn't change your own branches.

**3. After another push, run it again**

```sh
tranche https://github.com/owner/repo/pull/123
```

| Mark | What it means |
| --- | --- |
| ✅ Still approved | The piece and its files are unchanged, and so are the files Tranche can see they use, even through index files and `@/` paths |
| 🟠 Check again | The piece is the same, but code connected to it changed, or Tranche couldn't follow one of its links |
| 🔁 Changed | You only see what the author changed since the version you last read |
| 🔴 Needs changes | You asked for changes, and it hasn't changed yet |
| ⚪ Not reviewed yet | You haven't approved it or asked for changes |

> [!IMPORTANT]
> Tranche sends the PR's changes to the AI you choose, when it splits the PR and again when pieces change. `--deep` also sends the rest of the files the PR edits. Check that you're allowed to share the code. With an open model on your own computer, they aren't sent to an AI company.

## Use it with your team

Run this once. It opens a PR that adds one small file to your repository:

```sh
tranche setup owner/repo
```

<p align="center"><img src="brand/setup.svg" width="720" alt="Run tranche setup, merge the PR it opens, and the next big PR gets a comment that splits it into pieces your team can approve"></p>

<p align="center"><sub>The split is of a <a href="https://github.com/cloudflare/workers-sdk/pull/17742">real Cloudflare PR</a>. The approvals are an example.</sub></p>

After you merge it, Tranche comments on every big PR with the pieces, split by file. Your teammates don't have to install anything. [More about the setup](docs/github.md)

For an AI's split, with notes on what to check, split the PR on your computer and share it:

```sh
tranche share https://github.com/owner/repo/pull/123
```

Or let your computer do that for big PRs you open or are asked to review:

```sh
tranche watch owner/repo
```

Teammates approve pieces by commenting `/tranche approve 1 3`, or ask for changes with `/tranche changes 2: why`. Tranche updates the plan after every push. There's no server, API key or new account.

## Choose the AI

An AI suggests the split and writes the notes on what to check. Ordinary code does the rest, so no AI can lose part of a PR.

| AI | How to use it | Good to know |
| --- | --- | --- |
| Claude Code | The default | Uses your Claude Code login |
| [GitHub Copilot CLI](https://github.com/github/copilot-cli) | Add `--ai copilot` | Uses your Copilot credits |
| An open model with [Ollama](https://ollama.com) | Add `--ai ollama`, and set `TRANCHE_MODEL` to its name | Runs on your computer. Small models are slow and give much weaker notes. |
| None | Add `--ai none` | Splits by file. There are no notes on what to check. Approvals and "what changed since" work the same. |

[More about each one](docs/how-it-works.md#choosing-the-ai). To see where your code is sent, run `tranche where`. Companies can [lock Tranche to a model they run themselves](docs/private.md).

## Good to know

- The notes on what to check can point to a real bug, but they can also be wrong or miss one. Read the code too.
- On your own computer, approvals are only visible to you. On GitHub, your whole team sees them.
- It can split code in any language. Checking that pieces work in order covers Python, JavaScript, TypeScript, Go, Rust, Java, C#, C/C++, PHP and Ruby. [What each check covers](docs/how-it-works.md#languages).
- It follows what a file imports, but not what those files use in turn.
- It doesn't run the project's tests unless you ask it to.
- Some pieces are still big, usually because of one large test file.

[See how it works, all the options and the full list of limits](docs/how-it-works.md).

## Develop

```sh
git clone https://github.com/tranchehq/tranche && cd tranche
npm install
node src/cli.ts <PR link>
npm test && npm run typecheck
```

[MIT license](LICENSE)
