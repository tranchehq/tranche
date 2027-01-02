const FILE = ".github/workflows/tranche.yml", BRANCH = "add-tranche";
/** Calls GitHub's API and returns what `--jq` picked. Throws with GitHub's answer in `stderr`. */
export type Api = (args: string[], input?: string) => string;
export type Options = { minLines: number; mergeCheck: boolean };

/** The same files as in docs/github.md. A test compares them. */
export function workflow({ minLines, mergeCheck }: Options): string {
  const event = mergeCheck ? "pull_request_target" : "pull_request", said = "startsWith(github.event.comment.body, '/tranche')";
  return `name: Tranche

on:
  ${event}:
    types: [opened, synchronize, reopened, ready_for_review${mergeCheck ? ", edited" : ""}]
  issue_comment:
    types: [created${mergeCheck ? ", edited, deleted" : ""}]
${mergeCheck ? "  merge_group:\n    types: [checks_requested]\n" : ""}
permissions:
  contents: read
  pull-requests: write
${mergeCheck ? "  statuses: write\n" : ""}
jobs:
  review-plan:
    if: github.event_name == '${event}' || ${mergeCheck ? "github.event_name == 'merge_group' || " : ""}(github.event.issue.pull_request && ${mergeCheck ? `(${said} || startsWith(github.event.changes.body.from, '/tranche'))` : said})
    runs-on: ubuntu-latest
    timeout-minutes: 15
    concurrency:
      group: tranche-\${{ github.event.pull_request.number || github.event.issue.number${mergeCheck ? " || github.event.merge_group.head_sha" : ""} }}
    steps:
      - uses: tranchehq/tranche@main
        with:
          min-lines: ${minLines}
${mergeCheck ? "          merge-check: true\n" : ""}`;
}

const GUIDE = "https://github.com/tranchehq/tranche/blob/main/docs/github.md";
const body = (o: Options) => `This adds [Tranche](https://github.com/tranchehq/tranche). When someone opens a PR with ${o.minLines} or more lines to review, it comments with the change split into pieces. Teammates approve them with \`/tranche approve 1 3\`, and after another push they only read what changed.

- It starts once this is merged.
- It reads a PR's changes and never runs its code. There's no server, API key or new account.
${o.mergeCheck ? `- It adds a check named **Tranche**. The check only blocks merging after you [require it in the repository's settings](${GUIDE}#block-merging-until-every-piece-is-approved).\n` : ""}- To remove it, delete \`${FILE}\`.

[How it works for teams](${GUIDE})
`;

/** A branch name in an address. It can hold a # or a %, and its slashes stay. */
const inUrl = (branch: string) => branch.split("/").map(encodeURIComponent).join("/");
const answer = (e: unknown) => String((e as { stderr?: unknown }).stderr || (e as Error).message);
const failed = (doing: string, e: unknown) => new Error(`couldn't ${doing}: ${answer(e).trim().split("\n")[0].replace(/^gh: /, "")}`);
const missing = (e: unknown) => /HTTP 404/.test(answer(e));

/** Opens a PR that adds Tranche's workflow. Everything that could stop it is checked before anything is made. */
export function setUp(name: string, o: Options, api: Api): { url: string; isNew: boolean } {
  const asked = name.replace(/^https:\/\/github\.com\//i, "").replace(/(\.git)?\/?$/, "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(asked) || asked.split("/").some((x) => /^\.+$/.test(x))) throw new Error("which repository? For example: tranche setup owner/repo");
  if (!Number.isSafeInteger(o.minLines) || o.minLines < 1) throw new Error("--min-lines has to be a whole number, like 300.");
  let repo: { full: string; branch: string; push: boolean; archived: boolean };
  try { repo = JSON.parse(api([`repos/${asked}`, "--jq", "{full: .full_name, branch: .default_branch, push: (.permissions.push // false), archived} | tojson"])); }
  catch (e) { throw missing(e) ? new Error(`can't find ${asked} on GitHub, or your account can't see it.`) : failed(`look at ${asked}`, e); }
  const at = `repos/${repo.full}`, owner = repo.full.split("/")[0];
  if (repo.archived) throw new Error(`${repo.full} is archived, so nothing can be added to it.`);
  if (!repo.push) throw new Error(`you need write access to ${repo.full} to set this up. Someone who has it can run: tranche setup ${repo.full}`);
  try { api([`${at}/contents/${FILE}?ref=${encodeURIComponent(repo.branch)}`, "--jq", ".sha"]); return { url: `https://github.com/${repo.full}/blob/${inUrl(repo.branch)}/${FILE}`, isNew: false }; }
  catch (e) { if (!missing(e)) throw failed(`look at ${repo.full}`, e); }
  const link = (() => { try { return api([`${at}/pulls?state=open&head=${owner}:${BRANCH}`, "--jq", ".[0].html_url // empty"]); } catch (e) { throw failed("look for open PRs", e); } })();
  if (link) return { url: link, isNew: false };
  // Without this scope GitHub only says "Not Found", after the branch is already there. Some tokens don't list scopes.
  const scopes = (() => { try { return api(["user", "-i"]).match(/^x-oauth-scopes:(.*)$/im)?.[1].split(",").map((s) => s.trim()).filter(Boolean) ?? []; } catch { return []; } })();
  if (scopes.length && !scopes.includes("workflow")) throw new Error("GitHub needs your permission to add workflow files. Run this, then try again:\n  gh auth refresh -h github.com -s workflow");
  let from: string;
  try { from = api([`${at}/git/ref/heads/${inUrl(repo.branch)}`, "--jq", ".object.sha"]); } catch (e) { throw /HTTP (404|409)/.test(answer(e)) ? new Error(`${repo.full} has no commits yet. Add one first, then try again.`) : failed(`read ${repo.branch}`, e); }
  const post = (path: string, data: object, jq: string, method = "POST") => api([`${at}/${path}`, "-X", method, "--input", "-", "--jq", jq], JSON.stringify(data));
  try { post("git/refs", { ref: `refs/heads/${BRANCH}`, sha: from }, ".ref"); }
  catch (e) { throw /already exists/i.test(answer(e)) ? new Error(`${repo.full} already has a branch called ${BRANCH}, with no open PR. If nobody needs it, delete it and try again.`) : failed("make a branch", e); }
  try { post(`contents/${FILE}`, { message: "Add Tranche", content: Buffer.from(workflow(o)).toString("base64"), branch: BRANCH }, ".commit.sha", "PUT"); }
  catch (e) {
    // The branch was made just above and holds nothing new.
    try { api([`${at}/git/refs/heads/${BRANCH}`, "-X", "DELETE"]); } catch { throw new Error(`${failed("add the file", e).message}\nThe empty branch ${BRANCH} is still there, and you can delete it.`); }
    throw failed("add the file, so nothing was changed", e);
  }
  try { return { url: post("pulls", { title: "Add Tranche to review big PRs in pieces", head: BRANCH, base: repo.branch, body: body(o) }, ".html_url"), isNew: true }; }
  catch (e) { throw new Error(`${failed("open the PR", e).message}\nThe file is on the branch ${BRANCH}. To open the PR yourself: https://github.com/${repo.full}/compare/${encodeURIComponent(repo.branch)}...${BRANCH}?expand=1`); }
}
