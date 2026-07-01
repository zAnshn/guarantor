import { extractJsonObject } from "../engine/inference/client";
import type { InferenceProvider } from "../engine/inference/provider";
import type { Correction, Trajectory } from "../engine/types";
import type { SiblingFinding } from "./sibling-sweep";

/**
 * The miner's PRECISION filter. Measured honestly (FINDINGS Update 31): the regex pre-filter
 * alone has ~0 precision on real histories — it surfaces features/refactors/migrations that
 * touch the data layer, and crowds out the rare genuine corrections. The fix mirrors the
 * analyzer's adjudicator: keep the regex as a cheap RECALL-oriented pre-filter, then let an LLM
 * classify each candidate CORRECTION vs NOISE, keeping only genuine data-access corrections.
 * Fails CLOSED (drops on error/ambiguity) — precision-oriented.
 */
export const CORRECTION_CLASSIFIER_SYSTEM = [
  "You classify a git commit for a trajectory miner that feeds an intent-conformance tool.",
  "Decide if the commit is a genuine CORRECTION of intended DATA ACCESS, or NOISE.",
  "",
  "CORRECTION: it tightens or fixes who can see/modify which data — scopes a query to the right",
  "tenant/user, fixes a leak or over-exposure, restricts an over-broad query/response, gates an",
  "endpoint on a permission, or changes an isolation/visibility boundary.",
  "NOISE: a feature add, refactor, type/lint/test/CI/infra/docs change, schema setup, framework or",
  "backend migration, or a change that BROADENS access — anything that merely touches the data layer",
  "without tightening intended access. When unsure, answer NOISE.",
  "",
  'Output ONLY this JSON: {"label": "CORRECTION" | "NOISE", "rationale": string}.',
].join("\n");

export function correctionClassifierUser(c: Correction): string {
  return [
    "Commit message:",
    c.text ?? "(none)",
    "",
    "Diff (data-access hunks):",
    "```",
    (c.diff ?? "").slice(0, 1600),
    "```",
  ].join("\n");
}

/** Verdict for one candidate correction. */
export type CorrectionClassifier = (c: Correction) => Promise<boolean>;

/** An LLM-backed classifier (production). Uses the same independent provider as inference. */
export function llmCorrectionClassifier(provider: InferenceProvider): CorrectionClassifier {
  return async (c) => {
    try {
      const raw = await provider.infer({
        system: CORRECTION_CLASSIFIER_SYSTEM,
        user: correctionClassifierUser(c),
        context: { class: "tenant_isolation", corrections: [], schemaEvidence: [], candidateScopes: [] },
      });
      const json = extractJsonObject(raw) as { label?: string } | undefined;
      return json?.label === "CORRECTION";
    } catch {
      return false; // fail closed: drop the candidate rather than admit noise
    }
  };
}

/** Keep only the corrections the classifier confirms; cap the result (most recent first). */
export async function classifyTrajectory(traj: Trajectory, classify: CorrectionClassifier, cap = 12): Promise<Trajectory> {
  const kept: Correction[] = [];
  for (const c of traj.corrections) {
    if (await classify(c)) kept.push(c);
  }
  return { corrections: kept.slice(0, cap) };
}

/**
 * The precision arbiter for the sibling sweep (FINDINGS Update 33/34): the table-level signature
 * is a high-recall candidate generator; this LLM judge decides whether a flagged sibling is a
 * genuine regression-by-omission (keep) or a false positive (a different adequate guard, own-data,
 * intentionally member-level, a validation helper). Fails CLOSED (drops on error).
 */
export const SIBLING_CLASSIFIER_SYSTEM = [
  "You audit a 'sibling sweep' that flags code matching the BEFORE shape of a fix the team already made.",
  "Decide if a flagged sibling is a genuine REGRESSION-BY-OMISSION or a FALSE_POSITIVE.",
  "",
  "REGRESSION: it exposes/modifies the same kind of data the fix protected, reachable by the at-risk",
  "principal (the access the fix's guard closed), with no equivalent guard.",
  "FALSE_POSITIVE: it is gated by a DIFFERENT but adequate guard (another specific permission, an",
  "ownership/assignee/share-token check, admin/cron), touches only the caller's OWN data, is a",
  "read-only scope-validation helper, or the fix's guard would be the WRONG policy here. When unsure,",
  "answer FALSE_POSITIVE.",
  "",
  'Output ONLY: {"label": "REGRESSION" | "FALSE_POSITIVE", "rationale": string}.',
].join("\n");

export function siblingRegressionClassifier(provider: InferenceProvider): (s: SiblingFinding) => Promise<boolean> {
  return async (s) => {
    try {
      const raw = await provider.infer({
        system: SIBLING_CLASSIFIER_SYSTEM,
        user: [
          `The team fix: ${s.fix}.`,
          `Flagged sibling: ${s.location} (${s.operation} on \`${s.table}\`).`,
          "Handler source:",
          "```ts",
          (s.enclosingSource ?? "").slice(0, 1800),
          "```",
        ].join("\n"),
        context: { class: "tenant_isolation", corrections: [], schemaEvidence: [], candidateScopes: [] },
      });
      const json = extractJsonObject(raw) as { label?: string } | undefined;
      return json?.label === "REGRESSION";
    } catch {
      return false; // fail closed
    }
  };
}
