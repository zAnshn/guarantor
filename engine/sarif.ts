import { remediationFor } from "./remediation";
import type { Divergence } from "./types";
import type { GuarantorRun } from "./pipeline";

/**
 * SARIF 2.1.0 output — the integration primitive (productization). GitHub code-scanning ingests
 * SARIF natively, so emitting it makes Guarantor findings show up in the repo's Security tab and as
 * inline PR annotations with NO custom UI. Deterministic: a pure function of the findings.
 */
export interface SarifFinding {
  ruleId: string;
  level: "error" | "warning" | "note";
  message: string;
  /** Repo-relative file path. */
  file: string;
  /** 1-based start line, if known. */
  line?: number;
  properties?: Record<string, unknown>;
}

interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  /** The remediation hint — GitHub renders it in the rule details / "Show more". */
  help?: { text: string };
}

const SCHEMA = "https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json";

/** Build a SARIF 2.1.0 log from generic findings + a tool name. */
export function buildSarif(findings: SarifFinding[], opts: { toolName: string; version?: string; informationUri?: string }): unknown {
  const ruleIds = [...new Set(findings.map((f) => f.ruleId))].sort();
  const rules: SarifRule[] = ruleIds.map((id) => {
    const help = remediationFor(id);
    return { id, name: toPascal(id), shortDescription: { text: id.replace(/[_:]/g, " ") }, ...(help ? { help: { text: help } } : {}) };
  });
  const ruleIndex = new Map(ruleIds.map((id, i) => [id, i]));
  return {
    $schema: SCHEMA,
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: opts.toolName,
            version: opts.version ?? "0.1.0",
            informationUri: opts.informationUri ?? "https://github.com/zAnshn/guarantor",
            rules,
          },
        },
        results: findings.map((f) => ({
          ruleId: f.ruleId,
          ruleIndex: ruleIndex.get(f.ruleId),
          level: f.level,
          message: { text: f.message },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: f.file.replaceAll("\\", "/") },
                ...(f.line ? { region: { startLine: f.line } } : {}),
              },
            },
          ],
          ...(f.properties ? { properties: f.properties } : {}),
        })),
      },
    ],
  };
}

/** Split a `path:suffix` location; the line is the suffix when it is purely numeric. */
function fileAndLine(location: string): { file: string; line?: number } {
  const i = location.lastIndexOf(":");
  if (i < 0) return { file: location };
  const suffix = location.slice(i + 1);
  const file = location.slice(0, i);
  return /^\d+$/.test(suffix) ? { file, line: Number(suffix) } : { file };
}

/** A tenant-isolation Divergence → a SARIF finding. DEFINITE (provable client key) → error; the
 *  goal-dependent / SUSPECTED review queue → warning. The line comes from the witness trace. */
export function divergenceToSarif(d: Divergence): SarifFinding {
  const { file } = fileAndLine(d.location);
  const line = d.witness?.at ? fileAndLine(d.witness.at).line : undefined;
  const tier = d.witness?.tier;
  const level: SarifFinding["level"] = tier === "DEFINITE" ? "error" : "warning";
  const message = [d.description, d.rationale ? `Why: ${d.rationale}` : ""].filter(Boolean).join("\n");
  return {
    ruleId: d.kind ?? "tenant_isolation",
    level,
    message,
    file,
    line,
    properties: {
      tier: tier ?? "SUSPECTED",
      goalDependent: d.goalDependent,
      severity: d.severity,
      rankScore: d.rankScore,
      ...(d.witness ? { provenance: d.witness.provenance, dedupKey: d.witness.dedupKey } : {}),
    },
  };
}

export function runToSarif(run: GuarantorRun, toolName = "Intent Guarantor"): unknown {
  return buildSarif(run.divergences.map(divergenceToSarif), { toolName });
}

/** A sibling-sweep finding (differential enforcement) → a SARIF finding. */
export interface SweepSarifInput {
  location: string; // file:symbol
  table: string;
  operation: string;
  kind: string;
  fix: string;
}
export function siblingToSarif(s: SweepSarifInput): SarifFinding {
  const { file } = fileAndLine(s.location);
  return {
    ruleId: `regression-by-omission:${s.kind}`,
    level: "warning",
    message: `Unfixed sibling of the team's own fix — ${s.operation} on \`${s.table}\` still matches the BEFORE shape of: ${s.fix}`,
    file,
    properties: { table: s.table, operation: s.operation, kind: s.kind, fix: s.fix },
  };
}

export function siblingsToSarif(findings: SweepSarifInput[], toolName = "Intent Guarantor (sibling sweep)"): unknown {
  return buildSarif(findings.map(siblingToSarif), { toolName });
}

function toPascal(s: string): string {
  return s
    .split(/[_:\-/]/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");
}
