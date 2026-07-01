/** Class-agnostic engine: types, ingest, inference, ranking, orchestration. */
export * from "./types";
export { rankDivergences } from "./rank";
export {
  EvidenceSchema,
  GoalSchema,
  GoalModelInputSchema,
  CorrectionSchema,
  TrajectorySchema,
  GOAL_MODEL_VERSION,
  finalizeGoalModel,
  saveGoalModel,
  loadGoalModel,
} from "./goal-model";
export type { GoalModelInput } from "./goal-model";
export { loadTrajectory, loadSchemaSources, buildProjectInputs } from "./ingest";
export { runGuarantor } from "./pipeline";
export type { GuarantorRun, RunOptions } from "./pipeline";
export {
  createProvider,
  inferGoals,
  extractJsonObject,
  MockInferenceProvider,
  buildMockGoalModel,
  AnthropicInferenceProvider,
  INVERSE_PLANNING_SYSTEM,
  buildInversePlanningUserPrompt,
} from "./inference/index";
export type {
  ProviderName,
  InferResult,
  InferenceContext,
  InferenceProvider,
  InferenceRequest,
} from "./inference/index";
