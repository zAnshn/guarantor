import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProjectInputs } from "../engine/ingest";
import { ReplayInferenceProvider } from "../engine/inference/replay";
import { runGuarantor } from "../engine/pipeline";
import { piiEgressPack } from "../packs/pii-egress";

/**
 * PII trajectory load-bearing via INTENT (the FP-prevention direction) — confirms the
 * Update-28 hypothesis. A public business directory where email/phone are INTENTIONALLY
 * public. The corrections encode that intent and SELECTIVELY suppress the email/phone false
 * positive while keeping ssn private. The intent-guarantor thesis: intent prevents false alarms.
 */
const PD = path.resolve("fixtures/pii-directory");
const CASSETTE = path.resolve("killtest/cassettes/pii-directory.json");
const provider = () => new ReplayInferenceProvider(CASSETTE);
const has = (arr: { location: string }[], needle: string) => arr.some((d) => d.location.includes(needle));

describe("PII directory — the trajectory suppresses a false positive via intent", () => {
  it("WITH corrections: the intentionally-public directory is CLEAN; the ssn export still flags (selective)", async () => {
    const inputs = await buildProjectInputs(PD, path.join(PD, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: piiEgressPack, provider: provider() });
    // email/phone are intended public -> the directory is NOT a finding (the FP is suppressed)…
    expect(has(run.divergences, "public/directory/route.ts:GET")).toBe(false);
    // …but ssn stays private, so the export that includes it IS flagged (no blanket-trust).
    const exp = run.divergences.find((d) => d.location.includes("public/export/route.ts:GET"));
    expect(exp?.kind).toBe("pii_field_egress");
  });

  it("WITHOUT corrections: the directory is FALSE-flagged — the trajectory is load-bearing here", async () => {
    const base = await buildProjectInputs(PD, path.join(PD, "trajectory.json"));
    const emptied = { ...base, trajectory: { ...base.trajectory, corrections: [] } };
    const run = await runGuarantor({ inputs: emptied, pack: piiEgressPack, provider: provider() });
    // Without the intent, the planner marks email/phone sensitive (name prior) and the public
    // directory becomes a (false) finding — exactly the FP the corrections prevent.
    expect(has(run.divergences, "public/directory/route.ts:GET")).toBe(true);
    expect(has(run.divergences, "public/export/route.ts:GET")).toBe(true); // ssn leak in both
  });
});
