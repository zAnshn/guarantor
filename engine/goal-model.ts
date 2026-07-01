import { promises as fs } from "node:fs";
import { z } from "zod";
import type { GoalModel } from "./types";

/** Authoritative runtime validators for the §6 data models. */

export const EvidenceSchema = z.object({
  kind: z.enum(["schema", "correction", "code_pattern"]),
  ref: z.string().min(1),
  note: z.string(),
});

export const GoalSchema = z.object({
  id: z.string().min(1),
  statement: z.string().min(1),
  class: z.enum(["tenant_isolation", "pii_egress"]),
  probability: z.number().min(0).max(1),
  evidence: z.array(EvidenceSchema),
  scope: z.array(z.string()),
  params: z.record(z.unknown()).optional(),
});

/** What an inference provider is expected to return (we add version/provenance). */
export const GoalModelInputSchema = z.object({
  goals: z.array(GoalSchema),
});
export type GoalModelInput = z.infer<typeof GoalModelInputSchema>;

export const CorrectionSchema = z.object({
  id: z.string().min(1),
  text: z.string().optional(),
  diff: z.string().optional(),
  accepted: z.boolean(),
});

export const TrajectorySchema = z.object({
  corrections: z.array(CorrectionSchema),
});

export const GOAL_MODEL_VERSION = 1;

/**
 * Promote a provider's raw goal list to a persisted, versioned GoalModel.
 * Enforces §7's "do not output goals you cannot tie to evidence": goals with no
 * evidence are dropped (and counted), rather than silently trusted.
 */
export function finalizeGoalModel(
  input: GoalModelInput,
  generatedBy: string,
  generatedAt?: string,
): { model: GoalModel; droppedForNoEvidence: number } {
  const kept = input.goals.filter((g) => g.evidence.length > 0);
  return {
    model: {
      version: GOAL_MODEL_VERSION,
      generatedBy,
      generatedAt,
      goals: kept,
    },
    droppedForNoEvidence: input.goals.length - kept.length,
  };
}

export async function saveGoalModel(path: string, model: GoalModel): Promise<void> {
  await fs.writeFile(path, JSON.stringify(model, null, 2), "utf8");
}

export async function loadGoalModel(path: string): Promise<GoalModel> {
  const raw = JSON.parse(await fs.readFile(path, "utf8")) as unknown;
  const goals = GoalModelInputSchema.parse(raw);
  const meta = z
    .object({ version: z.number().optional(), generatedBy: z.string().optional(), generatedAt: z.string().optional() })
    .parse(raw);
  return {
    version: meta.version ?? GOAL_MODEL_VERSION,
    generatedBy: meta.generatedBy ?? "unknown",
    generatedAt: meta.generatedAt,
    goals: goals.goals,
  };
}
