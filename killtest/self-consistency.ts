import { buildProjectInputs } from "../engine/ingest";
import { INVERSE_PLANNING_SYSTEM, buildInversePlanningUserPrompt } from "../engine/inference/prompt";
import type { InferenceContext } from "../engine/inference/provider";
import { tenantIsolationPack } from "../packs/tenant-isolation";

/**
 * Roadmap #4 — self-consistency of inverse planning. The strongest §2 claim (the inferred
 * `scopeKey` flips with the corrections — docvault `org_id`→`user_id`) rests on ONE
 * non-deterministic LLM sample. This harness builds the EXACT §7 prompt for the paired
 * {corrections present} vs {corrections empty} conditions, so the planner can be sampled k
 * times per condition and the flip measured (mode + agreement + a two-proportion delta)
 * rather than asserted from a lucky draw.
 *
 * The prompt construction mirrors the pipeline (`runGuarantor`) exactly: schemaEvidence +
 * scopeHints from the pack, corrections from the trajectory. The sampling itself needs a real
 * LLM; this module is provider-agnostic (the offline mock is trajectory-inert by design).
 */
export interface PromptPair {
  system: string;
  user: string;
}

export async function buildSelfConsistencyPrompts(
  fixturePath: string,
  trajPath: string,
): Promise<{ withCorrections: PromptPair; noCorrections: PromptPair; correctionCount: number }> {
  const inputs = await buildProjectInputs(fixturePath, trajPath);
  const schemaEvidence = tenantIsolationPack.schemaEvidence(inputs);
  const candidateScopes = [...new Set(tenantIsolationPack.scopeHints(inputs))];
  const mk = (corrections: InferenceContext["corrections"]): PromptPair => ({
    system: INVERSE_PLANNING_SYSTEM,
    user: buildInversePlanningUserPrompt({ class: tenantIsolationPack.class, corrections, schemaEvidence, candidateScopes }),
  });
  return {
    withCorrections: mk(inputs.trajectory.corrections),
    noCorrections: mk([]),
    correctionCount: inputs.trajectory.corrections.length,
  };
}

/** A GoalModel-ish object (full or simplified): goals carrying a scope[] and params.scopeKey. */
export interface GoalLike {
  goals?: Array<{ scope?: string[]; params?: { scopeKey?: string } }>;
}

/** The scopeKey the planner assigned to `table` (first goal scoping it), or undefined. */
export function scopeKeyForTable(model: GoalLike, table: string): string | undefined {
  const t = table.toLowerCase();
  for (const g of model.goals ?? []) {
    if ((g.scope ?? []).some((s) => s.toLowerCase().includes(t)) && g.params?.scopeKey) return g.params.scopeKey;
  }
  return (model.goals ?? []).find((g) => g.params?.scopeKey)?.params?.scopeKey;
}

export interface Aggregate {
  n: number;
  mode?: string;
  agreement: number; // fraction of samples equal to the mode
  distribution: Record<string, number>;
}

/** Mode + agreement fraction over a list of sampled scopeKeys. */
export function aggregate(keys: Array<string | undefined>): Aggregate {
  const dist: Record<string, number> = {};
  for (const k of keys) dist[k ?? "(none)"] = (dist[k ?? "(none)"] ?? 0) + 1;
  const sorted = Object.entries(dist).sort((a, b) => b[1] - a[1]);
  const top = sorted[0];
  return { n: keys.length, mode: top?.[0], agreement: keys.length ? (top?.[1] ?? 0) / keys.length : 0, distribution: dist };
}

/** Two-proportion comparison: how often each condition picked `key`. delta near 1 = strong flip. */
export function twoProportion(
  withKeys: Array<string | undefined>,
  noKeys: Array<string | undefined>,
  key: string,
): { key: string; withCorrections: number; noCorrections: number; delta: number } {
  const p = (ks: Array<string | undefined>) => (ks.length ? ks.filter((k) => k === key).length / ks.length : 0);
  const w = p(withKeys);
  const n = p(noKeys);
  return { key, withCorrections: +w.toFixed(3), noCorrections: +n.toFixed(3), delta: +(w - n).toFixed(3) };
}
