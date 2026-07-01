import type { Evidence, ProjectInputs } from "../../engine/types";
import { parseTables } from "./schema";

/**
 * Schema evidence for inverse planning (§7): the columns that EXIST, listed NEUTRALLY. We do
 * NOT tell the planner which columns "look like PII" — that name heuristic is the BASELINE's job
 * (`nameBasedPiiBaseline`), and baking it in would let the analyzer cheat. Which columns are
 * actually private is intent, and intent comes from the corrections, not a column name.
 */
export function schemaEvidence(inputs: ProjectInputs): Evidence[] {
  const out: Evidence[] = [];
  for (const { table, columns } of parseTables(inputs)) {
    for (const c of columns) out.push({ kind: "schema", ref: `${table}.${c}`, note: `column on \`${table}\`` });
  }
  return out;
}

/** Candidate data-bearing tables to seed inverse planning. */
export function scopeHints(inputs: ProjectInputs): string[] {
  return parseTables(inputs).map((t) => t.table);
}
