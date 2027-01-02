type Step = string | { any: "name" | "path" | "folders" };
/**
 * Whether a pattern fits a path: `*` and `?` stay inside one folder, `**` doesn't, and two stars with a slash are any number of folders. `below` also takes
 * everything inside a folder that fits, and without `self` only that. It walks the path once, because as a regular expression a few stars can take hours.
 */
export function fits(pattern: string, path: string, { below = false, self = true, floating = false, deep = true } = {}): boolean {
  const steps: Step[] = [...(floating ? [{ any: "folders" } as Step] : []), ...(pattern.match(/\*\*\/|\*\*|[\s\S]/g) ?? []).flatMap((x): Step[] => (x === "**/" ? (deep ? [{ any: "folders" }] : [{ any: "name" }, "/"]) : x === "**" && deep ? [{ any: "path" }] : x[0] === "*" ? [{ any: "name" }] : [x]))];
  let at = new Set<number>();
  /** Every wildcard can also stand for nothing. */
  const enter = (to: Set<number>, i: number) => { for (; ; i++) { to.add(i); if (typeof steps[i] !== "object") return; } };
  enter(at, 0);
  for (const c of path) {
    if (below && c === "/" && at.has(steps.length)) return true;
    const next = new Set<number>();
    for (const i of at) {
      const s = steps[i];
      if (s === undefined) continue;
      if (typeof s === "string") { if (s === "?" ? c !== "/" : s === c) enter(next, i + 1); }
      else if (s.any === "folders") { next.add(i); if (c === "/") enter(next, i + 1); }
      else if (s.any === "path" || c !== "/") enter(next, i);
    }
    at = next; if (!at.size) return false;
  }
  return self && at.has(steps.length);
}
