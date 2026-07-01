import { describe, expect, it } from "vitest";
import type { InferenceProvider } from "../engine/inference/provider";
import type { Correction, Trajectory } from "../engine/types";
import { classifyTrajectory, llmCorrectionClassifier } from "./classify";

const corr = (id: string, text: string): Correction => ({ id, text, accepted: true });

const fakeProvider = (label: string): InferenceProvider => ({
  id: "fake",
  independent: true,
  infer: async () => JSON.stringify({ label, rationale: "x" }),
});

describe("miner LLM classifier — the precision filter (FINDINGS Update 31)", () => {
  it("keeps ONLY the candidates the classifier confirms, capped", async () => {
    const traj: Trajectory = {
      corrections: [corr("a", "fix(tasks): gate boards data access"), corr("b", "feat: migrate routes to Rust"), corr("c", "fix(finance): restrict transfer permission")],
    };
    // stub: a correction iff the message has a tightening verb
    const stub = async (c: Correction) => /\b(gate|restrict|scope|require|protect|enforce|prevent)\b/i.test(c.text ?? "");
    const out = await classifyTrajectory(traj, stub, 12);
    expect(out.corrections.map((c) => c.id)).toEqual(["a", "c"]); // the feature is dropped
  });

  it("caps the kept corrections", async () => {
    const traj: Trajectory = { corrections: Array.from({ length: 20 }, (_, i) => corr(`c${i}`, "restrict x")) };
    const out = await classifyTrajectory(traj, async () => true, 5);
    expect(out.corrections).toHaveLength(5);
  });

  it("llmCorrectionClassifier maps a CORRECTION verdict to keep, NOISE to drop", async () => {
    const keep = llmCorrectionClassifier(fakeProvider("CORRECTION"));
    const drop = llmCorrectionClassifier(fakeProvider("NOISE"));
    expect(await keep(corr("a", "x"))).toBe(true);
    expect(await drop(corr("b", "x"))).toBe(false);
  });

  it("fails CLOSED — a provider error drops the candidate (precision over recall)", async () => {
    const erroring: InferenceProvider = { id: "e", independent: true, infer: async () => { throw new Error("boom"); } };
    expect(await llmCorrectionClassifier(erroring)(corr("a", "x"))).toBe(false);
  });
});
