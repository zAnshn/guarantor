import type { TenantViolationSpec } from "./types";

/**
 * Severity (DESIGN §8.1): start from the spec's goal-derived base (which already
 * encodes sensitivity), then dampen — never suppress — when an RLS isolation
 * policy covers this operation. RLS on SELECT cannot rescue a write/delete, so
 * dampening only applies where rlsOnOperation is true for that op.
 */
export function computeSeverity(spec: TenantViolationSpec): number {
  const s = spec.rlsOnOperation ? spec.severity * 0.8 : spec.severity;
  return round(s);
}

/**
 * Surprise (DESIGN §8.2): how unexpected the path is for a rational pursuer of
 * the goal. High for looks-correct-but-isn't (a filter or tenant value is present
 * but wrong) — the moat class; moderate for blatant zero-filter misses; low and
 * constant in ablated mode (no goal to be surprised against).
 */
export function computeSurprise(kind: string, ablated: boolean): number {
  if (ablated) return 0.2;
  switch (kind) {
    case "tenant_spoof_write":
    case "idor_unscoped_read":
    case "unscoped_mutation":
    case "missing_tenant_write":
      return 0.88;
    case "cross_tenant_join":
    case "indirectly_scoped_unfiltered":
      return 0.7;
    case "unscoped_read":
      return 0.4;
    case "unscoped_read_sensitive":
      return 0.45;
    case "unjustified_admin_path":
      return 0.6;
    default:
      return 0.5;
  }
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
