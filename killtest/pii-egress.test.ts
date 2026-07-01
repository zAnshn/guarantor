import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProjectInputs } from "../engine/ingest";
import { ReplayInferenceProvider } from "../engine/inference/replay";
import { runGuarantor } from "../engine/pipeline";
import { piiEgressPack } from "../packs/pii-egress";
import { nameBasedPiiBaseline } from "../packs/pii-egress/baselines";

/**
 * Second correctness class (PII-egress) — proves the engine/pack seam generalizes. The SAME
 * runGuarantor, the SAME §7 inverse-planning (class-parameterized), the SAME goal-ablation moat
 * drive a different pack. Real-LLM goals are replayed from a cassette (deterministic + offline).
 */
const PII = path.resolve("fixtures/pii-leak");
const CASSETTE = path.resolve("killtest/cassettes/pii-leak.json");
const provider = () => new ReplayInferenceProvider(CASSETTE);
const has = (arr: { location: string }[], needle: string) => arr.some((d) => d.location.includes(needle));

describe("PII-egress pack — the moat generalizes to a second class", () => {
  it("flags the crude over-select AND the goal-dependent field leak; the admin control stays clean", async () => {
    const inputs = await buildProjectInputs(PII, path.join(PII, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: piiEgressPack, provider: provider() });

    // P1: select('*') on a public route — crude, generic-detectable.
    const p1 = run.divergences.find((d) => d.location.includes("public/directory/route.ts:GET"));
    expect(p1?.kind).toBe("pii_overselect");
    expect(p1?.goalDependent).toBe(false);

    // P2: explicit email/phone on a public route — caught ONLY via the inferred sensitive-field goal.
    const p2 = run.divergences.find((d) => d.location.includes("public/profile/[id]/route.ts:GET"));
    expect(p2?.kind).toBe("pii_field_egress");
    expect(p2?.goalDependent).toBe(true);

    // P3: a public feed selecting the non-obvious `case_notes` — also a goal-dependent field leak.
    const p3 = run.divergences.find((d) => d.location.includes("public/feed/route.ts:GET"));
    expect(p3?.kind).toBe("pii_field_egress");
    expect(p3?.goalDependent).toBe(true);

    // The admin route returns the SAME private columns but to an allowed audience — must stay clean.
    expect(has(run.divergences, "admin/users/route.ts:GET")).toBe(false);
  });

  it("the case_notes leak is INCREMENTAL over a name-based PII scanner (the §2 moat, for PII)", async () => {
    const inputs = await buildProjectInputs(PII, path.join(PII, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: piiEgressPack, provider: provider() });
    const baseline = [...nameBasedPiiBaseline(inputs)];

    // A name-based scanner catches the OBVIOUS leak (email/phone) and the crude select('*')…
    expect(baseline.some((l) => l.includes("public/profile/[id]/route.ts:GET"))).toBe(true);
    expect(baseline.some((l) => l.includes("public/directory/route.ts:GET"))).toBe(true);
    // …but MISSES case_notes, whose name reveals nothing.
    expect(baseline.some((l) => l.includes("public/feed/route.ts:GET"))).toBe(false);

    // The LLM planner catches it (it understands `case_notes` semantically) — incremental over the regex.
    expect(has(run.divergences, "public/feed/route.ts:GET")).toBe(true);
  });

  it("P2/P3 are GOAL-dependent: the ablated (generic-rules) run keeps the crude leak, loses the field leaks", async () => {
    const inputs = await buildProjectInputs(PII, path.join(PII, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: piiEgressPack, provider: provider() });
    // The moat: emptying the GOALS (ablation) drops the field-level catches; the crude '*' survives.
    expect(has(run.ablatedDivergences, "public/directory")).toBe(true);
    expect(has(run.ablatedDivergences, "public/profile")).toBe(false);
    expect(has(run.ablatedDivergences, "public/feed")).toBe(false);
  });

  // HONEST NEGATIVE (FINDINGS Update 28): unlike tenant-isolation's genuinely-ambiguous boundary, PII
  // sensitivity is carried by the COLUMN NAMES, so the §7 planner infers it from the schema even with
  // the corrections emptied. The trajectory is NOT load-bearing here — the value is the LLM reading
  // semantics a regex can't, not the corrections setting the boundary.
  it("trajectory is NOT load-bearing for PII: the planner still infers the fields with corrections emptied", async () => {
    const base = await buildProjectInputs(PII, path.join(PII, "trajectory.json"));
    const emptied = { ...base, trajectory: { ...base.trajectory, corrections: [] } };
    const run = await runGuarantor({ inputs: emptied, pack: piiEgressPack, provider: provider() });
    expect(run.goalModel.goals.length).toBeGreaterThan(0); // names alone yield a privacy goal
    expect(has(run.divergences, "public/feed")).toBe(true); // case_notes still caught from its name
  });
});
