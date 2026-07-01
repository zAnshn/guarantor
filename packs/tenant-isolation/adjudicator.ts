import { extractJsonObject } from "../../engine/inference/client";
import { ClaudeCliInferenceProvider } from "../../engine/inference/claude-cli";
import type { InferenceProvider } from "../../engine/inference/provider";
import type { RawDivergence } from "../../engine/types";

/**
 * Roadmap #3 — finding-level LLM adjudicator: a firewall-safe, DEMOTE-only post-filter.
 *
 * The static pass is a swamp for interprocedural reasoning (ownership guards the regex
 * can't name, principals laundered through var hops, FK-transitive RLS). This stage gives
 * an LLM the source the static pass already saw and asks ONE calibrated question per
 * finding: is this access actually bound to the authenticated caller? It may only DEMOTE
 * (suppress) a finding it rejects at HIGH confidence — never originate or upgrade one.
 *
 * Two invariants that keep the system honest:
 *  - FIREWALL (DESIGN §0.1): the prompt carries NO schema, NO inferred goal, NO tenant key —
 *    only the operation, table, violation kind, and the enclosing source. It reasons about
 *    caller-binding generically, so it cannot leak goal/schema knowledge into the verdict.
 *  - ABLATION HONESTY (DESIGN §0.2): because the verdict is a pure function of the per-location
 *    source (goal-agnostic), it demotes the SAME finding identically in the goals-on and
 *    goals-off runs — it cannot manufacture goal-dependence. analyze() applies it to BOTH.
 *
 * Off by default; enable with GUARANTOR_ADJUDICATE=1 (uses the same independent claude CLI
 * as inference / the counterfactual). Disabled -> returns findings unchanged.
 */
export const ADJUDICATE_ENABLED = process.env.GUARANTOR_ADJUDICATE === "1";
/**
 * Opt-in caller-context lever (roadmap #3b). When on, a flagged HELPER's call sites are gathered
 * and the model may treat them as REPRESENTATIVE — demoting if every shown call site binds the
 * value to the principal. This is empirically recall-safe on the gold corpus (0/71 TPs demoted
 * with 51 TPs at risk; precision 0.835→0.855) but trades the default's BY-CONSTRUCTION safety
 * (the "can't see all callers → keep" rule) for an empirical one, so it stays OFF by default.
 */
export const ADJUDICATE_CALLERS = process.env.GUARANTOR_ADJUDICATE_CALLERS === "1";
/** Only demote when the model is at least this confident the access is caller-bound. */
const DEMOTE_CONFIDENCE = Number(process.env.GUARANTOR_ADJUDICATE_CONF ?? "0.8");

export interface AdjudicationContext {
  table: string;
  operation: string;
  kind: string;
  /** The enclosing function's source — the only code the firewall lets the model see. */
  enclosingSource: string;
  /** Opt-in (roadmap #3b): for a flagged HELPER, the bodies of its call sites, so the model can
   *  judge whether the caller binds the bare-param tenant value to the principal. Absent by default. */
  callers?: string[];
}

export interface AdjudicationVerdict {
  callerBound: boolean;
  confidence: number;
  rationale: string;
}

let cached: InferenceProvider | undefined;
function provider(): InferenceProvider {
  return (cached ??= new ClaudeCliInferenceProvider());
}

export const ADJUDICATOR_SYSTEM = [
  "You are a SECOND-OPINION reviewer. A static analyzer flagged ONE database operation as a possible",
  "cross-tenant isolation defect (one tenant could read or modify another tenant's rows). Your ONLY job",
  "is to decide, from the code ALONE, whether the access is in fact bound to the AUTHENTICATED CALLER —",
  "in which case the flag is a false positive you should DEMOTE.",
  "",
  "Access is caller-bound if EITHER:",
  "  (a) the value that scopes the row(s) is derived from the server-side principal — a session,",
  "      auth.getUser(), req.user, or a helper/variable that ultimately reads them; OR",
  "  (b) an ownership/membership guard earlier in this function gates the operation on the caller's",
  "      identity and aborts (401/403/throw/early-return) when the target row is not the caller's.",
  "",
  "It is NOT caller-bound if the scoping value comes from client input (request body, route params,",
  "query string) with no such guard, or if nothing constrains the rows to the caller at all.",
  "Be conservative: a service-role/admin client BYPASSES row-level security, so for those only an",
  "app-layer guard counts. If you are unsure, the access is NOT safe.",
  "",
  'Output ONLY this JSON, no prose: {"callerBound": boolean, "confidence": number between 0 and 1,',
  '"rationale": string}. Set callerBound=true ONLY when you are highly confident.',
].join("\n");

