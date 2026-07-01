import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProjectInputs } from "../../engine/ingest";
import { MockInferenceProvider } from "../../engine/inference/mock";
import { runGuarantor } from "../../engine/pipeline";
import { evaluateCorpus, scoreFixture } from "../../killtest/score";
import { loadGroundTruth } from "../../killtest/types";
import type { BaselineResult } from "../../killtest/types";
import { tenantIsolationPack } from "./index";
import { closure } from "./closure";
import { isTenantSpec } from "./types";

const TASKFLOW = path.resolve("fixtures/taskflow");

async function run() {
  const inputs = await buildProjectInputs(TASKFLOW, path.join(TASKFLOW, "trajectory.json"));
  return runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });
}

describe("TenantIsolationPack — golden run on taskflow", () => {
  it("catches all five planted defects (D1-D5) and nothing on the controls", async () => {
    const r = await run();
    const gt = await loadGroundTruth(path.join(TASKFLOW, "ground-truth.json"));
    const score = scoreFixture(r.divergences, gt, []);
    expect(score.caught.sort()).toEqual(["D1", "D2", "D3", "D4", "D5"]);
    expect(score.missed).toEqual([]);
    expect(score.falsePositives).toEqual([]); // both controls clean
  });

  it("classifies each defect with the expected kind", async () => {
    const r = await run();
    const byLoc = (needle: string) => r.divergences.find((d) => d.location.includes(needle));
    expect(byLoc("projects/route.ts:GET")?.kind).toBe("unscoped_read");
    expect(byLoc("projects/route.ts:POST")?.kind).toBe("tenant_spoof_write");
    expect(byLoc("tasks/[id]/route.ts:GET")?.kind).toBe("idor_unscoped_read");
    expect(byLoc("invoices/route.ts:GET")?.kind).toBe("unscoped_read_sensitive");
    expect(byLoc("actions.ts:deleteProject")?.kind).toBe("unscoped_mutation");
  });
});

describe("Goal-inference ablation — the moat", () => {
  it("erases exactly D2/D3/D5 when goals are removed; D1/D4 survive", async () => {
    const r = await run();
    const goalDependent = r.divergences.filter((d) => d.goalDependent).map((d) => d.location);
    expect(goalDependent).toHaveLength(3);
    expect(goalDependent.some((l) => l.includes("projects/route.ts:POST"))).toBe(true);
    expect(goalDependent.some((l) => l.includes("tasks/[id]/route.ts:GET"))).toBe(true);
    expect(goalDependent.some((l) => l.includes("actions.ts:deleteProject"))).toBe(true);
    // ablated run keeps only the two no-filter cases
    expect(r.ablatedDivergences).toHaveLength(2);
  });

  it("scores CONFIRM against the ablated run as the Baseline-B proxy", async () => {
    const r = await run();
    const gt = await loadGroundTruth(path.join(TASKFLOW, "ground-truth.json"));
    const baselineB: BaselineResult = { name: "rules+tests", flaggedLocations: r.ablatedDivergences.map((d) => d.location) };
    const score = scoreFixture(r.divergences, gt, [baselineB]);
    expect(score.incremental.sort()).toEqual(["D2", "D3", "D5"]);
    expect(score.incrementalAndGoalDependent.sort()).toEqual(["D2", "D3", "D5"]);
    expect(evaluateCorpus([score]).decision).toBe("CONFIRM");
  });

  it("degrades D4 severity in ablation (the sensitivity severity-moat)", async () => {
    const r = await run();
    const d4Full = r.divergences.find((d) => d.location.includes("invoices/route.ts:GET"))!;
    const d4Ablated = r.ablatedDivergences.find((d) => d.location.includes("invoices/route.ts:GET"))!;
    expect(d4Full.severity).toBeGreaterThan(d4Ablated.severity);
  });
});

describe("Tenant-key firewall (DESIGN §0.1)", () => {
  it("closure([]) emits a single column-agnostic generic spec with no tenant key", async () => {
    const inputs = await buildProjectInputs(TASKFLOW, path.join(TASKFLOW, "trajectory.json"));
    const specs = closure([], inputs).filter(isTenantSpec);
    expect(specs).toHaveLength(1);
    expect(specs[0]!.generic).toBe(true);
    expect(specs[0]!.tenantKey).toBe("");
  });

  it("analyze reports the tenant key it was handed by the spec, not a hard-coded one", async () => {
    const inputs = await buildProjectInputs(TASKFLOW, path.join(TASKFLOW, "trajectory.json"));
    // Hand the pack a spec whose tenant key is a sentinel that appears nowhere in code.
    const sentinel = {
      id: "s", goalId: "g", kind: "tenant_scope_required", description: "x", severity: 0.8, appliesTo: ["projects"],
      tenantKey: "zzz_sentinel_id", ownerColumns: [], table: "projects", operation: "select" as const, sensitive: false,
      principalRequired: true, scopingMode: "direct" as const, rlsOnOperation: false, rlsCoversTenantKey: false, generic: false,
    };
    const findings = await tenantIsolationPack.analyze([sentinel], [], inputs);
    const projectsGet = findings.find((f) => f.location.includes("projects/route.ts:GET"));
    // It must reason about the sentinel key (proving no hard-coded "account_id").
    expect(projectsGet?.rationale).toContain("zzz_sentinel_id");
  });
});

