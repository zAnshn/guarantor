import { describe, expect, it } from "vitest";
import { extractJsonObject, inferGoals } from "./client";
import { MockInferenceProvider } from "./mock";
import type { InferenceContext } from "./provider";

describe("extractJsonObject", () => {
  it("parses a bare JSON object", () => {
    expect(extractJsonObject('{"a":1}')).toEqual({ a: 1 });
  });
  it("recovers JSON from prose + code fences", () => {
    const raw = 'Here is the model:\n```json\n{"goals":[]}\n```\nDone.';
    expect(extractJsonObject(raw)).toEqual({ goals: [] });
  });
  it("is not confused by braces inside strings", () => {
    expect(extractJsonObject('prefix {"s":"a}b{c"} suffix')).toEqual({ s: "a}b{c" });
  });
  it("returns undefined on garbage", () => {
    expect(extractJsonObject("no json here")).toBeUndefined();
  });
});

describe("inferGoals", () => {
  const ctx: InferenceContext = {
    class: "tenant_isolation",
    corrections: [{ id: "c1", text: "only their own company's data", accepted: true }],
    schemaEvidence: [{ kind: "schema", ref: "projects", note: "account-scoped" }],
    candidateScopes: ["projects", "tasks"],
  };

  it("returns a validated GoalModel stamped with provider provenance", async () => {
    const { model } = await inferGoals(new MockInferenceProvider(), ctx, { generatedAt: "2026-01-01T00:00:00Z" });
    expect(model.generatedBy).toBe("mock");
    expect(model.generatedAt).toBe("2026-01-01T00:00:00Z");
    expect(model.goals.length).toBeGreaterThan(0);
    expect(model.goals[0]!.class).toBe("tenant_isolation");
  });

  it("drops goals lacking evidence (§7)", async () => {
    const provider = {
      id: "stub",
      independent: true,
      infer: async () =>
        JSON.stringify({
          goals: [
            { id: "ok", statement: "x", class: "tenant_isolation", probability: 0.9, evidence: [{ kind: "schema", ref: "t", note: "n" }], scope: [] },
            { id: "bad", statement: "y", class: "tenant_isolation", probability: 0.9, evidence: [], scope: [] },
          ],
        }),
    };
    const { model, droppedForNoEvidence } = await inferGoals(provider, ctx);
    expect(droppedForNoEvidence).toBe(1);
    expect(model.goals.map((g) => g.id)).toEqual(["ok"]);
  });
});
