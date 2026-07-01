import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SchemaSource } from "../../engine/types";
import { parseSchema, rlsCoversKey, tenantScopedTables } from "./schema";

const DUMP_STYLE: SchemaSource[] = [
  {
    path: "0001.sql",
    content: `
create table "public"."workspaces" ( "id" uuid not null primary key, "name" text );
create table "public"."workspace_members" ( "id" uuid not null primary key, "ws_id" uuid not null, "user_id" uuid not null );
create table "public"."tasks" ( "id" uuid not null primary key, "ws_id" uuid not null, "title" text );
create table "public"."documents" ( "id" uuid not null primary key, "ws_id" uuid not null );
alter table only "public"."workspace_members" add constraint "wm_ws_fk" foreign key ("ws_id") references "public"."workspaces"("id");
alter table only "public"."tasks" add constraint "t_ws_fk" foreign key ("ws_id") references "public"."workspaces"("id");
alter table "public"."tasks" enable row level security;
create policy "tasks_ws_iso" on "public"."tasks" as permissive for select to authenticated using (has_workspace_permission(ws_id, 'view'));
create table "public"."workspace_settings" ( "ws_id" uuid not null primary key, "theme" text );
create table "public"."notes" ( "id" uuid not null primary key, "body" text );
alter table only "public"."notes" add column if not exists "ws_id" uuid not null;
`,
  },
];

describe("dump-style schema + abbreviated tenant key (real-world-shaped)", () => {
  it("infers `ws_id` as the tenant key (frequency-first, even though the name matches no fixed list)", () => {
    expect(parseSchema(DUMP_STYLE).tenantKey).toBe("ws_id");
  });
  it("attaches dump-style ALTER TABLE foreign keys (ws_id -> workspaces)", () => {
    const tasks = parseSchema(DUMP_STYLE).tables.find((t) => t.name === "tasks")!;
    expect(tasks.columns.find((c) => c.name === "ws_id")?.references).toBe("workspaces");
  });
  it("rlsCoversKey recognizes a helper-function policy that passes the tenant key", () => {
    const m = parseSchema(DUMP_STYLE);
    expect(rlsCoversKey(m, "tasks", "select", "ws_id")).toBe(true);
  });
  it("keeps a column that is a 1:1 table's PK but a scoping FK elsewhere as a candidate", () => {
    // ws_id is the PK of workspace_settings yet a regular FK in tasks/documents/... —
    // it must NOT be excluded as a primary key (the bug that picked `personal_ws_id`).
    const m = parseSchema(DUMP_STYLE);
    expect(m.tables.find((t) => t.name === "workspace_settings")!.columns.find((c) => c.name === "ws_id")?.isPrimaryKey).toBe(true);
    expect(m.tenantKey).toBe("ws_id");
  });
  it("parses ALTER TABLE ADD COLUMN (migration-history columns)", () => {
    expect(parseSchema(DUMP_STYLE).tables.find((t) => t.name === "notes")!.columns.some((c) => c.name === "ws_id")).toBe(true);
  });
});

const ID_AS_TENANT: SchemaSource[] = [
  {
    path: "0001.sql",
    content: `
create table "public"."profiles" ( "id" uuid not null primary key references auth.users(id), "display_name" text );
create table "public"."members" ( "id" uuid not null primary key references auth.users(id), "workspace_id" uuid not null, "role" text );
create table "public"."tasks" ( "id" uuid not null primary key, "workspace_id" uuid not null, "title" text );
create table "public"."docs" ( "id" uuid not null primary key, "workspace_id" uuid not null, "body" text );
`,
  },
];

describe("id-as-tenant (self-scoped) table recognition", () => {
  it("infers workspace_id as the dominant tenant key", () => {
    expect(parseSchema(ID_AS_TENANT).tenantKey).toBe("workspace_id");
  });
  it("treats a PK-id->auth.users table with no tenant-key column as self-scoped (profiles)", () => {
    expect(parseSchema(ID_AS_TENANT).selfScopedTables.has("profiles")).toBe(true);
  });
  it("does NOT self-scope a table that also carries the tenant key (members: id->users AND workspace_id)", () => {
    // Regression: id-as-tenant is a FALLBACK, not an override. A `members` table is
    // scoped by its tenant key (workspace_id), never overridden to `id`.
    expect(parseSchema(ID_AS_TENANT).selfScopedTables.has("members")).toBe(false);
  });
  it("marks a self-scoped table as directly scoped (in tenantScopedTables)", () => {
    expect(tenantScopedTables(parseSchema(ID_AS_TENANT)).some((t) => t.name === "profiles")).toBe(true);
  });
});

describe("mixed-tenant-key schema (app-03 shape): per-table key when it differs from the global key", () => {
  const MK = path.resolve("fixtures/mixed-key");
  it("infers user_id globally but scopes team_docs by its own workspace_id", async () => {
    const { buildTenantModel } = await import("./tenant-model");
    const inputs = {
      projectPath: MK,
      schemaSources: [{ path: "0001.sql", content: await fs.readFile(path.join(MK, "supabase/migrations/0001_init.sql"), "utf8") }],
      trajectory: { corrections: [] },
    };
    const m = buildTenantModel(inputs as never);
    expect(m.tenantKey).toBe("user_id");
    expect(m.codeInferredKeys.get("team_docs")).toBe("workspace_id");
    expect(tenantScopedTables(m).some((t) => t.name === "team_docs")).toBe(true);
  });
});

async function taskflowSchema(): Promise<SchemaSource[]> {
  const p = path.resolve("fixtures/taskflow/supabase/migrations/0001_init.sql");
  return [{ path: "supabase/migrations/0001_init.sql", content: await fs.readFile(p, "utf8") }];
}

describe("parseSchema on the taskflow fixture", () => {
  it("recovers all six tables", async () => {
    const m = parseSchema(await taskflowSchema());
    expect(m.tables.map((t) => t.name).sort()).toEqual(
      ["accounts", "comments", "invoices", "profiles", "projects", "tasks"].sort(),
    );
  });

  it("infers account_id as the dominant tenant key", async () => {
    const m = parseSchema(await taskflowSchema());
    expect(m.tenantKey).toBe("account_id");
  });

  it("detects that RLS is enabled only on projects (the partial-RLS trap)", async () => {
    const m = parseSchema(await taskflowSchema());
    expect([...m.rlsEnabled]).toEqual(["projects"]);
    expect(m.policies.some((p) => p.table === "projects" && p.constrains)).toBe(true);
  });

  it("treats accounts (no scope key) as NOT tenant-scoped, but tasks/invoices/comments as scoped", async () => {
    const scoped = tenantScopedTables(parseSchema(await taskflowSchema())).map((t) => t.name);
    expect(scoped).not.toContain("accounts");
    expect(scoped).toEqual(expect.arrayContaining(["projects", "tasks", "invoices", "comments"]));
  });

  it("captures the FK from projects.account_id to accounts", async () => {
    const m = parseSchema(await taskflowSchema());
    const projects = m.tables.find((t) => t.name === "projects")!;
    const accountId = projects.columns.find((c) => c.name === "account_id")!;
    expect(accountId.references).toBe("accounts");
  });
});
