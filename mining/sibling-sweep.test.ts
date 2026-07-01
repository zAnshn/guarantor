import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectFix, siblingSweep, shapeOf, type PathShape } from "./sibling-sweep";

const shape = (over: Partial<PathShape>): PathShape => ({
  table: "documents",
  operation: "select",
  filterCols: [],
  guardCalls: [],
  enforcedPermissions: [],
  clientSpread: false,
  serviceRole: false,
  ...over,
});

describe("sibling sweep — fix-signature detection (differential enforcement)", () => {
  it("detects a scope tightening (org_id -> user_id) and matches the unfixed BEFORE only", () => {
    const sig = detectFix(shape({ filterCols: ["org_id"] }), shape({ filterCols: ["user_id"] }))!;
    expect(sig.kind).toBe("scope-tightened");
    expect(sig.matchesBefore(shape({ filterCols: ["org_id"] }))).toBe(true); // still org_id -> sibling
    expect(sig.matchesBefore(shape({ filterCols: ["user_id"] }))).toBe(false); // already fixed
    expect(sig.matchesBefore(shape({ table: "folders", filterCols: ["org_id"] }))).toBe(false); // other table
  });

  it("detects a pure scope ADDITION (unscoped -> scoped) and flags siblings still missing it", () => {
    // Update 37: this branch used to be DEAD — `removed.some([])` was always false, so a fix that only
    // ADDED a scope key produced a signature that matched nothing. Now the sibling signal is "lacks the
    // added scope".
    const sig = detectFix(shape({ filterCols: [] }), shape({ filterCols: ["user_id"] }))!;
    expect(sig.kind).toBe("scope-tightened");
    expect(sig.description).toContain("added scope");
    expect(sig.matchesBefore(shape({ filterCols: [] }))).toBe(true); // still unscoped -> a sibling
    expect(sig.matchesBefore(shape({ filterCols: ["user_id"] }))).toBe(false); // already has the added scope
  });

  it("detects an added guard (set-based) and matches siblings MISSING that guard", () => {
    // a finer permission added on top of an existing membership guard (the app-17 shape)
    const sig = detectFix(shape({ guardCalls: ["verifyWorkspaceMembership"] }), shape({ guardCalls: ["getPermissions", "verifyWorkspaceMembership"] }))!;
    expect(sig.kind).toBe("guard-added");
    expect(sig.description).toContain("getPermissions");
    expect(sig.matchesBefore(shape({ guardCalls: ["verifyWorkspaceMembership"] }))).toBe(true); // membership but no permission -> sibling
    expect(sig.matchesBefore(shape({ guardCalls: ["getPermissions"] }))).toBe(false); // already has the added guard
  });

  it("a permission fix does NOT flag a sibling that enforces the SAME permission a different way (wrapper)", () => {
    // the team fix adds `manage_projects`; the boards-data shape: BEFORE no perm, AFTER enforces it.
    const sig = detectFix(shape({ enforcedPermissions: [] }), shape({ enforcedPermissions: ["manage_projects"] }))!;
    expect(sig.kind).toBe("guard-added");
    expect(sig.description).toContain("manage_projects");
    // a sibling that does NOT enforce manage_projects -> a real regression-by-omission
    expect(sig.matchesBefore(shape({ enforcedPermissions: [] }))).toBe(true);
    // the `deleted` route enforces manage_projects via `withApiAuth({permissions:['manage_projects']})`
    // -> NOT a sibling, even though it lacks the inline getPermissions/withoutPermission calls
    expect(sig.matchesBefore(shape({ enforcedPermissions: ["manage_projects"] }))).toBe(false);
  });

  it("extracts enforced permissions from BOTH inline calls and wrapper options (shapeOf)", () => {
    const ap: any = { table: "tasks", operation: "select", filters: [], payloadClientSpreadIndex: -1, isServiceRoleClient: true, inTenantRouteSegment: false, enclosingSource: "" };
    const inline = shapeOf(ap, "if (perms.withoutPermission('manage_projects')) return 403;");
    expect(inline.enforcedPermissions).toContain("manage_projects");
    const wrapper = shapeOf(ap, "export const GET = withApiAuth(handler, { permissions: ['manage_projects'] });");
    expect(wrapper.enforcedPermissions).toContain("manage_projects");
  });

  it("requires the sibling to share the fix's client-trust class (serviceRole match)", () => {
    // The team hardened a SERVICE-ROLE (admin, RLS-bypassing) read; a cookie/RLS-client sibling is a
    // different exposure, not an unfixed sibling. (Update 36: the cookie-client `estimation`/`revert`/
    // `share-links` FPs on app-17 — raw precision 0.38 -> 0.57, 0 loss on the agreed regressions.)
    const sig = detectFix(shape({ serviceRole: true, enforcedPermissions: [] }), shape({ serviceRole: true, enforcedPermissions: ["manage_projects"] }))!;
    expect(sig.kind).toBe("guard-added");
    expect(sig.matchesBefore(shape({ serviceRole: true, enforcedPermissions: [] }))).toBe(true); // admin sibling, missing gate -> flagged
    expect(sig.matchesBefore(shape({ serviceRole: false, enforcedPermissions: [] }))).toBe(false); // same omission on a cookie client -> NOT a sibling
  });

  it("detects a removed client-spread mass-assignment", () => {
    const sig = detectFix(shape({ operation: "insert", clientSpread: true }), shape({ operation: "insert", clientSpread: false }))!;
    expect(sig.kind).toBe("spread-removed");
    expect(sig.matchesBefore(shape({ operation: "insert", clientSpread: true }))).toBe(true);
  });

  it("returns null when nothing got safer (no fix)", () => {
    expect(detectFix(shape({ filterCols: ["org_id"] }), shape({ filterCols: ["org_id"] }))).toBeNull();
  });
});

