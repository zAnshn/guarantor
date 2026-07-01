import { describe, expect, it } from "vitest";
import type { RawDivergence } from "../../engine/types";
import { adjudicateFindings, adjudicatorUser, type AdjudicationContext, type AdjudicationVerdict } from "./adjudicator";

const finding = (location: string): RawDivergence => ({
  goalId: "g",
  location,
  description: "x",
  detectedBy: "dataflow",
  kind: "idor_unscoped_read",
  severity: 0.8,
  surprise: 0.5,
  goalDependent: false,
});

const ctx: AdjudicationContext = { table: "t", operation: "select", kind: "idor_unscoped_read", enclosingSource: "..." };
const verdict = (callerBound: boolean, confidence: number): AdjudicationVerdict => ({ callerBound, confidence, rationale: "r" });

describe("adjudicator — DEMOTE-only firewall-safe post-filter (roadmap #3)", () => {
  const findings = [finding("a.ts:f"), finding("b.ts:g")];
  const ctxAll = () => ctx;

  it("is a no-op when disabled (default), passing every finding through", async () => {
    const r = await adjudicateFindings(findings, ctxAll, { enabled: false, adjudicate: async () => verdict(true, 1) });
    expect(r.kept).toHaveLength(2);
    expect(r.demoted).toHaveLength(0);
  });

  it("DEMOTES a finding the model calls caller-bound at/above the confidence floor", async () => {
    const r = await adjudicateFindings(findings, ctxAll, { enabled: true, minConfidence: 0.8, adjudicate: async () => verdict(true, 0.9) });
    expect(r.kept).toHaveLength(0);
    expect(r.demoted).toHaveLength(2);
  });

  it("KEEPS a caller-bound verdict BELOW the confidence floor (conservative)", async () => {
    const r = await adjudicateFindings(findings, ctxAll, { enabled: true, minConfidence: 0.8, adjudicate: async () => verdict(true, 0.7) });
    expect(r.kept).toHaveLength(2);
    expect(r.demoted).toHaveLength(0);
  });

  it("KEEPS when the model is NOT caller-bound, however confident (never demotes a real defect)", async () => {
    const r = await adjudicateFindings(findings, ctxAll, { enabled: true, adjudicate: async () => verdict(false, 1) });
    expect(r.kept).toHaveLength(2);
  });

  it("fails CLOSED — keeps the finding when the verdict is undefined (errored)", async () => {
    const r = await adjudicateFindings(findings, ctxAll, { enabled: true, adjudicate: async () => undefined });
    expect(r.kept).toHaveLength(2);
  });

  it("never demotes a finding with NO context (no source the static pass saw)", async () => {
    const r = await adjudicateFindings(findings, () => undefined, { enabled: true, adjudicate: async () => verdict(true, 1) });
    expect(r.kept).toHaveLength(2);
  });
});

describe("adjudicator — opt-in caller context (#3b)", () => {
  it("omits the call-sites block by default (prompt byte-identical to v1)", () => {
    const u = adjudicatorUser(ctx);
    expect(u).not.toContain("Call sites of this helper");
  });

  it("appends the call-sites block only when callers are supplied", () => {
    const u = adjudicatorUser({ ...ctx, callers: ["// caller handleX:\n...guarded..."] });
    expect(u).toContain("Call sites of this helper (1 shown");
    expect(u).toContain("handleX");
  });
});
