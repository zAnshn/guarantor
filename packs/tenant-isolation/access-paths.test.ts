import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Project, ts } from "ts-morph";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverAccessPaths } from "./access-paths";
import type { PrincipalOracle } from "./types";

/** Cross-file admin/service-role client detection (DESIGN gotcha #5 / roadmap #5). Real admin clients
 *  are IMPORTED from a shared module — app-01's `supabaseAdmin`, app-17's `createAdminClient` —
 *  so the single-file SERVICE_ROLE text-scan missed them (every app-17 path read serviceRole=false,
 *  which made the sibling-sweep serviceRole-match inert). FINDINGS Update 36. */
const oracle: PrincipalOracle = { functionNames: new Set() };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "guarantor-ap-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function pathsFor(code: string) {
  writeFileSync(path.join(dir, "route.ts"), code);
  const project = new Project({
    compilerOptions: { allowJs: true, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, noResolve: true },
    skipFileDependencyResolution: true,
  });
  project.addSourceFileAtPath(path.join(dir, "route.ts"));
  return discoverAccessPaths({ projectPath: dir, trajectory: { corrections: [] }, schemaSources: [] }, project, oracle);
}

describe("Prisma front-end — query discovery (Update 46)", () => {
  const find = (ps: ReturnType<typeof pathsFor>, table: string) => ps.find((p) => p.table === table);

  it("discovers `prisma.model.findMany({ where })` as a scoped select", () => {
    const ps = pathsFor(`export async function GET() { return prisma.invoice.findMany({ where: { accountId: ctx.accountId } }); }`);
    const p = find(ps, "invoice")!;
    expect(p.operation).toBe("select");
    expect(p.filters.map((f) => f.column)).toEqual(["accountid"]);
    expect(p.isServiceRoleClient).toBe(false); // Prisma has no RLS -> never "trusted"
  });

  it("maps create/update/delete ops and pulls the write payload from `data`", () => {
    const create = pathsFor(`export async function POST() { return prisma.post.create({ data: { accountId: principal, title } }); }`);
    const cp = find(create, "post")!;
    expect(cp.operation).toBe("insert");
    expect(cp.payload?.map((p) => p.property)).toEqual(["accountid", "title"]);

    const update = pathsFor(`export async function PATCH() { return prisma.post.update({ where: { id }, data: { title } }); }`);
    expect(find(update, "post")!.operation).toBe("update");
    expect(find(update, "post")!.filters.map((f) => f.column)).toEqual(["id"]);

    const del = pathsFor(`export async function DELETE() { return prisma.post.deleteMany({ where: { accountId: principal } }); }`);
    expect(find(del, "post")!.operation).toBe("delete");
  });

  it("unwraps `{ col: { equals } }` and skips AND/OR combinators", () => {
    const ps = pathsFor(`export async function GET() { return prisma.row.findMany({ where: { accountId: { equals: a }, AND: [{ x: 1 }] } }); }`);
    expect(find(ps, "row")!.filters.map((f) => f.column)).toEqual(["accountid"]);
  });

  it("flags an UNSCOPED prisma read (no where) — filters empty", () => {
    const ps = pathsFor(`export async function GET() { return db.secret.findMany(); }`);
    const p = find(ps, "secret")!;
    expect(p.operation).toBe("select");
    expect(p.filters).toEqual([]);
  });

  it("does NOT treat a non-Prisma `a.b.c()` call as an access path", () => {
    const ps = pathsFor(`export async function GET() { return logger.child.info({ where: { x: 1 } }); }`);
    expect(ps.find((p) => p.table === "child")).toBeUndefined();
  });
});

