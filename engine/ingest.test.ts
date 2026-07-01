import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProjectInputs, loadSchemaSources, loadTrajectory } from "./ingest";

const TASKFLOW = path.resolve("fixtures/taskflow");

describe("ingest", () => {
  it("loads and validates the trajectory", async () => {
    const t = await loadTrajectory(path.join(TASKFLOW, "trajectory.json"));
    expect(t.corrections).toHaveLength(4);
    const rejected = t.corrections.find((c) => !c.accepted);
    expect(rejected?.id).toBe("c3");
  });

  it("collects the Supabase migration as a schema source", async () => {
    const sources = await loadSchemaSources(TASKFLOW);
    expect(sources.some((s) => s.path.endsWith("0001_init.sql"))).toBe(true);
    expect(sources.every((s) => s.content.length > 0)).toBe(true);
  });

  it("builds ProjectInputs end to end", async () => {
    const inputs = await buildProjectInputs(TASKFLOW, path.join(TASKFLOW, "trajectory.json"));
    expect(inputs.projectPath).toBe(TASKFLOW);
    expect(inputs.trajectory.corrections.length).toBe(4);
    expect(inputs.schemaSources.length).toBeGreaterThan(0);
  });
});
