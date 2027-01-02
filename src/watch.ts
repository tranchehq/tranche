import { execFileSync } from "node:child_process";
import { BOT, hasPlan } from "./action.ts";
import { tool } from "./tools.ts";

type Pr = { number: number; draft: boolean; head: string; author: string; reviewers: string[] };
export type Hub = {
  me: string;
  open(): Pr[];
  lines(number: number): number;
  /** True when a plan is already on the PR, from you or someone in the project. Tranche ignores the ones from strangers. */
  planned(number: number): boolean;
};

export function hub(repo: string): Hub {
  const gh = (path: string, jq: string, ...more: string[]) => execFileSync(tool("gh")[0], ["api", path, "--jq", jq, ...more], { maxBuffer: 1 << 27, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const rows = (s: string) => s.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const me = gh("user", ".login");
  return {
    me,
    open: () => rows(gh(`repos/${repo}/pulls?state=open&per_page=100`, ".[] | {number, draft, head: .head.sha, author: .user.login, reviewers: [.requested_reviewers[].login]} | tojson", "--paginate")),
    lines: (n) => Number(gh(`repos/${repo}/pulls/${n}`, ".additions + .deletions")),
    planned: (n) => rows(gh(`repos/${repo}/issues/${n}/comments?per_page=100`, ".[] | {login: .user.login, body, role: .author_association} | tojson", "--paginate"))
      .some((c) => (c.login === BOT || c.login === me || ["OWNER", "MEMBER", "COLLABORATOR"].includes(c.role)) && hasPlan(c.body, c.login === BOT)),
  };
}

/** One look at the repo. Handles only PRs you opened or were asked to review, once per version. */
export async function look(h: Hub, seen: Set<string>, minLines: number, share: (number: number) => Promise<void>, log: (s: string) => void): Promise<void> {
  for (const pr of h.open()) {
    const key = `${pr.number} ${pr.head}`;
    if (pr.draft || seen.has(key) || !(pr.author === h.me || pr.reviewers.includes(h.me))) continue;
    if (h.lines(pr.number) >= minLines && !h.planned(pr.number)) {
      log(`#${pr.number}: splitting`);
      // Remembered first, so a PR that fails isn't sent to Claude again until it changes.
      seen.add(key);
      try { await share(pr.number); } catch (e) { log(`#${pr.number}: skipped, ${(e as Error).message}`); }
    }
    seen.add(key);
  }
}
