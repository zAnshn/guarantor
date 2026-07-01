import Anthropic from "@anthropic-ai/sdk";
import type { InferenceProvider, InferenceRequest } from "./provider";

/**
 * Real inverse-planner backed by Claude. Independence (§7) holds because the
 * builder under test is a separate AI app builder (Lovable / Bolt / v0 / Replit /
 * Cursor); the analyzer must simply not be the same model instance that wrote the
 * code. The model id is recorded on every GoalModel for auditing.
 */
export class AnthropicInferenceProvider implements InferenceProvider {
  readonly id: string;
  readonly independent = true;
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly maxTokens: number;

  constructor(opts: { apiKey?: string; model?: string; maxTokens?: number } = {}) {
    const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error(
        "ANTHROPIC_API_KEY is not set. Provide a key, or run with --provider mock for the offline deterministic stand-in.",
      );
    }
    this.model = opts.model ?? process.env.GUARANTOR_INFERENCE_MODEL ?? "claude-opus-4-8";
    this.maxTokens = opts.maxTokens ?? 4096;
    this.id = `anthropic:${this.model}`;
    this.client = new Anthropic({ apiKey });
  }

  async infer(req: InferenceRequest): Promise<string> {
    const res = await this.client.messages.create({
      model: this.model,
      max_tokens: this.maxTokens,
      system: req.system,
      messages: [{ role: "user", content: req.user }],
    });
    return res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
  }
}
