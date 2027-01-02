import { git } from "./git.ts";

/** Whether a copy was downloaded without file contents, which Git then gets when they're needed. */
const partial = new Map<string, boolean>();
const isPartial = (repo: string) => {
  if (!partial.has(repo)) { let p = false; try { p = !!git(repo, ["config", "--get-regexp", "^remote\\..*\\.(promisor|partialclonefilter)$"]); } catch { /* a full copy */ } partial.set(repo, p); }
  return partial.get(repo)!;
};

/** The contents of many blobs in one go. One that can't be found is null. */
export function blobs(repo: string, ids: string[]): Map<string, string | null> {
  const want = [...new Set(ids)], got = new Map<string, string | null>(); if (!want.length) return got;
  const read = (some: string[], env?: Record<string, string>) => {
    const out = git(repo, ["cat-file", "--batch"], some.join("\n") + "\n", env); let at = 0;
    for (const id of some) {
      const end = out.indexOf("\n", at), size = out.slice(at, end).match(/^[0-9a-f]+ blob (\d+)$/)?.[1];
      at = end + 1; if (size === undefined) { got.set(id, null); continue; }
      got.set(id, out.slice(at, at + +size)); at += +size + 1;
    }
  };
  if (!isPartial(repo)) { read(want); return got; }
  // PRs are downloaded without file contents. What isn't here yet is fetched in one go: Git would otherwise ask for it one at a time.
  try { read(want, { GIT_NO_LAZY_FETCH: "1" }); } catch { for (const id of want) got.set(id, null); }
  const lack = want.filter((id) => got.get(id) === null); if (!lack.length) return got;
  try { git(repo, ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "-q", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "--stdin", "origin"], lack.join("\n") + "\n"); } catch { /* Git still gets them below, only slower */ }
  read(lack); return got;
}

/** The files in one version of the repository. Links and submodules are only listed in `modes`, since they have no code of their own. */
export function version(repo: string, head: string, /** Contents already read, by blob. Versions of one repository can share it. */ seen = new Map<string, string | null>()) {
  let ids: Map<string, string> | undefined; const modes = new Map<string, string>(), text = new Map<string, string | null>();
  const tree = () => {
    if (!ids) { ids = new Map(); for (const l of git(repo, ["ls-tree", "-r", "-z", head]).split("\0")) if (l) { const path = l.slice(l.indexOf("\t") + 1), [mode, , id] = l.split(/[ \t]/); modes.set(path, mode); if (mode.startsWith("100")) ids.set(path, id); } }
    return ids;
  };
  const ready = (paths: string[]) => {
    const need = [...new Set(paths)].filter((p) => !text.has(p));
    for (const [id, s] of blobs(repo, need.flatMap((p) => { const id = tree().get(p); return id && !seen.has(id) ? [id] : []; }))) seen.set(id, s);
    for (const p of need) text.set(p, seen.get(tree().get(p) ?? "") ?? null);
  };
  return { got: (p: string) => text.has(p), files: () => [...tree().keys()], text: (p: string) => { if (!text.has(p)) ready([p]); return text.get(p)!; }, ready, mode: (p: string) => { tree(); return modes.get(p); } };
}
