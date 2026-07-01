# SPEC #1 — Intent Guarantor (Spike v0.1)

> **Read this first.** This spec describes a *spike*, not a product. Its only job is to
> kill or confirm one hypothesis. Do not build a platform, marketplace, SaaS, billing,
> auth, a UI beyond what the kill-test needs, or support for more than one correctness
> class. If you find yourself building anything not required by the Definition of Done,
> stop.

## 1. Context

A flood of non-technical people now generate software with AI builders (Lovable, Bolt,
v0, Replit, Cursor, Claude Code). They cannot read code or judge correctness. Existing
tools (Snyk, Semgrep, CodeQL) answer *"is this code insecure?"* — known vulnerability
patterns. Nobody answers *"does this app do what the user actually meant?"*. That
intent-conformance gap is the product thesis. This spike tests whether the core mechanism
behind it is real.

## 2. The hypothesis to prove (make-or-break)

Goal-inference via **inverse planning** over a user's trajectory catches intent-violations
that BOTH (a) security scanners miss (they are not vulnerabilities) AND (b) a "rules +
generated tests" baseline misses (they were never stated).

If the spike shows the mechanism only catches things a notes-file + test-generation
approach already catches, the thesis is dead. The spike exists to find divergences that
are only visible by reconstructing the user's goal, not by checking written rules.

## 3. What this is / is NOT

**IS:** an independent analyzer that, given (a) a codebase, (b) a trajectory of user
corrections, and (c) the data model, infers latent goals and flags code behavior that
contradicts them — for one correctness class.

**IS NOT:**
- Not a security/vulnerability scanner (that market is taken).
- Not an agent that writes or fixes code.
- Not a tool the coding agent calls (re-introduces circular self-verification). It is an
  independent gate that judges the output, builder-agnostic.
- Not an SDD/spec tool — the user writes no spec. Intent is inferred, not elicited.

## 4. The one correctness class: Tenant Isolation / Data Over-Exposure

Chosen because: (1) it is exactly where vibe-coded apps fail; (2) structurally detectable
via data-flow analysis; (3) Snyk/Semgrep generic rules frequently miss it because "this
data is meant to be tenant-scoped" is app-specific intent, not a fixed pattern; (4) the
goal ("each account only sees its own data") is almost never written down but strongly
implied by the schema and by corrections.

**Concrete target stack:** multi-tenant web apps in Next.js (App Router) +
Supabase/Postgres. Detect data-access paths (API routes, server actions, DB queries,
Supabase calls) that return or mutate data without scoping to the current account/tenant.

## 5. Architecture — five modules

Split **Engine** (class-agnostic) from **Pack** (class-specific). Build the engine thin;
put all tenant-specific logic in the Tenant-Isolation Pack.

1. **Trajectory Capture** — ingest, for a project: the codebase (current tree), the data
   model (Supabase schema / migrations / RLS), and a list of user corrections (NL +
   accepted/rejected diffs). For the spike these are supplied as files/JSON; no live IDE
   capture.
2. **Goal-Inference Engine (LLM-as-inverse-planner)** — call an independent strong model
   (NOT the model that wrote the code) with an explicitly inverse framing (§7). Output is
   a structured, probabilistic, evidence-linked goal model (§6), not prose.
3. **Implication Closure (Tenant-Isolation Pack)** — for each inferred isolation goal,
   expand to the concrete set of code behaviors that would violate it (every
   data-read/write path must be scoped to the current principal; admin/service paths must
   be explicitly justified; joins must not cross tenant boundaries; etc.). This expansion
   is the defensible core.
