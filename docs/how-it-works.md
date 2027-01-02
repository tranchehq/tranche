# How Tranche works

An AI suggests the split. Plain code checks it. This page says Claude, the default, but [other AIs](#choosing-the-ai) do the same job.

## Splitting a PR

1. Code breaks the PR into its smallest separate edits.
2. Claude groups and orders them. It has no tools and only sees the diff.
3. Code checks that every edit is used exactly once and that the final piece matches the original PR byte for byte.
4. In [the languages it can read](#languages), code also checks that no piece uses something before it's added or after it's removed. Pieces that fail are joined.
5. If a piece is over 300 lines and can be divided, Claude gets one more try. The new split is kept only if it passes the same checks.

## Looking harder with `--deep`

`tranche <link or branch> --deep` has the AI read each piece again, only to look for bugs. What it finds is listed under **Possible bugs**, with where it is and what goes wrong.

- It gets every line of the piece, and the rest of each file the piece edits if that's under 80,000 characters. A normal run sends only the changes, and only the first 260 lines of each edit.
- It makes one request per piece, or more if the piece is very long. Generated files are skipped.
- If you already split this version, it keeps that split. Pieces you approved, or that were already read like this, are skipped. `--replan` starts over.
- After a push, old findings stay and are marked as old. Add `--deep` again to read the pieces that changed.
- It can raise a piece's risk, never lower it.

In a small test on 7 AI-written PRs with 171 bugs their authors fixed later, it named 32 of them, and a normal run named 6. It still missed most, and we haven't checked how many of its other findings are real. The matches were checked by AI, not by a person.

## After another push

Once you've approved pieces or asked for changes, the next report keeps the same pieces and marks each one. Code works out the marks, not Claude:

- **Still approved**: the edits, the lines around them, the rest of those files, and any files they directly rely on are all unchanged. If Tranche can't follow what a file uses, because it doesn't read that language, it says so here.
- **Check again**: the edits are the same, but one of those files changed.
- **Changed**: shows only what differs from the version you last read, whether you approved it or asked for changes. That includes edits the author took out again.
- **Needs changes**: you asked for changes, and the piece is still the same.
- **Not reviewed yet**

Edits that only came from merging or rebasing onto the base branch are left out, and the report says how many lines and where. Ones that share a name with new lines nearby are shown too, in a block of their own marked as coming from the base branch. They don't count as lines to read. If they're right next to the PR's own edits, the piece is marked **Check again**. If both sides changed the same place, the author had to choose what to keep, so everything the PR does there is shown again, with any lines you read that were dropped.

A renamed file keeps its piece and is marked **Check again**.

When a piece has new lines, Claude writes new advice for it. If that doesn't work, or on GitHub, the old advice stays and is marked as old, because it may describe something already fixed. To put new advice on GitHub, run Tranche on your computer again, then `tranche share`.

Reports on your computer show every new line. GitHub limits how long a comment can be, so a very big push may be cut short there. The report says so and links to the rest.

A decision covers the version in the last report, not anything pushed since. `--replan` asks Claude for a new split with fresh advice, and keeps your decisions. `tranche undo <link or branch> 2` takes back what you decided about piece 2, so it counts as not reviewed again.

## Sending a piece back

`tranche changes <link or branch> 2 --note "what's wrong"` marks a piece as needing changes. There are two ways to get it fixed:

- **Paste it:** `tranche fix <link or branch>` prints a message with your notes and where the code is. Give it to whichever AI wrote the code. It costs nothing to make.
- **Automatic:** `tranche fix <link or branch> --run`, or `--fix` on the `changes` command, has Claude make the fix. It uses your Claude Code login. Copilot and open models can't do this part yet.

In automatic mode:

- Claude works on a copy of the repository. It can read and edit files there, but it can't run commands, use the internet or open files anywhere else. That means it can read all the code in that version, not just the PR's changes.
- The fix goes on a branch named `tranche-fix/...`. Your branch doesn't change and nothing is pushed. Tranche prints the command that adds the fix once you've read it.
- Tranche compares the versions and lists anything that changed outside the pieces you sent back. This doesn't rely on what the AI says.
- Nothing is run or tested, so run your tests before you merge.

After the fix is on your branch, the next report shows only what's new. If other pieces changed too, it says which.

## Choosing the AI

Use `--ai claude`, `--ai copilot`, `--ai ollama` or `--ai none`, or set `TRANCHE_AI` to use the same one every time. `TRANCHE_MODEL` picks the model. Each one gets the PR's changes and no tools. [Automatic fixes](#sending-a-piece-back) are the exception.

- **Claude Code** uses the `sonnet` model unless you choose another.
- **GitHub Copilot** chooses a model itself unless you name one that your plan includes. Copilot CLI may keep its own history of the prompts, in `~/.copilot`.
- **Ollama** has no default, so set `TRANCHE_MODEL`. Tranche refuses models that run on Ollama's servers, and splits by file if a PR is too big for the model. `OLLAMA_HOST` can point to another computer, and then the changes are sent there. A company can [lock everyone to its own model](private.md).
- **None** splits by file with ordinary code. A file stays with its tests, the files others rely on come first, and small neighbours share a piece. Nothing says what to check. Tranche also does this when an AI answers but its split can't be used, and the report says so.

`tranche where` shows which AI is used and the latest requests. They are noted in `~/.tranche/requests.jsonl`, without any code.

In one test, on a 500-line change with two bugs added on purpose, Claude and Copilot named both. A small open model (`qwen3.5:4b` on a Mac with 8 GB of memory) made a valid split in about 7 minutes but named neither. It also wrote that one piece had "no risk", so don't treat a calm note as an all-clear.

## Languages

Splitting, the byte-for-byte check and approvals work for any language. These checks need to read the code:

| Language | Uses code before it's added or after it's removed | Follows links between files |
| --- | --- | --- |
| Python, JavaScript, TypeScript | ✅ Every name in the file | ✅ Imports |
| Go, Rust, Java, C#, C/C++, PHP, Ruby | ✅ Names this PR adds or removes | ✅ Types, functions and imports named in the file |
| Anything else, such as Kotlin and Swift | ❌ | ❌ |

If part of a file can't be read, often because of C or C++ macros, the report says so. For a full check in any language, pass your build command with `--check`, including the step that installs what it needs.

## Review levels

- **Cleared**: code proves that nothing but comments, formatting or docs changed. Works for Python, JavaScript, TypeScript, Rust and Go. Claude can't clear anything. This is rare in real PRs.
- **Quick look**: only new tests, only generated files (but not lock files, since they decide which outside code runs), only doc comments, or code moved without edits.
- **Normal review**
- **Careful review**: a sensitive path, a workflow that can write, publish or use secrets, a changed workflow command, or a high risk according to Claude.

Lockfiles, snapshots and generated files aren't counted as lines to review. Moved lines aren't either, but only if they're exact copies moved between files.

## Options

| Option | What it does |
| --- | --- |
| `main..my-branch` | Uses a local branch instead of a GitHub PR |
| `--repo ../my-repo --base main --head my-branch` | The same, from another folder |
| `--check "npm ci && npm test"` | Runs a command on every piece, each in a clean copy, so include the step that installs what it needs. This runs the PR's code on your machine, so only use it on code you trust. If it fails, Tranche shows the end of its output and exits with an error. |
| `--note "why"` | With `tranche changes`: what needs to change |
| `--fix` | With `tranche changes`: have Claude make the fix right away |
| `--run` | With `tranche fix`: have Claude make the fix, instead of printing a message |
| `--ai copilot` | Uses [another AI](#choosing-the-ai) |
| `--replan` | Asks for a new split and keeps your approvals |

- To mark more paths as sensitive, add a `tranche.json` where you run it: `{ "careful": ["^src/ledger/"] }`
- Reports, downloads and approvals are saved in `~/.tranche`. `TRANCHE_HOME` changes that folder.
- `tranche show` prints one piece's code. Each piece is also a local Git branch, `tranche/<name>/<number>`, built on the one before. Tranche removes its own old branches when the change is updated.

## Limits

- Claude's advice can be wrong or miss problems.
- The checks read names, not types. They can miss a wrong argument or a missing interface method, so they don't replace a build.
- A new file, or one unbroken edit, can't be divided between pieces.
- Splits and review levels can vary between runs.
- Approvals are saved in `~/.tranche/reviews/` on your computer. To share them with your team, [use Tranche on GitHub](github.md).
- "Still approved" covers the files Tranche can see that a piece uses. It looks through index files, `@/` paths, workspace packages and `import()`, but not at what the imported files use in turn. It can miss names that only a build tool's settings explain, a Python function reached through a module that only imports it (`import api`, then `api.pay()`), and Go's `init()` functions. When a package's version changes, code that imports it is marked **Check again**. For `package-lock.json`, so is a package whose contents changed under the same version number. That works for npm, Python, Go, Rust, Ruby, Java, C# and PHP packages, if the package and its import have similar names. It can miss a call like `order.total()` when nothing in that file says what `order` is. It doesn't notice settings that change how code runs, like environment variables or how strict TypeScript is. It can't follow links in languages it doesn't read, such as Kotlin, Swift or shell, and says so.
- Your own tests don't run unless you pass `--check`.
