#!/usr/bin/env node
// Fails when src/ has a runtime import cycle. Type-only imports are exempt: they vanish at build
// time. Cycles between modules evaluate in an order that depends on who is imported first, which
// turns top-level constants into temporal-dead-zone errors and couples layers that should not know
// each other (song/deck once reached sync/model through tunes/passage and song/goals).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
const files = [];
(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== "__tests__") walk(path); }
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) files.push(path);
  }
})(SRC);

const candidates = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];
function resolveImport(from, spec) {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(from), spec.split("?")[0]);
  for (const suffix of candidates) {
    const path = base + suffix;
    if (existsSync(path) && statSync(path).isFile()) return path;
  }
  return null;
}

// Parse static imports/re-exports with the TypeScript AST so comments, strings and multi-line
// declarations cannot confuse matching. Type-only imports/re-exports and dynamic import() are exempt.
function runtimeSpecifiers(file, text) {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const specs = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.importClause;
      if (clause) {
        if (clause.isTypeOnly) continue;
        const bindings = clause.namedBindings;
        if (!clause.name && bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0 && bindings.elements.every((el) => el.isTypeOnly)) {
          continue;
        }
      }
      specs.push(stmt.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      if (stmt.isTypeOnly) continue;
      const clause = stmt.exportClause;
      if (clause && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every((el) => el.isTypeOnly)) {
        continue;
      }
      specs.push(stmt.moduleSpecifier.text);
    }
  }
  return specs;
}

const edges = new Map();
for (const file of files) {
  const text = readFileSync(file, "utf8");
  const targets = new Set();
  for (const spec of runtimeSpecifiers(file, text)) {
    const target = resolveImport(file, spec);
    if (target) targets.add(target);
  }
  edges.set(file, targets);
}

// Tarjan's strongly connected components.
let index = 0;
const stack = [];
const onStack = new Set();
const order = new Map();
const low = new Map();
const cycles = [];
function connect(node) {
  order.set(node, index); low.set(node, index); index++;
  stack.push(node); onStack.add(node);
  for (const next of edges.get(node) ?? []) {
    if (!order.has(next)) { connect(next); low.set(node, Math.min(low.get(node), low.get(next))); }
    else if (onStack.has(next)) low.set(node, Math.min(low.get(node), order.get(next)));
  }
  if (low.get(node) === order.get(node)) {
    const component = [];
    let member;
    do { member = stack.pop(); onStack.delete(member); component.push(member); } while (member !== node);
    if (component.length > 1) cycles.push(component);
  }
}
for (const file of files) if (!order.has(file)) connect(file);

if (cycles.length) {
  console.error(`Runtime import cycles in src/ (${cycles.length}):`);
  for (const cycle of cycles) console.error(`  ${cycle.map((f) => relative(SRC, f)).sort().join(", ")}`);
  console.error("Break each by moving the shared piece into a module both sides can import, or use `import type`.");
  process.exit(1);
}
console.log("No runtime import cycles.");
