import fs from "node:fs";
import path from "node:path";
import { Project, ts } from "ts-morph";
import type { ProjectInputs } from "../engine/types";
import { detectPrincipalOracle, discoverAccessPaths } from "../packs/tenant-isolation/access-paths";
import type { AccessPath } from "../packs/tenant-isolation/types";

/**
 * SIBLING SWEEP (differential correction enforcement) — the method-innovation lever (idea panel
 * winner). A fix commit has a BEFORE (unsafe) and AFTER (safe) structural shape on the data-access
 * path it touched. This mines that delta and sweeps the CURRENT tree for the UNFIXED SIBLINGS —
 * paths that still match the BEFORE shape but the fix never touched. "You gated board-listing in
 * commit X, but these other list endpoints are still ungated."
 *
 * It is firewall-clean BY CONSTRUCTION: it never asks "what is the tenant key?" — the BEFORE shape
 * the team provably fixed IS the rule. Empty the history → no signatures → no findings (the
 * goal-ablation contract, now keyed on git history). Its expected FP (a sibling scoped in a CALLER)
 * is exactly what the DEMOTE-only adjudicator already strips.
 */

/** Named guard/permission helpers in the route's guard context — captured as a SET, not a
 *  boolean, so the sweep sees a fix that adds a FINER guard, not just presence. Includes the
 *  wrapper auth functions (`withApiAuth`/etc.) so wrapper-declared guards count. */
const GUARD_CALL_RE =
  /\b(getPermissions|withoutPermission|hasPermission|containsPermission|verifyWorkspaceMembership\w*|verify\w*(Access|Membership|Ownership|Permission)|require\w*(Access|Permission|Membership|Ownership)|check\w*(Access|Permission|Membership|Ownership)|authorize\w+|with\w*Auth|ensure\w*(Access|Permission)|isAdmin|requireAdmin)\b/gi;

function guardCallsIn(source: string): string[] {
  return [...new Set([...source.matchAll(GUARD_CALL_RE)].map((m) => m[1]!))].sort();
}

/** The SPECIFIC permission strings the route enforces — from inline calls (`withoutPermission('X')`)
 *  AND wrapper options (`withApiAuth(handler, { permissions: ['X'] })`). This is what makes a
 *  permission-granularity fix detectable AND keeps a sibling that enforces the SAME permission a
 *  different (declaration) way from being a false positive (the app-17 `deleted` route). */
const PERMISSION_CALL_RE = /\b(?:withoutPermission|containsPermission|hasPermission|requirePermission)\s*\(\s*['"`]([a-z0-9_]+)['"`]/gi;
const PERMISSION_OPT_RE = /permissions\s*:\s*\[([^\]]*)\]/gi;
const PERMISSION_STR_RE = /['"`]([a-z0-9_]+)['"`]/gi;

function permissionsIn(source: string): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(PERMISSION_CALL_RE)) out.add(m[1]!.toLowerCase());
  for (const m of source.matchAll(PERMISSION_OPT_RE)) for (const s of m[1]!.matchAll(PERMISSION_STR_RE)) out.add(s[1]!.toLowerCase());
  return [...out].sort();
}

/** The file section for one route method (`export const GET = …`) — wrapper + body, so wrapper
 *  guards/permissions are in scope, per-method (a gated GET doesn't mask an ungated POST). */
function routeSection(fileText: string, symbol: string): string {
  const esc = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const head = new RegExp(`export\\s+(?:async\\s+function|const|function)\\s+${esc}\\b`).exec(fileText);
  if (!head) return fileText; // local helper / unusual export — fall back to the whole file
  const after = fileText.slice(head.index + head[0].length);
  const next = /\n\s*export\s+(?:async\s+function|const|function)\s+[A-Za-z_]\w*\b/.exec(after);
  return fileText.slice(head.index, next ? head.index + head[0].length + next.index : fileText.length);
}

/** The structural shape of an access path that a fix can change. */
export interface PathShape {
  table: string;
  operation: string;
  filterCols: string[]; // sorted columns the query is filtered by
  guardCalls: string[]; // sorted set of guard/permission helpers in the route's guard context
  enforcedPermissions: string[]; // specific permission strings the route gates on (inline + wrapper)
  clientSpread: boolean; // a client `...req.body` spread can supply the tenant key
  serviceRole: boolean; // an admin/service-role (RLS-bypassing) client — part of the shape a sibling must share
}

/** `guardSource` is the route's full guard context (wrapper + body); defaults to the path's body. */
export function shapeOf(p: AccessPath, guardSource?: string): PathShape {
  const src = guardSource ?? p.enclosingSource;
  const guards = guardCallsIn(src);
  if (p.inTenantRouteSegment) guards.push("__tenantRouteSegment__");
  return {
    table: p.table,
    operation: p.operation,
    filterCols: p.filters.map((f) => f.column).sort(),
    guardCalls: [...new Set(guards)].sort(),
    enforcedPermissions: permissionsIn(src),
    clientSpread: p.payloadClientSpreadIndex >= 0,
    serviceRole: p.isServiceRoleClient,
  };
}

