import type { SchemaSource } from "../../engine/types";
import type { Operation, ScopingMode } from "./types";

/**
 * Lightweight Supabase/Postgres schema model (DESIGN §2). Not a full SQL parser —
 * enough to recover the tenant key, tenant root, per-table scoping mode, RLS
 * posture, and schema-based sensitivity from migration files.
 */

export interface ColumnInfo {
  name: string;
  type: string;
  notNull: boolean;
  isPrimaryKey: boolean;
  references?: string; // referenced table, if a FK
}

export interface TableInfo {
  name: string;
  columns: ColumnInfo[];
  file: string;
  line: number;
}

/** For a boundary-inheriting (indirect) table: the FK column that reaches a directly
 * tenant-scoped parent. The junction is scoped by THIS column, not a tenant key it lacks. */
export interface IndirectParent {
  parentKey: string;
  parentTable: string;
}

export interface PolicyInfo {
  table: string;
  command: string; // select | insert | update | delete | all
  expression?: string;
  constrains: boolean;
}

export interface SchemaModel {
  tables: TableInfo[];
  rlsEnabled: Set<string>;
  policies: PolicyInfo[];
  /** The dominant tenant key across tables, e.g. "account_id". */
  tenantKey?: string;
  /** The table the tenant key references, e.g. "accounts". */
  tenantRoot?: string;
  tenantKeyColumns: Set<string>;
  scopingMode: Map<string, ScopingMode>;
  /** Tables flagged sensitive on schema grounds (financial/PII columns). */
  sensitiveTables: Set<string>;
  /** id-as-tenant tables: their PK `id` FKs to auth.users, so the row IS a user's
   * own data (scoped by `id` = the principal's id). e.g. a `profiles` table. */
  selfScopedTables: Set<string>;
  /** Per-table tenant key inferred from CODE (not the schema), for tables a query
   * touches that the migrations never define. Populated by buildTenantModel. */
  codeInferredKeys: Map<string, string>;
  /** For each indirect (junction) table: the FK column reaching its tenant-scoped parent. */
  indirectParent: Map<string, IndirectParent>;
}

export const TENANT_KEY_COLUMNS = [
  "account_id",
  "tenant_id",
  "org_id",
  "organization_id",
  "team_id",
  "workspace_id",
  "company_id",
];
export const OWNERSHIP_KEY_COLUMNS = ["owner_id", "owner", "user_id", "created_by", "creator", "creator_id", "author_id"];
const TENANT_NAME_RE = /(^|_)(account|tenant|org|organization|workspace|ws|team|company|group)_?id$/i;
const SENSITIVE_COLUMN_RE = /(amount|total|price|balance|salary|cost|charge|payment|ssn|card|iban|invoice)/i;

export function isTenantKey(col: string): boolean {
  return TENANT_KEY_COLUMNS.includes(col.toLowerCase());
}
export function isOwnershipKey(col: string): boolean {
  return OWNERSHIP_KEY_COLUMNS.includes(col.toLowerCase());
}
export function isScopeKey(col: string): boolean {
  return isTenantKey(col) || isOwnershipKey(col);
}
/** A column name that looks like a tenant/ownership isolation key (by fixed list or pattern). */
export function isTenantishColumn(col: string): boolean {
  return isScopeKey(col) || TENANT_NAME_RE.test(col.toLowerCase());
}
/** A STRONG tenant key — the workspace/account/org/team class, excluding the weaker
 * per-user ownership columns (user_id/created_by/…). Used to scope a schema table by its
 * OWN key when it differs from the global one (mixed-tenant-key schemas). */
export function isStrongTenantColumn(col: string): boolean {
  return isTenantKey(col) || TENANT_NAME_RE.test(col.toLowerCase());
}

