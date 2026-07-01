import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProjectInputs } from "./ingest";
import { MockInferenceProvider } from "./inference/mock";
import { runGuarantor } from "./pipeline";
import { tenantIsolationPack } from "../packs/tenant-isolation/index";
import type { InferenceProvider } from "./inference/provider";
import type { CorrectnessPack, ProjectInputs, RawDivergence } from "./types";

const TASKFLOW = path.resolve("fixtures/taskflow");

describe("runGuarantor on taskflow (mock inference + real schema evidence)", () => {
  it("infers a tenant-isolation goal that generalizes to unmentioned entities", async () => {
    const inputs = await buildProjectInputs(TASKFLOW, path.join(TASKFLOW, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });

    const iso = run.goalModel.goals.find((g) => g.id === "g-tenant-isolation");
    expect(iso).toBeDefined();
    // The corrections never mention tasks; inverse planning must still scope to it.
    expect(iso!.scope).toContain("tasks");
    expect(iso!.scope).toContain("invoices");
    expect(run.goalModel.generatedBy).toBe("mock");
  });
});

/**
 * The `goalDependent` diff is keyed on LOCATION, not (location, kind) (DESIGN §0.2/§7.3).
 * This is pinned with a controlled fake pack: the full run and the ablated run both flag
 * the same location but with DIFFERENT kinds (the ablated rule always labels findings with
 * the generic kind). Location-only keying must treat that location as NOT goal-dependent;
 * a (location, kind) diff would wrongly mark it goal-dependent because the kinds never match.
 */
describe("runGuarantor — goalDependent is keyed on location, not (location, kind)", () => {
  const inputs: ProjectInputs = {
    projectPath: ".",
    trajectory: { corrections: [] },
    schemaSources: [],
  };

  // A minimal independent provider that returns a single evidence-backed goal.
  const provider: InferenceProvider = {
    id: "fake",
    independent: true,
    async infer() {
      return JSON.stringify({
        goals: [
          {
            id: "g-test",
            statement: "isolation",
            class: "tenant_isolation",
            probability: 0.9,
            evidence: [{ kind: "schema", ref: "r", note: "n" }],
            scope: ["projects"],
          },
        ],
      });
    },
  };

  // "shared" is flagged in BOTH runs but with different kinds; "goalOnly" is flagged only in
  // the full run. The generic (ablated) finding always carries kind "generic_unfiltered_access".
  const fullRaw: RawDivergence[] = [
    { goalId: "g-test", location: "shared.ts:GET", description: "", detectedBy: "dataflow", kind: "unscoped_read", severity: 0.8, surprise: 0.4, goalDependent: false },
    { goalId: "g-test", location: "goalOnly.ts:GET", description: "", detectedBy: "dataflow", kind: "idor_unscoped_read", severity: 0.85, surprise: 0.8, goalDependent: false },
  ];
  const ablatedRaw: RawDivergence[] = [
    { goalId: "__generic__", location: "shared.ts:GET", description: "", detectedBy: "dataflow", kind: "generic_unfiltered_access", severity: 0.5, surprise: 0.1, goalDependent: false },
  ];

  const fakePack: CorrectnessPack = {
    class: "tenant_isolation",
    schemaEvidence: () => [],
    scopeHints: () => ["projects"],
    // closure shape is irrelevant here; analyze keys off whether goals were supplied.
    closure: (goals) => (goals.length === 0
      ? [{ id: "generic", goalId: "__generic__", kind: "generic_unfiltered_access", description: "", severity: 0.5, appliesTo: ["*"] }]
      : [{ id: "s", goalId: "g-test", kind: "tenant_scope_required", description: "", severity: 0.8, appliesTo: ["projects"] }]),
    analyze: (_specs, goals) => (goals.length === 0 ? ablatedRaw : fullRaw),
  };

  it("marks a location present in BOTH runs as not goal-dependent (even when kinds differ)", async () => {
    const run = await runGuarantor({ inputs, pack: fakePack, provider });
    const byLoc = (loc: string) => run.divergences.find((d) => d.location === loc)!;

    // shared.ts:GET: full kind "unscoped_read" vs ablated kind "generic_unfiltered_access".
    // A (location, kind) diff would mark this goal-dependent; location keying must not.
    expect(byLoc("shared.ts:GET").goalDependent).toBe(false);
    // goalOnly.ts:GET: absent from the ablated run -> goal-dependent.
    expect(byLoc("goalOnly.ts:GET").goalDependent).toBe(true);

    expect(run.divergences.filter((d) => d.goalDependent)).toHaveLength(1);
  });
});
