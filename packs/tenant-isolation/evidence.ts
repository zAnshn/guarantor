import type { Evidence, ProjectInputs, Trajectory } from "../../engine/types";
import { tenantScopedTables, type SchemaModel } from "./schema";
import { buildTenantModel } from "./tenant-model";

const SENSITIVE_TRAJECTORY_RE = /(invoice|billing|payment|financial|salary|ssn|medical|patient|card|bank)/i;

/**
 * Schema-based sensitivity, augmented by any table a correction flags as a
 * serious leak. A table is marked sensitive from the trajectory only when a
 * sensitive keyword and the table name co-occur in the SAME correction — so a
 * correction about `invoices` doesn't taint an unrelated table mentioned
 * elsewhere.
 */
export function labelSensitiveTables(model: SchemaModel, traj: Trajectory): Set<string> {
  const sensitive = new Set(model.sensitiveTables);
  const scoped = tenantScopedTables(model);
  for (const c of traj.corrections) {
    const text = `${c.text ?? ""} ${c.diff ?? ""}`.toLowerCase();
    if (!SENSITIVE_TRAJECTORY_RE.test(text)) continue;
    for (const t of scoped) {
      if (text.includes(t.name)) sensitive.add(t.name);
    }
  }
  return sensitive;
}

/**
 * Evidence drawn from the schema, fed into inverse planning (spec §7). It pins the
 * inferred tenant key, root, RLS posture, scoping modes, and sensitivity to
 * concrete columns/tables so the model's goals are evidence-grounded and a wrong
 * tenant-key pick is auditable (DESIGN §2.6).
 */
export function schemaEvidence(inputs: ProjectInputs): Evidence[] {
  const model = buildTenantModel(inputs);
  const ev: Evidence[] = [];
  const migration = inputs.schemaSources[0]?.path ?? "schema";
  const sensitive = labelSensitiveTables(model, inputs.trajectory);

  if (model.tenantKey) {
    const carriers = model.tables.filter((t) => t.columns.some((c) => c.name.toLowerCase() === model.tenantKey));
    ev.push({
      kind: "schema",
      ref: `${migration}`,
      note: `Inferred tenant key \`${model.tenantKey}\`${
        model.tenantRoot ? ` (FK -> ${model.tenantRoot})` : ""
      }, present on ${carriers.length}/${model.tables.length} tables: ${carriers.map((t) => t.name).join(", ")}.`,
    });
  }

  for (const table of tenantScopedTables(model)) {
    const mode = model.scopingMode.get(table.name)!;
    const hasRls = model.rlsEnabled.has(table.name);
    const constrained = model.policies.filter((p) => p.table === table.name).some((p) => p.constrains);
    const rlsNote = !hasRls
      ? `No row-level security on \`${table.name}\` -> isolation depends entirely on app-layer query filters.`
      : constrained
        ? `RLS enabled on \`${table.name}\` with a principal-constrained policy (covers: ${model.policies
            .filter((p) => p.table === table.name && p.constrains)
            .map((p) => p.command)
            .join(", ")}).`
        : `RLS enabled on \`${table.name}\` but the policy does not constrain by principal.`;
    ev.push({
      kind: "schema",
      ref: table.name,
      note:
        mode === "indirect"
          ? `\`${table.name}\` is boundary-inheriting (reaches the tenant via FK); scope it through its parent. ${rlsNote}`
          : `\`${table.name}\` is directly tenant-scoped. ${rlsNote}`,
    });
  }

  for (const t of sensitive) {
    ev.push({ kind: "schema", ref: t, note: `\`${t}\` holds sensitive data -> cross-account exposure is high severity.` });
  }

  return ev;
}

/** Candidate tenant-scoped entities to seed inverse planning. */
export function scopeHints(inputs: ProjectInputs): string[] {
  return tenantScopedTables(buildTenantModel(inputs)).map((t) => t.name);
}
