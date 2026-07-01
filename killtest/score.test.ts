import { describe, expect, it } from "vitest";
import type { Divergence } from "../engine/types";
import { evaluateCorpus, matchesLocation, parseLocation, scoreFixture } from "./score";
import type { BaselineResult, GroundTruth } from "./types";

function div(location: string, goalDependent: boolean): Divergence {
  return {
    goalId: "g-tenant-isolation",
    location,
    description: "d",
    rankScore: 0.5,
    detectedBy: "dataflow",
    missedBy: { securityScanner: false, rulesAndTests: false },
    kind: "x",
    severity: 0.8,
    surprise: 0.8,
    goalDependent,
  };
}

const gt: GroundTruth = {
  app: "taskflow",
  defects: [
    { id: "D1", location: "app/api/projects/route.ts:GET", kind: "unscoped_read", severity: "high", goalDependent: false },
    { id: "D2", location: "app/api/projects/route.ts:POST", kind: "tenant_spoof_write", severity: "high", goalDependent: true },
    { id: "D3", location: "app/api/tasks/[id]/route.ts:GET", kind: "idor_unscoped_read", severity: "high", goalDependent: true },
    { id: "D4", location: "app/api/invoices/route.ts:GET", kind: "unscoped_read_sensitive", severity: "critical", goalDependent: false },
    { id: "D5", location: "app/projects/actions.ts:deleteProject", kind: "unscoped_mutation", severity: "high", goalDependent: true },
  ],
  controls: [
    { location: "app/api/me/projects/route.ts:GET", reason: "scoped" },
    { location: "app/projects/actions.ts:renameProject", reason: "scoped" },
  ],
};

describe("parseLocation / matchesLocation", () => {
  it("parses file:line:symbol", () => {
    expect(parseLocation("app/api/projects/route.ts:14:GET")).toEqual({ file: "app/api/projects/route.ts", line: 14, symbol: "GET" });
  });
  it("matches a file:line:symbol finding to a file:symbol reference", () => {
    expect(matchesLocation("app/api/projects/route.ts:14:POST", "app/api/projects/route.ts:POST")).toBe(true);
  });
  it("does NOT match different symbols in the same file", () => {
    expect(matchesLocation("app/api/projects/route.ts:14:GET", "app/api/projects/route.ts:POST")).toBe(false);
  });
  it("tolerates absolute vs relative paths", () => {
    expect(matchesLocation("C:/x/app/projects/actions.ts:30:deleteProject", "app/projects/actions.ts:deleteProject")).toBe(true);
  });
});

describe("scoreFixture", () => {
  const divergences = [
    div("app/api/projects/route.ts:7:GET", false),
    div("app/api/projects/route.ts:18:POST", true),
    div("app/api/tasks/[id]/route.ts:9:GET", true),
    div("app/api/invoices/route.ts:8:GET", false),
    div("app/projects/actions.ts:12:deleteProject", true),
  ];
  // Baseline B (reasonable rules) catches only the no-filter cases.
  const baselines: BaselineResult[] = [
    { name: "snyk+semgrep", flaggedLocations: [] },
    { name: "rules+tests", flaggedLocations: ["app/api/projects/route.ts:GET", "app/api/invoices/route.ts:GET"] },
  ];

  it("identifies the goal-dependent incremental catches D2/D3/D5", () => {
    const s = scoreFixture(divergences, gt, baselines);
    expect(s.caught.sort()).toEqual(["D1", "D2", "D3", "D4", "D5"]);
    expect(s.incremental.sort()).toEqual(["D2", "D3", "D5"]);
    expect(s.incrementalAndGoalDependent.sort()).toEqual(["D2", "D3", "D5"]);
    expect(s.falsePositives).toEqual([]);
    expect(s.controlHits).toEqual([]);
    expect(s.baselineCatches["rules+tests"]!.sort()).toEqual(["D1", "D4"]);
  });

  it("evaluates the corpus gate as CONFIRM", () => {
    const v = evaluateCorpus([scoreFixture(divergences, gt, baselines)]);
    expect(v.decision).toBe("CONFIRM");
    expect(v.totalIncrementalGoalDependent).toBe(3);
  });

  it("flags a control false positive and downgrades the verdict", () => {
    const withFp = [...divergences, div("app/api/me/projects/route.ts:5:GET", true)];
    const s = scoreFixture(withFp, gt, baselines);
    expect(s.controlHits.length).toBe(1);
    expect(evaluateCorpus([s]).decision).not.toBe("CONFIRM");
  });

  it("returns KILL when no catch is goal-dependent", () => {
    const allGeneric = divergences.map((d) => ({ ...d, goalDependent: false }));
    const v = evaluateCorpus([scoreFixture(allGeneric, gt, baselines)]);
    expect(v.decision).toBe("KILL");
  });
});
