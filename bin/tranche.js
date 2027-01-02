#!/usr/bin/env node
// Node won't run TypeScript from an installed package, so translate our own files as they load.
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { fileURLToPath } from "node:url";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18) || (major === 23 && minor < 5)) {
  console.error(`tranche: needs Node 22.18 or newer (or 23.5, if you use 23), and this is ${process.version}. Get it at https://nodejs.org`);
  process.exit(1);
}
const { default: ts } = await import("typescript");
const src = new URL("../src/", import.meta.url).href;
nodeModule.registerHooks({
  load(url, context, next) {
    if (!url.startsWith(src) || !url.endsWith(".ts")) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true } });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
await import(src + "cli.ts");