export type FixKind = "guard-added" | "scope-tightened" | "spread-removed";

/** A fix's signature: the unsafe BEFORE shape + a predicate for a still-unsafe sibling. */
export interface FixSignature {
  kind: FixKind;
  table: string;
  operation: string;
  /** Human description of the fix the team made. */
  description: string;
  /** True if a current path still matches the BEFORE (unfixed sibling). */
  matchesBefore: (s: PathShape) => boolean;
}

/** Detect how (if at all) a touched path got SAFER between BEFORE and AFTER. */
export function detectFix(before: PathShape, after: PathShape): FixSignature | null {
  if (before.table !== after.table || before.operation !== after.operation) return null;
  const table = before.table;
  const operation = before.operation;
  // A sibling must share the fix's CLIENT-TRUST class. The team hardened a path on an admin/
  // service-role client (RLS bypassed); a path on a cookie/RLS client is a different exposure, not
  // an unfixed sibling — so require serviceRole to match. Symmetric (a cookie-client fix only flags
  // cookie-client siblings) and firewall-clean (the client kind is structural, not a tenant-key fact).
  // MEASURED on app-17 (the `gate boards data access` fix), by route location vs the adjudicated 21:
  // raw precision 0.38/0.43 -> 0.57, with ZERO loss on the regressions that BOTH adjudication runs
  // agreed were real (it strips the cookie-client `estimation`/`revert`/`share-links` FPs). Needs the
  // cross-file admin-client
  // detection landed in access-paths.ts (`resolveClient`) — before that, every app-17 path read
  // serviceRole=false and this match was inert. (FINDINGS Update 36.)
  const serviceRole = before.serviceRole;
  const sameTarget = (s: PathShape) => s.table === table && s.operation === operation && s.serviceRole === serviceRole;

  // 1a. A specific PERMISSION was added (the most precise signal). A sibling matches only if it
  //     does NOT enforce that permission BY ANY mechanism — inline OR a wrapper option — so a route
  //     that enforces the same permission a different way (app-17's `deleted`: `withApiAuth({
  //     permissions:['manage_projects'] })`) is correctly NOT flagged.
  const addedPerms = after.enforcedPermissions.filter((p) => !before.enforcedPermissions.includes(p));
  if (addedPerms.length > 0) {
    return {
      kind: "guard-added",
      table,
      operation,
      description: `added permission gate \`${addedPerms.join(", ")}\` to a ${operation} on \`${table}\``,
      matchesBefore: (s) => sameTarget(s) && addedPerms.every((p) => !s.enforcedPermissions.includes(p)),
    };
  }
  // 1b. A guard helper was added with no specific permission string (e.g. a membership check).
  const addedGuards = after.guardCalls.filter((g) => !before.guardCalls.includes(g));
  if (addedGuards.length > 0) {
    return {
      kind: "guard-added",
      table,
      operation,
      description: `added guard(s) \`${addedGuards.join(", ")}\` to a ${operation} on \`${table}\``,
      matchesBefore: (s) => sameTarget(s) && addedGuards.every((g) => !s.guardCalls.includes(g)),
    };
  }
  // 2. A client-spread mass-assignment was removed (write tightened).
  if (before.clientSpread && !after.clientSpread) {
    return {
      kind: "spread-removed",
      table,
      operation,
      description: `removed a client-spread mass-assignment from a ${operation} on \`${table}\``,
      matchesBefore: (s) => sameTarget(s) && s.clientSpread,
    };
  }
  // 3. The scope key was changed/tightened (a filter column the fix dropped, or added). The
  //    `added.length > before.filterCols.length` trigger stays deliberately conservative — it fires
  //    a pure-ADDITION signature only when the fix scoped a near-unscoped query (it added more keys
  //    than existed before), not for every benign filter tweak.
  const removed = before.filterCols.filter((c) => !after.filterCols.includes(c));
  const added = after.filterCols.filter((c) => !before.filterCols.includes(c));
  if (removed.length > 0 || added.length > before.filterCols.length) {
    // A sibling is unfixed if it still scopes by a REMOVED key (the wrong boundary) AND lacks the
    // ADDED one. When the fix only ADDED scope (removed nothing), the boundary signal is just
    // "missing the added scope" — the `removed.some` half is vacuously true (Update 37: it was
    // `removed.some([])` = false, so the pure-addition branch produced a dead, never-matching sig).
    return {
      kind: "scope-tightened",
      table,
      operation,
      description:
        removed.length && added.length
          ? `changed the scope of a ${operation} on \`${table}\` from \`${removed.join(",")}\` to \`${added.join(",")}\``
          : removed.length
            ? `tightened the scope of a ${operation} on \`${table}\` (dropped \`${removed.join(",")}\`)`
            : `added scope \`${added.join(",")}\` to a ${operation} on \`${table}\``,
      matchesBefore: (s) =>
        sameTarget(s) &&
        (removed.length > 0 ? removed.some((c) => s.filterCols.includes(c)) : true) &&
        added.every((c) => !s.filterCols.includes(c)),
    };
  }
  return null;
}