4. **Divergence / Surprise Engine** — check the codebase against the violation set using
   deterministic static data-flow analysis for the structural part (trace each
   data-access path; does it apply a tenant/owner filter derived from the authenticated
   principal?), plus a counterfactual check ("would a rational pursuer of goal G ship this
   path? if no → flag"). Rank flags by `P(goal) × severity × surprise`.
5. **Grounding/Repair Loop** — for the spike, stub this: record user confirm/deny on a
   flag and update the goal model's probabilities. No full online learning yet.

## 6. Data models

See `engine/types.ts` for the authoritative TypeScript. Summary:

- **GoalModel** (persisted, versioned JSON): `{ goals: Goal[] }`.
- **Goal**: `{ id, statement, class: "tenant_isolation", probability (0..1), evidence:
  Evidence[], scope: string[] }`.
- **Evidence**: `{ kind: "schema" | "correction" | "code_pattern", ref, note }`.
- **Trajectory** (input): `{ corrections: Correction[] }`.
- **Correction**: `{ id, text?, diff?, accepted: boolean }`.
- **Divergence** (output): `{ goalId, location, description, rankScore, detectedBy:
  "dataflow" | "counterfactual", missedBy: { securityScanner, rulesAndTests } }`.

## 7. Goal-inference prompt design (inverse framing)

> "Assume the user acts rationally toward goals. Given this data model and these
> corrections, infer the goals that best explain them — including goals the user never
> stated explicitly but that the schema/corrections imply. For each goal output a
> statement, a probability, the supporting evidence, and the entities/routes it scopes to.
> Do not output goals you cannot tie to evidence."

Output must be the structured `GoalModel` JSON. Reject/repair free-text. Use a different
provider/model than the builder under test to preserve independence.

## 8. Tech stack

- **Language:** TypeScript/Node.
- **Static analysis:** TS/JS AST (`ts-morph` / TS compiler API) to trace data-access
  paths; parse Supabase schema + RLS from migrations. May use an existing SAST engine as a
  library for the structural pass, but the goal-scoped logic lives in the Pack.
- **Inference:** one independent LLM via API (configurable provider).
- **Form:** a CLI taking a project path + trajectory file, emitting a ranked
  `Divergence[]` report.

## 9. Kill-test protocol (the actual deliverable)

1. **Corpus:** 15–20 real vibe-coded multi-tenant apps (Next.js + Supabase) with known or
   plant-able tenant-isolation issues.
2. **Two baselines to beat:**
   - **Baseline A — Security scanner:** run Snyk + Semgrep; record what they flag.
   - **Baseline B — Rules + tests:** a hand-written `RULES.md` of reasonable conventions +
     an LLM-generated test suite; record what it catches.
3. Run the Guarantor on each app.
4. **Measure:** for each true tenant-isolation/over-exposure defect, record whether it was
   caught by the Guarantor, Baseline A, Baseline B. The metric that matters is
   **incremental catches**: defects the Guarantor flags that *both* baselines miss, with
   false-positive rate.

**Decision gate (Definition of Done):**
- **CONFIRM:** the Guarantor flags real tenant-isolation defects that both baselines miss,
  on a clear majority of the corpus, at a tolerable false-positive rate — and those
  catches demonstrably depend on the inferred goal (removing goal-inference makes them
  disappear).
- **KILL:** incremental catches over Baseline B are negligible, or every catch is
  reproducible by static rules alone.

## 10. Out of scope for the spike

Marketplace; multiple correctness classes; runtime/behavioral observation; live IDE/CI
capture; PR-gate packaging; web UI/dashboard; billing/accounts; online learning in the
grounding loop; any builder integration. Add only after CONFIRM.

## 11. Repo layout

```
/engine                    # class-agnostic: ingest, goal-model types, inference client, ranking
/packs/tenant-isolation    # implication closure + dataflow checks for this class
/cli                       # entrypoint: analyze <projectPath> --trajectory <file>
/killtest                  # corpus manifest, baseline runners (snyk/semgrep, rules+tests), scoring
/fixtures                  # sample apps + trajectories for dev
```

## 12. Guardrails for the implementer

- Keep the engine thin and class-agnostic; resist hard-coding tenant logic into it.
- The defensible value is the implication-closure depth in the pack and the dependence on
  inferred goals — invest there, not in surface features.
- Do not let the inference model also be the thing that "fixes" anything — this tool only
  judges.
- Optimize the kill-test harness for an honest comparison; do not tune the Guarantor to
  pass by relaxing the baselines.
