import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProjectInputs } from "../engine/ingest";
import { MockInferenceProvider } from "../engine/inference/mock";
import { runGuarantor } from "../engine/pipeline";
import { tenantIsolationPack } from "../packs/tenant-isolation";

/**
 * The SECOND ORM front-end (Update 46): the SAME engine + firewall + taint + analyze, driven by Prisma
 * query syntax (`prisma.model.findMany({ where })`) and a Prisma `schema.prisma`. No analysis logic
 * changed — only the discovery + schema front-ends were added, so a whole new stack works for free.
 */
const PRISMA = path.resolve("fixtures/prisma-tenancy");

describe("Prisma front-end — the engine generalizes to a second ORM", () => {
  it("flags the UNSCOPED prisma read, leaves the account-scoped control clean", async () => {
    const inputs = await buildProjectInputs(PRISMA, path.join(PRISMA, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });

    // The tenant key was inferred from the Prisma models (camelCase `accountId`, lowercased).
    expect(run.goalModel.goals.length).toBeGreaterThan(0);

    // DEFECT: `prisma.invoice.findMany()` over-shares every account's invoices.
    const defect = run.divergences.find((d) => d.location.includes("api/invoices/route.ts:GET"));
    expect(defect).toBeDefined();
    expect(defect!.kind).toMatch(/unscoped_read|idor/);

    // CONTROL: `where: { accountId: req.user.accountId }` is principal-scoped -> clean.
    expect(run.divergences.some((d) => d.location.includes("api/my-invoices/route.ts:GET"))).toBe(false);
  });
});
