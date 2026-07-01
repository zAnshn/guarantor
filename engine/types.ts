/**
 * Shared data-model contract for the Intent Guarantor spike.
 *
 * The split that matters: the *Engine* is class-agnostic (it knows nothing about
 * tenant isolation); a *Pack* implements one correctness class. These types are
 * the seam between them. Spec §6 defines GoalModel / Trajectory / Divergence; we
 * keep those shapes intact and add a few clearly-marked instrumentation fields the
 * kill-test and the goal-dependence ablation need.
 */

// ---------------------------------------------------------------------------
// Correctness class
// ---------------------------------------------------------------------------

/** The spike supports exactly one class. The engine treats this as opaque. */
export type CorrectnessClass = "tenant_isolation" | "pii_egress";

// ---------------------------------------------------------------------------
// Goal model (spec §6) — the output of inverse planning
// ---------------------------------------------------------------------------

export type EvidenceKind = "schema" | "correction" | "code_pattern";

export interface Evidence {
  kind: EvidenceKind;
  /** file:line, table name, or correction id — must point at something concrete. */
  ref: string;
  note: string;
}

export interface Goal {
  id: string;
  /** e.g. "Each account only sees rows it owns". */
  statement: string;
  class: CorrectnessClass;
  /** 0..1 — how strongly the evidence supports this being a real goal. */
  probability: number;
  /** What supports this inference. A goal with no evidence is rejected. */
  evidence: Evidence[];
  /** Tables / entities / routes the goal scopes to. */
  scope: string[];
  /**
   * Optional class-specific structured parameters the inference may attach —
   * opaque to the engine. The tenant-isolation pack reads `params.scopeKey`: the
   * boundary column the goal is scoped by. This is the channel through which
   * inverse planning (not the schema) can determine the tenant boundary when the
   * schema alone is ambiguous (e.g. user_id vs org_id) — the SPEC §2 mechanism.
   */
  params?: Record<string, unknown>;
}

export interface GoalModel {
  /** Persisted, versioned JSON (spec §6). */
  version: number;
  /** Provider/model id that produced this model — for independence auditing (§7). */
  generatedBy: string;
  /** ISO timestamp, stamped by the caller (kept out of pure inference for determinism). */
  generatedAt?: string;
  goals: Goal[];
}

// ---------------------------------------------------------------------------
// Trajectory (spec §6) — the analyzer input
// ---------------------------------------------------------------------------

export interface Correction {
  id: string;
  /** Natural-language correction, if any. */
  text?: string;
  /** Accepted or rejected diff, if any. */
  diff?: string;
  accepted: boolean;
}

export interface Trajectory {
  corrections: Correction[];
}

// ---------------------------------------------------------------------------
// Divergence (spec §6) — the analyzer output
// ---------------------------------------------------------------------------

export type DetectedBy = "dataflow" | "counterfactual";

/** Which baselines failed to flag this — filled by the kill-test harness (§9). */
export interface MissedBy {
  /** Baseline A: Snyk + Semgrep. */
  securityScanner: boolean;
  /** Baseline B: hand-written RULES.md + LLM-generated tests. */
  rulesAndTests: boolean;
}

export interface Divergence {
  goalId: string;
  /** file:line / route. */
  location: string;
  /** Plain-language, e.g. "Admin endpoint /api/orders returns all orders across accounts". */
  description: string;
  /** P(goal) × severity × surprise. */
  rankScore: number;
  detectedBy: DetectedBy;
  missedBy: MissedBy;

  // --- spike instrumentation (beyond §6) ---
  /** Class-specific violation kind, for reporting and ground-truth matching. */
  kind?: string;
  /** 0..1 — class-specific severity if the violation is real. */
  severity: number;
  /** 0..1 — how unexpected this is for a rational pursuer of the goal. */
  surprise: number;
  /**
   * The moat flag. True when this divergence is only visible because of an
   * *inferred* goal — i.e. it disappears when goal-inference is ablated and the
   * analyzer falls back to generic static rules. The kill-test's CONFIRM gate
   * depends on these.
   */
  goalDependent: boolean;
  /** Why a rational pursuer of the goal would not ship this path (counterfactual). */
  rationale?: string;
  /** Principal-flow trace + dedup key (roadmap #6) — carried through from the raw finding. */
  witness?: FindingWitness;
}

// ---------------------------------------------------------------------------
// Pack contract — the seam between the class-agnostic engine and a class pack
// ---------------------------------------------------------------------------

/**
 * A concrete, checkable consequence of a goal: "behavior X would violate goal G".
 * Implication closure (spec §5.3) turns each inferred goal into a set of these.
 */