/** Appended to the system prompt ONLY when call sites are supplied (the opt-in #3b lever), so the
 *  default no-caller prompt is byte-identical to the conservative v1 (DESIGN: reproducible default). */
export const ADJUDICATOR_CALLER_RULE = [
  "This flagged code is a reusable HELPER whose scoping value is a bare parameter, so its safety is",
  "decided by its CALL SITES. Treat the shown call sites as REPRESENTATIVE: if EVERY shown call site",
  "passes a principal-derived or ownership-verified value for that parameter (the caller authenticates",
  "and fetches/guards the resource before calling), then the helper IS caller-bound — DEMOTE it. Do",
  "NOT withhold demotion merely because other, unshown callers might exist. If even one shown call site",
  "passes a client-controlled/unguarded value, it is NOT caller-bound.",
].join("\n");

export function adjudicatorUser(ctx: AdjudicationContext): string {
  const parts = [
    `Flagged operation: ${ctx.operation} on \`${ctx.table}\` (violation kind: ${ctx.kind})`,
    "Enclosing function (judge from this — and the call sites below, if any):",
    "```ts",
    ctx.enclosingSource,
    "```",
  ];
  if (ctx.callers && ctx.callers.length) {
    parts.push(
      "",
      `Call sites of this helper (${ctx.callers.length} shown — treat as representative; all guarded => caller-bound):`,
      "```ts",
      ctx.callers.join("\n\n"),
      "```",
    );
  }
  return parts.join("\n");
}

async function adjudicateOne(ctx: AdjudicationContext): Promise<AdjudicationVerdict | undefined> {
  try {
    const system = ctx.callers && ctx.callers.length ? `${ADJUDICATOR_SYSTEM}\n\n${ADJUDICATOR_CALLER_RULE}` : ADJUDICATOR_SYSTEM;
    const raw = await provider().infer({
      system,
      user: adjudicatorUser(ctx),
      context: { class: "tenant_isolation", corrections: [], schemaEvidence: [], candidateScopes: [] },
    });
    const json = extractJsonObject(raw) as Partial<AdjudicationVerdict> | undefined;
    if (json && typeof json.callerBound === "boolean") {
      return {
        callerBound: json.callerBound,
        confidence: typeof json.confidence === "number" ? json.confidence : 0,
        rationale: typeof json.rationale === "string" ? json.rationale : "",
      };
    }
  } catch {
    // fail closed: keep the finding (never silently demote on error)
  }
  return undefined;
}

export interface AdjudicationResult {
  kept: RawDivergence[];
  demoted: Array<{ location: string; kind?: string; confidence: number; rationale: string }>;
}

export interface AdjudicateOptions {
  /** Default: GUARANTOR_ADJUDICATE=1. */
  enabled?: boolean;
  /** Default: GUARANTOR_ADJUDICATE_CONF or 0.8. */
  minConfidence?: number;
  /** Injectable verdict source (for tests). Default: the real claude-CLI adjudicator. */
  adjudicate?: (ctx: AdjudicationContext) => Promise<AdjudicationVerdict | undefined>;
}

/**
 * DEMOTE-only post-filter. `contextFor(finding)` yields the source the static pass saw for
 * that finding (or undefined -> the finding is kept, never demoted without evidence).
 * Returns the surviving findings; identical input -> identical filtering, so it runs the
 * same way in goals-on and goals-off. A finding is demoted ONLY when the model is
 * caller-bound AND at/above the confidence floor — never on error (fail closed = keep).
 */
export async function adjudicateFindings(
  findings: RawDivergence[],
  contextFor: (f: RawDivergence) => AdjudicationContext | undefined,
  opts: AdjudicateOptions = {},
): Promise<AdjudicationResult> {
  const enabled = opts.enabled ?? ADJUDICATE_ENABLED;
  const minConfidence = opts.minConfidence ?? DEMOTE_CONFIDENCE;
  const judge = opts.adjudicate ?? adjudicateOne;
  if (!enabled || findings.length === 0) return { kept: findings, demoted: [] };
  const kept: RawDivergence[] = [];
  const demoted: AdjudicationResult["demoted"] = [];
  for (const f of findings) {
    const ctx = contextFor(f);
    if (!ctx) {
      kept.push(f);
      continue;
    }
    const verdict = await judge(ctx);
    if (verdict && verdict.callerBound && verdict.confidence >= minConfidence) {
      demoted.push({ location: f.location, kind: f.kind, confidence: verdict.confidence, rationale: verdict.rationale });
    } else {
      kept.push(f);
    }
  }
  return { kept, demoted };
}
