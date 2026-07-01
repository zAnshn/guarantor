import "dotenv/config";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { buildProjectInputs, createProvider, runGuarantor, saveGoalModel } from "../engine/index";
import type { ProviderName } from "../engine/index";
import { runToSarif, siblingsToSarif } from "../engine/sarif";
import { sweepFix, sweepRepo } from "../mining/sweep";
import { tenantIsolationPack } from "../packs/tenant-isolation/index";
import { renderReport } from "./report";

const program = new Command();

program
  .name("guarantor")
  .description("Independent intent gate: infers latent goals and flags tenant-isolation violations.")
  .version("0.1.0");

program
  .command("analyze")
  .description("Analyze a project for tenant-isolation / data-over-exposure divergences.")
  .argument("<projectPath>", "path to the project to analyze")
  .requiredOption("-t, --trajectory <file>", "path to the trajectory JSON (user corrections)")
  .option("-p, --provider <name>", "inference provider: mock | anthropic | auto", "auto")
  .option("--json", "emit the full run as JSON instead of a report", false)
  .option("--sarif <file>", "also write findings as SARIF 2.1.0 (GitHub code-scanning) to this path")
  .option("--save-goals <file>", "write the inferred GoalModel JSON to this path")
  .action(async (projectPath: string, opts: { trajectory: string; provider: string; json: boolean; sarif?: string; saveGoals?: string }) => {
    const resolvedProject = path.resolve(projectPath);
    const inputs = await buildProjectInputs(resolvedProject, path.resolve(opts.trajectory));
    const provider = createProvider(opts.provider as ProviderName);

    const run = await runGuarantor({
      inputs,
      pack: tenantIsolationPack,
      provider,
      generatedAt: new Date().toISOString(),
    });

    if (opts.saveGoals) {
      await saveGoalModel(path.resolve(opts.saveGoals), run.goalModel);
    }
    if (opts.sarif) {
      writeFileSync(path.resolve(opts.sarif), `${JSON.stringify(runToSarif(run), null, 2)}\n`);
      process.stderr.write(`wrote ${run.divergences.length} finding(s) as SARIF -> ${opts.sarif}\n`);
    }

    if (opts.json) {
      process.stdout.write(`${JSON.stringify(run, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderReport(run, { provider: provider.id, projectPath: resolvedProject })}\n`);
    }
  });

program
  .command("sweep")
  .description("Differential enforcement: find UNFIXED siblings of your team's own data-access fixes (zero-LLM, firewall-clean).")
  .argument("<repoPath>", "path to a git repository to sweep")
  .option("--scope <subdir>", "narrow analysis to a subdir (e.g. apps/web/src/app/api)", "")
  .option("--commit <sha>", "sweep ONE fix commit instead of auto-discovering candidate fix commits")
  .option("--sarif <file>", "write findings as SARIF 2.1.0 (GitHub code-scanning)")
  .option("--json", "emit findings as JSON instead of a text summary", false)
  .option("--fail-on-findings", "exit non-zero when any unfixed sibling is found (CI gate)", false)
  .action(async (repoPath: string, opts: { scope: string; commit?: string; sarif?: string; json: boolean; failOnFindings: boolean }) => {
    const repo = path.resolve(repoPath);
    const results = opts.commit
      ? [sweepFix(repo, opts.commit, opts.scope)].filter((r) => r.siblings.length > 0)
      : await sweepRepo(repo, { scope: opts.scope });
    const findings = results.flatMap((r) =>
      r.siblings.map((s) => ({ fixCommit: r.sha, fix: r.subject, location: s.location, table: s.table, operation: s.operation, kind: s.kind })),
    );

    if (opts.sarif) {
      writeFileSync(path.resolve(opts.sarif), `${JSON.stringify(siblingsToSarif(findings), null, 2)}\n`);
      process.stderr.write(`wrote ${findings.length} finding(s) as SARIF -> ${opts.sarif}\n`);
    }
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ findings }, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderSweep(results)}\n`);
    }
    if (opts.failOnFindings && findings.length > 0) process.exitCode = 1;
  });

function renderSweep(results: Array<{ sha: string; subject: string; siblings: Array<{ location: string; table: string; operation: string }> }>): string {
  const total = results.reduce((n, r) => n + r.siblings.length, 0);
  const lines = ["Intent Guarantor — Differential Enforcement (sibling sweep)", "=".repeat(58)];
  if (total === 0) return [...lines, "No unfixed siblings found. ✓"].join("\n");
  lines.push(`${total} unfixed sibling(s) across ${results.length} fix commit(s):`, "");
  for (const r of results) {
    if (!r.siblings.length) continue;
    lines.push(`▸ fix ${r.sha}: ${r.subject}`);
    for (const s of r.siblings) lines.push(`    ${s.location}  [${s.operation} on ${s.table}]`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

program.parseAsync(process.argv).catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
