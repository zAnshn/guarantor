import { inferGoals } from "./inference/client";
import type { InferenceContext, InferenceProvider } from "./inference/provider";
import { rankDivergences } from "./rank";
import type { CorrectnessPack, Divergence, GoalModel, ProjectInputs } from "./types";

export interface GuarantorRun {
  goalModel: GoalModel;
  /** Full run (inferred goals applied), ranked; goalDependent computed empirically. */
  divergences: Divergence[];
  /** Ablated run: generic rules only, goals removed — the moat control. */
  ablatedDivergences: Divergence[];
  /** Goals the inference proposed but couldn't tie to evidence (spec §7). */
  droppedForNoEvidence: number;
}

export interface RunOptions {
  inputs: ProjectInputs;
  pack: CorrectnessPack;
  provider: InferenceProvider;
  /** ISO timestamp stamped onto the GoalModel (kept out of inference for determinism). */
  generatedAt?: string;
}

/**
 * The end-to-end Guarantor pass for one project:
 *   schema evidence -> inverse planning -> closure -> dataflow analysis -> ranking.
 *
 * goalDependent is computed empirically: a finding is goal-dependent iff its
 * location is flagged in the full run but NOT in the ablated (goals-removed) run.
 * This is the exact operationalization of the spec's CONFIRM gate -- "removing
 * goal-inference makes them disappear" -- rather than a self-assessed label.
 */
export async function runGuarantor(opts: RunOptions): Promise<GuarantorRun> {
  const { inputs, pack, provider } = opts;

  const schemaEvidence = pack.schemaEvidence(inputs);
  const candidateScopes = unique(pack.scopeHints(inputs));

  const context: InferenceContext = {
    class: pack.class,
    corrections: inputs.trajectory.corrections,
    schemaEvidence,
    candidateScopes,
  };
  const { model: goalModel, droppedForNoEvidence } = await inferGoals(provider, context, {
    generatedAt: opts.generatedAt,
  });

  // Full run: closure + analysis with the inferred goals.
  const fullRaw = await pack.analyze(pack.closure(goalModel.goals, inputs), goalModel.goals, inputs);

  // Ablated run: the pack must fall back to generic static rules when goals=[].
  const ablatedRaw = await pack.analyze(pack.closure([], inputs), [], inputs);
  const ablatedLocations = new Set(ablatedRaw.map((d) => d.location));

  // Goal-dependence keyed on LOCATION, not (location, kind) (DESIGN §0.2 / §7.3):
  // the ablated closure emits a single generic-kind spec, so a kind-sensitive diff
  // would never match and would spuriously mark every finding goal-dependent. A
  // path is either a no-filter case (flagged in both modes -> not goal-dependent)
  // or a wrong-key/client-derived case (flagged only with goals -> goal-dependent);
  // the generic rule fires only on empty filters/payload, so the two never collide
  // at one location. Location keying also fails safe: a baseline regression that
  // caught a goal-only defect would shrink the moat, never inflate it.
  const marked = fullRaw.map((d) => ({ ...d, goalDependent: !ablatedLocations.has(d.location) }));

  return {
    goalModel,
    divergences: rankDivergences(marked, goalModel),
    ablatedDivergences: rankDivergences(ablatedRaw, goalModel),
    droppedForNoEvidence,
  };
}

function unique<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}
