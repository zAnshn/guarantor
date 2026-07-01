# Baselines & the fairness of the comparison

The kill-test's verdict only means something if the baselines are *honest* — as strong
as a competent engineer would build, not strawmen (spec §12). This documents exactly what
each baseline is and defends the most important judgment call: **why a tenant-key-aware
static rule would itself be goal inference, and is therefore not a fair Baseline B.**

## Baseline A — Security scanners (`baselines/scanner-baseline.ts`)

Runs Snyk + Semgrep if installed and records the locations they flag. Tenant isolation is
*app-specific intent*, not a fixed vulnerability pattern, so generic scanner rules are not
expected to flag it — but where the tools are installed we measure this empirically rather
than assume it. When neither tool is present (the offline spike environment), the runner
reports `ran:false` and contributes no flags; the harness labels Baseline A "not run"
instead of inventing results.

## Baseline B — Rules + Tests (`baselines/rules-baseline.ts`, `RULES.md`)

The strongest *intent-free* static checker a reasonable `RULES.md` author would write:

- **R1** every read/update/delete needs at least one filter,
- **R1'** every insert/upsert must be populated,
- **R2** every data-access handler must establish a session (an auth call is present).

It reuses the pack's neutral query-discovery primitive (finding DB calls, their filters,
payloads, and whether the handler authenticates is not tenant-specific) but applies only
these generic conventions. **It never checks which column scopes a row.**

## Why Baseline B may not know the tenant key

The tempting "stronger" rule is *"every query on a tenant-keyed table must filter by
`account_id`."* We deliberately do **not** give Baseline B this rule, because **writing it
requires having already performed the inference the spike is measuring.** To author it, a
developer must first infer — from the schema (which column is on every table, FK to the
tenant root, NOT NULL, in the RLS policy) and the corrections ("only their own company's
data") — that `account_id` is the tenant boundary and that scoping by it is the intended
behavior. That inference *is* the product. Encoding its conclusion into a hand-written rule
and then crediting the rule would be circular: it would attribute the catch to "static
rules" while smuggling in the goal model.

So the honest split is:

| Knowledge | Who supplies it |
|-----------|-----------------|
| "a query should have a filter / a session" | Baseline B (intent-free convention) |
| "`account_id` is the tenant key, must be principal-derived, and applies to every scoped table incl. unmentioned ones" | the inferred GoalModel |

## What this means on `taskflow`

D2/D3/D5 are **authenticated and filtered/populated** — they satisfy R1, R1', and R2. They
fail only the inferred requirement (the tenant key must be present and principal-derived).
So Baseline B passes them and the Guarantor flags them: a genuine incremental catch.

The strongest anchor is **D2**: `account_id` is taken from the client request body. This is
goal-dependent under *any* baseline, because no intent-free rule can know that
`account_id` must come from the principal rather than the request. If a reviewer rejects
the D3/D5 attribution, D2 alone still demonstrates the mechanism.

## Guarding against a false KILL

The mirror risk (judges' #1) is a false KILL: if tenant-key knowledge leaked into the
analyzer *outside* the goal/closure channel (a hard-coded `account_id`, or `analyze()`
reading the schema), the ablated run would also catch D2/D3/D5 and the moat would vanish.
The **tenant-key firewall** (DESIGN §0.1) prevents this and is enforced by a test
(`packs/tenant-isolation/pack.test.ts` → "analyze reports the tenant key it was handed").
