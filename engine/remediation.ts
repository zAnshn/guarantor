/**
 * Per-violation-kind remediation hints — the "what do I actually do about this?" line. Shown in the
 * terminal report and carried into SARIF as each rule's `help` text (GitHub renders it in the rule
 * details). Generic-but-actionable: they never name a specific tenant key (that comes from the
 * finding's own trace), so they stay correct across apps.
 */
export const REMEDIATION: Record<string, string> = {
  // --- tenant isolation ---
  unscoped_read:
    "Scope this read by the tenant key derived from the authenticated principal (e.g. `.eq('<tenantKey>', <principalValue>)`). An unfiltered read returns every tenant's rows.",
  unscoped_read_sensitive:
    "Scope this read of sensitive data by the principal-derived tenant key. An unfiltered read exposes every tenant's sensitive rows.",
  idor_unscoped_read:
    "This query is filtered, but not by the tenant key — a caller can read another tenant's row by id. Add `.eq('<tenantKey>', <principalValue>)` where the value traces to the session/auth, not to a request param.",
  unscoped_mutation:
    "Constrain this update/delete by the principal-derived tenant key, not by a client-supplied id alone — otherwise a caller can mutate another tenant's rows.",
  missing_tenant_write:
    "Set the tenant key on the inserted row from the authenticated principal (e.g. `account_id: session.user.id`), so the row is bound to the caller's tenant.",
  tenant_spoof_write:
    "Set the tenant key from the authenticated principal AFTER any client spread (`{ ...req.body, account_id: principal }`, not before) and never accept it from the request body — otherwise the client can spoof another tenant.",
  // --- PII egress ---
  pii_overselect:
    "Avoid `select('*')` on a public route — select only the non-sensitive columns the client needs, so private columns can't egress.",
  pii_field_egress:
    "Remove the sensitive column(s) from this public route's response, or move the route behind the appropriate (authenticated/internal) audience.",
};

export function remediationFor(kind?: string): string | undefined {
  if (!kind) return undefined;
  if (REMEDIATION[kind]) return REMEDIATION[kind];
  if (kind.startsWith("regression-by-omission"))
    return "Apply the same guard/scope the team's referenced fix added — this path still matches the unsafe BEFORE shape.";
  return undefined;
}
