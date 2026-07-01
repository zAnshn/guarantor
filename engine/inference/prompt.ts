import type { CorrectnessClass } from "../types";
import type { InferenceContext } from "./provider";

/**
 * The inverse-planning prompt (spec §7). The model is asked to INVERT observed behaviour into
 * goals — including unstated goals the schema/corrections imply — and to refuse goals it cannot
 * tie to evidence. The engine is class-agnostic, so the class-specific bits (what the goal's
 * params mean, the worked example) are looked up per correctness class; everything else is shared.
 * `tenant_isolation` renders byte-identically to the original (the #5 cassette + #4 self-consistency
 * depend on the exact prompt text).
 */
interface ClassPromptSpec {
  /** The "generalize beyond what was mentioned" worked example. */
  generalize: string;
  /** Bullet 1's tail: what params the goal must carry. */
  paramsRule: string;
  /** Bullet 2: how the corrections disambiguate which schema element the goal targets. */
  ambiguityRule: string;
  /** The "## Candidate …" section label. */
  candidateLabel: string;
  /** The params line in the output-shape example. */
  paramsShape: string;
}

const CLASS_PROMPTS: Record<CorrectnessClass, ClassPromptSpec> = {
  tenant_isolation: {
    generalize:
      "Generalize: if the corrections and schema imply 'each account only sees its own rows', that goal\napplies to EVERY tenant-scoped entity, not only the ones the user happened to mention.",
    paramsRule:
      "entities/routes it scopes to, and (when the goal is about row-level scoping) params.scopeKey:\n  the exact column rows must be filtered by to honor the goal.",
    ambiguityRule:
      "If the schema offers MORE THAN ONE plausible scoping column (e.g. org_id vs user_id), the\n  corrections decide which is the real boundary. Pick the scopeKey the corrections imply, even\n  if another column is more common in the schema. This is the whole point: the user's intent,\n  not the schema's shape, sets the boundary.",
    candidateLabel: "Candidate tenant-scoped entities",
    paramsShape: `"params": { "scopeKey": "the column rows must be filtered by to honor this goal" }`,
  },
  pii_egress: {
    generalize:
      "Generalize: if the corrections and schema imply 'fields like ssn or email are private', that goal\napplies to EVERY response that could expose those fields, not only the route the user happened to mention.",
    paramsRule:
      "entities/routes it scopes to, and (when the goal is about preventing data egress) params.sensitiveFields:\n  the exact columns that must NOT be returned in a response to an audience that should not see them.",
    ambiguityRule:
      "The schema has many columns; the corrections decide WHICH are actually sensitive — a public `name`\n  may be fine while `email`/`ssn`/`phone` are not. Pick the sensitiveFields the corrections imply: the\n  user's intent, not a column's mere presence, sets what is private.",
    candidateLabel: "Candidate data-bearing entities",
    paramsShape: `"params": { "sensitiveFields": ["the columns that must not leave the server to the wrong audience"] }`,
  },
};

export function inversePlanningSystem(cls: CorrectnessClass): string {
  const s = CLASS_PROMPTS[cls];
  return [
    "You are an independent goal-inference engine performing INVERSE PLANNING.",
    "You did NOT write the code under analysis and you will not fix it; you only reconstruct intent.",
    "",
    "Assume the user acts rationally toward goals. Given a data model and a list of corrections,",
    "infer the goals that best explain them — INCLUDING goals the user never stated explicitly but",
    "that the schema and corrections strongly imply. A correction the user ACCEPTED is positive",
    "evidence for a goal; a correction the user REJECTED is evidence AGAINST whatever it proposed",
    "(and often positive evidence for the opposite goal).",
    "",
    s.generalize,
    "",
    "Rules:",
    `- For each goal output: a statement, a probability (0..1), supporting evidence, the\n  ${s.paramsRule}`,
    `- ${s.ambiguityRule}`,
    "- Do NOT output goals you cannot tie to concrete evidence (a schema fact, a correction id, or a",
    "  code pattern). Every goal needs >=1 evidence item.",
    "- Output ONLY a single JSON object matching the GoalModel schema. No prose, no code fences.",
  ].join("\n");
}

/** Back-compat: the tenant-isolation system prompt (the original constant). */
export const INVERSE_PLANNING_SYSTEM = inversePlanningSystem("tenant_isolation");

function goalModelShape(cls: CorrectnessClass): string {
  return `{
  "goals": [
    {
      "id": "string (short slug)",
      "statement": "string",
      "class": "${cls}",
      "probability": 0.0,
      "evidence": [{ "kind": "schema" | "correction" | "code_pattern", "ref": "string", "note": "string" }],
      "scope": ["table or route names this goal applies to"],
      ${CLASS_PROMPTS[cls].paramsShape}
    }
  ]
}`;
}

export function buildInversePlanningUserPrompt(ctx: InferenceContext): string {
  const corrections = ctx.corrections
    .map((c) => {
      const verdict = c.accepted ? "ACCEPTED" : "REJECTED";
      const parts = [`- [${c.id}] (${verdict})`];
      if (c.text) parts.push(`  text: ${c.text}`);
      if (c.diff) parts.push(`  diff:\n${indent(c.diff, "    ")}`);
      return parts.join("\n");
    })
    .join("\n");

  const schema = ctx.schemaEvidence
    .map((e) => `- (${e.kind}) ${e.ref} — ${e.note}`)
    .join("\n");

  return [
    `Correctness class: ${ctx.class}`,
    "",
    "## User corrections (the trajectory)",
    corrections || "(none)",
    "",
    "## Schema-derived evidence",
    schema || "(none)",
    "",
    `## ${CLASS_PROMPTS[ctx.class].candidateLabel}`,
    ctx.candidateScopes.length ? ctx.candidateScopes.join(", ") : "(none)",
    "",
    "## Output",
    "Return one JSON object of exactly this shape (fill in real values):",
    goalModelShape(ctx.class),
  ].join("\n");
}

function indent(text: string, pad: string): string {
  return text
    .split("\n")
    .map((l) => pad + l)
    .join("\n");
}
