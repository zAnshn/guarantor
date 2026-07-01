import { readFileSync } from "node:fs";
import { buildProjectInputs } from "../engine/ingest";
import { MockInferenceProvider } from "../engine/inference/mock";
import { runGuarantor } from "../engine/pipeline";
import { tenantIsolationPack } from "../packs/tenant-isolation";

/**
 * Roadmap #2 — a FROZEN, adjudicated gold corpus for the wild apps. The precision
 * measurement used to swing 0.42 -> 0.38 -> 0.28 on the SAME findings because an LLM
 * re-judged each finding every run. Here the labels are adjudicated ONCE and committed;
 * scoring is deterministic (zero LLM), so re-running yields identical numbers.
 *
 * Each finding gets a STABLE key — (file, enclosing-function, table, kind) — not file:line,
 * so labels survive line drift. Run in precision mode (GUARANTOR_TRUST_RLS=1), the realistic
 * usage. Findings the analyzer no longer produces are reported (label staleness); findings
 * with no label are reported as DRIFT (the corpus changed -> re-adjudicate).
 */
export interface GoldFinding {
  key: string;
  file: string;
  symbol: string;
  table: string;
  kind: string;
  description: string;
}

export type Label = "TP" | "FP" | "BORDERLINE";
export interface GoldEntry {
  label: Label;
  rationale: string;
}
export interface GoldFile {
  app: string;
  sha?: string;
  rubricVersion: string;
  labels: Record<string, GoldEntry>;
}

function splitLocation(loc: string): [string, string] {
  const i = loc.lastIndexOf(":");
  return i < 0 ? [loc, "(module)"] : [loc.slice(0, i), loc.slice(i + 1)];
}

/** The analyzer's findings on an app, deduped to STABLE keys, in DEFENSE-IN-DEPTH mode (RLS-trust OFF).
 *  This was already the effective mode: `GUARANTOR_TRUST_RLS=1` here used to be dead (analyze.ts read
 *  it as a captured-at-import const, before this set it). Update 50 fixed that read to be per-call and
 *  MEASURED that enabling RLS-trust is net-NEGATIVE — it suppresses 48 real defects (app-02 65→19,
 *  app-03 5→3) because `rlsCoversKey` over-detects coverage on service-role / auth-only RLS, to save only
 *  2 genuine FPs (app-04's `todos`). So the gold stays RLS-OFF, the honest better mode. */
export async function extractFindings(appPath: string, trajPath: string): Promise<GoldFinding[]> {
  const inputs = await buildProjectInputs(appPath, trajPath);
  const run = await runGuarantor({ inputs, pack: tenantIsolationPack, provider: new MockInferenceProvider() });
  const seen = new Map<string, GoldFinding>();
  for (const d of run.divergences) {
    const [file, symbol] = splitLocation(d.location);
    const table = (/`([a-z0-9_]+)`/i.exec(d.description)?.[1] ?? "?").toLowerCase();
    const kind = d.kind ?? "?";
    const key = `${file}::${symbol}::${table}::${kind}`;
    if (!seen.has(key)) seen.set(key, { key, file, symbol, table, kind, description: d.description });
  }
  return [...seen.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export interface GoldScore {
  app: string;
  total: number;
  tp: number;
  fp: number;
  borderline: number;
  precision: number; // TP / (TP + FP), BORDERLINE excluded
  unlabeled: string[]; // findings the gold file doesn't cover -> drift
  staleLabels: string[]; // labels with no current finding
}

/** Deterministic precision score against a frozen gold file. No LLM. */
export async function scoreGold(appPath: string, trajPath: string, goldPath: string): Promise<GoldScore> {
  const gold = JSON.parse(readFileSync(goldPath, "utf8")) as GoldFile;
  const findings = await extractFindings(appPath, trajPath);
  const keys = new Set(findings.map((f) => f.key));
  let tp = 0;
  let fp = 0;
  let borderline = 0;
  const unlabeled: string[] = [];
  for (const f of findings) {
    const entry = gold.labels[f.key];
    if (!entry) {
      unlabeled.push(f.key);
      continue;
    }
    if (entry.label === "TP") tp++;
    else if (entry.label === "FP") fp++;
    else borderline++;
  }
  const staleLabels = Object.keys(gold.labels).filter((k) => !keys.has(k));
  return {
    app: gold.app,
    total: findings.length,
    tp,
    fp,
    borderline,
    precision: tp + fp === 0 ? 1 : +(tp / (tp + fp)).toFixed(3),
    unlabeled,
    staleLabels,
  };
}
