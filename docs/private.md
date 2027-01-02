# Keep code on your own network

Tranche can use an AI model you run yourself, and lock everyone's copy to it. This is new, and no company has used it yet. We haven't found out which open models give good enough advice, so try it on changes you know well first.

## Set it up

**1. Run a model.** Install [Ollama](https://ollama.com) on a machine your developers can reach, and download a model there. Put it behind HTTPS and your usual access controls: Ollama has no login of its own.

**2. Lock each computer to it.** As an administrator, save this file as `/etc/tranche/policy.json`, or `C:\ProgramData\tranche\policy.json` on Windows:

```json
{ "ai": "ollama", "host": "https://ai.example.internal", "model": "your-model" }
```

Only administrators should be able to change the file and its folder. Leave out `host` to use a model on each person's own computer.

**3. Check it.** Run this as a normal user:

```sh
tranche where
```

It shows where code is sent, which file locked it, and the latest requests. It warns you if that user could change the file.

## What the lock does

- `--ai`, `TRANCHE_AI`, `OLLAMA_HOST` and `TRANCHE_MODEL` can't override what the file sets.
- If the file is missing from its folder, can't be read or has a mistake in it, Tranche stops and sends nothing.
- Models that run on Ollama's own servers are refused.
- If you lock it to Copilot, leave out `model` only if any model is fine: Copilot then picks one itself.
- Automatic fixes only work with Claude, so they're refused when the file sets another AI. `tranche fix` still prints a message people can paste, and Tranche can't control where they paste it.
- Each request is noted in `~/.tranche/requests.jsonl` before it's sent: when, where to, which model, what it was about and how big. It never includes code.

One of Tranche's tests does a whole review of a local branch, from the split to the next push, with every connection blocked except to the same computer. It runs on every change to Tranche.

## What it doesn't do

- **It isn't a firewall.** It stops mistakes, not someone determined to get around it. They could change their copy of Tranche, or paste code somewhere else. To enforce it, block AI services on your network too.
- **The log is for checking, not evidence.** It's on each person's computer, and they can edit it.
- **GitHub still sees what you send it.** Tranche downloads PRs from GitHub, and `tranche share` and `tranche watch` post piece titles, advice and possible bugs there. To stay off GitHub, review a local branch: `tranche main..my-branch`.
- PR links only work with github.com, not GitHub Enterprise Server or GitLab. Local branches work with any of them.
- `--check` runs the project's own command, which can use the network.
