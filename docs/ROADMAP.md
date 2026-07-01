# ROADMAP — improving the method

Prioritised by a 6-lens idea panel + adversarial synthesis (code-grounded). The SPEC §2 thesis
is validated on real code (see `FINDINGS.md` Updates 6–16); these are the next method-level
improvements. Ranked best-first.

## 1. FK-indirect parent-id scoping descriptor  — `precision` · effort M · **✅ DONE (FINDINGS Update 18)**
Junction/indirect tables (`page_tags` scoped via `page_id → pages`) are a guaranteed false
positive today: `closure.ts` emits the indirect spec with the GLOBAL tenant key, and `analyze.ts`
has no `scopingMode` branch, so it faults the junction for "missing `<tenantKey>`" — a column the
table doesn't carry. The FK data already exists in the schema model and is discarded. Fix: attach
a `parentKey` descriptor to indirect specs and, in `checkTenant`, scope the junction by its parent
FK (pass when the FK is principal-scoped, flag when client-derived or unconstrained) instead of the
absent tenant key. No LLM, no cross-file resolution, recall-safe (the 3 wild defects are all on
DIRECT tables). The clean version of the reverted blanket-suppress.

## 2. Frozen, adjudicated gold corpus for the wild apps — `measurement` · effort M · **✅ DONE (FINDINGS Update 19)**
Precision swung 0.42→0.38→0.28 on the SAME findings — the variance is the LLM judge, not the
analyzer. The scored kill-test already scores against frozen `ground-truth.json` with zero LLM;
extend that to the wild apps: enumerate every `supabase.from(...)` site, pin to a git SHA, adjudicate
ONCE under a written rubric, key labels on `(file, enclosing-fn, table, kind)` so they survive line
drift. Re-running scoring then yields identical numbers — a stable ruler that de-risks every other
precision change.

**Built:** `killtest/gold.ts` + `gold-run.ts` (`npm run gold`), `real-labels/<app>/{gold.json,trajectory.json}`,
`real-labels/RUBRIC.md`. 109 findings adjudicated once (TP/FP/BORDERLINE, code quoted), frozen, pinned
to each app's SHA; the 3 verified defects hard-pinned TP. Deterministic, zero-LLM, 0 drift. Stable
number: **0.651 overall** (app-01 0.125, app-02 0.677, app-03 1.0). Next: **#3** with a measurable delta.

## 3. Finding-level LLM adjudicator (firewall-safe post-filter) — `precision` · effort M · **✅ DONE (FINDINGS Update 20)**
A post-`analyze()` stage gives the LLM only the spec-derived data + the source the static pass
already saw (`enclosingSource` + the helper bodies it gathered) and asks one calibrated question per
finding. It may only DEMOTE low-severity findings rejected at high confidence — never originate or
upgrade — and runs IDENTICALLY in goals-on/goals-off so the ablation stays honest. This is the LLM
doing the interprocedural reasoning (guards, laundered principals, FK-transitive RLS) that static
analysis here is a swamp for. Generalises the existing counterfactual from UNKNOWN-only to all
findings.

**Built:** `packs/tenant-isolation/adjudicator.ts` (`GUARANTOR_ADJUDICATE=1`), wired into `analyze()`
on BOTH ablation branches via per-finding object-identity pairing. Firewall-safe (no schema/goal/key),
DEMOTE-only ≥0.8 confidence, fails closed. **Measured on the gold corpus: 0.651 → 0.835, 24/38 FP
demoted, 0/71 TP demoted, 3/3 verified defects survive.** Residual 14 FPs are cross-function (guard in
an unseen caller). 6 tests pin the DEMOTE-only contract.

