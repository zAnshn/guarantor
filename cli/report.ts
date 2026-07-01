import type { Divergence } from "../engine/types";
import type { GuarantorRun } from "../engine/pipeline";
import { remediationFor } from "../engine/remediation";
import { clusterByWitness } from "../engine/witness";

export interface ReportMeta {
  provider: string;
  projectPath: string;
}

/** Human-readable terminal report of a Guarantor run. */
export function renderReport(run: GuarantorRun, meta: ReportMeta): string {
  const lines: string[] = [];
  const { goalModel, divergences, ablatedDivergences } = run;

  lines.push("Intent Guarantor — Tenant Isolation");
  lines.push("===================================");
  lines.push(`project   : ${meta.projectPath}`);
  lines.push(`inference : ${meta.provider}${run.goalModel.generatedBy === "mock" ? "  (deterministic offline stand-in)" : ""}`);
  lines.push("");

  lines.push(`Inferred goals (${goalModel.goals.length})`);
  lines.push("-".repeat(40));
  for (const g of goalModel.goals) {
    lines.push(`• [${pct(g.probability)}] ${g.statement}`);
    lines.push(`    scope: ${g.scope.join(", ") || "(none)"}`);
    lines.push(`    evidence: ${g.evidence.length} item(s)`);
  }
  if (run.droppedForNoEvidence > 0) {
    lines.push(`  (${run.droppedForNoEvidence} goal(s) dropped for lacking evidence)`);
  }
  lines.push("");

  const goalDependent = divergences.filter((d) => d.goalDependent);
  const definite = divergences.filter((d) => d.witness?.tier === "DEFINITE");
  const suspected = divergences.filter((d) => d.witness?.tier !== "DEFINITE");
  lines.push(`Divergences (${divergences.length} — ${goalDependent.length} goal-dependent)`);
  lines.push(
    `  verdict tiers: ${definite.length} DEFINITE (provable client-key, headline) · ${suspected.length} SUSPECTED (review queue)`,
  );
  lines.push("-".repeat(40));
  if (divergences.length === 0) {
    lines.push("  (none)");
  }
  for (const d of divergences) {
    lines.push(renderDivergence(d));
  }
  lines.push("");

  // Roadmap #6 — triage by laundering pattern, not by finding. Only shown when it collapses.
  const clusters = clusterByWitness(divergences);
  if (clusters.length > 0 && clusters.length < divergences.length) {
    lines.push(`Triage clusters (${divergences.length} findings → ${clusters.length} decisions)`);
    lines.push("-".repeat(40));
    for (const c of clusters) {
      lines.push(`  [${c.count}×] ${c.dedupKey}${c.count > 1 ? `  — ${c.locations.length} sites, one decision` : ""}`);
    }
    lines.push("");
  }

  lines.push("Goal-inference ablation (the moat test)");
  lines.push("-".repeat(40));
  lines.push(`  with inferred goals : ${divergences.length} finding(s)`);
  lines.push(`  generic rules only  : ${ablatedDivergences.length} finding(s)`);
  lines.push(
    `  catches that DEPEND on inferred goals: ${goalDependent.length}` +
      (goalDependent.length ? ` → ${goalDependent.map((d) => d.location).join(", ")}` : ""),
  );

  return lines.join("\n");
}

function renderDivergence(d: Divergence): string {
  const tag = d.goalDependent ? "★ goal-dependent" : "  generic-detectable";
  const tier = d.witness?.tier ? `${d.witness.tier}  ` : "";
  const out = [
    `• ${tier}${d.location}  [${d.kind ?? "?"}]  rank=${d.rankScore.toFixed(3)}  ${tag}`,
    `    ${d.description}`,
    `    detectedBy=${d.detectedBy}  severity=${d.severity.toFixed(2)}  surprise=${d.surprise.toFixed(2)}`,
  ];
  if (d.witness) {
    const w = d.witness;
    out.push(`    trace: ${w.tenantKey} = ${w.valueExpr ?? "(no filter)"} [${w.provenance}] @ ${w.at}  ·  cluster: ${w.dedupKey}`);
  }
  if (d.rationale) out.push(`    why: ${d.rationale}`);
  const fix = remediationFor(d.kind);
  if (fix) out.push(`    fix: ${fix}`);
  return out.join("\n");
}

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}