export interface SiblingFinding {
  location: string;
  table: string;
  operation: string;
  fix: string; // the fix this regresses against
  kind: FixKind;
  enclosingSource: string; // the handler source, for adjudication / triage
}

/** Recursively collect .ts/.tsx files — a glob would mis-read Next.js `[wsId]` dynamic-route
 *  dirs as character classes and silently skip every dynamic route. */
function walkTsFiles(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".next" || e.name === "dist") continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkTsFiles(full, out);
    else if (/\.tsx?$/.test(e.name)) out.push(full);
  }
  return out;
}

interface Discovered {
  p: AccessPath;
  /** The route-method section (wrapper + body) — the guard context for this path's shape. */
  section: string;
}

function discover(projectPath: string): Discovered[] {
  const inputs: ProjectInputs = { projectPath, trajectory: { corrections: [] }, schemaSources: [] };
  const project = new Project({
    compilerOptions: { allowJs: true, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, noResolve: true },
    skipFileDependencyResolution: true,
    useInMemoryFileSystem: false,
  });
  for (const f of walkTsFiles(projectPath)) {
    try {
      project.addSourceFileAtPath(f);
    } catch {
      /* skip unparseable */
    }
  }
  // detectPrincipalOracle now excludes HTTP-method names centrally (FINDINGS Update 32), so route
  // handlers aren't allowlisted by a GET/POST name collision.
  const oracle = detectPrincipalOracle(project);
  const fileText = new Map<string, string>();
  for (const sf of project.getSourceFiles()) fileText.set(path.relative(projectPath, sf.getFilePath()).replaceAll("\\", "/"), sf.getFullText());
  return discoverAccessPaths(inputs, project, oracle)
    .filter((p) => p.table !== "UNKNOWN")
    .map((p) => {
      const i = p.location.lastIndexOf(":");
      const relFile = p.location.slice(0, i);
      const symbol = p.location.slice(i + 1);
      return { p, section: routeSection(fileText.get(relFile) ?? p.enclosingSource, symbol) };
    });
}

/**
 * Given the BEFORE tree, the AFTER (fix) tree, the files the fix touched, and the CURRENT tree,
 * extract the fix signatures and sweep for unfixed siblings.
 */
export function siblingSweep(opts: {
  beforePath: string;
  afterPath: string;
  currentPath: string;
  touchedFiles: string[]; // repo-relative paths the fix changed
}): { signatures: FixSignature[]; siblings: SiblingFinding[] } {
  const before = discover(opts.beforePath);
  const after = discover(opts.afterPath);
  const current = discover(opts.currentPath);

  const touched = new Set(opts.touchedFiles.map((f) => f.replaceAll("\\", "/")));
  const inTouched = (loc: string) => touched.has(loc.slice(0, loc.lastIndexOf(":")));

  // Pair BEFORE/AFTER paths by location (same file:symbol), only on files the fix touched.
  const afterByLoc = new Map(after.map((d) => [d.p.location, d]));
  const signatures: FixSignature[] = [];
  const fixedLocs = new Set<string>();
  for (const b of before) {
    if (!inTouched(b.p.location)) continue;
    const a = afterByLoc.get(b.p.location);
    if (!a) continue;
    const sig = detectFix(shapeOf(b.p, b.section), shapeOf(a.p, a.section));
    if (sig) {
      signatures.push(sig);
      fixedLocs.add(b.p.location);
    }
  }

  // Sweep CURRENT: a path matching a BEFORE signature, that is NOT the fixed path itself.
  // (A same-FILE sibling at a different symbol must still be flagged, so exclude only the exact
  // fixed locations — `matchesBefore` already excludes AFTER-shaped paths by construction.)
  // Dedup by (location, table, operation, kind): a handler with two `.from(table).select()` reads
  // yields two access paths at the same route method — one actionable finding, not two (the
  // app-17 `tasks/[taskId]/move:POST` double-report; audit, Update 37).
  const siblings: SiblingFinding[] = [];
  const seen = new Set<string>();
  for (const d of current) {
    if (fixedLocs.has(d.p.location)) continue; // it's the fix itself
    const s = shapeOf(d.p, d.section);
    for (const sig of signatures) {
      if (sig.matchesBefore(s)) {
        const key = `${d.p.location}::${d.p.table}::${d.p.operation}::${sig.kind}`;
        if (!seen.has(key)) {
          seen.add(key);
          siblings.push({ location: d.p.location, table: d.p.table, operation: d.p.operation, fix: sig.description, kind: sig.kind, enclosingSource: d.p.enclosingSource });
        }
        break;
      }
    }
  }
  return { signatures, siblings };
}
