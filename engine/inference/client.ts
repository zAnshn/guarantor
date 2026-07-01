import { finalizeGoalModel, GoalModelInputSchema } from "../goal-model";
import type { GoalModel } from "../types";
import type { InferenceContext, InferenceProvider } from "./provider";
import { buildInversePlanningUserPrompt, inversePlanningSystem } from "./prompt";

export interface InferResult {
  model: GoalModel;
  /** The provider's raw response, kept for auditing/debugging. */
  raw: string;
  /** Goals rejected for having no evidence (§7). */
  droppedForNoEvidence: number;
}

/**
 * Run inverse planning: build the §7 prompt, call the provider, extract and
 * validate a GoalModel. Free-text is rejected/repaired — only structured JSON
 * survives (§7).
 */
export async function inferGoals(
  provider: InferenceProvider,
  context: InferenceContext,
  opts: { generatedAt?: string } = {},
): Promise<InferResult> {
  const system = inversePlanningSystem(context.class);
  const user = buildInversePlanningUserPrompt(context);
  const raw = await provider.infer({ system, user, context });

  const json = extractJsonObject(raw);
  if (json === undefined) {
    throw new Error(`Inference provider '${provider.id}' returned no parseable JSON object.\n--- raw ---\n${raw.slice(0, 800)}`);
  }
  const parsed = GoalModelInputSchema.parse(json);
  const { model, droppedForNoEvidence } = finalizeGoalModel(parsed, provider.id, opts.generatedAt);
  return { model, raw, droppedForNoEvidence };
}

/**
 * Pull the first balanced JSON object out of a model response, tolerating code
 * fences and surrounding prose. String/escape-aware so braces inside strings
 * don't confuse the matcher.
 */
export function extractJsonObject(text: string): unknown | undefined {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through to scanning
  }

  const start = trimmed.indexOf("{");
  if (start === -1) return undefined;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        const candidate = trimmed.slice(start, i + 1);
        try {
          return JSON.parse(candidate);
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}
