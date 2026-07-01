import { AnthropicInferenceProvider } from "./anthropic";
import { ClaudeCliInferenceProvider, claudeCliAvailable } from "./claude-cli";
import { MockInferenceProvider } from "./mock";
import type { InferenceProvider } from "./provider";
import { ReplayInferenceProvider } from "./replay";

export type ProviderName = "mock" | "anthropic" | "claude-cli" | "replay" | "auto";

/**
 * Resolve a provider. "auto" prefers a real independent planner: the Anthropic API
 * when ANTHROPIC_API_KEY is present, else the local `claude` CLI (subscription, no
 * key) when available, else the deterministic mock so the pipeline always runs.
 * "replay" serves recorded GoalModel responses from GUARANTOR_CASSETTE (roadmap #5) —
 * a deterministic, offline stand-in for a real LLM (unlike the trajectory-inert mock).
 */
export function createProvider(name: ProviderName = "auto"): InferenceProvider {
  switch (name) {
    case "mock":
      return new MockInferenceProvider();
    case "anthropic":
      return new AnthropicInferenceProvider();
    case "claude-cli":
      return new ClaudeCliInferenceProvider();
    case "replay": {
      const cassette = process.env.GUARANTOR_CASSETTE;
      if (!cassette) throw new Error("provider 'replay' requires GUARANTOR_CASSETTE=<path to cassette.json>");
      return new ReplayInferenceProvider(cassette);
    }
    case "auto":
      if (process.env.ANTHROPIC_API_KEY) return new AnthropicInferenceProvider();
      if (claudeCliAvailable()) return new ClaudeCliInferenceProvider();
      return new MockInferenceProvider();
  }
}

export { MockInferenceProvider, buildMockGoalModel } from "./mock";
export { AnthropicInferenceProvider } from "./anthropic";
export { ClaudeCliInferenceProvider, claudeCliAvailable } from "./claude-cli";
export { inferGoals, extractJsonObject } from "./client";
export type { InferResult } from "./client";
export { INVERSE_PLANNING_SYSTEM, buildInversePlanningUserPrompt } from "./prompt";
export type { InferenceContext, InferenceProvider, InferenceRequest } from "./provider";
