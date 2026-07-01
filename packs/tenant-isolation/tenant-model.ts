import type { ProjectInputs } from "../../engine/types";
import { scanCodeTables } from "./code-inference";
import { isStrongTenantColumn, parseSchema, type SchemaModel, type TableInfo } from "./schema";

/**
 * The tenant model used by evidence (scope hints) and closure: the parsed migration
 * schema, AUGMENTED with code-inferred scoping for tables the schema never defines.
 *
 * Additive by construction: only tables referenced in code but ABSENT from the schema
 * are added (each with the tenant-ish key it is isolated by in `.eq()` filters), so a
 * repo whose code tables are all in its migrations is returned unchanged. Memoized per
 * project path (evidence and closure both call this within one run).
 */
const cache = new Map<string, SchemaModel>();

export function buildTenantModel(inputs: ProjectInputs): SchemaModel {
  const hit = cache.get(inputs.projectPath);
  if (hit) return hit;
  const model = parseSchema(inputs.schemaSources);
  augmentWithCode(model, inputs.projectPath);
  cache.set(inputs.projectPath, model);
  return model;
}

function augmentWithCode(model: SchemaModel, projectPath: string): void {
  const scan = scanCodeTables(projectPath);
  const known = new Set(model.tables.map((t) => t.name.toLowerCase()));
  const addedKeys: string[] = [];
  for (const table of scan.tables) {
    if (known.has(table)) continue; // schema owns it -> leave untouched
    const cols = scan.isolationKeys.get(table);
    if (!cols || cols.size === 0) continue; // no isolation signal -> don't invent a key
    const key = [...cols.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    const synthetic: TableInfo = {
      name: table,
      columns: [{ name: key, type: "uuid", notNull: true, isPrimaryKey: false }],
      file: "<code-inferred>",
      line: 0,
    };
    model.tables.push(synthetic);
    model.scopingMode.set(table, "direct");
    model.codeInferredKeys.set(table, key);
    addedKeys.push(key);
  }
  // Mixed-tenant-key schemas: a SCHEMA table left out_of_scope under the single global
  // key, but carrying its OWN strong tenant column (e.g. a child table keyed by
  // `workspace_id` inside a `user_id` app), is still tenant data. Scope it by
  // that column. Strong keys only (workspace/account/org/team), to avoid sweeping in every
  // table that merely carries a `created_by` audit column.
  for (const t of model.tables) {
    if (model.scopingMode.get(t.name) !== "out_of_scope" || model.codeInferredKeys.has(t.name)) continue;
    const own = t.columns.find((c) => c.name.toLowerCase() !== "id" && isStrongTenantColumn(c.name));
    if (!own) continue;
    model.scopingMode.set(t.name, "direct");
    model.codeInferredKeys.set(t.name, own.name.toLowerCase());
  }

  // If the schema yielded no global tenant key at all, adopt the dominant code key so
  // closure doesn't fall back to the column-agnostic generic spec.
  if (!model.tenantKey && addedKeys.length > 0) {
    const freq = new Map<string, number>();
    for (const k of addedKeys) freq.set(k, (freq.get(k) ?? 0) + 1);
    model.tenantKey = [...freq.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  }
}
