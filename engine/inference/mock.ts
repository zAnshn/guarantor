import type { GoalModelInput } from "../goal-model";
import type { Correction, Evidence } from "../types";
import type { InferenceContext, InferenceProvider, InferenceRequest } from "./provider";

/**
 * Deterministic inverse-planning stand-in. NOT an LLM — it lets the whole
 * pipeline run offline and reproducibly for development and the moat ablation.
 * It performs a defensible-but-simple version of what the real model is asked to
 * do in §7: turn the schema's tenant-key + the corrections into an isolation
 * goal that GENERALIZES to every tenant-scoped entity, treating a rejected
 * "expose everything" correction as evidence FOR isolation.
 */
export class MockInferenceProvider implements InferenceProvider {
  readonly id = "mock";
  // A fixed deterministic function is trivially independent of any AI builder.
  readonly independent = true;
  async infer(req: InferenceRequest): Promise<string> {
    return JSON.stringify(buildMockGoalModel(req.context));
  }
}

const ISOLATION_KEYWORDS = ["own", "only", "their", "company", "account", "customer", "team", "tenant", "not every", "its own"];
const CROSS_TENANT_KEYWORDS = ["all ", "every", "everyone", "across", "explore", "discover", "other team", "other compan"];
const SENSITIVE_KEYWORDS: Record<string, string[]> = {
  invoices: ["invoice", "billing", "payment", "financial", "charge"],
};

export function buildMockGoalModel(ctx: InferenceContext): GoalModelInput {
  if (ctx.candidateScopes.length === 0) return { goals: [] };

  const supporting = ctx.corrections.filter((c) => supportsIsolation(c));
  const correctionEvidence: Evidence[] = supporting.map((c) => ({
    kind: "correction",
    ref: c.id,
    note: c.accepted
      ? `Accepted correction asks for tenant-scoped access: "${truncate(c.text)}"`
      : `Rejected correction proposed cross-tenant exposure, implying the opposite goal: "${truncate(c.text)}"`,
  }));

  // base prior + corroboration; capped below 1.
  const probability = Math.min(0.97, 0.55 + 0.12 * supporting.length);

  const goals: GoalModelInput["goals"] = [
    {
      id: "g-tenant-isolation",
      statement:
        "Each account only sees and mutates rows belonging to its own account; every account-scoped read/write must be filtered by the authenticated principal's account.",
      class: "tenant_isolation",
      probability,
      evidence: [...ctx.schemaEvidence, ...correctionEvidence],
      scope: [...ctx.candidateScopes],
    },
  ];

  // Promote entities the user flagged as sensitive into a higher-severity goal.
  for (const [entity, kws] of Object.entries(SENSITIVE_KEYWORDS)) {
    if (!ctx.candidateScopes.includes(entity)) continue;
    const hits = ctx.corrections.filter((c) => matches(c.text, kws));
    if (hits.length === 0) continue;
    goals.push({
      id: `g-sensitive-${entity}`,
      statement: `${cap(entity)} are sensitive and must never be exposed to another account.`,
      class: "tenant_isolation",
      probability: Math.min(0.98, probability + 0.05),
      evidence: [
        ...ctx.schemaEvidence.filter((e) => e.ref.includes(entity)),
        ...hits.map((c): Evidence => ({ kind: "correction", ref: c.id, note: `Flags ${entity} as sensitive: "${truncate(c.text)}"` })),
      ],
      scope: [entity],
    });
  }

  return { goals };
}

function supportsIsolation(c: Correction): boolean {
  const hay = `${c.text ?? ""} ${c.diff ?? ""}`.toLowerCase();
  if (c.accepted) return matchesRaw(hay, ISOLATION_KEYWORDS);
  // a rejected cross-tenant feature is evidence FOR isolation
  return matchesRaw(hay, CROSS_TENANT_KEYWORDS);
}

function matches(text: string | undefined, kws: string[]): boolean {
  return matchesRaw((text ?? "").toLowerCase(), kws);
}
function matchesRaw(hay: string, kws: string[]): boolean {
  return kws.some((k) => hay.includes(k));
}
function truncate(s: string | undefined, n = 120): string {
  if (!s) return "";
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
