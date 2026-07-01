import { describe, expect, it } from "vitest";
import { buildMockGoalModel } from "./mock";
import type { InferenceContext } from "./provider";

const baseEvidence = [
  { kind: "schema" as const, ref: "projects", note: "account-scoped" },
  { kind: "schema" as const, ref: "tasks", note: "account-scoped" },
  { kind: "schema" as const, ref: "invoices", note: "account-scoped" },
];

function ctx(corrections: InferenceContext["corrections"]): InferenceContext {
  return { class: "tenant_isolation", corrections, schemaEvidence: baseEvidence, candidateScopes: ["projects", "tasks", "invoices"] };
}

describe("buildMockGoalModel (deterministic inverse planner)", () => {
  it("generalizes the isolation goal to ALL candidate scopes, including unmentioned ones", () => {
    const model = buildMockGoalModel(ctx([{ id: "c1", text: "only see projects from their own company", accepted: true }]));
    const iso = model.goals.find((g) => g.id === "g-tenant-isolation")!;
    // 'tasks' is never mentioned in the correction but must be in scope (the moat).
    expect(iso.scope).toContain("tasks");
    expect(iso.scope).toEqual(["projects", "tasks", "invoices"]);
  });

  it("treats a REJECTED cross-tenant feature as evidence FOR isolation", () => {
    const model = buildMockGoalModel(
      ctx([{ id: "c3", text: "Add an Explore page listing all projects across every team", accepted: false }]),
    );
    const iso = model.goals.find((g) => g.id === "g-tenant-isolation")!;
    const fromC3 = iso.evidence.find((e) => e.ref === "c3");
    expect(fromC3).toBeDefined();
    expect(fromC3!.note.toLowerCase()).toContain("rejected");
  });

  it("raises a dedicated higher-severity goal for sensitive entities (invoices)", () => {
    const model = buildMockGoalModel(
      ctx([{ id: "c2", text: "billing page shows invoices from other customers", accepted: true }]),
    );
    const sensitive = model.goals.find((g) => g.id === "g-sensitive-invoices");
    expect(sensitive).toBeDefined();
    expect(sensitive!.scope).toEqual(["invoices"]);
    expect(sensitive!.probability).toBeGreaterThanOrEqual(model.goals[0]!.probability);
  });

  it("emits nothing when there are no tenant-scoped entities", () => {
    const model = buildMockGoalModel({ class: "tenant_isolation", corrections: [], schemaEvidence: [], candidateScopes: [] });
    expect(model.goals).toEqual([]);
  });

  it("is deterministic", () => {
    const c = ctx([{ id: "c1", text: "their own account only", accepted: true }]);
    expect(buildMockGoalModel(c)).toEqual(buildMockGoalModel(c));
  });
});
