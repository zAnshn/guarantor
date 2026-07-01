import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProjectInputs } from "../engine/ingest";
import { MockInferenceProvider } from "../engine/inference/mock";
import { runGuarantor } from "../engine/pipeline";
import { tenantIsolationPack } from "../packs/tenant-isolation";

/**
 * The THIRD data-layer front-end (Update 47): Drizzle. Query builder (`db.select().from(t).where(eq(
 * t.col, v))`) + `pgTable` schema, driving the SAME engine/firewall/taint/analyze unchanged.
 */
const DRIZZLE = path.resolve("fixtures/drizzle-tenancy");

describe("Drizzle front-end — the engine generalizes to a third stack", () => {
  it("flags the UNSCOPED drizzle read, leaves the account-scoped control clean", async () => {
    const inputs = await buildProjectInputs(DRIZZLE, path.join(DRIZZLE, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });

    // The tenant key was inferred from the `pgTable` schema (camelCase `accountId`, lowercased).
    expect(run.goalModel.goals.length).toBeGreaterThan(0);

    // DEFECT: `db.select().from(invoices)` over-shares every account's invoices.
    const defect = run.divergences.find((d) => d.location.includes("api/invoices/route.ts:GET"));
    expect(defect).toBeDefined();
    expect(defect!.kind).toMatch(/unscoped_read|idor/);

    // CONTROL: `.where(eq(invoices.accountId, req.user.accountId))` is principal-scoped -> clean.
    expect(run.divergences.some((d) => d.location.includes("api/my-invoices/route.ts:GET"))).toBe(false);
  });
});