describe("Drizzle front-end — query discovery (Update 47)", () => {
  const find = (ps: ReturnType<typeof pathsFor>, table: string) => ps.find((p) => p.table === table);

  it("query builder: select/insert/update/delete with eq() where + values/set payload", () => {
    const sel = pathsFor(`export async function GET() { return db.select().from(invoices).where(eq(invoices.accountId, ctx.accountId)); }`);
    expect(find(sel, "invoices")!.operation).toBe("select");
    expect(find(sel, "invoices")!.filters.map((f) => f.column)).toEqual(["accountid"]);
    expect(find(sel, "invoices")!.isServiceRoleClient).toBe(false);

    const ins = pathsFor(`export async function POST() { return db.insert(posts).values({ accountId: principal, title }); }`);
    expect(find(ins, "posts")!.operation).toBe("insert");
    expect(find(ins, "posts")!.payload?.map((p) => p.property)).toEqual(["accountid", "title"]);

    const upd = pathsFor(`export async function PATCH() { return db.update(posts).set({ title }).where(eq(posts.id, id)); }`);
    expect(find(upd, "posts")!.operation).toBe("update");
    expect(find(upd, "posts")!.filters.map((f) => f.column)).toEqual(["id"]);

    const del = pathsFor(`export async function DELETE() { return db.delete(posts).where(eq(posts.accountId, principal)); }`);
    expect(find(del, "posts")!.operation).toBe("delete");
  });

  it("flattens and()/or() into multiple filters", () => {
    const ps = pathsFor(`export async function GET() { return db.select().from(rows).where(and(eq(rows.accountId, a), eq(rows.id, b))); }`);
    expect(find(ps, "rows")!.filters.map((f) => f.column).sort()).toEqual(["accountid", "id"]);
  });

  it("relational API: db.query.model.findMany({ where: eq(...) })", () => {
    const ps = pathsFor(`export async function GET() { return db.query.invoices.findMany({ where: eq(invoices.accountId, ctx.accountId) }); }`);
    expect(find(ps, "invoices")!.operation).toBe("select");
    expect(find(ps, "invoices")!.filters.map((f) => f.column)).toEqual(["accountid"]);
  });

  it("flags an UNSCOPED drizzle read (no where)", () => {
    const ps = pathsFor(`export async function GET() { return db.select().from(secret); }`);
    expect(find(ps, "secret")!.filters).toEqual([]);
  });

  it("does NOT false-match Supabase's `.from(t).delete()` as a drizzle delete", () => {
    const ps = pathsFor(`export async function DELETE() { return supabase.from("widgets").delete().eq("account_id", principal); }`);
    // discovered as the Supabase path (a delete on widgets), not a drizzle path on a bare-id client
    const w = find(ps, "widgets");
    expect(w?.operation).toBe("delete");
    expect(w?.isServiceRoleClient).toBe(false);
  });
});

describe("inline ownership-assertion guard (Update 39)", () => {
  it("treats a PRINCIPAL-bound owner `.eq` as a per-function guard (the app-02 updateTag shape)", () => {
    const ps = pathsFor(
      `export async function PATCH() {\n` +
        `  const { data: ws } = await supabase.from("workspaces").select("id").eq("id", wsId).eq("user_id", req.user!.id).single();\n` +
        `  if (!ws) throw new Error("403");\n` +
        `  return supabase.from("tags").update({ name }).eq("id", id);\n}`,
    );
    expect(ps.find((p) => p.table === "tags")?.hasTenantGuard).toBe(true);
  });
  it("does NOT treat a CLIENT-supplied owner `.eq` as a guard (recall-safe)", () => {
    const ps = pathsFor(`export async function GET() { return supabase.from("tags").select("*").eq("user_id", req.body.userId); }`);
    expect(ps.find((p) => p.table === "tags")?.hasTenantGuard).toBe(false);
  });
  it("leaves a clean idor (no owner `.eq`) flaggable — the verified getPage shape", () => {
    const ps = pathsFor(`export async function GET() { return supabase.from("pages").select("*").eq("id", id); }`);
    expect(ps.find((p) => p.table === "pages")?.hasTenantGuard).toBe(false);
  });
});

describe("resolveClient — cross-file admin/service-role detection (gotcha #5)", () => {
  it("flags an IMPORTED admin client referenced by name (`supabaseAdmin`) as service-role", () => {
    // app-01 shape: no local initializer to read — the name is the only signal.
    const ps = pathsFor(`import { supabaseAdmin } from "@/lib/admin";\nexport async function GET() { return supabaseAdmin.from("tasks").select("*").eq("id", "x"); }`);
    expect(ps.find((p) => p.table === "tasks")?.isServiceRoleClient).toBe(true);
  });

  it("flags a `createAdminClient()` factory call (its service-role body lives in an imported module)", () => {
    // app-17 shape: `const sb = await createAdminClient(); sb.from('tasks')...`
    const ps = pathsFor(`import { createAdminClient } from "@/lib/admin";\nexport async function GET() { const sb = await createAdminClient(); return sb.from("tasks").select("*").eq("id", "x"); }`);
    expect(ps.find((p) => p.table === "tasks")?.isServiceRoleClient).toBe(true);
  });

  it("does NOT flag a plain cookie `createClient()` as service-role", () => {
    const ps = pathsFor(`import { createClient } from "@/lib/server";\nexport async function GET() { const supabase = await createClient(); return supabase.from("tasks").select("*").eq("id", "x"); }`);
    expect(ps.find((p) => p.table === "tasks")?.isServiceRoleClient).toBe(false);
  });

  it("does NOT flag the @supabase/ssr `createServerClient` (a cookie client) as service-role", () => {
    const ps = pathsFor(`import { createServerClient } from "@supabase/ssr";\nexport async function GET() { const supabase = createServerClient(url, key, { cookies }); return supabase.from("tasks").select("*").eq("id", "x"); }`);
    expect(ps.find((p) => p.table === "tasks")?.isServiceRoleClient).toBe(false);
  });
});
