import { makePlan } from "./plan.ts";
import { bring } from "./report.ts";
import { approve, snapshot, type Review } from "./review.ts";
import { git } from "./git.ts";
import { generatedFiles } from "./kinds.ts";
import { readChange } from "./units.ts";

/** Asks GitHub's API, and gives back one line per result of `--jq`. */
export type Api = (args: string[]) => string;
export type Approval = { commit: string; when: string; by: string; /** GitHub took it back, for example after a push. */ dropped: boolean };

/** The last time someone approved a PR on GitHub, even if GitHub dropped the approval later. */
export function lastApproval(api: Api, slug: string, number: string, by?: string): Approval {
  const who = by ?? api(["user", "--jq", ".login"]), rows = <T,>(path: string, jq: string): T[] => api([`repos/${slug}/${path}?per_page=100`, "--paginate", "--jq", jq]).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const mine = rows<{ id: number; by: string; state: string; commit: string | null; when: string }>(`pulls/${number}/reviews`, `.[] | {id, by: .user.login, state, commit: .commit_id, when: .submitted_at} | tojson`).filter((r) => r.by?.toLowerCase() === who.toLowerCase() && r.commit);
  // A dropped review no longer says what it was, but the PR's history does.
  const was = new Map(mine.some((r) => r.state === "DISMISSED") ? rows<{ id: number; state: string }>(`issues/${number}/events`, `.[] | select(.event == "review_dismissed") | {id: .dismissed_review.review_id, state: .dismissed_review.state} | tojson`).map((e) => [e.id, e.state]) : []);
  const last = mine.filter((r) => r.state === "APPROVED" || (r.state === "DISMISSED" && was.get(r.id) === "approved")).sort((a, b) => a.when.localeCompare(b.when)).at(-1);
  if (!last) throw new Error(`${by ? `${by} hasn't` : "you haven't"} approved this PR on GitHub, so there's nothing to compare with. To split it: tranche https://github.com/${slug}/pull/${number}`);
  return { commit: last.commit!, when: last.when, by: last.by, dropped: last.state === "DISMISSED" };
}

/** The version someone approved on GitHub, as if they had approved every piece of it here. */
export async function asReview(api: Api, repo: string, slug: string, number: string, a: Approval, title: string): Promise<Review> {
  // Measured from the branch the PR goes into. The newest version can start from an older commit than the approved one did.
  const branch = api([`repos/${slug}/pulls/${number}`, "--jq", ".base.sha"]), base = api([`repos/${slug}/compare/${branch}...${a.commit}`, "--jq", ".merge_base_commit.sha"]);
  try { bring(repo, base, a.commit); } catch { throw new Error(`GitHub no longer has the version ${a.by} approved (${a.commit.slice(0, 8)}), so it can't be compared.`); }
  // Kept, so later versions can be compared with it even after a force-push.
  for (const x of [a.commit, base]) git(repo, ["update-ref", `refs/tranche/seen/${x}`, x]);
  const c = readChange(repo, base, a.commit);
  if (!c.units.length) throw new Error(`the PR was still empty when ${a.by} approved it, so all of it is new.`);
  const r = snapshot(c, (await makePlan(c, title, undefined, () => {}, generatedFiles(c))).pieces);
  return approve(r, r.pieces.map((_, i) => i + 1), a.by, a.when);
}