export function parseSchema(sources: SchemaSource[]): SchemaModel {
  const tables: TableInfo[] = [];
  const rlsEnabled = new Set<string>();
  const policies: PolicyInfo[] = [];
  const tenantKeyColumns = new Set<string>();

  for (const src of sources) {
    const sql = src.content;
    // Drizzle schema front-end: `export const users = pgTable('users', { … })` in a .ts file (Update 47).
    if (!src.path.toLowerCase().endsWith(".sql") && /\b(?:pg|sqlite|mysql)Table\s*\(/.test(sql)) {
      for (const t of parseDrizzleTables(sql, src.path)) {
        tables.push(t);
        for (const c of t.columns) if (isTenantKey(c.name)) tenantKeyColumns.add(c.name.toLowerCase());
      }
      continue;
    }
    // Prisma schema front-end: `model Name { field Type … }` (the second stack). Same TableInfo shape
    // feeds the same tenant-key inference downstream. (FINDINGS Update 46.)
    if (src.path.toLowerCase().endsWith(".prisma") || /\bmodel\s+[A-Za-z0-9_]+\s*\{/.test(sql)) {
      for (const t of parsePrismaModels(sql, src.path)) {
        tables.push(t);
        for (const c of t.columns) if (isTenantKey(c.name)) tenantKeyColumns.add(c.name.toLowerCase());
      }
      continue;
    }
    const lower = sql.toLowerCase();

    let idx = 0;
    while (true) {
      const m = /create\s+table\s+(?:if\s+not\s+exists\s+)?([a-z0-9_."]+)\s*\(/gi.exec(sql.slice(idx));
      if (!m) break;
      const matchStart = idx + m.index;
      const name = cleanIdent(m[1]!);
      const open = idx + m.index + m[0].length - 1;
      const close = matchParen(sql, open);
      if (close === -1) {
        idx = open + 1;
        continue;
      }
      const columns = parseColumns(sql.slice(open + 1, close));
      tables.push({ name, columns, file: src.path, line: lineOf(sql, matchStart) });
      for (const c of columns) if (isTenantKey(c.name)) tenantKeyColumns.add(c.name.toLowerCase());
      idx = close + 1;
    }

    for (const rm of lower.matchAll(/alter\s+table\s+([a-z0-9_."]+)\s+enable\s+row\s+level\s+security/g)) {
      rlsEnabled.add(cleanIdent(rm[1]!));
    }

    for (const pm of sql.matchAll(
      /create\s+policy\s+(?:"[^"]*"|[a-z0-9_]+)\s+on\s+([a-z0-9_."]+)\s+(?:as\s+\w+\s+)?for\s+(\w+)([\s\S]*?);/gi,
    )) {
      const table = cleanIdent(pm[1]!);
      const command = pm[2]!.toLowerCase();
      const tail = pm[3] ?? "";
      const expr = /(using|with\s+check)\s*\(([\s\S]*?)\)\s*$/i.exec(tail.trim())?.[2]?.trim() ?? extractExpr(tail);
      policies.push({ table, command, expression: expr, constrains: !!expr && !/^true$/i.test(expr.trim()) });
    }
  }

  const tableByName = new Map(tables.map((t) => [t.name, t]));

  // Migration-history columns: in a long migration history (not a single schema
  // dump), most columns are added incrementally via `ALTER TABLE x ADD COLUMN col
  // type ...`, NOT inside CREATE TABLE. Without this, the dominant tenant key is
  // invisible (e.g. app-17 adds `ws_id` to hundreds of tables this way).
  for (const src of sources) {
    for (const am of src.content.matchAll(
      /alter\s+table\s+(?:only\s+)?([a-z0-9_."]+)\s+add\s+column\s+(?:if\s+not\s+exists\s+)?("?[a-z0-9_]+"?)\s+([a-z0-9_]+)([^;,]*)/gi,
    )) {
      const t = tableByName.get(cleanIdent(am[1]!));
      if (!t) continue;
      const colName = cleanIdent(am[2]!);
      if (t.columns.some((c) => c.name === colName)) continue;
      const def = am[4] ?? "";
      const refMatch = /references\s+([a-z0-9_."]+)/i.exec(def);
      t.columns.push({
        name: colName,
        type: am[3]!.toLowerCase(),
        notNull: /\bnot\s+null\b/i.test(def),
        isPrimaryKey: /\bprimary\s+key\b/i.test(def),
        references: refMatch ? cleanIdent(refMatch[1]!) : undefined,
      });
    }
  }

  // Dump-style foreign keys: Supabase CLI dumps declare FKs OUTSIDE `CREATE TABLE`
  // via `ALTER TABLE x ADD CONSTRAINT c FOREIGN KEY (col) REFERENCES y`. Attach them
  // so tenant-key inference and scoping see the FK graph (e.g. app-17's `ws_id`).
  for (const src of sources) {
    for (const fm of src.content.matchAll(
      /alter\s+table\s+(?:only\s+)?([a-z0-9_."]+)\s+add\s+constraint\s+(?:"[^"]*"|[a-z0-9_]+)\s+foreign\s+key\s*\(\s*("?[a-z0-9_]+"?)[^)]*\)\s+references\s+([a-z0-9_."]+)/gi,
    )) {
      const t = tableByName.get(cleanIdent(fm[1]!));
      if (!t) continue;
      const col = t.columns.find((c) => c.name === cleanIdent(fm[2]!));
      if (col && !col.references) col.references = cleanIdent(fm[3]!);
    }
  }

  const policyText = policies.map((p) => p.expression ?? "").join(" ").toLowerCase();
  const { tenantKey, tenantRoot } = inferTenantKey(tables, policyText);
  // id-as-tenant tables: PK `id` is a FK to auth.users (a per-user row, e.g. profiles).
  // The row is scoped by its own `id` = the principal's user id. This is a FALLBACK,
  // not an override: a table that ALSO carries the real tenant key (e.g. a `members`
  // table with `id`->users AND `workspace_id`) is scoped by that key, not by `id`.
  const selfScopedTables = new Set(
    tables
      .filter(
        (t) =>
          t.columns.some((c) => c.name === "id" && c.references && /(^|\.)users$/i.test(c.references)) &&
          !t.columns.some((c) => c.name.toLowerCase() === tenantKey),
      )
      .map((t) => t.name),
  );
  const { mode: scopingMode, indirectParent } = classifyScoping(tables, tenantKey, selfScopedTables);
  const sensitiveTables = new Set(
    tables.filter((t) => t.columns.some((c) => SENSITIVE_COLUMN_RE.test(c.name))).map((t) => t.name),
  );

  return { tables, rlsEnabled, policies, tenantKey, tenantRoot, tenantKeyColumns, scopingMode, sensitiveTables, selfScopedTables, codeInferredKeys: new Map(), indirectParent };
}

/** Tenant-key inference via a weighted multi-signal score (DESIGN §2.2). */
function inferTenantKey(tables: TableInfo[], policyText: string): { tenantKey?: string; tenantRoot?: string } {
  // Distinct table names (a migration history parses the same table many times).
  const total = new Set(tables.map((t) => t.name)).size || 1;
  const tableCount = new Map<string, Set<string>>();
  const fkTargets = new Map<string, Map<string, number>>();
  const notNullAlways = new Map<string, boolean>();
  // Columns used as a NON-PK column in at least one table. A column that is the PK
  // in a 1:1 table (e.g. workspace_settings.ws_id) but a regular scoping FK in 197
  // others must still be a tenant-key candidate — exclude only ALWAYS-PK columns.
  const nonPkSomewhere = new Set<string>();
  for (const t of tables) {
    for (const c of t.columns) {
      const col = c.name.toLowerCase();
      (tableCount.get(col) ?? tableCount.set(col, new Set()).get(col)!).add(t.name);
      notNullAlways.set(col, (notNullAlways.get(col) ?? true) && c.notNull);
      if (!c.isPrimaryKey) nonPkSomewhere.add(col);
      if (c.references) {
        const m = fkTargets.get(col) ?? fkTargets.set(col, new Map()).get(col)!;
        m.set(c.references, (m.get(c.references) ?? 0) + 1);
      }
    }
  }

  // A primary key (or a bare `id`) is structurally never the tenant key — exclude
  // it, even though `profiles.id REFERENCES auth.users` makes it look like a
  // shared FK. (This is what made `id` tie `user_id` on the notes-app fixture.)
  //
  // FREQUENCY-FIRST candidacy: any non-PK `_id` column that appears on >= 2 tables
  // is a candidate, even when its NAME matches no fixed list. This catches
  // abbreviated/unconventional tenant keys (e.g. app-17's `ws_id`, used on
  // thousands of tables but matching no name pattern). The weighted score still
  // decides the winner, so the dominant scoping column wins.
  const candidates = new Set<string>();
  for (const [col, tabs] of tableCount) {
    if (col === "id" || !nonPkSomewhere.has(col)) continue;
    const idLike = /_id$/.test(col);
    if (TENANT_NAME_RE.test(col) || isScopeKey(col) || ((fkTargets.has(col) || idLike) && tabs.size >= 2)) {
      candidates.add(col);
    }
  }

  let best: { col: string; score: number; root?: string } | undefined;
  for (const col of candidates) {
    const breadth = (tableCount.get(col)?.size ?? 0) / total;
    const fkMap = fkTargets.get(col);
    const root = fkMap ? [...fkMap.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] : undefined;
    // Word-boundary policy match: `\buser_id\b` must NOT be satisfied by the `id`
    // substring inside `user_id` / `auth.uid()`.
    const inPolicy = new RegExp(`\\b${col.replace(/[^a-z0-9_]/gi, "")}\\b`).test(policyText);
    // Breadth DOMINATES: the tenant key is by definition the most broadly-used
    // scoping column. The other signals are tie-breakers, not enough to let a
    // niche column outrank the dominant key. (app-17: `ws_id` on 198 tables must
    // beat `personal_ws_id` on 1.)
    const score =
      8 * breadth +
      2 * (fkMap ? 1 : 0) +
      1 * (notNullAlways.get(col) ? 1 : 0) +
      2 * (inPolicy ? 1 : 0) +
      (TENANT_NAME_RE.test(col) ? 1.5 : 0);
    if (!best || score > best.score) best = { col, score, root };
  }

  return { tenantKey: best?.col, tenantRoot: best?.root };
}

function classifyScoping(
  tables: TableInfo[],
  tenantKey: string | undefined,
  selfScoped: Set<string>,
): { mode: Map<string, ScopingMode>; indirectParent: Map<string, IndirectParent> } {
  const mode = new Map<string, ScopingMode>();
  const indirectParent = new Map<string, IndirectParent>();
  if (!tenantKey) {
    // Even without a tenant key, id-as-tenant tables are directly scoped (by `id`).
    for (const t of tables) mode.set(t.name, selfScoped.has(t.name) ? "direct" : "out_of_scope");
    return { mode, indirectParent };
  }
  const direct = new Set(
    tables.filter((t) => selfScoped.has(t.name) || t.columns.some((c) => c.name.toLowerCase() === tenantKey)).map((t) => t.name),
  );
  for (const t of tables) mode.set(t.name, direct.has(t.name) ? "direct" : "out_of_scope");

  // indirect: FK reaches a directly-scoped table within 2 hops.
  const fkOut = new Map<string, string[]>();
  for (const t of tables) fkOut.set(t.name, t.columns.flatMap((c) => (c.references ? [c.references] : [])));
  for (const t of tables) {
    if (mode.get(t.name) !== "out_of_scope") continue;
    const hop1 = fkOut.get(t.name) ?? [];
    const hop2 = hop1.flatMap((x) => fkOut.get(x) ?? []);
    if (![...hop1, ...hop2].some((x) => direct.has(x))) continue;
    mode.set(t.name, "indirect");
    // The boundary-inheriting FK: the column whose FK reaches a directly-scoped parent
    // (hop-1). The junction inherits its isolation through this column, NOT through a
    // tenant-key column it doesn't carry — so analyze scopes it by parentKey.
    const fkCol = t.columns.find((c) => c.references && direct.has(c.references));
    if (fkCol) indirectParent.set(t.name, { parentKey: fkCol.name.toLowerCase(), parentTable: fkCol.references! });
  }
  return { mode, indirectParent };
}

/** Tables that carry tenant scope (direct or indirect) — the entities isolation applies to. */
export function tenantScopedTables(model: SchemaModel): TableInfo[] {
  return model.tables.filter((t) => model.scopingMode.get(t.name) !== "out_of_scope");
}

/** Does an RLS isolation policy cover this (table, operation)? */
export function rlsCoversOp(model: SchemaModel, table: string, op: Operation | "any"): boolean {
  return model.policies.some(
    (p) => p.table === table && p.constrains && (p.command === "all" || op === "any" || p.command === op),
  );
}

/**
 * Does a constraining RLS policy cover this (table, op) AND constrain by the given
 * tenant key? Only then does RLS actually isolate by the intended boundary (e.g. an
 * org_id RLS policy does NOT isolate a user_id boundary).
 */
export function rlsCoversKey(model: SchemaModel, table: string, op: Operation | "any", tenantKey: string): boolean {
  const re = new RegExp(`\\b${tenantKey.replace(/[^a-z0-9_]/gi, "")}\\b`, "i");
  return model.policies.some(
    (p) =>
      p.table === table &&
      p.constrains &&
      (p.command === "all" || op === "any" || p.command === op) &&
      !!p.expression &&
      re.test(p.expression),
  );
}

// --- helpers ---

function parseColumns(body: string): ColumnInfo[] {
  const cols: ColumnInfo[] = [];
  for (const part of splitTopLevel(body)) {
    const line = part.trim();
    if (!line) continue;
    const first = line.split(/\s+/)[0]!.toLowerCase();
    if (["primary", "foreign", "constraint", "unique", "check", "exclude"].includes(first)) continue;
    const nameMatch = /^("?[a-z0-9_]+"?)\s+(.+)$/is.exec(line);
    if (!nameMatch) continue;
    const name = cleanIdent(nameMatch[1]!);
    const def = nameMatch[2]!;
    const isPrimaryKey = /\bprimary\s+key\b/i.test(def);
    cols.push({
      name,
      type: def.split(/\s+/)[0]!.toLowerCase(),
      notNull: /\bnot\s+null\b/i.test(def) || isPrimaryKey,
      isPrimaryKey,
      references: /references\s+([a-z0-9_."]+)/i.exec(def)?.[1] ? cleanIdent(/references\s+([a-z0-9_."]+)/i.exec(def)![1]!) : undefined,
    });
  }
  return cols;
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of body) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function matchParen(s: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const PRISMA_SCALARS = new Set(["string", "int", "bigint", "float", "decimal", "boolean", "datetime", "json", "bytes"]);

/** Parse Prisma `model Name { field Type … }` blocks into TableInfo (the second schema front-end).
 *  Scalar fields are columns (lowercased, matching the lowercased query-discovery filters); relation
 *  fields (arrays, `@relation`, or model-typed) are skipped, but their `@relation(fields: […])` FK is
 *  attached to the scalar FK column so the FK graph / indirect-scoping still works. */
function parsePrismaModels(content: string, file: string): TableInfo[] {
  const tables: TableInfo[] = [];
  const re = /model\s+([A-Za-z0-9_]+)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const open = m.index + m[0].length - 1;
    const close = matchBrace(content, open);
    if (close === -1) continue;
    const body = content.slice(open + 1, close);
    const columns: ColumnInfo[] = [];
    const relations: Array<{ fkCol: string; refTable: string }> = [];
    for (const raw of body.split("\n")) {
      const t = raw.trim();
      if (!t || t.startsWith("//") || t.startsWith("@@")) continue; // comments / block attributes
      const fm = /^([A-Za-z0-9_]+)\s+([A-Za-z0-9_]+)(\?)?(\[\])?(.*)$/.exec(t);
      if (!fm) continue;
      const [, fname, ftype, optional, array, rest] = fm;
      const typeLower = ftype!.toLowerCase();
      const isRelation = !!array || /@relation/.test(rest!) || !PRISMA_SCALARS.has(typeLower);
      if (isRelation) {
        const rel = /@relation\([^)]*fields:\s*\[\s*([A-Za-z0-9_]+)\s*\][^)]*references/i.exec(rest!);
        if (rel) relations.push({ fkCol: rel[1]!.toLowerCase(), refTable: typeLower });
        continue;
      }
      columns.push({ name: fname!.toLowerCase(), type: typeLower, notNull: !optional, isPrimaryKey: /@id\b/.test(rest!), references: undefined });
    }
    for (const r of relations) {
      const col = columns.find((c) => c.name === r.fkCol);
      if (col) col.references = r.refTable;
    }
    tables.push({ name: m[1]!.toLowerCase(), columns, file, line: lineOf(content, m.index) });
  }
  return tables;
}

const DRIZZLE_COL_TYPES = /\b(text|varchar|char|integer|int|smallint|serial|bigserial|uuid|boolean|bool|timestamp|date|time|jsonb?|numeric|decimal|real|doubleprecision|bigint)\b/i;

/** Parse Drizzle `export const users = pgTable('users', { col: …, … })` blocks into TableInfo. The
 *  table name is the CONST name (what queries reference: `db.select().from(users)`); the columns are
 *  the object KEYS (lowercased, matching the lowercased `eq(users.accountId, …)` filter columns). */
function parseDrizzleTables(content: string, file: string): TableInfo[] {
  const tables: TableInfo[] = [];
  const re = /(?:export\s+)?const\s+([A-Za-z0-9_]+)\s*=\s*(?:pg|sqlite|mysql)Table\s*\(\s*['"][^'"]+['"]\s*,\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const openIdx = m.index + m[0].length - 1;
    const close = matchBrace(content, openIdx);
    if (close === -1) continue;
    const columns: ColumnInfo[] = [];
    for (const entry of splitTopLevelEntries(content.slice(openIdx + 1, close))) {
      const km = /^\s*["']?([A-Za-z0-9_]+)["']?\s*:/.exec(entry);
      if (!km) continue;
      const val = entry.slice(km[0].length);
      columns.push({
        name: km[1]!.toLowerCase(),
        type: (DRIZZLE_COL_TYPES.exec(val)?.[1] ?? "unknown").toLowerCase(),
        notNull: /\.notnull\s*\(/i.test(val) || /\.primarykey\s*\(/i.test(val),
        isPrimaryKey: /\.primarykey\s*\(/i.test(val),
        references: /\.references\s*\(\s*\(\)\s*=>\s*([A-Za-z0-9_]+)\./i.exec(val)?.[1]?.toLowerCase(),
      });
    }
    tables.push({ name: m[1]!.toLowerCase(), columns, file, line: lineOf(content, m.index) });
  }
  return tables;
}

/** Split an object-literal body on TOP-LEVEL commas (respecting (), {}, []). */
function splitTopLevelEntries(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

function matchBrace(s: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractExpr(tail: string): string | undefined {
  const open = tail.indexOf("(");
  if (open === -1) return undefined;
  const close = matchParen(tail, open);
  return close === -1 ? undefined : tail.slice(open + 1, close).trim();
}

function cleanIdent(raw: string): string {
  return raw.replace(/"/g, "").replace(/^public\./i, "").trim().toLowerCase();
}

function lineOf(s: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < s.length; i++) if (s[i] === "\n") line++;
  return line;
}
