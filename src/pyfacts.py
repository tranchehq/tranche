"""stdin: {path: source}. stdout: {path: {error, names, imports, undefined, ast, links}}. Parses only; never runs the code."""
import ast, builtins, hashlib, json, sys

STD = getattr(sys, "stdlib_module_names", ())

def facts(src):
    try: tree = ast.parse(src[1:] if src[:1] == "\ufeff" else src)
    except (SyntaxError, ValueError, RecursionError, MemoryError) as e: return {"error": str(e) or "too complex"}
    bound, loads, imports, star = set(dir(builtins)) | {"__file__", "__name__", "__path__", "__class__"}, set(), [], False
    uses, passes, runtime = [], [], False  # what it loads, and what others can get through it
    lazy = any(isinstance(n, ast.FunctionDef) and n.name == "__getattr__" for n in tree.body)  # names it makes up when asked
    loaders = {"import_module", "__import__"} | {a.asname for n in ast.walk(tree) if isinstance(n, ast.ImportFrom) and n.module == "importlib" for a in n.names if a.name == "import_module" and a.asname}
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for a in n.names:
                uses.append({"level": 0, "mod": a.name, "name": None})
                passes.append({"level": 0, "mod": a.name if a.asname else a.name.split(".")[0], "name": None, "as": a.asname or a.name.split(".")[0]})
        elif isinstance(n, ast.ImportFrom):
            for a in n.names:
                use = {"level": n.level, "mod": n.module or "", "name": None if a.name == "*" else a.name}
                uses.append(use); passes.append({**use, "as": None if a.name == "*" else a.asname or a.name})
        elif isinstance(n, ast.Call) and (getattr(n.func, "id", None) or getattr(n.func, "attr", None)) in loaders:
            x = n.args[0] if n.args else None
            if isinstance(x, ast.Constant) and isinstance(x.value, str):
                m = x.value.lstrip("."); uses.append({"level": len(x.value) - len(m), "mod": m, "name": None})
            else: runtime = True
        elif isinstance(n, ast.Call) and (getattr(n.func, "id", None) or getattr(n.func, "attr", None)) in ("patch", "setattr", "delattr"):
            # A test swaps something out by its path: patch("app.mail.send"). Often it's a name that file only imports.
            x = n.args[0] if n.args else None
            if isinstance(x, ast.Constant) and isinstance(x.value, str) and "." in x.value and all(p.isidentifier() for p in x.value.split(".")):
                mod, name = x.value.rsplit(".", 1); uses.append({"level": 0, "mod": mod, "name": name})
        if isinstance(n, ast.Name): (loads if isinstance(n.ctx, ast.Load) else bound).add(n.id)
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)): bound.add(n.name)
        elif isinstance(n, ast.arg): bound.add(n.arg)
        elif isinstance(n, ast.ExceptHandler) and n.name: bound.add(n.name)
        elif type(n).__name__ in ("MatchAs", "MatchStar") and n.name: bound.add(n.name)
        elif type(n).__name__ == "MatchMapping" and n.rest: bound.add(n.rest)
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
    for u in uses + passes:
        if not u["level"] and u["mod"].split(".")[0] in STD: u["std"] = True
    return {"names": None if star else sorted(bound), "imports": imports,
            "undefined": [] if star else sorted(loads - bound), "ast": same,
            "links": {"uses": uses, "passes": passes, "runtime": runtime, **({"lazy": sorted(bound)} if lazy else {})}}

json.dump({p: facts(s) for p, s in json.load(sys.stdin.buffer).items()}, sys.stdout)
