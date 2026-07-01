import type { Goal, ProjectInputs, ViolationSpec } from "../../engine/types";
import { labelSensitiveTables } from "./evidence";
import { rlsCoversKey, rlsCoversOp, tenantScopedTables } from "./schema";
import { buildTenantModel } from "./tenant-model";
import type { Operation, TenantViolationSpec } from "./types";

const ALL_DIRECT_VERBS: Operation[] = ["select", "insert", "upsert", "update", "delete"];

/** Per-user OWNERSHIP columns: a row carrying one of these, bound to the principal, belongs to the
 *  caller. Used for owner-column self-scoping (a per-user table the key inference mis-keyed to a
 *  generic FK — app-02's ai_sessions/chat_conversations). NOT tenant keys (account/workspace/org). */
const OWNER_COLS = new Set(["user_id", "created_by", "owner_id", "creator_id", "author_id"]);

/**
 * Implication closure (spec §5.3). Each inferred isolation goal is expanded into
 * one ViolationSpec per (goal-scoped table x verb), INCLUDING tables/verbs no
 * correction mentioned. The TABLE set comes from the goal's inferred scope; the
 * verb cross-product comes from the goal statement ("only see and mutate its own
 * rows").
 *
 * HONEST CAVEAT (verified, docs/FINDINGS.md §4a.1): with the deterministic `mock`
 * provider, `goal.scope` is a verbatim copy of the schema sweep
 * (`scopeHints = tenantScopedTables(parseSchema(...))`), so the generalization to
 * e.g. `tasks` is currently schema-driven, NOT trajectory-driven — emptying the
 * corrections changes nothing. A real inverse-planning LLM is what would let
 * `goal.scope` diverge from the bare schema (narrowing/widening based on the
 * corrections); that is the experiment that would actually test SPEC §2.
 *
 * With goals=[] (ablation), closure emits exactly one column-agnostic generic
 * spec — analyze() then literally cannot know which column is the tenant key.
 */
export function closure(goals: Goal[], inputs: ProjectInputs): ViolationSpec[] {
  if (goals.length === 0) return [genericSpec()];

  const model = buildTenantModel(inputs);
  const tenantKey = model.tenantKey;
  if (!tenantKey) return [genericSpec()];

  const sensitive = labelSensitiveTables(model, inputs.trajectory);
  const scopedByName = new Map(tenantScopedTables(model).map((t) => [t.name, t]));
  const allColumns = new Set(model.tables.flatMap((t) => t.columns.map((c) => c.name.toLowerCase())));
  const colsByTable = new Map(model.tables.map((t) => [t.name.toLowerCase(), t.columns.map((c) => c.name.toLowerCase())]));

  // The inferred scope: union of goal.scope across goals (lowercased table names).
  const goalScope = new Set(goals.flatMap((g) => g.scope.map((s) => s.toLowerCase())));

  const specs: TenantViolationSpec[] = [];
  for (const tableName of goalScope) {
    if (!scopedByName.has(tableName)) continue; // only entities the schema confirms are scoped
    const mode = model.scopingMode.get(tableName)!;
    const isSensitive = sensitive.has(tableName);
    const owner = pickGoal(goals, tableName);

    // SPEC §2: the boundary column comes from the inferred goal when it names a
    // real column (params.scopeKey) — so the user's intent, not the schema's
    // shape, sets the tenant key. Falls back to the schema-inferred key.
    const goalKey = typeof owner.params?.scopeKey === "string" ? owner.params.scopeKey.toLowerCase() : undefined;
    // Code-inferred key (table absent from the schema) wins; then id-as-tenant tables
    // (profiles) scoped by their own `id`; then the goal/schema tenant key.
    const effectiveKey =
      model.codeInferredKeys.get(tableName) ??
      (model.selfScopedTables.has(tableName) ? "id" : goalKey && allColumns.has(goalKey) ? goalKey : tenantKey);

    // Owner columns the table actually carries (minus the tenant key) — the firewall channel for
    // owner-column self-scoping (analyze passes a principal-bound owner filter when the key is absent).
    const ownerColumns = (colsByTable.get(tableName) ?? []).filter((c) => OWNER_COLS.has(c) && c !== effectiveKey);

    if (mode === "indirect") {
      const s = spec(owner.id, tableName, "any", effectiveKey, ownerColumns, mode, isSensitive, false, false, 0.6);
      const parent = model.indirectParent.get(tableName);
      if (parent) s.indirectScope = parent;
      specs.push(s);
      continue;
    }
    for (const op of ALL_DIRECT_VERBS) {
      const base = op === "select" ? (isSensitive ? 0.95 : 0.8) : 0.85;
      specs.push(
        spec(
          owner.id,
          tableName,
          op,
          effectiveKey,
          ownerColumns,
          mode,
          isSensitive,
          rlsCoversOp(model, tableName, op),
          rlsCoversKey(model, tableName, op, effectiveKey),
          base,
        ),
      );
    }
  }
  return specs;
}

/** Pick the most specific goal that scopes this table (narrowest scope, then highest probability). */
function pickGoal(goals: Goal[], table: string): Goal {
  const owners = goals.filter((g) => g.scope.map((s) => s.toLowerCase()).includes(table));
  const pool = owners.length > 0 ? owners : goals;
  return [...pool].sort((a, b) => a.scope.length - b.scope.length || b.probability - a.probability)[0]!;
}

function spec(
  goalId: string,
  table: string,
  operation: Operation | "any",
  tenantKey: string,
  ownerColumns: string[],
  scopingMode: TenantViolationSpec["scopingMode"],
  sensitive: boolean,
  rlsOnOperation: boolean,
  rlsCoversTenantKey: boolean,
  severity: number,
): TenantViolationSpec {
  return {
    id: `${goalId}:${table}:${operation}`,
    goalId,
    kind: "tenant_scope_required",
    description: `Every ${operation} on \`${table}\` must be constrained by a principal-derived \`${tenantKey}\`.`,
    severity,
    appliesTo: [table],
    tenantKey,
    ownerColumns,
    table,
    operation,
    sensitive,
    principalRequired: true,
    scopingMode,
    rlsOnOperation,
    rlsCoversTenantKey,
    generic: false,
  };
}

function genericSpec(): TenantViolationSpec {
  return {
    id: "generic-unfiltered",
    goalId: "__generic__",
    kind: "generic_unfiltered_access",
    description: "Every read/update/delete should apply at least one filter; every insert should be populated.",
    severity: 0.5,
    appliesTo: ["*"],
    tenantKey: "",
    ownerColumns: [],
    table: "*",
    operation: "any",
    sensitive: false,
    principalRequired: false,
    scopingMode: "out_of_scope",
    rlsOnOperation: false,
    rlsCoversTenantKey: false,
    generic: true,
  };
}
