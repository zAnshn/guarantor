import type { Divergence, GoalModel, RawDivergence } from "./types";

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Rank raw pack findings by `P(goal) × severity × surprise` (spec §5.4) and
 * promote them to full Divergences. `missedBy` is initialized to `false`/`false`
 * and filled later by the kill-test harness once the baselines have run.
 */
export function rankDivergences(raw: RawDivergence[], model: GoalModel): Divergence[] {
  const probById = new Map(model.goals.map((g) => [g.id, g.probability]));

  return raw
    .map((d): Divergence => {
      const p = probById.get(d.goalId) ?? 0;
      return {
        goalId: d.goalId,
        location: d.location,
        description: d.description,
        detectedBy: d.detectedBy,
        kind: d.kind,
        severity: d.severity,
        surprise: d.surprise,
        goalDependent: d.goalDependent,
        rationale: d.rationale,
        witness: d.witness,
        rankScore: round(p * d.severity * d.surprise),
        missedBy: { securityScanner: false, rulesAndTests: false },
      };
    })
    .sort((a, b) => b.rankScore - a.rankScore);
}
