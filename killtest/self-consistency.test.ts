import path from "node:path";
import { describe, expect, it } from "vitest";
import { aggregate, buildSelfConsistencyPrompts, scopeKeyForTable, twoProportion } from "./self-consistency";

const DOCVAULT = path.resolve("fixtures/docvault");

describe("self-consistency harness (roadmap #4)", () => {
  it("builds paired §7 prompts that differ ONLY in the corrections block", async () => {
    const p = await buildSelfConsistencyPrompts(DOCVAULT, path.join(DOCVAULT, "trajectory.json"));
    expect(p.correctionCount).toBeGreaterThan(0);
    // same system prompt + same schema evidence
    expect(p.withCorrections.system).toBe(p.noCorrections.system);
    // with-corrections carries the trajectory; no-corrections shows "(none)"
    expect(p.withCorrections.user).toContain("private to the person who created them");
    expect(p.noCorrections.user).toContain("(none)");
    expect(p.noCorrections.user).not.toContain("private to the person who created them");
    // both see the same schema evidence (so only the trajectory varies)
    const schemaBlock = (u: string) => u.slice(u.indexOf("## Schema-derived evidence"));
    expect(schemaBlock(p.withCorrections.user)).toBe(schemaBlock(p.noCorrections.user));
  });

  it("scopeKeyForTable reads the goal scoping a given table", () => {
    const model = {
      goals: [
        { scope: ["projects"], params: { scopeKey: "account_id" } },
        { scope: ["documents", "folders"], params: { scopeKey: "user_id" } },
      ],
    };
    expect(scopeKeyForTable(model, "documents")).toBe("user_id");
    expect(scopeKeyForTable(model, "projects")).toBe("account_id");
  });

  it("aggregate reports the mode + agreement fraction", () => {
    const a = aggregate(["user_id", "user_id", "user_id", "org_id"]);
    expect(a.mode).toBe("user_id");
    expect(a.agreement).toBe(0.75);
    expect(a.n).toBe(4);
  });

  it("twoProportion measures the flip delta for a key", () => {
    const withC = ["user_id", "user_id", "user_id", "org_id"]; // 3/4
    const noC = ["org_id", "org_id", "org_id", "user_id"]; // 1/4
    const r = twoProportion(withC, noC, "user_id");
    expect(r.withCorrections).toBe(0.75);
    expect(r.noCorrections).toBe(0.25);
    expect(r.delta).toBe(0.5);
  });
});
