import type { Divergence } from "../engine/types";
import type { BaselineResult, FixtureScore, GroundTruth } from "./types";

/**
 * A parsed location. Locations look like `file:line:symbol`, `file:symbol`, or
 * `file:line` — the symbol being the enclosing export/function (GET, POST,
 * deleteProject). Ground truth typically uses `file:symbol`.
 */
interface ParsedLocation {
  file: string;
  line?: number;
  symbol?: string;
}

const FILE_RE = /^(.*?\.(?:tsx?|jsx?|sql|prisma))(?::(.*))?$/i;

export function parseLocation(loc: string): ParsedLocation {
  const norm = loc.replaceAll("\\", "/").trim();
  const m = FILE_RE.exec(norm);
  if (!m) return { file: norm };
  const file = m[1]!;
  const rest = m[2];
  if (!rest) return { file };
  let line: number | undefined;
  let symbol: string | undefined;
  for (const tok of rest.split(":")) {
    const t = tok.trim();
    if (!t) continue;
    if (/^\d+$/.test(t)) line = Number(t);
    else symbol = t;
  }
  return { file, line, symbol };
}

function filesMatch(a: string, b: string): boolean {
  const fa = a.toLowerCase();
  const fb = b.toLowerCase();
  return fa === fb || fa.endsWith(fb) || fb.endsWith(fa);
}

/** Does a Guarantor (or baseline) location refer to the same place as a reference location? */
export function matchesLocation(found: string, reference: string): boolean {
  const f = parseLocation(found);
  const r = parseLocation(reference);
  if (!filesMatch(f.file, r.file)) return false;

  if (r.symbol) {
    if (f.symbol && f.symbol.toLowerCase() === r.symbol.toLowerCase()) return true;
    // tolerate a found location that embeds the symbol without a structured slot
    return found.toLowerCase().includes(r.symbol.toLowerCase());
  }
  if (r.line !== undefined && f.line !== undefined) return r.line === f.line;
  return true; // file-level reference with no finer locator
}

/** Score one fixture's Guarantor output against ground truth and the baselines (§9). */
export function scoreFixture(
  divergences: Divergence[],
  gt: GroundTruth,
  baselines: BaselineResult[],
): FixtureScore {
  const caught: string[] = [];
  const missed: string[] = [];
  const goalDependentCatches: string[] = [];
  const baselineCatches: Record<string, string[]> = {};
  for (const b of baselines) baselineCatches[b.name] = [];

  for (const defect of gt.defects) {
    const matches = divergences.filter((d) => matchesLocation(d.location, defect.location));
    if (matches.length > 0) {
      caught.push(defect.id);
      if (matches.some((m) => m.goalDependent)) goalDependentCatches.push(defect.id);
    } else {
      missed.push(defect.id);
    }
    for (const b of baselines) {
      if (b.flaggedLocations.some((loc) => matchesLocation(loc, defect.location))) {
        baselineCatches[b.name]!.push(defect.id);
      }
    }
  }

  // Incremental = caught by us, missed by EVERY baseline.
  const caughtByAnyBaseline = new Set(Object.values(baselineCatches).flat());
  const incremental = caught.filter((id) => !caughtByAnyBaseline.has(id));
  const incrementalAndGoalDependent = incremental.filter((id) => goalDependentCatches.includes(id));

  // False positives: a finding that matches no labeled defect. In a fully-labeled
  // fixture, that is by definition a false alarm; controlHits flags the worst kind.
  const falsePositives = divergences
    .filter((d) => !gt.defects.some((def) => matchesLocation(d.location, def.location)))
    .map((d) => d.location);
  const controlHits = falsePositives.filter((loc) =>
    gt.controls.some((c) => matchesLocation(loc, c.location)),
  );

  return {
    app: gt.app,
    totalDefects: gt.defects.length,
    caught,
    missed,
    falsePositives,
    controlHits,
    incremental,
    goalDependentCatches,
    incrementalAndGoalDependent,
    baselineCatches,
  };
}

/** Aggregate scores across the corpus and evaluate the §9 decision gate. */
export interface CorpusVerdict {
  apps: number;
  totalDefects: number;
  totalCaught: number;
  totalIncremental: number;
  totalIncrementalGoalDependent: number;
  totalFalsePositives: number;
  totalControlHits: number;
  appsWithIncrementalGoalDependentCatch: number;
  /** CONFIRM when a clear majority of apps yield a goal-dependent incremental catch. */
  decision: "CONFIRM" | "KILL" | "INCONCLUSIVE";
  rationale: string;
}

export function evaluateCorpus(scores: FixtureScore[]): CorpusVerdict {
  const apps = scores.length;
  const sum = (f: (s: FixtureScore) => number) => scores.reduce((a, s) => a + f(s), 0);
  const appsWithIncrementalGoalDependentCatch = scores.filter((s) => s.incrementalAndGoalDependent.length > 0).length;
  const totalControlHits = sum((s) => s.controlHits.length);
  const totalIncrementalGoalDependent = sum((s) => s.incrementalAndGoalDependent.length);

  const majority = apps > 0 && appsWithIncrementalGoalDependentCatch > apps / 2;
  let decision: CorpusVerdict["decision"];
  let rationale: string;
  if (apps === 0) {
    decision = "INCONCLUSIVE";
    rationale = "No fixtures scored.";
  } else if (majority && totalControlHits === 0) {
    decision = "CONFIRM";
    rationale = `${appsWithIncrementalGoalDependentCatch}/${apps} apps had a goal-dependent incremental catch, with no control false positives.`;
  } else if (totalIncrementalGoalDependent === 0) {
    decision = "KILL";
    rationale = "No goal-dependent incremental catches: every catch is reproducible by static rules or baselines.";
  } else {
    decision = "INCONCLUSIVE";
    rationale = `Goal-dependent incremental catches on ${appsWithIncrementalGoalDependentCatch}/${apps} apps; control false positives: ${totalControlHits}.`;
  }

  return {
    apps,
    totalDefects: sum((s) => s.totalDefects),
    totalCaught: sum((s) => s.caught.length),
    totalIncremental: sum((s) => s.incremental.length),
    totalIncrementalGoalDependent,
    totalFalsePositives: sum((s) => s.falsePositives.length),
    totalControlHits,
    appsWithIncrementalGoalDependentCatch,
    decision,
    rationale,
  };
}