export interface ViolationSpec {
  id: string;
  goalId: string;
  /** Class-specific kind, e.g. "unscoped_read", "cross_tenant_join", "unjustified_admin_path". */
  kind: string;
  /** "Every read of `orders` must be filtered by the authenticated principal". */
  description: string;
  /** Baseline severity (0..1) if this spec is violated. */
  severity: number;
  /** Entities / tables / routes the spec applies to. */
  appliesTo: string[];
}

/**
 * Raw analyzer finding before the engine ranks it and the kill-test fills missedBy.
 * Packs emit these; the engine derives rankScore and the final Divergence.
 */
/**
 * Roadmap #6 — the principal-flow trace the analysis already computed (and used to discard):
 * the tenant-key value that scoped (or failed to scope) the access, its provenance, the
 * missing/client edge, and the source location. `dedupKey` clusters findings that share one
 * (table, value-root, edge) pattern, so a swarm of false positives from a single laundering
 * pattern (e.g. the same wrapper-helper across 20 handlers) collapses to ONE triage decision.
 */
/**
 * Verdict tier (roadmap #7). DEFINITE: a provably CLIENT-derived tenant key reaches the sink
 * with no guard/RLS on this path (the app-01 `grants` shape) — bombproof, the headline
 * number. SUSPECTED: a missing or untraceable scope (ABSENT/UNKNOWN) — a real candidate, but a
 * static tool can't PROVE it isn't guarded interprocedurally, so it's a ranked review queue.
 */
export type VerdictTier = "DEFINITE" | "SUSPECTED";

export interface FindingWitness {
  table: string;
  tenantKey: string;
  /** The expression that scoped the tenant key (undefined -> no filter at all). */
  valueExpr?: string;
  /** Root identifier of valueExpr (`body` for `body.userId`) — the de-facto principal source. */
  valueRoot?: string;
  /** PRINCIPAL_DERIVED | CLIENT_DERIVED | ABSENT | UNKNOWN (class-specific string). */
  provenance?: string;
  /** What's wrong: the violation kind (the "missing/client edge"). */
  edge: string;
  /** DEFINITE (client key provably reaches the sink unguarded) vs SUSPECTED (missing/untraceable). */
  tier: VerdictTier;
  /** file:line of the tenant-key value (or the access path). */
  at?: string;
  /** (table, value-root, edge) — findings sharing this are one laundering pattern. */
  dedupKey: string;
}

export interface RawDivergence {
  goalId: string;
  location: string;
  description: string;
  detectedBy: DetectedBy;
  /** Class-specific violation kind (e.g. "idor_unscoped_read"). */
  kind?: string;
  severity: number;
  surprise: number;
  goalDependent: boolean;
  rationale?: string;
  /** Principal-flow trace + dedup key (roadmap #6). */
  witness?: FindingWitness;
}

/** A schema source file (migration, schema.sql, RLS policy) ingested by the engine. */
export interface SchemaSource {
  path: string;
  content: string;
}

/** Everything the engine ingests for a project and hands to inference + the pack. */
export interface ProjectInputs {
  projectPath: string;
  trajectory: Trajectory;
  schemaSources: SchemaSource[];
}

/**
 * One correctness class, implemented as a self-contained pack. The engine drives
 * it but knows nothing about its internals.
 */
export interface CorrectnessPack {
  readonly class: CorrectnessClass;

  /**
   * Class-specific evidence drawn from the schema, fed into the inference prompt so
   * inverse planning can tie goals to concrete tables/columns/policies.
   */
  schemaEvidence(inputs: ProjectInputs): Evidence[];

  /**
   * Candidate scope entities (tables/routes) to seed inverse planning. The pack —
   * not the engine — decides what looks tenant-scoped, keeping the engine
   * class-agnostic.
   */
  scopeHints(inputs: ProjectInputs): string[];

  /** Implication closure: inferred goals → concrete checkable violation specs. */
  closure(goals: Goal[], inputs: ProjectInputs): ViolationSpec[];

  /**
   * Static analysis of the codebase against the violation specs. When `goals` is
   * empty the pack must run in *ablated* mode (generic rules only, no inferred
   * intent) — this is how the kill-test isolates the goal-inference moat.
   *
   * May be async: packs that consult an LLM counterfactual on ambiguous residue
   * return a Promise. The engine always awaits the result.
   */
  analyze(specs: ViolationSpec[], goals: Goal[], inputs: ProjectInputs): RawDivergence[] | Promise<RawDivergence[]>;
}
