import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProjectInputs } from "../engine/ingest";
import { extractJsonObject } from "../engine/inference/client";
import { ReplayInferenceProvider } from "../engine/inference/replay";
import { runGuarantor } from "../engine/pipeline";
import { tenantIsolationPack } from "../packs/tenant-isolation";
import { buildSelfConsistencyPrompts, scopeKeyForTable } from "./self-consistency";

/**
 * Roadmap #5 — the docvault §2 moat as a DETERMINISTIC, OFFLINE regression test. Real-LLM
 * GoalModel responses are replayed from a cassette (no live LLM, no 401-blocked claude-cli),
 * so CI can prove the trajectory-flip: the inferred boundary is `user_id` WITH the corrections
 * and `org_id` WITHOUT, and the analyzer's trajectory-dependent findings flip accordingly.
 */
const DOCVAULT = path.resolve("fixtures/docvault");
const CASSETTE = path.resolve("killtest/cassettes/docvault.json");
const provider = () => new ReplayInferenceProvider(CASSETTE);

describe("replay cassette — inference-level trajectory flip (roadmap #5)", () => {
  it("serves user_id WITH corrections and org_id WITHOUT, from recorded real-LLM output", async () => {
    const prompts = await buildSelfConsistencyPrompts(DOCVAULT, path.join(DOCVAULT, "trajectory.json"));
    const ctx = { class: "tenant_isolation" as const, corrections: [], schemaEvidence: [], candidateScopes: [] };

    const withRaw = await provider().infer({ ...prompts.withCorrections, context: ctx });
    const noRaw = await provider().infer({ ...prompts.noCorrections, context: ctx });

    expect(scopeKeyForTable(extractJsonObject(withRaw) as never, "documents")).toBe("user_id");
    expect(scopeKeyForTable(extractJsonObject(noRaw) as never, "documents")).toBe("org_id");
  });
});

describe("replay cassette — full-pipeline §2 moat, offline + deterministic (roadmap #5)", () => {
  // D2: documents list filtered by org_id — over-shares ONLY under the user_id boundary.
  const isD2 = (loc: string) => loc.includes("api/documents/route.ts:GET");
  // The user_id-scoped control: correct under user_id, FALSELY flagged under org_id.
  const isControl = (loc: string) => loc.includes("api/me/documents/route.ts:GET");

  it("WITH corrections (user_id) flags D2 (trajectory-dependent) and leaves the user_id control clean", async () => {
    const inputs = await buildProjectInputs(DOCVAULT, path.join(DOCVAULT, "trajectory.json"));
    const r = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: provider() });
    const d2 = r.divergences.find((d) => isD2(d.location));
    expect(d2).toBeDefined();
    expect(d2!.kind).toBe("idor_unscoped_read");
    expect(d2!.goalDependent).toBe(true);
    expect(r.divergences.some((d) => isControl(d.location))).toBe(false);
  });

  it("WITHOUT corrections (org_id) D2 vanishes — the flip is real, not a lucky sample", async () => {
    const base = await buildProjectInputs(DOCVAULT, path.join(DOCVAULT, "trajectory.json"));
    const emptied = { ...base, trajectory: { ...base.trajectory, corrections: [] } };
    const r = await runGuarantor({ inputs: emptied, pack: tenantIsolationPack, provider: provider() });
    // The load-bearing §2 signal: D2 (org_id-scoped documents) is flagged WITH the corrections and
    // VANISHES without them — the boundary flip is real. (The user_id control USED to be falsely
    // flagged under org-scoping; owner-column self-scoping (Update 38) now correctly recognises a
    // principal-bound user_id read as caller-owned regardless of boundary, so it stays clean in BOTH
    // runs — a precision win that does not touch D2's trajectory-dependence.)
    expect(r.divergences.some((d) => isD2(d.location))).toBe(false);
    expect(r.divergences.some((d) => isControl(d.location))).toBe(false);
  });
});
