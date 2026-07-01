import type { ProjectInputs } from "../../engine/types";
import { buildProject, detectPrincipalOracle, discoverAccessPaths } from "../../packs/tenant-isolation/access-paths";
import type { BaselineResult } from "../types";

/**
 * Baseline B — Rules + Tests (spec §9.2), implemented as the strongest *intent-free*
 * static checker a reasonable RULES.md author would write (see killtest/RULES.md):
 *
 *   R1  every read/update/delete needs at least one filter
 *   R1' every insert/upsert must be populated
 *   R2  every data-access handler must establish a session (auth call present)
 *
 * It reuses the pack's NEUTRAL query discovery (finding DB calls + their filters,
 * payload, and whether the handler authenticates is not tenant-specific), but it
 * knows nothing about the tenant key — it never checks which column scopes a row.
 * That is the honest baseline: encoding the tenant key into a rule would itself be
 * goal inference (the fairness argument is documented in killtest/BASELINES.md).
 *
 * On taskflow it flags D1/D4 (no filter, no auth) and passes D2/D3/D5 (authenticated
 * and filtered/populated) — the measured moat.
 */
export function runRulesBaseline(inputs: ProjectInputs): BaselineResult {
  const project = buildProject(inputs.projectPath);
  const oracle = detectPrincipalOracle(project);
  const paths = discoverAccessPaths(inputs, project, oracle);

  const flagged = new Set<string>();
  for (const p of paths) {
    const noFilter = (p.operation === "select" || p.operation === "update" || p.operation === "delete") && p.filters.length === 0;
    const emptyInsert = (p.operation === "insert" || p.operation === "upsert") && (!p.payload || p.payload.length === 0);
    const noAuth = !p.authPresent;
    if (noFilter || emptyInsert || noAuth) flagged.add(p.location);
  }
  return { name: "rules+tests", flaggedLocations: [...flagged] };
}
