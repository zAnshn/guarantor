import type { RawDivergence } from "../../engine/types";
import { computeSurprise } from "./scoring";
import type { AccessPath } from "./types";

/**
 * The ablated, intent-free rule (DESIGN §7.2) — the honest Baseline-B proxy.
 * Column-agnostic: every read/update/delete needs SOME filter; every insert must
 * be populated. It knows nothing about the tenant key, so it fires on D1/D4 (no
 * filter) and passes D2/D3/D5 (a filter or a populated payload exists). That gap
 * is the measured moat.
 */
export function checkGeneric(path: AccessPath): RawDivergence[] {
  const empty = path.filters.length === 0;
  const noPayload = !path.payload || path.payload.length === 0;
  const fires =
    ((path.operation === "select" || path.operation === "update" || path.operation === "delete") && empty) ||
    ((path.operation === "insert" || path.operation === "upsert") && noPayload);
  if (!fires) return [];
  return [
    {
      goalId: "__generic__",
      location: path.location,
      description: `${path.operation} on \`${path.table}\` applies no filter / empty payload.`,
      detectedBy: "dataflow",
      kind: "generic_unfiltered_access",
      severity: 0.5,
      surprise: computeSurprise("generic_unfiltered_access", true),
      goalDependent: false,
    },
  ];
}
