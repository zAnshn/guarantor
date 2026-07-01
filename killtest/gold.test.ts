import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractFindings } from "./gold";

const TASKFLOW = path.resolve("fixtures/taskflow");
const TRAJ = path.join(TASKFLOW, "trajectory.json");

describe("gold corpus — deterministic keying (roadmap #2)", () => {
  it("extractFindings produces identical stable keys across runs (no LLM, reproducible)", async () => {
    const a = await extractFindings(TASKFLOW, TRAJ);
    const b = await extractFindings(TASKFLOW, TRAJ);
    expect(a.map((f) => f.key)).toEqual(b.map((f) => f.key));
    // the key is (file, enclosing-fn, table, kind) — not file:line — so it survives line drift
    for (const f of a) expect(f.key.split("::")).toHaveLength(4);
  });
});

// NOTE: the wild-app gold corpus (the frozen TP/FP labels + trajectories for the real apps behind the
// reported precision numbers) is intentionally NOT part of this public repository. Those labels name and
// quote code from third-party GitHub repositories whose vulnerabilities were never coordinated-disclosed,
// so publishing them would be an attack map. The corpus is kept private; the aggregate, anonymized
// results live in docs/RESULTS.md. `killtest/gold-run.ts` is the (private-corpus) scoring harness.
