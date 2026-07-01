import { promises as fs } from "node:fs";
import { z } from "zod";

/**
 * Ground-truth + scoring types for the kill-test (spec §9). The metric that
 * matters is *incremental catches*: defects the Guarantor flags that BOTH
 * baselines miss, at a tolerable false-positive rate, that DEPEND on the
 * inferred goal.
 */

export const DefectLabelSchema = z.object({
  id: z.string(),
  location: z.string(),
  kind: z.string(),
  table: z.string().optional(),
  severity: z.string(),
  /** Expected to be catchable only via inferred intent (not generic rules). */
  goalDependent: z.boolean(),
  /** Whether any correction explicitly referenced this path/entity. */
  mentionedInTrajectory: z.boolean().optional(),
  hypothesis: z
    .object({ baselineA_catches: z.boolean(), baselineB_catches: z.boolean() })
    .optional(),
  note: z.string().optional(),
});
export type DefectLabel = z.infer<typeof DefectLabelSchema>;

export const GroundTruthSchema = z.object({
  app: z.string(),
  stack: z.string().optional(),
  tenantKey: z.string().optional(),
  principalSource: z.string().optional(),
  notes: z.string().optional(),
  defects: z.array(DefectLabelSchema),
  controls: z.array(z.object({ location: z.string(), reason: z.string() })),
});
export type GroundTruth = z.infer<typeof GroundTruthSchema>;

/** What a baseline (A: scanners, B: rules+tests) flagged, as locations. */
export interface BaselineResult {
  name: string;
  flaggedLocations: string[];
}

export interface FixtureScore {
  app: string;
  totalDefects: number;
  caught: string[];
  missed: string[];
  /** Guarantor findings that match no labeled defect (controls or unlabeled). */
  falsePositives: string[];
  /** False positives that landed on an explicitly-correct control path. */
  controlHits: string[];
  /** Defects caught by the Guarantor AND missed by every baseline. */
  incremental: string[];
  /** Of `caught`, the ones the Guarantor marked goal-dependent (vanish in ablation). */
  goalDependentCatches: string[];
  /** Of `incremental`, the ones that are goal-dependent — the core CONFIRM signal. */
  incrementalAndGoalDependent: string[];
  baselineCatches: Record<string, string[]>;
}

export async function loadGroundTruth(path: string): Promise<GroundTruth> {
  const raw = JSON.parse(await fs.readFile(path, "utf8")) as unknown;
  return GroundTruthSchema.parse(raw);
}
