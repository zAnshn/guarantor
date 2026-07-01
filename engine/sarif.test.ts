import { describe, expect, it } from "vitest";
import { remediationFor } from "./remediation";
import { buildSarif, divergenceToSarif, siblingToSarif, siblingsToSarif } from "./sarif";
import type { Divergence } from "./types";

const div = (over: Partial<Divergence>): Divergence => ({
  goalId: "g",
  location: "app/api/orders/route.ts:GET",
  description: "Public route returns rows across tenants",
  rankScore: 0.7,
  detectedBy: "dataflow",
  missedBy: { securityScanner: false, rulesAndTests: false },
  kind: "idor_unscoped_read",
  severity: 0.8,
  surprise: 0.8,
  goalDependent: true,
  ...over,
});

describe("sarif — schema shape", () => {
  it("emits a valid SARIF 2.1.0 skeleton with the tool driver and rules", () => {
    const log = buildSarif([{ ruleId: "k1", level: "error", message: "m", file: "a.ts", line: 3 }], { toolName: "T" }) as any;
    expect(log.version).toBe("2.1.0");
    expect(log.$schema).toContain("sarif-schema-2.1.0");
    expect(log.runs[0].tool.driver.name).toBe("T");
    expect(log.runs[0].tool.driver.rules.map((r: any) => r.id)).toEqual(["k1"]);
    const res = log.runs[0].results[0];
    expect(res.ruleId).toBe("k1");
    expect(res.level).toBe("error");
    expect(res.message.text).toBe("m");
    expect(res.locations[0].physicalLocation.artifactLocation.uri).toBe("a.ts");
    expect(res.locations[0].physicalLocation.region.startLine).toBe(3);
  });

  it("omits the region when no line is known", () => {
    const log = buildSarif([{ ruleId: "k", level: "note", message: "m", file: "a.ts" }], { toolName: "T" }) as any;
    expect(log.runs[0].results[0].locations[0].physicalLocation.region).toBeUndefined();
  });
});

describe("sarif — divergence adapter", () => {
  it("maps DEFINITE -> error, pulls the line from the witness trace, kind -> ruleId", () => {
    const f = divergenceToSarif(
      div({
        location: "app/api/grants/route.ts:POST",
        kind: "tenant_spoof_write",
        rationale: "client key reaches the sink",
        witness: { table: "grants", tenantKey: "created_by", edge: "tenant_spoof_write", tier: "DEFINITE", at: "app/api/grants/route.ts:42", dedupKey: "grants|body|spoof", provenance: "CLIENT_DERIVED" },
      }),
    );
    expect(f.ruleId).toBe("tenant_spoof_write");
    expect(f.level).toBe("error");
    expect(f.line).toBe(42);
    expect(f.file).toBe("app/api/grants/route.ts");
    expect(f.message).toContain("Why: client key reaches the sink");
    expect(f.properties?.tier).toBe("DEFINITE");
  });

  it("maps a SUSPECTED / no-witness finding to warning with no line", () => {
    const f = divergenceToSarif(div({ kind: "idor_unscoped_read" }));
    expect(f.level).toBe("warning");
    expect(f.line).toBeUndefined();
    expect(f.file).toBe("app/api/orders/route.ts");
  });
});

describe("remediation hints", () => {
  it("gives an actionable fix per violation kind", () => {
    expect(remediationFor("tenant_spoof_write")).toMatch(/principal/i);
    expect(remediationFor("pii_field_egress")).toMatch(/remove|audience/i);
    expect(remediationFor("regression-by-omission:guard-added")).toMatch(/same guard/i);
    expect(remediationFor("not_a_kind")).toBeUndefined();
    expect(remediationFor(undefined)).toBeUndefined();
  });
  it("carries the hint into the SARIF rule's help text", () => {
    const log = buildSarif([{ ruleId: "tenant_spoof_write", level: "error", message: "m", file: "a.ts" }], { toolName: "T" }) as any;
    expect(log.runs[0].tool.driver.rules[0].help.text).toMatch(/principal/i);
  });
});

describe("sarif — sibling-sweep adapter", () => {
  it("renders an unfixed sibling as a regression-by-omission warning", () => {
    const f = siblingToSarif({ location: "v1/workspaces/[wsId]/tasks/move/route.ts:POST", table: "tasks", operation: "select", kind: "guard-added", fix: "gate boards data access" });
    expect(f.ruleId).toBe("regression-by-omission:guard-added");
    expect(f.level).toBe("warning");
    expect(f.file).toBe("v1/workspaces/[wsId]/tasks/move/route.ts");
    expect(f.message).toContain("gate boards data access");
    const log = siblingsToSarif([{ location: "a.ts:GET", table: "t", operation: "select", kind: "guard-added", fix: "x" }]) as any;
    expect(log.runs[0].results[0].ruleId).toBe("regression-by-omission:guard-added");
  });
});
