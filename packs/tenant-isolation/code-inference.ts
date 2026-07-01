import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isTenantishColumn } from "./schema";

/**
 * Schema-less tenant-key inference (recall frontier). When the migrations do not
 * define a table a query touches (a thin/partial schema — surfaced in the wild by
 * app-01, whose only migration omits the `grants` table), recover the table's
 * tenant key from how the CODE isolates it: a tenant-ish column used in a `.eq(...)`
 * filter near a `supabase.from('<table>')` is that table's isolation key.
 *
 * Deliberately ADDITIVE and conservative — it reports per-table keys only; the caller
 * (buildTenantModel) uses them ONLY for tables the schema never defined, so a repo
 * whose code tables are all in its schema is untouched.
 */
export interface CodeScan {
  /** Every table referenced by `supabase.from('<table>')` in the code. */
  tables: Set<string>;
  /** table -> (tenant-ish column -> count) seen in `.eq()` filters near that table. */
  isolationKeys: Map<string, Map<string, number>>;
}

const FROM_RE = /\.from\(\s*['"]([a-zA-Z_]\w*)['"]\s*\)/g;
const EQ_RE = /\.eq\(\s*['"]([a-zA-Z_]\w*)['"]/g;
const SKIP_DIR_RE = /(^|[/\\])(node_modules|\.next|dist|build|\.git|coverage)([/\\]|$)/;

export function scanCodeTables(projectPath: string): CodeScan {
  const tables = new Set<string>();
  const isolationKeys = new Map<string, Map<string, number>>();
  let entries: string[];
  try {
    entries = readdirSync(projectPath, { recursive: true }) as string[];
  } catch {
    return { tables, isolationKeys };
  }
  for (const rel of entries) {
    const r = String(rel);
    if (!/\.(ts|tsx|js|jsx|mts|cts)$/.test(r) || SKIP_DIR_RE.test(r)) continue;
    let text: string;
    try {
      text = readFileSync(join(projectPath, r), "utf8");
    } catch {
      continue;
    }
    if (!text.includes(".from(")) continue;
    let m: RegExpExecArray | null;
    FROM_RE.lastIndex = 0;
    while ((m = FROM_RE.exec(text))) {
      const table = m[1]!.toLowerCase();
      tables.add(table);
      // Associate tenant-ish `.eq()` filters in the SAME statement only — bound the
      // window to the next `;` or the next `.from(` (whichever comes first, capped at
      // 600 chars). A loose fixed window cross-associated a neighbouring query's key
      // (e.g. picking `user_id` for a `projects` table that isolates by `owner_id`).
      const semi = text.indexOf(";", m.index);
      const nextFrom = text.indexOf(".from(", m.index + 6);
      let end = m.index + 600;
      if (semi >= 0) end = Math.min(end, semi);
      if (nextFrom >= 0) end = Math.min(end, nextFrom);
      const window = text.slice(m.index, end);
      let e: RegExpExecArray | null;
      EQ_RE.lastIndex = 0;
      while ((e = EQ_RE.exec(window))) {
        const col = e[1]!.toLowerCase();
        if (!isTenantishColumn(col)) continue;
        if (!isolationKeys.has(table)) isolationKeys.set(table, new Map());
        const cm = isolationKeys.get(table)!;
        cm.set(col, (cm.get(col) ?? 0) + 1);
      }
    }
  }
  return { tables, isolationKeys };
}
