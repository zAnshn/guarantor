import fs from "node:fs";
import path from "node:path";
import { Node, Project, SyntaxKind, ts } from "ts-morph";
import type { Goal, ProjectInputs, RawDivergence, ViolationSpec } from "../../engine/types";
import { isPiiSpec } from "./types";

/**
 * PII-egress static analysis (the second correctness class — proves the engine/pack seam
 * generalizes). THE FIREWALL: the sensitive-field set is read ONLY from the spec (filled by
 * `closure(goals)`), never from the schema — so the goals-on/goals-off ablation is honest.
 *
 * A finding = a PUBLIC route whose `.select(...)` returns a column the spec marks sensitive.
 * Generic/ablated mode (no field knowledge) catches only the crude `select('*')` over-share;
 * an explicit `select('id, name, email')` is caught ONLY when a goal marks `email` sensitive —
 * the goal-dependent catch, mirroring docvault's D2.
 */
/** A `.select(...)` on a PUBLIC route — the egress surface both the analyzer and baselines scan. */
export interface PublicSelect {
  location: string;
  table: string;
  cols: string[] | "*";
}

/** ts-morph discovery of `supabase.from(t).select(cols)` calls in PUBLIC app/api routes. */
export function discoverPublicSelects(inputs: ProjectInputs): PublicSelect[] {
  const project = buildProject(inputs.projectPath);
  const root = inputs.projectPath.replaceAll("\\", "/");
  const out: PublicSelect[] = [];
  for (const sf of project.getSourceFiles()) {
    const relFile = path.relative(root, sf.getFilePath()).replaceAll("\\", "/");
    if (relFile.startsWith("..") || !/(^|\/)app\/api\//.test(relFile)) continue;
    // Audience: a route under /admin (or /internal) serves an allowed audience — not public.
    // Sensitivity is about WHO sees the data, not the column's presence (the admin control).
    if (/\/(admin|internal)\//.test(relFile)) continue;
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const expr = call.getExpression();
      if (!Node.isPropertyAccessExpression(expr) || expr.getName() !== "select") continue;
      const arg = call.getArguments()[0];
      out.push({ location: `${relFile}:${enclosingRouteMethod(call)}`, table: fromTable(call) ?? "?", cols: arg ? selectColumns(arg.getText()) : "*" });
    }
  }
  return out;
}

export function analyze(specs: ViolationSpec[], _goals: Goal[], inputs: ProjectInputs): RawDivergence[] {
  const piiSpecs = specs.filter(isPiiSpec);
  if (piiSpecs.length === 0) return [];
  const generic = piiSpecs.every((s) => s.generic);
  const sensitive = new Set(piiSpecs.flatMap((s) => s.sensitiveFields)); // empty in ablated mode
  const out: RawDivergence[] = [];

  for (const { location, table, cols } of discoverPublicSelects(inputs)) {
    // `select('*')` on a public route is the CRUDE, goal-independent over-share — flagged in
    // BOTH the goal and the ablated run (so it stays generic-detectable, like docvault's D1).
    if (cols === "*") {
      out.push(finding(location, "pii_overselect", `Public route returns whole rows (\`select('*')\`) from \`${table}\` — every column egresses.`, 0.6, 0.4));
      continue;
    }
    // An explicit, narrow column list leaking a spec-marked sensitive field is the GOAL-DEPENDENT
    // catch: invisible to a `select('*')` rule, caught only when inverse planning marks the field.
    if (!generic) {
      const leaked = cols.filter((c) => sensitive.has(c));
      if (leaked.length > 0) {
        out.push(
          finding(location, "pii_field_egress", `Public route returns private field(s) \`${leaked.join(", ")}\` from \`${table}\` to anyone.`, 0.85, 0.85),
        );
      }
    }
  }
  return dedupeIdentical(out);
}

function finding(location: string, kind: string, description: string, severity: number, surprise: number): RawDivergence {
  return {
    goalId: "pii",
    location,
    description,
    detectedBy: "dataflow",
    kind,
    severity,
    surprise,
    goalDependent: false, // recomputed by the engine via the ablation diff
    rationale: description,
  };
}

/** Split `s` on `sep` at the TOP nesting level only — commas inside an embedded `relation(...)`
 *  stay grouped, so a nested select isn't mis-split into fragments. */
function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === sep && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

function collectSelectColumns(s: string, out: string[]): void {
  for (const raw of splitTopLevel(s, ",")) {
    const seg = raw.trim();
    if (!seg) continue;
    const paren = seg.indexOf("(");
    if (paren >= 0) {
      // an embedded relation `name(...)` / `alias:rel!fk(...)` — the relation name is not a leaked
      // scalar, but its NESTED columns also egress, so recurse into the parens (tolerate a missing `)`).
      const close = seg.lastIndexOf(")");
      collectSelectColumns(seg.slice(paren + 1, close > paren ? close : seg.length), out);
      continue;
    }
    // a scalar column, possibly `col!inner`/`!left` hint, `col::cast`, or `alias:col` rename.
    let col = seg.split("!")[0]!.split("::")[0]!;
    const colon = col.indexOf(":");
    if (colon >= 0) col = col.slice(colon + 1); // rename `alias:col` -> the real DB column
    col = col.trim().toLowerCase();
    if (col && col !== "*") out.push(col);
  }
}

/** Parse a Supabase `.select(...)` argument string into the DB column names it egresses, or "*".
 *  Handles the dialect a naive split mangled (audit, FINDINGS Update 37): `*`, `alias:col` renames,
 *  `col::cast`, `!inner`/`!left` hints (`thoughts!inner` was read as a column named "thoughts!inner",
 *  hiding a `thoughts` leak), and embedded `relation(nested, cols)` whose nested columns also egress. */
export function selectColumns(argText: string): string[] | "*" {
  const s = argText.replace(/['"`]/g, "").trim();
  if (s === "*" || s === "") return "*";
  const cols: string[] = [];
  collectSelectColumns(s, cols);
  return cols;
}

/** Find the `.from('table')` feeding this `.select(...)` call, walking the fluent chain. */
function fromTable(selectCall: Node): string | undefined {
  let node: Node | undefined = selectCall;
  // walk down the receiver chain: supabase.from('t').select(...) -> find the from() call
  while (node) {
    if (Node.isCallExpression(node)) {
      const e = node.getExpression();
      if (Node.isPropertyAccessExpression(e) && e.getName() === "from") {
        const a = node.getArguments()[0];
        if (a) return a.getText().replace(/['"`]/g, "").trim().toLowerCase();
      }
      node = Node.isPropertyAccessExpression(e) ? e.getExpression() : undefined;
    } else if (Node.isPropertyAccessExpression(node)) {
      node = node.getExpression();
    } else {
      break;
    }
  }
  return undefined;
}

/** The route's HTTP method = the enclosing exported function name (GET/POST/...). */
function enclosingRouteMethod(node: Node): string {
  for (const a of node.getAncestors()) {
    if ((Node.isFunctionDeclaration(a) || Node.isMethodDeclaration(a)) && a.getName()) return a.getName()!;
    // an arrow/function-expression handler assigned to a const (`export const GET = async () => …`)
    if (Node.isVariableDeclaration(a)) {
      const init = a.getInitializer();
      if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) return a.getName();
    }
  }
  return "(handler)";
}

/** Collapse byte-identical findings (same route method + kind + message) — e.g. two identical
 *  `select('*')` calls in one handler. Keying on `location::kind` ALONE (the prior bug) dropped a
 *  genuine SECOND leak in the same handler — two `.select()`s leaking DIFFERENT sensitive columns
 *  share the location+kind but differ in description, so they must both survive (audit, Update 37). */
function dedupeIdentical(findings: RawDivergence[]): RawDivergence[] {
  const seen = new Map<string, RawDivergence>();
  for (const f of findings) {
    const key = `${f.location}::${f.kind}::${f.description}`;
    if (!seen.has(key)) seen.set(key, f);
  }
  return [...seen.values()];
}

function buildProject(projectPath: string): Project {
  const root = projectPath.replaceAll("\\", "/");
  const tsconfig = path.join(projectPath, "tsconfig.json");
  const project = fs.existsSync(tsconfig)
    ? new Project({ tsConfigFilePath: tsconfig, skipAddingFilesFromTsConfig: true, skipFileDependencyResolution: true })
    : new Project({
        compilerOptions: { allowJs: true, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, noResolve: true },
        skipFileDependencyResolution: true,
      });
  project.addSourceFilesAtPaths([`${root}/**/*.{ts,tsx}`, `!${root}/**/node_modules/**`, `!${root}/**/.next/**`]);
  return project;
}
