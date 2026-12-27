"""stdin: {path: source}. stdout: {path: {error, names, imports, undefined, ast}}. Parses only; never runs the code."""
import ast, builtins, hashlib, json, sys

def facts(src):
    try: tree = ast.parse(src.removeprefix("\ufeff"))
    except (SyntaxError, ValueError, RecursionError, MemoryError) as e: return {"error": str(e) or "too complex"}
    bound, loads, imports, star = set(dir(builtins)) | {"__file__", "__name__", "__path__", "__class__"}, set(), [], False
    for n in ast.walk(tree):
        if isinstance(n, ast.Name): (loads if isinstance(n.ctx, ast.Load) else bound).add(n.id)
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)): bound.add(n.name)
        elif isinstance(n, ast.arg): bound.add(n.arg)
        elif isinstance(n, ast.ExceptHandler) and n.name: bound.add(n.name)
        elif isinstance(n, (ast.MatchAs, ast.MatchStar)) and n.name: bound.add(n.name)
        elif isinstance(n, ast.MatchMapping) and n.rest: bound.add(n.rest)
        elif type(n).__name__ in ("TypeVar", "ParamSpec", "TypeVarTuple"): bound.add(n.name)
        elif isinstance(n, ast.Import):
            for a in n.names:
                bound.add(a.asname or a.name.split(".")[0]); imports.append([0, a.name, None])
        elif isinstance(n, ast.ImportFrom):
            for a in n.names:
                if a.name == "*": star = True
                else: bound.add(a.asname or a.name)
                imports.append([n.level, n.module or "", None if a.name == "*" else a.name])
    try: same = hashlib.sha256(ast.dump(tree).encode()).hexdigest()
    except (RecursionError, MemoryError): same = None  # nested too deeply to compare
    return {"names": None if star else sorted(bound), "imports": imports,
            "undefined": [] if star else sorted(loads - bound), "ast": same}

json.dump({p: facts(s) for p, s in json.load(sys.stdin.buffer).items()}, sys.stdout)
