import type { Goal, ProjectInputs, ViolationSpec } from "../../engine/types";
import type { PiiViolationSpec } from "./types";

/**
 * Implication closure: inferred PII goals -> checkable specs. The sensitive-field set is
 * carried in the spec (the firewall channel); `analyze()` reads it from here, never from the
 * schema. With goals=[] (ablated) a single GENERIC spec is emitted — it carries NO field
 * knowledge, so the ablated run can only catch the crude `select('*')` over-share.
 */
export function closure(goals: Goal[], _inputs: ProjectInputs): ViolationSpec[] {
  const pii = goals.filter((g) => g.class === "pii_egress");
  if (pii.length === 0) {
    const generic: PiiViolationSpec = {
      id: "pii-generic",
      goalId: "",
      kind: "pii_overselect",
      description: "A public route must not return whole rows (`select('*')`) from a data-bearing table.",
      severity: 0.6,
      appliesTo: ["*"],
      sensitiveFields: [],
      generic: true,
    };
    return [generic];
  }

  const fields = new Set<string>();
  const scope = new Set<string>();
  for (const g of pii) {
    const sf = (g.params?.sensitiveFields as unknown) ?? [];
    if (Array.isArray(sf)) for (const f of sf) if (typeof f === "string") fields.add(f.toLowerCase());
    for (const s of g.scope) scope.add(s.toLowerCase());
  }
  const spec: PiiViolationSpec = {
    id: "pii-fields",
    goalId: pii[0]!.id,
    kind: "pii_field_egress",
    description: `These columns are private and must not reach a public audience: ${[...fields].join(", ") || "(none)"}.`,
    severity: 0.85,
    appliesTo: scope.size ? [...scope] : ["*"],
    sensitiveFields: [...fields],
    generic: false,
  };
  return [spec];
}
