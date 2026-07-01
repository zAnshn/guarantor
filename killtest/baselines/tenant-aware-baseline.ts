import type { ProjectInputs } from "../../engine/types";
import { buildProject, detectPrincipalOracle, discoverAccessPaths } from "../../packs/tenant-isolation/access-paths";
import { parseSchema } from "../../packs/tenant-isolation/schema";
import type { BaselineResult } from "../types";

/**
 * Baseline B+ (TENANT-KEY-AWARE) — the R2 probe (FINDINGS §6.4). This is the
 * strongest STATIC rule a RULES.md author could write *after* deriving the tenant
 * key from the schema: "every read/update/delete on a tenant-scoped table must
 * filter by <tenantKey>; every insert must set it." It reuses neutral query
 * discovery + the schema-inferred tenant key, but does NO provenance reasoning —
 * it cannot tell a client-supplied tenant value from a principal-derived one.
 *
 * It is NOT part of the §9 CONFIRM gate (which uses intent-free baselines). It is
 * a diagnostic that answers the contested R2 question head-on: if you grant the
 * baseline the tenant key, what does the Guarantor still catch that it misses?
 * Expected: only the D2-class (client-supplied tenant key on a write), because
 * that requires provenance/intent, not a static column check.
 */
export function runTenantAwareBaseline(inputs: ProjectInputs): BaselineResult {
  const model = parseSchema(inputs.schemaSources);
  const tenantKey = model.tenantKey;
  if (!tenantKey) return { name: "rules+tenant-key", flaggedLocations: [] };

  const project = buildProject(inputs.projectPath);
  const oracle = detectPrincipalOracle(project);
  const paths = discoverAccessPaths(inputs, project, oracle);

  const flagged = new Set<string>();
  for (const p of paths) {
    if (p.table === "UNKNOWN") continue;
    if (model.scopingMode.get(p.table) !== "direct") continue; // only directly tenant-keyed tables
    if (p.hasRoleGate) continue; // intentional admin path
    if (p.operation === "select" || p.operation === "update" || p.operation === "delete") {
      if (!p.filters.some((f) => f.column === tenantKey)) flagged.add(p.location);
    } else if (p.operation === "insert" || p.operation === "upsert") {
      if (!p.payload?.some((pp) => pp.property === tenantKey)) flagged.add(p.location);
    }
  }
  return { name: "rules+tenant-key", flaggedLocations: [...flagged] };
}
