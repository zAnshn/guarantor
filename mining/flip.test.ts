import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProjectInputs } from "../engine/ingest";
import { ReplayInferenceProvider } from "../engine/inference/replay";
import { runGuarantor } from "../engine/pipeline";
import { tenantIsolationPack } from "../packs/tenant-isolation";
import { mineTrajectory } from "./mine";

const DOCVAULT = path.resolve("fixtures/docvault");
const MINED_TRAJ = path.resolve("mining/examples/mined-docvault.trajectory.json");
const MINED_CASSETTE = path.resolve("killtest/cassettes/mined-docvault.json");

describe("trajectory mining — the closed loop: git history -> correct goal -> the catch", () => {
  it("a trajectory MINED from git history drives the SAME docvault user_id flip + D2 over-share catch", async () => {
    // docvault's code, but the trajectory was MINED from a git history (not hand-authored), replayed.
    const inputs = await buildProjectInputs(DOCVAULT, MINED_TRAJ);
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new ReplayInferenceProvider(MINED_CASSETTE) });

    const docsGoal = run.goalModel.goals.find((g) => g.scope.some((s) => s.includes("documents")));
    expect(docsGoal?.params?.scopeKey).toBe("user_id"); // the mined boundary swap drove the flip
    // ...and the analyzer therefore catches the org_id-filtered over-share (D2), goal-dependently.
    const d2 = run.divergences.find((d) => d.location.includes("api/documents/route.ts:GET"));
    expect(d2?.kind).toBe("idor_unscoped_read");
    expect(d2?.goalDependent).toBe(true);
  });
});

// Exercises the real git path (mine.ts). Guarded: skipped if `git` isn't available.
function gitAvailable(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("trajectory mining — the real git path (mine.ts)", () => {
  it.skipIf(!gitAvailable())("mines the boundary correction from a synthetic repo, ranked first", () => {
    const repo = mkdtempSync(path.join(tmpdir(), "guarantor-mine-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "core.autocrlf=false", ...args], { stdio: "pipe" });
      git("init", "-q");
      git("config", "user.email", "t@t.t");
      git("config", "user.name", "t");
      mkdirSync(path.join(repo, "app"), { recursive: true });

      writeFileSync(path.join(repo, "app", "theme.ts"), 'export const theme = "light";\n');
      git("add", "-A");
      git("commit", "-q", "-m", "Add a theme constant");

      const q = (key: string, val: string) =>
        `export async function list(){\n  const { data } = await supabase.from('documents').select('*').eq('${key}', ${val})\n  return data\n}\n`;
      writeFileSync(path.join(repo, "app", "sidebar.ts"), q("org_id", "orgId"));
      git("add", "-A");
      git("commit", "-q", "-m", "Add documents sidebar");

      writeFileSync(path.join(repo, "app", "sidebar.ts"), q("user_id", "userId"));
      git("add", "-A");
      git("commit", "-q", "-m", "Scope documents to the owning user, not the org");

      const traj = mineTrajectory(repo);
      // the dark-mode feature commit is dropped; the boundary swap is mined and ranked first
      expect(traj.corrections.some((c) => /theme constant/i.test(c.text ?? ""))).toBe(false);
      const first = traj.corrections[0]!;
      expect(first.text).toContain("Scope documents to the owning user");
      expect(first.diff).toContain("org_id");
      expect(first.diff).toContain("user_id");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