**Caller-context follow-up (#3b).** Two parts. (1) The recall-SAFE rule ("must see all call sites → keep")
was net-zero (FINDINGS Update 21) — inherently too conservative. (2) The recall-RISKY relaxation ("shown
call sites are representative → demote") + windowed truncation lifts precision 0.835→0.855 at 0 recall cost
(51 at-risk TPs all survived; a bare-param helper correctly demoted) — **shipped OPT-IN**
(`GUARANTOR_ADJUDICATE_CALLERS=1`, default off; FINDINGS Update 22), because its safety is empirical not
by-construction. The true residual FPs (intended-cross-user tables) need table-purpose semantics, which
breaks the firewall — a hard stop, not an engineering gap.

## 4. Self-consistency on inverse planning — `thesis-robustness` · effort S · **✅ DONE (FINDINGS Update 23)**
The app-18 trajectory-flip rests on a single non-deterministic sample. Sample `scopeKey` k=5
times, take the mode + an agreement fraction, and run the paired `{corrections, corrections=[]}`
experiment with a two-proportion test (9/10 vs 1/10 = real moat; 6/10 vs 5/10 = noise). Cheap
(inference is once per project) and turns the strongest-but-most-fragile claim into a measured one.

**Built:** `killtest/self-consistency.ts` (harness: paired §7 prompts + aggregate + two-proportion) +
`self-consistency-run.ts` (`npm run selfconsistency`) + 4 offline tests. Measured on docvault, k=10:
**10/10 `user_id` with corrections vs 10/10 `org_id` without — delta +1.00.** The flip is perfectly
deterministic; the strongest §2 tier is now the most-validated, not the most-fragile.

## 5. Record-replay inference cassettes + trajectory-sensitive mock — `offline/trajectory` · effort M · **✅ DONE (FINDINGS Update 24)**
The mock is trajectory-inert and `claude-cli` was 401-blocked in some hosts, so CI can't demonstrate
the moat. Capture real-LLM `GoalModel` JSON per `(fixture, corrections)` into cassettes keyed by a
prompt hash + a `replay` provider; upgrade the mock to read corrections as a labelled CI smoke test.
Makes the docvault/app-18 flip a deterministic regression test.

**Built:** `engine/inference/replay.ts` (`ReplayInferenceProvider`, keyed on `sha256(system+user)`,
fails loud on a miss) wired into `createProvider` as `provider=replay` (`GUARANTOR_CASSETTE`);
`killtest/cassettes/docvault.json` (2 real §7 responses). `killtest/cassette-replay.test.ts` (3 offline
tests) runs the WHOLE pipeline through replay: WITH corrections D2 (`api/documents/route.ts:GET`) is
flagged trajectory-dependent; WITHOUT, it vanishes and the `user_id` control is falsely flagged — the
§2 moat as a deterministic, no-network regression test. The mock-upgrade idea was superseded (replaying
REAL inference beats a hand-coded flip). The cassette is docvault-only; add app-18 if a real-app
deterministic test is wanted later.

## 6. Principal-flow witness on every finding — `value/usage` · effort S · **✅ DONE (FINDINGS Update 25)**
On a 0.3–0.4-precision corpus the binding constraint is triage cost, not catch count. The analysis
already computes the auth source, the tenant-key node + provenance, and the missing/client edge,
then discards them. Surface a `principal → … → tenant_key` trace with `file:line` and a dedup key
`(table, principal-source, missing-edge)` so a cluster of FPs from one laundering pattern collapses
to one decision.

**Built:** `FindingWitness` on every finding (`engine/types.ts`, populated in `checkTenant`, carried
through ranking + shown in the CLI as a `trace:` line) + `clusterByWitness` (`engine/witness.ts`, dedup
key `(table, value-root, edge)`). Measured: app-02 **106 findings → 39 triage clusters (2.7×)**, the
worst swarm (21 `pages` IDORs) collapsing to one decision; app-01 14→7. Pure usability — precision
byte-unchanged. 83 tests.

## 7. Two-tier verdicts: DEFINITE vs SUSPECTED — `thesis-robustness` · effort S · **✅ DONE (FINDINGS Update 26)**
The hard binary call at each ambiguity drives both FP noise and recall cliffs. Tag a finding DEFINITE
iff a provable CLIENT-derived key reaches a sink with no guard/RLS on ANY path (the app-01
shape), else SUSPECTED. Report DEFINITE as the headline recall/incremental number; SUSPECTED as a
ranked review queue.

**Built:** `VerdictTier` on the `FindingWitness` (DEFINITE = the analyzer's `clientSpoof`, SUSPECTED
= ABSENT/UNKNOWN), surfaced in the CLI headline + per finding. Measured on the gold corpus: DEFINITE
**0.778** precision (14/4, incl. 2 of 3 verified defects), SUSPECTED 0.626 (`getPage` lives here) — a
principled split, not a precision hack. 84 tests. **All 7 roadmap items now complete.**

## Considered and discarded (honest)
- **Mine the trajectory from git history / PR comments** — genuinely novel for productization, but
  orthogonal to every named gap; payoff unproven until run end-to-end.
- **Demand-driven interprocedural taint (findReferences)** — variant of the already-reverted
  call→return; likely repeats the neutral outcome on this corpus.
- **2nd correctness class (IDOR / PII-egress / state-machine)** — IDOR overlaps tenant-isolation so
  much it's "the same class relabeled"; PII-egress is the strongest generalization but effort L and
  `select('*')` is pervasive (precision risk); state-machine has no examples in the corpus.
  **→ PII-egress BUILT after the roadmap, as a focused vertical slice (FINDINGS Update 27):** a
  `packs/pii-egress/` pack + `fixtures/pii-leak` + replay cassette, on the same engine. The moat
  replicates (the explicit-column `email`/`phone` leak is goal- AND trajectory-dependent; self-consistency
  6/6 vs 0/6) — and the `select('*')` precision risk is sidestepped by treating `*` as the crude
  generic-detectable catch and reserving the goal-dependent verdict for explicit sensitive-column reads.
  Not a production PII analyzer, but the generalization THESIS is demonstrated, not asserted.
- **Mutation-seeded corpus** — classic validity gap (synthetic defects easier than wild → inflated
  recall that doesn't transfer). The frozen gold corpus (#2) is the honest alternative.
- **LLM-judge panel / kappa** — narrows the variance band but shares one model's systematic biases,
  so it doesn't fix the wrong-by-bias case (the mislabeled verified defect).
