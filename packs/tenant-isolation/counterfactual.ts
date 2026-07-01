import { extractJsonObject } from "../../engine/inference/client";
import { ClaudeCliInferenceProvider } from "../../engine/inference/claude-cli";
import type { InferenceProvider } from "../../engine/inference/provider";

export interface CounterfactualVerdict {
  principalDerived: boolean;
  wouldShip: boolean;
  rationale: string;
}

export interface CounterfactualInput {
  goalStatement: string;
  tenantKey: string;
  table: string;
  operation: string;
  /** Source text of the expression scoping the tenant key. */
  valueExpr: string;
  /** The enclosing function's source, so the model can trace the value. */
  enclosingSource: string;
}

/**
 * LLM counterfactual tie-breaker (DESIGN §6): invoked ONLY on ambiguous residue —
 * a tenant-key value the static taint pass could not classify (UNKNOWN), typically
 * a one-hop wrapper helper or an object-bundled value. It can confirm/deny a
 * deterministically-enumerated candidate; it never originates a finding.
 *
 * Enabled with GUARANTOR_COUNTERFACTUAL=1 (uses the same independent claude CLI as
 * inference). When disabled it returns undefined and analyze() FAILS OPEN on
 * UNKNOWN (never auto-flags) — the conservative default the design mandates.
 */
export const COUNTERFACTUAL_ENABLED = process.env.GUARANTOR_COUNTERFACTUAL === "1";

let cached: InferenceProvider | undefined;
function provider(): InferenceProvider {
  return (cached ??= new ClaudeCliInferenceProvider());
}

const SYSTEM = [
  "You adjudicate ONE multi-tenant data-access path whose tenant-scoping value could not be traced statically.",
  "Decide, from the code, whether the value used to scope the tenant key is derived from the AUTHENTICATED PRINCIPAL",
  "(a server-side session / auth.getUser() / a helper that resolves it) or from CLIENT-CONTROLLED input (request body,",
  "route params, query string, form data). A value laundered through a helper that ultimately reads the session is",
  "principal-derived. A value that ultimately reads the request is client-derived.",
  "",
  'Output ONLY this JSON, no prose: {"principalDerived": boolean, "wouldShip": boolean, "rationale": string}.',
  "wouldShip = would a careful engineer pursuing the stated goal ship this exact path.",
].join("\n");

export async function counterfactual(input: CounterfactualInput): Promise<CounterfactualVerdict | undefined> {
  if (!COUNTERFACTUAL_ENABLED) return undefined;
  const user = [
    `Goal: ${input.goalStatement}`,
    `Tenant key: ${input.tenantKey}   (${input.operation} on ${input.table})`,
    `Value scoping the tenant key: ${input.valueExpr}`,
    "Enclosing function:",
    "```ts",
    input.enclosingSource,
    "```",
  ].join("\n");
  try {
    const raw = await provider().infer({
      system: SYSTEM,
      user,
      context: { class: "tenant_isolation", corrections: [], schemaEvidence: [], candidateScopes: [] },
    });
    const json = extractJsonObject(raw) as Partial<CounterfactualVerdict> | undefined;
    if (json && typeof json.principalDerived === "boolean") {
      return {
        principalDerived: json.principalDerived,
        wouldShip: typeof json.wouldShip === "boolean" ? json.wouldShip : json.principalDerived,
        rationale: typeof json.rationale === "string" ? json.rationale : "",
      };
    }
  } catch {
    // fail open
  }
  return undefined;
}
