import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProjectInputs } from "./ingest";
import { MockInferenceProvider } from "./inference/mock";
import { runGuarantor } from "./pipeline";
import { tenantIsolationPack } from "../packs/tenant-isolation";
import { clusterByWitness } from "./witness";
import type { RawDivergence } from "./types";

const TASKFLOW = path.resolve("fixtures/taskflow");

describe("principal-flow witness (roadmap #6)", () => {
  it("attaches a witness with provenance + edge + dedupKey to each tenant finding", async () => {
    const inputs = await buildProjectInputs(TASKFLOW, path.join(TASKFLOW, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });

    const spoof = run.divergences.find((d) => d.location.includes("projects/route.ts:POST"))!;
    expect(spoof.witness).toBeDefined();
    expect(spoof.witness!.edge).toBe("tenant_spoof_write");
    expect(spoof.witness!.provenance).toBe("CLIENT_DERIVED"); // client-supplied tenant key
    expect(spoof.witness!.table).toBe("projects");
    // dedupKey is (table, value-root, edge)
    expect(spoof.witness!.dedupKey.startsWith("projects|")).toBe(true);
    expect(spoof.witness!.dedupKey.endsWith("|tenant_spoof_write")).toBe(true);

    const unscoped = run.divergences.find((d) => d.location.includes("projects/route.ts:GET"))!;
    expect(unscoped.witness!.provenance).toBe("ABSENT"); // no filter at all
    expect(unscoped.witness!.valueExpr).toBeUndefined();
  });

  it("tiers a client-key finding DEFINITE and a missing-scope finding SUSPECTED (roadmap #7)", async () => {
    const inputs = await buildProjectInputs(TASKFLOW, path.join(TASKFLOW, "trajectory.json"));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });
    // client-supplied tenant key reaching the sink -> bombproof
    expect(run.divergences.find((d) => d.location.includes("projects/route.ts:POST"))!.witness!.tier).toBe("DEFINITE");
    // no filter at all -> could be guarded interprocedurally -> review queue
    expect(run.divergences.find((d) => d.location.includes("projects/route.ts:GET"))!.witness!.tier).toBe("SUSPECTED");
  });

  it("clusters findings sharing (table, value-root, edge) into one triage decision", () => {
    const w = (table: string, root: string, edge: string, loc: string): RawDivergence => ({
      goalId: "g",
      location: loc,
      description: "x",
      detectedBy: "dataflow",
      kind: edge,
      severity: 0.8,
      surprise: 0.5,
      goalDependent: false,
      witness: { table, tenantKey: "user_id", valueExpr: `${root}.id`, valueRoot: root, provenance: "UNKNOWN", edge, tier: "SUSPECTED", at: loc, dedupKey: `${table}|${root}|${edge}` },
    });
    // 3 handlers, same laundering pattern (getCurrentUser on notes/idor) + 1 distinct.
    const findings = [
      w("notes", "getCurrentUser", "idor_unscoped_read", "a.ts:h1"),
      w("notes", "getCurrentUser", "idor_unscoped_read", "b.ts:h2"),
      w("notes", "getCurrentUser", "idor_unscoped_read", "c.ts:h3"),
      w("orders", "body", "tenant_spoof_write", "d.ts:h4"),
    ];
    const clusters = clusterByWitness(findings);
    expect(clusters).toHaveLength(2);
    expect(clusters[0]!.count).toBe(3); // the laundering swarm collapses to one
    expect(clusters[0]!.dedupKey).toBe("notes|getCurrentUser|idor_unscoped_read");
    expect(clusters[0]!.locations).toEqual(["a.ts:h1", "b.ts:h2", "c.ts:h3"]);
    expect(clusters[1]!.count).toBe(1);
  });
});
