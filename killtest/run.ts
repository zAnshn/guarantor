import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { buildProjectInputs } from "../engine/ingest";
import { createProvider, type ProviderName } from "../engine/inference/index";
import { runGuarantor } from "../engine/pipeline";
import type { Divergence } from "../engine/types";
import { tenantIsolationPack } from "../packs/tenant-isolation/index";
import { runRulesBaseline } from "./baselines/rules-baseline";
import { runScannerBaseline } from "./baselines/scanner-baseline";
import { runTenantAwareBaseline } from "./baselines/tenant-aware-baseline";
import { evaluateCorpus, matchesLocation, scoreFixture } from "./score";
import { loadGroundTruth, type BaselineResult, type FixtureScore } from "./types";

const CorpusSchema = z.object({
  apps: z.array(
    z.object({ id: z.string(), path: z.string(), trajectory: z.string(), groundTruth: z.string(), origin: z.string().optional() }),
  ),
});

/** Fill spec §6 missedBy on each divergence from the baselines' flagged locations. */
function fillMissedBy(divergences: Divergence[], baselines: BaselineResult[]): Divergence[] {
  const byName = (n: string) => baselines.find((b) => b.name === n)?.flaggedLocations ?? [];
  const scanner = byName("snyk+semgrep");
  const rules = byName("rules+tests");
  return divergences.map((d) => ({
    ...d,
    missedBy: {
      securityScanner: !scanner.some((loc) => matchesLocation(loc, d.location)),
      rulesAndTests: !rules.some((loc) => matchesLocation(loc, d.location)),
    },
  }));
}

async function main(): Promise<void> {
  const corpusPath = process.argv[2] ?? "killtest/corpus.json";
  const provider = createProvider((process.env.GUARANTOR_PROVIDER as ProviderName) ?? "auto");
  const corpus = CorpusSchema.parse(JSON.parse(fs.readFileSync(corpusPath, "utf8")));

  const scores: FixtureScore[] = [];
  const perApp: unknown[] = [];
  const trajByApp: TrajInfo = {};
  const taByApp: Record<string, string[]> = {};

  for (const app of corpus.apps) {
    const inputs = await buildProjectInputs(path.resolve(app.path), path.resolve(app.trajectory));
    const gt = await loadGroundTruth(path.resolve(app.groundTruth));
    const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider, generatedAt: new Date().toISOString() });

    const scanner = runScannerBaseline(path.resolve(app.path));
    const rulesB = runRulesBaseline(inputs);
    const baselines: BaselineResult[] = [{ name: scanner.name, flaggedLocations: scanner.flaggedLocations }, rulesB];

    const divergences = fillMissedBy(run.divergences, baselines);
    const score = scoreFixture(divergences, gt, baselines);
    scores.push(score);

    // TRAJECTORY ABLATION (tests SPEC §2 directly): re-run inference with the
    // corrections emptied. A catch is trajectory-dependent iff its location is
    // flagged WITH the trajectory but not WITHOUT it. This is distinct from
    // goal-dependence (schema+goals vs nothing); §2 is specifically about the
    // trajectory. Under the deterministic mock this is expected to be 0 — the
    // honest quantification of FINDINGS.md §4a.1.
    const noTraj = await runGuarantor({
      inputs: { ...inputs, trajectory: { corrections: [] } },
      pack: tenantIsolationPack,
      provider,
      generatedAt: run.goalModel.generatedAt,
    });
    const noTrajLocations = new Set(noTraj.divergences.map((d) => d.location));
    const trajectoryDependentCatches = score.caught.filter((id) => {
      const def = gt.defects.find((d) => d.id === id)!;
      const matches = divergences.filter((d) => matchesLocation(d.location, def.location));
      return matches.length > 0 && matches.every((m) => !noTrajLocations.has(m.location));
    });
    const incrementalAndTrajectoryDependent = score.incremental.filter((id) => trajectoryDependentCatches.includes(id));
    trajByApp[app.id] = { dep: trajectoryDependentCatches, incrDep: incrementalAndTrajectoryDependent };

    // R2 probe: incremental over a TENANT-KEY-AWARE static rule (FINDINGS §6.4).
    const tenantAware = runTenantAwareBaseline(inputs);
    const incrementalOverTenantAware = score.incremental.filter((id) => {
      const def = gt.defects.find((d) => d.id === id)!;
      return !tenantAware.flaggedLocations.some((loc) => matchesLocation(loc, def.location));
    });
    taByApp[app.id] = incrementalOverTenantAware;

    perApp.push({
      app: app.id,
      provider: run.goalModel.generatedBy,
      goals: run.goalModel.goals.map((g) => ({ statement: g.statement, probability: g.probability, scope: g.scope })),
      score,
      trajectory: { dependentCatches: trajectoryDependentCatches, incrementalAndTrajectoryDependent },
      incrementalOverTenantAwareRule: incrementalOverTenantAware,
      scanner: { ran: scanner.ran, tools: scanner.tools, note: scanner.note },
      divergences,
    });
  }

  const verdict = evaluateCorpus(scores);
  const totalTrajDep = Object.values(trajByApp).reduce((a, t) => a + t.incrDep.length, 0);
  const totalIncrOverTenantAware = Object.values(taByApp).reduce((a, ids) => a + ids.length, 0);
  const report = {
    provider: provider.id,
    verdict,
    trajectoryDependentIncrementalTotal: totalTrajDep,
    incrementalOverTenantAwareRuleTotal: totalIncrOverTenantAware,
    perApp,
  };
  fs.mkdirSync("killtest/reports", { recursive: true });
  fs.writeFileSync("killtest/reports/latest.json", JSON.stringify(report, null, 2));
  process.stdout.write(`${renderText(provider.id, scores, verdict, trajByApp, taByApp, totalTrajDep, totalIncrOverTenantAware)}\n`);
}

