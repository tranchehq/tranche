import { posix } from "node:path";

type Kind = "js" | "py" | "go" | "rs" | "rb" | "java" | "cs" | "php";
type Pair = [name: string, version: string];
const pairs = (t: string, re: RegExp) => [...t.matchAll(re)].map((m): Pair => [m[1], (m[2] ?? "").trim()]);
/** Fills in versions that are kept under a name of their own, like `$ver` or `${ver}`. */
const filled = (v: string, vars: Map<string, string>, depth = 0): string => (depth > 5 ? v : v.replace(/\$\{([\w.-]+)\}|\$(\w+)/g, (x, a, b) => { const to = vars.get(a ?? b) ?? vars.get((a ?? b).split(".").at(-1)); return to === undefined ? x : filled(to, vars, depth + 1); }));
/** `"a>b@^1"` in a list of overrides is about b. */
const overridden = (o: unknown): Pair[] => Object.entries(o ?? {}).map(([k, v]) => [k.match(/((?:@[^/>@]+\/)?[^/>@]+)(?:@[^>]*)?$/)?.[1] ?? k, JSON.stringify(v)]);
const inQuotes = (t: string) => [...pairs(t, /["']([\w.-]+)(?:\[[^\]"']*\])?\s*(\(?\s*[=<>~!][^"']*)["']/g), ...pairs(t, /["']([\w.-]+)(?:\[[^\]"']*\])?\s*@\s*([^"'\s]+:\/\/[^"']*)["']/g)];
const byLine = (t: string) => [...pairs(t, /^[ \t]*([\w.-]+)(?:\[.*?\])?\s*([=<>~!][^#;\n\\]*)/gm), ...pairs(t, /^[ \t]*([\w.-]+)(?:\[.*?\])?\s*@\s*(\S+)/gm)];
const inTables = (t: string) => pairs(t, /^\[(?:.*\.)?(?:dev-|build-)?dependencies\.["']?([\w-]+)["']?\]\s*\n((?:(?!\[).*\n?)*)/gm);
/** Packages of the project itself are in there too. Their version says nothing that their code doesn't. */
const locked = (t: string) => pairs(t.replace(/^\[\[package\]\]\n(?:(?!\[\[).*\n?)*/gm, (p) => (/^source = \{ (editable|virtual|directory) = /m.test(p) ? "" : p)), /^name = "([^"]+)"\n(version = "[^"]+"(?:\nsource = [^\n]*(?:git|url)[^\n]*)?)/gm);

/** Files that say which version of each package a project uses, with a way to read one. */
const LISTS: [RegExp, Kind, (text: string) => Pair[]][] = [
  [/^package\.json$/, "js", (t) => { const j = JSON.parse(t); return [...["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((k) => Object.entries(j[k] ?? {}).map(([n, v]): Pair => [n, JSON.stringify(v)])), ...[j.overrides, j.resolutions, j.pnpm?.overrides].flatMap(overridden)]; }],
  [/^(package-lock|npm-shrinkwrap)\.json$/, "js", (t) => {
    // A package from a Git address keeps its version number when the commit changes.
    const j = JSON.parse(t), ver = (v: any) => [[v.version, ...(/^(git|https?:.*(github|gitlab|bitbucket|codeload))/.test(v.resolved ?? "") ? [v.resolved] : [])].join(" "), v.integrity ?? "", v.resolved ?? ""].join("\0");
    return j.packages ? Object.entries<any>(j.packages).flatMap(([k, v]): Pair[] => { const n = k.split("node_modules/"); return n.length === 2 ? [[n[1], ver(v)]] : []; }) : Object.entries<any>(j.dependencies ?? {}).map(([n, v]) => [n, ver(v)]);
  }],
  [/^pnpm-lock\.yaml$/, "js", (t) => /^lockfileVersion: '?5/m.test(t) ? pairs(t, /^ {2,6}'?((?:@[^\s:'/]+\/)?[^\s:'/]+)'?: (\d[^\s(_]*)$/gm) : pairs(t, /^ +'?([^'\s:]+)'?:\n +specifier: .*\n +version: '?([^('\s]+)/gm)],
  [/^pnpm-workspace\.yaml$/, "js", (t) => pairs(t, /^ +["']?([^"'\s:]+)["']?: +["']?([~^<>=]*\d[^"'\s]*)/gm)],
  [/^yarn\.lock$/, "js", (t) => [...t.matchAll(/^(\S.*):\n +version:? "?([^"\n]+)"?(?:\n +(?:resolved|resolution):? "?([^"\n]*(?:git|codeload)[^"\n]*))?/gm)].flatMap((m) => [...m[1].matchAll(/(?:^|[\s,"])(@?[^@",\s]+)@/g)].map((n): Pair => [n[1], m[2] + (m[3] ?? "")]))],
  [/^bun\.lock$/, "js", (t) => pairs(t, /^ +"([^"]+)": \["(?:@?[^@"]+)@([^"]+)"/gm)],
  [/^((requirements|constraints)[^/]*|requirements\/[^/]+)\.(txt|in)$/, "py", byLine],
  [/^pyproject\.toml$/, "py", (t) => [...inQuotes(t), ...pairs(t, /^"?([\w.-]+)"?\s*=\s*(["'{].*)$/gm), ...inTables(t)]],
  [/^(poetry|uv|pdm)\.lock$/, "py", (t) => [...locked(t), ...[...t.matchAll(/^\[\[package\]\]\n([\s\S]*?)(?=^\[\[|(?![\s\S]))/gm)].flatMap((m): Pair[] => { const n = m[1].match(/^name = "([^"]+)"/m)?.[1], r = m[1].match(/^(?:resolved_reference|revision) = "([^"]+)"/m)?.[1]; return n && r ? [[n, r]] : []; })]],
  [/^Pipfile$/, "py", (t) => pairs(t, /^"?([\w.-]+)"?\s*=\s*(["'{].*)$/gm)],
  [/^Pipfile\.lock$/, "py", (t) => { const j = JSON.parse(t); return ["default", "develop"].flatMap((k) => Object.entries<any>(j[k] ?? {}).map(([n, v]): Pair => [n, `${v.version ?? ""} ${v.ref ?? ""}`])); }],
  [/^setup\.py$/, "py", inQuotes],
  [/^setup\.cfg$/, "py", byLine],
  [/^(environment|conda)[^/]*\.ya?ml$/, "py", (t) => pairs(t, /^[ \t]*-\s*["']?(?:[\w-]+::)?([\w.-]+)(?:\[.*?\])?\s*([=<>~!@][^#"'\n]*)/gm)],
  [/^go\.mod$/, "go", (t) => pairs(t, /^[ \t]*(?:require\s+|replace\s+)?([\w.-]+\.[\w-]+\/[^\s]+|[\w.-]+\.[a-z]+)\s+((?:v\S+\s+)?=> .*|v\S+)/gm)],
  [/^Cargo\.toml$/, "rs", (t) => [...pairs(t, /^([\w-]+)\s*=\s*(["{].*)$/gm), ...inTables(t)]],
  [/^Cargo\.lock$/, "rs", (t) => locked(t.replace(/^\[\[package\]\]\n(?:(?!\[\[).*\n?)*/gm, (p) => (/^source = /m.test(p) ? p : "")))],
  [/^(Gemfile|[^/]+\.gemspec)$/, "rb", (t) => pairs(t, /^[ \t]*(?:gem|\w+\.add_(?:runtime_|development_)?dependency)[\s(]+["']([^"']+)["']\s*,?(.*)$/gm)],
  [/^Gemfile\.lock$/, "rb", (t) => [...pairs(t, /^ {4}([^\s(]+) \(([^)]+)\)/gm), ...[...t.matchAll(/^GIT\n(?: +.*\n)*? +revision: (\S+)\n((?: +.*\n)*)/gm)].flatMap((m) => pairs(m[2], /^ {4}([^\s(]+)/gm).map(([n]): Pair => [n, m[1]]))]],
  [/^pom\.xml$/, "java", (t) => {
    const s = t.replace(/<!--[\s\S]*?-->/g, ""), vars = new Map([...s.matchAll(/<([\w.-]+)>([^<>]*)<\/\1>/g)].map((m) => [m[1], m[2].trim()])), tag = (x: string, k: string) => x.match(new RegExp(`<${k}>\\s*([^<]*?)\\s*</${k}>`))?.[1] ?? "";
    return [...s.matchAll(/<(dependency|parent|plugin)>([\s\S]*?)<\/\1>/g)].map((m): Pair => [`${tag(m[2], "groupId")}:${tag(m[2], "artifactId")}`, filled(tag(m[2], "version"), vars)]);
  }],
  [/\.gradle(\.kts)?$/, "java", (t) => {
    const vars = new Map([...t.matchAll(/\b([\w.]+?)\s*(?::\s*String\s*)?=\s*["']([^"'\n]+)["']/g)].map((m) => [m[1].split(".").at(-1)!, m[2]]));
    return [...pairs(t, /["']([\w.-]+:[\w.-]+):([^"'\s]+)["']/g).map(([n, v]): Pair => [n, filled(v, vars)]), ...[...t.matchAll(/group\s*[:=]\s*["']([^"']+)["']\s*,\s*name\s*[:=]\s*["']([^"']+)["']\s*,\s*version\s*[:=]\s*["']?([^"',)\s]+)/g)].map((m): Pair => [`${m[1]}:${m[2]}`, filled(vars.get(m[3]) ?? m[3], vars)])];
  }],
  [/^gradle\.lockfile$/, "java", (t) => pairs(t, /^([\w.-]+:[\w.-]+):([^=\s]+)/gm)],
  [/\.versions\.toml$/, "java", (t) => {
    const part = (k: string) => t.match(new RegExp(`^\\[${k}\\][^\\n]*\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, "m"))?.[1] ?? "", vers = new Map(pairs(part("versions"), /^["']?([\w.-]+)["']?\s*=\s*(.+)$/gm));
    return [...part("libraries").matchAll(/^["']?[\w.-]+["']?\s*=\s*(.+)$/gm)].flatMap(([, v]): Pair[] => {
      const get = (k: string) => v.match(new RegExp(`(?:^|[\\s{,])${k}\\s*=\\s*["']([^"']+)["']`))?.[1], short = v.match(/^["']([^"':]+:[^"':]+):?([^"']*)["']/), name = short?.[1] ?? get("module") ?? (get("group") && `${get("group")}:${get("name")}`), ref = get("version\\.ref") ?? v.match(/version\s*=\s*\{\s*ref\s*=\s*["']([^"']+)/)?.[1];
      return name ? [[name, (ref ? vers.get(ref) : undefined) ?? short?.[2] ?? get("version") ?? v]] : [];
    });
  }],
  [/(\.(cs|fs|vb)proj|\.(props|targets))$/, "cs", (t) => {
    const vars = new Map([...t.matchAll(/<([\w.-]+)>([^<>]*)<\/\1>/g)].map((m) => [m[1], m[2].trim()]));
    return [...t.matchAll(/<(PackageReference|PackageVersion|GlobalPackageReference)\s([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g)].flatMap((m): Pair[] => { const n = m[2].match(/\b(?:Include|Update)\s*=\s*["']([^"']+)/)?.[1], v = m[2].match(/\bVersion(?:Override)?\s*=\s*["']([^"']+)/)?.[1] ?? m[3]?.match(/<Version(?:Override)?>\s*([^<]+)/)?.[1] ?? ""; return n ? [[n, filled(v.replace(/\$\((\w+)\)/g, "$${$1}"), vars)]] : []; });
  }],
  [/^packages\.config$/, "cs", (t) => pairs(t, /<package\s+id="([^"]+)"\s+version="([^"]+)"/g)],
  [/^packages\.lock\.json$/, "cs", (t) => Object.values<any>(JSON.parse(t).dependencies ?? {}).flatMap((f) => Object.entries<any>(f).map(([n, v]): Pair => [n, String(v.resolved)]))],
  [/^composer\.json$/, "php", (t) => { const j = JSON.parse(t); return ["require", "require-dev"].flatMap((k) => Object.entries(j[k] ?? {}).map(([n, v]): Pair => [n, String(v)])); }],
  [/^composer\.lock$/, "php", (t) => { const j = JSON.parse(t); return ["packages", "packages-dev"].flatMap((k) => (j[k] ?? []).map((p: any): Pair => [p.name, `${p.version} ${/^dev-|-dev$/.test(p.version) ? p.source?.reference ?? "" : ""}`])); }],
  // Changes a project makes to a package after installing it. The file's name says which one.
  [/^.+\.patch$/, "js", (t) => [["", t]]],
];
const PATCH = /(^|\/)(patches|\.yarn\/patches)\/(.+)\.patch$/;
/** `lodash@4.0.0.patch`, `@a+b+1.0.0.patch`, `lodash-npm-4.0.0-abc.patch` and `@a__b.patch` each say what they change. */
const patched = (path: string) => path.match(PATCH)![3].replace(/^(@[^+_/]+)(\+|__)/, "$1/").replace(/^(@[\w.]+)-(.+-npm-)/, "$1/$2").replace(/-npm-\d.*$|\+\d.*$|(?!^)@.*$/, "");
const listFor = (path: string) => LISTS.find(([re]) => (re.test(posix.basename(path)) || re.test(path.split("/").slice(-2).join("/"))) && (!path.endsWith(".patch") || PATCH.test(path)));
/** Whether a file lists packages and their versions. What else it mentions isn't something it uses. */
export const isPackageList = (path: string) => !!listFor(path);

/** Whether two versions are the same package. Two npm downloads with one version number can still hold different code. */
function same(a = [""], b = [""]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const [v, sum, from] = x.split("\0"), [w, sum2, from2] = b[i].split("\0"); if (v !== w) return false;
    // A checksum of another kind, or none, says nothing by itself. Then the address has to be the same.
    return sum && sum2 && sum.split("-")[0] === sum2.split("-")[0] ? sum === sum2 : from === from2 || (!from !== !from2 && !sum === !sum2);
  });
}

/** The packages whose version differs between two texts of the same file. */
export function movedPackages(path: string, old: string | null, now: string | null): string[] {
  const list = listFor(path); if (!list) return [];
  if (path.endsWith(".patch")) return old === now ? [] : [patched(path)];
  if (old === null || now === null) return [];
  const read = (t: string) => { const m = new Map<string, Set<string>>(); for (const [n, v] of list[2](t.replace(/^(\uFEFF|\xEF\xBB\xBF)/, "").replaceAll("\r\n", "\n"))) m.set(n, (m.get(n) ?? new Set()).add(v)); return new Map([...m].map(([n, v]) => [n, [...v].sort()])); };
  const attempt = (t: string) => { try { return read(t); } catch { return undefined; } }, a = attempt(old), b = attempt(now);
  // If only one of them can be read, any package in it might have changed.
  if (!a || !b) return [...(a ?? b ?? new Map<string, string[]>()).keys()];
  return [...new Set([...a.keys(), ...b.keys()])].filter((n) => a.has(n) !== b.has(n) || !same(a.get(n), b.get(n)));
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Python packages that are imported by another name. */
const PY: Record<string, string> = {
  pyyaml: "yaml", "opencv-python": "cv2", "opencv-python-headless": "cv2", "opencv-contrib-python": "cv2", pillow: "PIL", "scikit-learn": "sklearn", "scikit-image": "skimage", beautifulsoup4: "bs4", "python-dateutil": "dateutil", protobuf: "google.protobuf",
  "python-dotenv": "dotenv", pyjwt: "jwt", "psycopg2-binary": "psycopg2", "psycopg-binary": "psycopg", attrs: "attr", gitpython: "git", pycryptodome: "Crypto", "python-jose": "jose", pymupdf: "fitz", djangorestframework: "rest_framework", "faiss-cpu": "faiss", "faiss-gpu": "faiss",
  pyserial: "serial", "python-multipart": "multipart", mysqlclient: "MySQLdb", pyzmq: "zmq", "django-cors-headers": "corsheaders", "python-magic": "magic", "python-slugify": "slugify", "python-docx": "docx", "python-pptx": "pptx", "msgpack-python": "msgpack", "tensorflow-cpu": "tensorflow",
  "websocket-client": "websocket", "discord.py": "discord", "prometheus-client": "prometheus_client", "google-api-python-client": "googleapiclient", "ruamel-yaml": "ruamel.yaml", "pytest-asyncio": "pytest_asyncio", "grpcio": "grpc", "pyopenssl": "OpenSSL", "ipython": "IPython",
};
const python = (n: string) => { const id = n.toLowerCase().replace(/[-_.]+/g, "-"); return PY[id] ?? n; };
const joined = (s: string) => s.replace(/[-_./]/g, "").toLowerCase();
const JAVA: Record<string, string> = { "com.google.guava:guava": "com.google.common", "com.google.code.findbugs:jsr305": "javax.annotation" };
/** Words in a Java package's name that say nothing about which one it is. */
const PLAIN = new Set("com org net io dev app github apache google spring springframework commons java javax jakarta core api impl client common starter boot library lib util utils tools runtime android androidx kotlin".split(" "));

/** Whether a file imports a package, in each language. */
const USES: Record<Kind, [RegExp, (name: string, src: string) => boolean]> = {
  js: [/\.([mc]?[jt]sx?|vue|svelte|astro)$/, (n, src) => {
    // `@types/a` describes `a`, and `@types/a__b` describes `@a/b`.
    const real = n.replace(/^@types\/(?:(.+)__(.+)|(.+))$/, (_, a, b, c) => (a ? `@${a}/${b}` : c));
    return src.includes(real) && new RegExp(`(?:\\bfrom|\\bimport|\\b(?:un|do)?mock|\\brequire(?:\\.resolve)?|\\bimport\\.meta\\.resolve)\\s*\\(?\\s*(?:/\\*[^*]*\\*/\\s*)?["'\`]${esc(real)}["'\`/]`).test(src);
  }],
  // A package and its module can be spelled a little differently, like `typing-extensions` and `typing_extensions`.
  py: [/\.pyi?$/, (n, src) => { const [, a, b] = python(n).match(/^([\w-]+)-(\w+)$/) ?? []; return !!a && new RegExp(`^[ \\t]*from\\s+${a.replaceAll("-", "\\.")}\\s+import\\s[^\\n]*\\b${b}\\b`, "im").test(src) || new RegExp(`^[ \\t]*(?:from|import)\\s+(?:[\\w.]+(?:\\s+as\\s+\\w+)?\\s*,\\s*)*${esc(python(n)).replace(/\\?[-_.]/g, "[-_.]")}(?![\\w-])`, "im").test(src); }],
  go: [/\.go$/, (n, src) => new RegExp(`"${esc(n)}["/]`).test(src)],
  rs: [/\.rs$/, (n, src) => new RegExp(`(?<![\\w:])${esc(n.replaceAll("-", "_"))}(?:::|\\s*;|\\s+as\\b)`).test(src)],
  // Rails loads every gem by itself, so a file may only show a gem's main class.
  rb: [/\.(rb|rake)$/, (n, src) => new RegExp(`\\brequire\\s*\\(?\\s*["']${esc(n).replaceAll("-", "[-/]")}["'/]`).test(src) || [...src.matchAll(/(?<![\w:])([A-Z]\w*)(?:::([A-Z]\w*))?/g)].some((m) => joined(n) === m[1].toLowerCase() || (!!m[2] && joined(n) === (m[1] + m[2]).toLowerCase()))],
  // A package's address and the names in it only look alike, so this goes by their shared beginning, or a word that stands out.
  java: [/\.(java|kts?|scala|groovy)$/, (n, src) => {
    const [group, name = ""] = n.split(":"), g = group.split("."), lead = g.slice(0, /^(org\.apache|org\.springframework|com\.google|com\.github|io\.github|com\.amazonaws)$/.test(g.slice(0, 2).join(".")) ? 3 : 2).join("."), words = [...g, ...name.split(/[-.]/)].filter((w) => w.length > 3 && !PLAIN.has(w));
    return [...src.matchAll(/^[ \t]*import\s+(?:static\s+)?([\w.]+)/gm)].some(([, i]) => (!!JAVA[n] && i.startsWith(JAVA[n] + ".")) || (g.length > 1 && (i + ".").startsWith(lead + ".")) || i.split(".").slice(0, -1).some((s) => words.some((w) => s === w || (s.length > 4 && w.endsWith(s)))));
  }],
  cs: [/\.(cs|fs|vb)$/, (n, src) => [...src.matchAll(/^[ \t]*(?:global\s+)?using\s+(?:static\s+)?(?:\w+\s*=\s*)?([\w.]+)/gm)].some(([, u]) => (u + ".").startsWith(n + ".") || (n + ".").startsWith(u + "."))],
  php: [/\.php$/, (n, src) => {
    const [vendor, name = ""] = n.split("/").map(joined);
    return [...src.matchAll(/(?<![\w\\])\\?([A-Z]\w*)((?:\\\w+)+)/g)].some((m) => { const parts = m[2].split("\\").filter(Boolean).map((x) => x.toLowerCase()), first = m[1].toLowerCase(); return first === name || (first === vendor && (parts.includes(name) || !parts.some((p) => p === "component" || p === "bundle"))); });
  }],
};
/** Lists that sit in a folder of their own, but speak for the project around it. */
const HOLDER = /(^|\/)(gradle|requirements|patches|\.yarn\/patches)$/;
/** Whether a package list speaks for a file: it does for files in its folder and below, in its own language. */
export function covers(list: string, path: string): boolean {
  const kind = listFor(list)?.[1], dir = posix.dirname(list).replace(HOLDER, "") || ".";
  return !!kind && USES[kind][0].test(path) && (dir === "." || path.startsWith(dir + "/"));
}
/** Which packages a file imports, out of those a package list moved. */
export function importsMoved(path: string, src: string, list: string, moved: string[]): string[] {
  return covers(list, path) ? moved.filter((n) => n && USES[listFor(list)![1]][1](n, src)) : [];
}