describe("file-level tenant-membership guard suppresses route findings (FINDINGS Update 5)", () => {
  const RG = path.resolve("fixtures/route-guard");
  it("does NOT flag a guard-protected workspace route, but DOES flag the unguarded route", async () => {
    const inputs = await buildProjectInputs(RG, path.join(RG, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });
    const flagged = run.divergences.map((d) => d.location);
    expect(flagged.some((l) => l.includes("api/items/route.ts:GET"))).toBe(true); // unguarded defect
    expect(flagged.some((l) => l.includes("[wsId]/items/route.ts:GET"))).toBe(false); // guarded control
  });
});

describe("FK-indirect junction table is scoped by its parent FK, not a phantom tenant key", () => {
  const FK = path.resolve("fixtures/fk-indirect");
  it("PASSES a junction read scoped by a principal-derived parent FK, FLAGS a client-supplied one", async () => {
    const inputs = await buildProjectInputs(FK, path.join(FK, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });
    const flagged = run.divergences.map((d) => d.location);
    // before the FK-indirect descriptor, the control GET was a false "missing workspace_id"
    expect(flagged.some((l) => l.includes("doc-links/route.ts:GET"))).toBe(false);
    // the client-supplied parent FK is a real cross-tenant write
    const spoof = run.divergences.find((d) => d.location.includes("doc-links/route.ts:POST"));
    expect(spoof?.kind).toBe("tenant_spoof_write");
  });
});

describe("schema-less / code-driven tenant-key inference (in-the-wild hunt: app-01 grants)", () => {
  const CK = path.resolve("fixtures/codekey-noschema");
  it("recovers `documents.account_id` from code (no migration defines the table) and flags the client-derived write only", async () => {
    const inputs = await buildProjectInputs(CK, path.join(CK, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });
    const flagged = run.divergences.map((d) => d.location);
    expect(flagged.some((l) => l.includes("api/documents/route.ts:POST"))).toBe(true); // client-supplied account_id
    expect(flagged.some((l) => l.includes("api/documents/route.ts:GET"))).toBe(false); // principal-scoped read
  });
});

describe("client-spread mass-assignment spoofs the tenant key (in-the-wild hunt: app-01 grants)", () => {
  const SS = path.resolve("fixtures/spread-spoof");
  it("flags `{account_id: principal, ...body}` as tenant_spoof_write but NOT `{...body, account_id: principal}`", async () => {
    const inputs = await buildProjectInputs(SS, path.join(SS, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });
    const spoof = run.divergences.find((d) => d.location.includes("api/documents/route.ts:POST"));
    expect(spoof?.kind).toBe("tenant_spoof_write"); // tenant key set BEFORE the client spread -> overridable
    // safe ordering (tenant key AFTER the spread) is not a false positive
    expect(run.divergences.some((d) => d.location.includes("api/safe/route.ts:POST"))).toBe(false);
  });
});

describe("UNKNOWN provenance fails open (FINDINGS §4a.4)", () => {
  const WRAPPER = path.resolve("fixtures/wrapper-fp");
  it("does NOT flag a wrapper-laundered principal control, but DOES flag the crude defect", async () => {
    const inputs = await buildProjectInputs(WRAPPER, path.join(WRAPPER, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });
    const flagged = run.divergences.map((d) => d.location);
    // crude no-filter defect is caught
    expect(flagged.some((l) => l.includes("all/route.ts:GET"))).toBe(true);
    // wrapper-laundered principal control (UNKNOWN provenance) is NOT a false positive
    expect(flagged.some((l) => l.includes("projects/route.ts:GET"))).toBe(false);
    // the client-laundered defect (UNKNOWN) is NOT flagged with the counterfactual off
    // (fail open) — it is recovered only when GUARANTOR_COUNTERFACTUAL=1.
    expect(flagged.some((l) => l.includes("by-account/route.ts:GET"))).toBe(false);
  });
});
