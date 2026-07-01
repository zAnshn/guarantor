import type { FindingWitness } from "./types";

/** Anything carrying a finding location + (optional) witness — RawDivergence or the ranked Divergence. */
type Witnessed = { location: string; kind?: string; witness?: FindingWitness };

/**
 * Roadmap #6 — collapse findings that share one laundering pattern into a single cluster, so
 * triage on a noisy corpus is per-PATTERN, not per-finding. Two findings cluster when their
 * witnesses share `(table, value-root, edge)` — e.g. 20 handlers each reading `table` scoped
 * by a wrapper-laundered `getCurrentUser()` collapse to one "is this helper principal-derived?"
 * decision instead of 20.
 */
export interface WitnessCluster {
  dedupKey: string;
  table: string;
  edge: string;
  valueRoot?: string;
  count: number;
  locations: string[];
  sample?: FindingWitness;
}

export function clusterByWitness(divergences: Witnessed[]): WitnessCluster[] {
  const map = new Map<string, WitnessCluster>();
  for (const d of divergences) {
    const w = d.witness;
    // Findings with no witness (e.g. the generic ablated path) cluster by location (no collapse).
    const key = w?.dedupKey ?? `?|?|${d.location}`;
    let c = map.get(key);
    if (!c) {
      c = { dedupKey: key, table: w?.table ?? "?", edge: w?.edge ?? d.kind ?? "?", valueRoot: w?.valueRoot, count: 0, locations: [], sample: w };
      map.set(key, c);
    }
    c.count++;
    c.locations.push(d.location);
  }
  // Largest clusters first — the biggest triage wins.
  return [...map.values()].sort((a, b) => b.count - a.count || a.dedupKey.localeCompare(b.dedupKey));
}