function gitAvailable(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const doc = (col: string) =>
  `import { createClient } from "@/lib/supabase";\n` +
  ["listDocs", "searchDocs", "exportDoc"]
    .map(
      (fn) =>
        `export async function ${fn}(id: string) {\n  const supabase = createClient();\n  return supabase.from("documents").select("*").eq("${fn === "listDocs" ? col : "org_id"}", id);\n}`,
    )
    .join("\n");
const folders = `import { createClient } from "@/lib/supabase";\nexport async function listFolders(id: string) {\n  const supabase = createClient();\n  return supabase.from("folders").select("*").eq("org_id", id);\n}\n`;

describe("sibling sweep — end-to-end on a synthetic git repo", () => {
  it.skipIf(!gitAvailable())("flags the UNFIXED siblings of a real scope fix, not the fixed path or other tables", () => {
    const repo = mkdtempSync(path.join(tmpdir(), "guarantor-sweep-"));
    const before = mkdtempSync(path.join(tmpdir(), "guarantor-before-"));
    const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "core.autocrlf=false", ...a], { stdio: "pipe" });
    try {
      git("init", "-q");
      git("config", "user.email", "t@t.t");
      git("config", "user.name", "t");
      mkdirSync(path.join(repo, "app"), { recursive: true });
      // BEFORE: all three doc handlers scope by org_id; folders too.
      writeFileSync(path.join(repo, "app", "docs.ts"), doc("org_id"));
      writeFileSync(path.join(repo, "app", "folders.ts"), folders);
      git("add", "-A");
      git("commit", "-q", "-m", "Add document + folder handlers");
      // FIX: scope ONLY listDocs to user_id.
      writeFileSync(path.join(repo, "app", "docs.ts"), doc("user_id"));
      git("add", "-A");
      git("commit", "-q", "-m", "Scope listDocs to the owning user");

      const touched = execFileSync("git", ["-C", repo, "diff", "--name-only", "HEAD~1", "HEAD"], { encoding: "utf8" })
        .split("\n")
        .filter(Boolean);
      execFileSync("git", ["-C", repo, "worktree", "add", "--detach", "-q", before, "HEAD~1"], { stdio: "pipe" });

      const { signatures, siblings } = siblingSweep({ beforePath: before, afterPath: repo, currentPath: repo, touchedFiles: touched });

      expect(signatures.some((s) => s.kind === "scope-tightened" && s.table === "documents")).toBe(true);
      const sibLocs = siblings.map((s) => s.location);
      // the two UNFIXED doc handlers are flagged…
      expect(sibLocs.some((l) => l.includes("docs.ts:searchDocs"))).toBe(true);
      expect(sibLocs.some((l) => l.includes("docs.ts:exportDoc"))).toBe(true);
      // …the FIXED one and the other table are NOT.
      expect(sibLocs.some((l) => l.includes("docs.ts:listDocs"))).toBe(false);
      expect(sibLocs.some((l) => l.includes("folders.ts"))).toBe(false);

      execFileSync("git", ["-C", repo, "worktree", "remove", "--force", before], { stdio: "pipe" });
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(before, { recursive: true, force: true });
    }
  });
});