type TrajInfo = Record<string, { dep: string[]; incrDep: string[] }>;

function renderText(
  provider: string,
  scores: FixtureScore[],
  verdict: ReturnType<typeof evaluateCorpus>,
  trajByApp: TrajInfo,
  taByApp: Record<string, string[]>,
  totalTrajDep: number,
  totalIncrOverTenantAware: number,
): string {
  const lines: string[] = [];
  lines.push("Kill-test report");
  lines.push("================");
  lines.push(`inference provider : ${provider}`);
  lines.push("");
  for (const s of scores) {
    const traj = trajByApp[s.app] ?? { dep: [], incrDep: [] };
    lines.push(`# ${s.app}`);
    lines.push(`  caught            : ${s.caught.join(", ") || "(none)"} (${s.caught.length}/${s.totalDefects})`);
    lines.push(`  missed            : ${s.missed.join(", ") || "(none)"}`);
    lines.push(`  incremental       : ${s.incremental.join(", ") || "(none)"}  [missed by BOTH intent-free baselines]`);
    lines.push(`  goal-dependent inc: ${s.incrementalAndGoalDependent.join(", ") || "(none)"}  [vs schema+goals ablation]`);
    lines.push(`  TRAJECTORY-dep inc: ${traj.incrDep.join(", ") || "(none)"}  [vanish when corrections emptied — the SPEC §2 signal]`);
    lines.push(`  vs TENANT-KEY rule: ${(taByApp[s.app] ?? []).join(", ") || "(none)"}  [survives a tenant-key-AWARE static rule — the R2 probe]`);
    lines.push(`  false positives   : ${s.falsePositives.length} (control hits: ${s.controlHits.length})`);
    for (const [name, ids] of Object.entries(s.baselineCatches)) lines.push(`  baseline ${name}: ${ids.join(", ") || "(none)"}`);
    lines.push("");
  }
  lines.push("Verdict");
  lines.push("-------");
  lines.push(`  apps                                  : ${verdict.apps}`);
  lines.push(`  defects (total / caught)              : ${verdict.totalDefects} / ${verdict.totalCaught}`);
  lines.push(`  incremental (over intent-free baselines): ${verdict.totalIncremental}`);
  lines.push(`  ...of which goal-dependent             : ${verdict.totalIncrementalGoalDependent}`);
  lines.push(`  ...of which TRAJECTORY-dependent       : ${totalTrajDep}`);
  lines.push(`  incremental over TENANT-KEY-AWARE rule : ${totalIncrOverTenantAware}  [the genuine intent-only moat]`);
  lines.push(`  apps w/ goal-dependent inc. catch     : ${verdict.appsWithIncrementalGoalDependentCatch}/${verdict.apps}`);
  lines.push(`  false positives (control hits)        : ${verdict.totalFalsePositives} (${verdict.totalControlHits})`);
  lines.push("");
  lines.push(`  DECISION (goal-ablation gate): ${verdict.decision} — ${verdict.rationale}`);
  lines.push("");
  lines.push("  R2 (the contested question): incremental over a TENANT-KEY-AWARE static rule");
  lines.push(`  is ${totalIncrOverTenantAware} catch(es) — the part that needs provenance/intent, not just the tenant key.`);
  if (totalTrajDep === 0) {
    lines.push("");
    lines.push("  SPEC §2 CAVEAT: 0 catches are trajectory-dependent — emptying the user's");
    lines.push("  corrections changes nothing here. On schema-sufficient fixtures the moat is");
    lines.push("  schema-derived tenant-key reasoning, not inverse planning over the trajectory.");
    lines.push("  See the schema-ambiguous fixtures for where the trajectory becomes load-bearing.");
  }
  return lines.join("\n");
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exitCode = 1;
});
