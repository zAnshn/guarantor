import type { CorrectnessClass, Correction, Evidence } from "../types";

/**
 * Structured mirror of the inference prompt. Real adapters use `system`/`user`;
 * deterministic providers (the mock) read `context` directly. Keeping both means
 * the prompt the model sees and the data a mock sees never drift apart.
 */
export interface InferenceContext {
  class: CorrectnessClass;
  corrections: Correction[];
  /** Class-specific evidence from the schema (tables, tenant-key columns, RLS). */
  schemaEvidence: Evidence[];
  /** Entities/tables that look tenant-scoped — candidate goal scopes. */
  candidateScopes: string[];
}

export interface InferenceRequest {
  system: string;
  user: string;
  context: InferenceContext;
}

/**
 * A goal-inference provider. MUST be independent of the builder under test (§7) —
 * the engine records `id` and asserts `independent` so the kill-test can audit it.
 * `infer` returns raw text expected to contain a GoalModel JSON object; the client
 * extracts + validates it.
 */
export interface InferenceProvider {
  readonly id: string;
  readonly independent: boolean;
  infer(req: InferenceRequest): Promise<string>;
}
