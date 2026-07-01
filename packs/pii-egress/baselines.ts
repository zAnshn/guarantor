import type { ProjectInputs } from "../../engine/types";
import { discoverPublicSelects } from "./analyze";
import { parseTables, PII_NAME_RE } from "./schema";

/**
 * Intent-free name-based PII baseline (the PII analog of the tenant-key-AWARE static rule).
 * It flags a public route that returns a column whose NAME matches a PII pattern
 * (email/phone/ssn/…), expanding `select('*')` to the table's columns. It has NO notion of
 * intent — so it catches the obvious `email`/`phone` leak and the crude `*`, but MISSES a
 * column the corrections mark private whose name reveals nothing (`case_notes`). The
 * analyzer's catch of THAT is incremental over this baseline — the §2 moat, for PII.
 */
export function nameBasedPiiBaseline(inputs: ProjectInputs): Set<string> {
  const cols = new Map<string, string[]>();
  for (const t of parseTables(inputs)) cols.set(t.table, t.columns);
  const flagged = new Set<string>();
  for (const sel of discoverPublicSelects(inputs)) {
    const columns = sel.cols === "*" ? (cols.get(sel.table) ?? []) : sel.cols;
    if (columns.some((c) => PII_NAME_RE.test(c))) flagged.add(sel.location);
  }
  return flagged;
}