// Integration test for the Update-36 client-trust lever: it ties the cross-file admin-client
// detection (access-paths `resolveClient`) to the sweep's serviceRole-match through the FULL
// siblingSweep pipeline (discover -> shapeOf -> detectFix -> matchesBefore) on real admin-vs-cookie
// files — coverage that the detectFix unit test and the access-paths unit test don't give alone.
// siblingSweep reads plain directories (the git materialization is sweepFix's job), so no git needed.
const adminRead = (fn: string, guarded: boolean) =>
  `import { createAdminClient } from "@/lib/admin";\nexport async function ${fn}(wsId: string) {\n` +
  (guarded ? `  if (perms.withoutPermission('manage_projects')) return forbid();\n` : "") +
  `  const sb = await createAdminClient();\n  return sb.from("tasks").select("*").eq("ws_id", wsId);\n}\n`;
const cookieRead = (fn: string) =>
  `import { createClient } from "@/lib/server";\nexport async function ${fn}(wsId: string) {\n  const supabase = await createClient();\n  return supabase.from("tasks").select("*").eq("ws_id", wsId);\n}\n`;

describe("sibling sweep — serviceRole client-trust match (end-to-end, Update 36)", () => {
  it("flags the unfixed ADMIN-client sibling but NOT a cookie-client one (different trust context)", () => {
    const before = mkdtempSync(path.join(tmpdir(), "guarantor-sr-before-"));
    const after = mkdtempSync(path.join(tmpdir(), "guarantor-sr-after-"));
    try {
      for (const dir of [before, after]) {
        writeFileSync(path.join(dir, "admin-sibling.ts"), adminRead("adminSibling", false));
        writeFileSync(path.join(dir, "cookie-sibling.ts"), cookieRead("cookieSibling"));
      }
      // The team fix adds the `manage_projects` gate to the admin read — ONLY in `after`.
      writeFileSync(path.join(before, "fixme.ts"), adminRead("fixme", false));
      writeFileSync(path.join(after, "fixme.ts"), adminRead("fixme", true));

      const { signatures, siblings } = siblingSweep({ beforePath: before, afterPath: after, currentPath: after, touchedFiles: ["fixme.ts"] });
      expect(signatures.some((s) => s.description.includes("manage_projects"))).toBe(true);
      const locs = siblings.map((s) => s.location);
      expect(locs.some((l) => l.includes("admin-sibling.ts"))).toBe(true); // admin client, missing gate -> a real sibling
      expect(locs.some((l) => l.includes("cookie-sibling.ts"))).toBe(false); // cookie/RLS client -> different exposure, NOT a sibling
      expect(locs.some((l) => l.includes("fixme.ts"))).toBe(false); // the fix itself
    } finally {
      rmSync(before, { recursive: true, force: true });
      rmSync(after, { recursive: true, force: true });
    }
  });

  it("reports a sibling ONCE even if its handler reads the table twice (Update 37 dedup)", () => {
    // A handler with two `.from('tasks').select()` reads yields two access paths at one route method.
    const adminReadTwice = (fn: string) =>
      `import { createAdminClient } from "@/lib/admin";\nexport async function ${fn}(wsId: string) {\n  const sb = await createAdminClient();\n  const a = await sb.from("tasks").select("id, name").eq("ws_id", wsId);\n  const b = await sb.from("tasks").select("id, status").eq("ws_id", wsId);\n  return { a, b };\n}\n`;
    const before = mkdtempSync(path.join(tmpdir(), "guarantor-dd-before-"));
    const after = mkdtempSync(path.join(tmpdir(), "guarantor-dd-after-"));
    try {
      for (const dir of [before, after]) writeFileSync(path.join(dir, "twin.ts"), adminReadTwice("twinReads"));
      writeFileSync(path.join(before, "fixme.ts"), adminRead("fixme", false));
      writeFileSync(path.join(after, "fixme.ts"), adminRead("fixme", true));

      const { siblings } = siblingSweep({ beforePath: before, afterPath: after, currentPath: after, touchedFiles: ["fixme.ts"] });
      const twinHits = siblings.filter((s) => s.location.includes("twin.ts:twinReads"));
      expect(twinHits.length).toBe(1); // deduped: one actionable finding, not two
    } finally {
      rmSync(before, { recursive: true, force: true });
      rmSync(after, { recursive: true, force: true });
    }
  });
});
