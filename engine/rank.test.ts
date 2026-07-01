import { describe, expect, it } from "vitest";
import { rankDivergences } from "./rank";
import type { GoalModel, RawDivergence } from "./types";

const model: GoalModel = {
  version: 1,
  generatedBy: "test",
  goals: [
    { id: "g1", statement: "high", class: "tenant_isolation", probability: 0.9, evidence: [], scope: [] },
    { id: "g2", statement: "low", class: "tenant_isolation", probability: 0.2, evidence: [], scope: [] },
  ],
};

const raw: RawDivergence[] = [
  { goalId: "g2", location: "a.ts:1", description: "d", detectedBy: "dataflow", severity: 1, surprise: 1, goalDependent: true },
  { goalId: "g1", location: "b.ts:1", description: "d", detectedBy: "dataflow", severity: 0.8, surprise: 0.9, goalDependent: true },
];

describe("rankDivergences", () => {
  it("scores P(goal) × severity × surprise and sorts descending", () => {
    const ranked = rankDivergences(raw, model);
    expect(ranked[0]!.location).toBe("b.ts:1"); // 0.9*0.8*0.9 = 0.648
    expect(ranked[0]!.rankScore).toBeCloseTo(0.648, 3);
    expect(ranked[1]!.rankScore).toBeCloseTo(0.2, 3); // 0.2*1*1
  });

  it("initializes missedBy to false until the kill-test fills it", () => {
    const ranked = rankDivergences(raw, model);
    expect(ranked[0]!.missedBy).toEqual({ securityScanner: false, rulesAndTests: false });
  });

  it("scores 0 when the referenced goal is absent", () => {
    const ranked = rankDivergences(
      [{ goalId: "ghost", location: "x.ts:1", description: "d", detectedBy: "dataflow", severity: 1, surprise: 1, goalDependent: false }],
      model,
    );
    expect(ranked[0]!.rankScore).toBe(0);
  });
});
