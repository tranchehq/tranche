import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

/** What to start for a program: its command, and anything that goes before the arguments. */
export type Start = [cmd: string, before: string[]];
const lost = (name: string) => Object.assign(new Error(`can't find ${name}`), { code: "ENOENT" });

/**
 * Windows looks in the current folder before PATH, so a pull request with its own `git.exe` or `claude.exe` could get it run.
 * This only looks in PATH. npm also installs programs there as `.cmd` files, which need a shell, so this starts what they point to.
 */
export function onWindows(name: string, path = process.env.PATH ?? "", node = process.execPath): Start {
  for (const raw of path.split(delimiter)) {
    const dir = raw.replace(/^"|"$/g, "");
    if (!isAbsolute(dir)) continue;
    if (existsSync(join(dir, `${name}.exe`))) return [join(dir, `${name}.exe`), []];
    const shim = join(dir, `${name}.cmd`);
    if (!existsSync(shim)) continue;
    const to = [...readFileSync(shim, "utf8").matchAll(/"%(?:~dp0|dp0%)[\\/]?([^"%]+)"[ \t]+%\*/g)].at(-1)?.[1];
    if (!to) continue;
    const file = resolve(dirname(shim), to.replaceAll("\\", "/"));
    if (existsSync(file)) return /\.exe$/i.test(file) ? [file, []] : [node, [file]];
  }
  throw lost(name);
}

const found = new Map<string, Start>();
export function tool(name: string): Start {
  if (process.platform !== "win32") return [name, []];
  const key = `${name}\0${process.env.PATH}`;
  if (!found.has(key)) found.set(key, onWindows(name));
  return found.get(key)!;
}

let py: Start | undefined;
/** Python 3 is called `python3` on macOS and Linux, and usually `python` or `py` on Windows, where `python3` can be a link to the store. */
export function python(): Start {
  if (process.platform !== "win32") return ["python3", []];
  for (const [name, ...before] of py ? [] : [["python3"], ["python"], ["py", "-3"]]) {
    try { const [cmd, first] = tool(name), all = [...first, ...before]; if (/^Python 3/.test(spawnSync(cmd, [...all, "--version"], { encoding: "utf8", timeout: 20_000 }).stdout ?? "")) { py = [cmd, all]; break; } } catch { /* try the next name */ }
  }
  if (!py) throw lost("python3");
  return py;
}

/**
 * Text that's safe in a command people copy. Branch names come from strangers. PowerShell and the older Command Prompt only
 * agree on double quotes, and some characters still do things inside those, so names with them aren't printed.
 */
export const quote = (s: string, windows = process.platform === "win32") =>
  /^[\w./-]+$/.test(s) ? s : !windows ? `'${s.replaceAll("'", "'\\''")}'` : /["$`%!\u201c-\u201f\p{Cc}]/u.test(s) ? "NAME-WITH-SYMBOLS" : `"${s.replace(/\\+$/, "$&$&")}"`;
