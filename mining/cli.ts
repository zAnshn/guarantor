#!/usr/bin/env tsx
import { writeFileSync } from "node:fs";
import { createProvider, type ProviderName } from "../engine/inference";
import { siblingsToSarif } from "../engine/sarif";
import { classifyTrajectory, llmCorrectionClassifier, siblingRegressionClassifier } from "./classify";
import { mineTrajectory } from "./mine";
import { sweepFix, sweepRepo } from "./sweep";

/**
 * Two modes:
 *
 *   npm run mine -- <repoPath> [outFile] [--llm]
 *     Mine a TRAJECTORY of corrections from git history (default: cheap regex, ~0 precision on real
 *     repos — FINDINGS Update 31; --llm = the viable regex-prefilter + LLM-classifier).
 *
 *   npm run mine -- --sweep <repoPath> [--scope <subdir>] [--commit <sha>] [--llm] [outFile]
 *     DIFFERENTIAL ENFORCEMENT (FINDINGS Update 32-34): for each data-access fix commit, find the
 *     UNFIXED siblings still matching its BEFORE shape. --commit targets one fix; --scope narrows a
 *     monorepo (e.g. apps/web/src/app/api); --llm routes findings through the regression classifier.
 */
function flagValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const useLlm = process.argv.includes("--llm");
const sweep = process.argv.includes("--sweep");
const provider = () => createProvider((process.env.GUARANTOR_PROVIDER ?? "auto") as ProviderName);

// positionals = args that aren't flags or flag-values
const flagsWithValue = new Set(["--scope", "--commit", "--sarif"]);
const positionals: string[] = [];
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]!;
  if (a.startsWith("--")) {
    if (flagsWithValue.has(a)) i++; // skip its value
    continue;
  }
  positionals.push(a);
}

async function runSweep() {
  const repo = positionals[0];
  const out = positionals[1];
  if (!repo) {
    process.stderr.write("usage: npm run mine -- --sweep <repoPath> [--scope <subdir>] [--commit <sha>] [--llm] [outFile]\n");
    process.exit(1);
  }
  const scope = flagValue("--scope") ?? "";
  const commit = flagValue("--commit");
  const classify = useLlm ? siblingRegressionClassifier(provider()) : undefined;

  const results = commit
    ? await (async () => {
        const r = sweepFix(repo, commit, scope);
        if (classify) r.siblings = await filterAsync(r.siblings, classify);
        return r.siblings.length ? [r] : [];
      })()
    : await sweepRepo(repo, { scope, classify });

  const findings = results.flatMap((r) =>
    r.siblings.map((s) => ({ fixCommit: r.sha, fix: r.subject, location: s.location, table: s.table, operation: s.operation, kind: s.kind })),
  );
  const json = `${JSON.stringify({ findings }, null, 2)}\n`;
  if (out) writeFileSync(out, json);
  else process.stdout.write(json);
  const sarifPath = flagValue("--sarif");
  if (sarifPath) {
    writeFileSync(sarifPath, `${JSON.stringify(siblingsToSarif(findings), null, 2)}\n`);
    process.stderr.write(`wrote ${findings.length} finding(s) as SARIF -> ${sarifPath}\n`);
  }
  process.stderr.write(`sweep: ${findings.length} unfixed-sibling finding(s) across ${results.length} fix commit(s)${useLlm ? " (LLM-classified)" : ""}\n`);
}

async function filterAsync<T>(items: T[], pred: (t: T) => Promise<boolean>): Promise<T[]> {
  const out: T[] = [];
  for (const it of items) if (await pred(it)) out.push(it);
  return out;
}

async function runMine() {
  const repo = positionals[0];
  const out = positionals[1];
  if (!repo) {
    process.stderr.write("usage: npm run mine -- <repoPath> [outFile] [--llm]   (or --sweep, see --help)\n");
    process.exit(1);
  }
  let traj = mineTrajectory(repo, { cap: useLlm ? 400 : 12 });
  const pre = traj.corrections.length;
  if (useLlm) {
    traj = await classifyTrajectory(traj, llmCorrectionClassifier(provider()), 12);
    process.stderr.write(`classified ${pre} candidates -> ${traj.corrections.length} corrections\n`);
  }
  const json = `${JSON.stringify(traj, null, 2)}\n`;
  if (out) writeFileSync(out, json);
  else process.stdout.write(json);
  process.stderr.write(`mined ${traj.corrections.length} corrections from ${repo}\n`);
}

(sweep ? runSweep() : runMine()).catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
