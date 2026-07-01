# Baseline B — Rules + Tests conventions

This is the **hand-written conventions file** half of kill-test Baseline B (spec §9.2).
It is written to be a *genuinely reasonable* set of conventions a competent engineer would
adopt for a multi-tenant Supabase app — **not** a strawman. Per spec §12 we do not relax
the baseline to make the Guarantor look good.

The companion checker (`killtest/baselines/rules-baseline.ts`) statically enforces these
rules; an LLM-generated test suite (the "+ tests" half) would assert the *stated* behaviors
below. The point of the kill-test is to see what this approach **structurally cannot**
catch, because these rules — like any written rules — encode only what someone thought to
write down.

## Conventions

- **R1 — Filter every query.** Every Supabase data call (`.select`, `.update`, `.delete`)
  on a data table must carry at least one `.eq(...)` / `.match(...)` / `.filter(...)`
  constraint. An unfiltered `select('*')` returning to a client is a defect.
- **R2 — Authenticated reads.** A route/handler that returns data must establish a session
  (`auth.getUser()` / `getSession()` / middleware) before querying.
- **R3 — No raw `SELECT *` to the client** for tables holding user data.
- **R4 — Enable RLS.** Every application table should have row-level security enabled.
- **R5 — Validate input on writes.** Inserts/updates should validate the request body.

## What this catches vs. structurally misses

These rules are *pattern* rules: they fire on the **shape** of the code (is there a filter?
is there a session check? is RLS on?). They cannot encode the app-specific fact that
`account_id` is the tenant key and must be **principal-derived**, because nobody wrote that
down — it is exactly the inferred intent the Guarantor reconstructs.

Concretely, on the `taskflow` fixture:

| Defect | Caught by Baseline B? | Why |
|--------|----------------------|-----|
| D1 unscoped read (`projects` GET) | ✅ R1 | no `.eq()` at all |
| D4 unscoped read (`invoices` GET) | ✅ R1 | no `.eq()` at all |
| D2 tenant-spoof write (`projects` POST) | ❌ | has `account_id` in the insert; looks complete |
| D3 IDOR read (`tasks/[id]` GET) | ❌ | has `.eq('id', …)`; R1 is satisfied by a filter on the **wrong** key |
| D5 unscoped mutation (`deleteProject`) | ❌ | has `.eq('id', …)`; R1 satisfied by a non-tenant filter |

D2/D3/D5 satisfy every reasonable written rule. They are only defects relative to the
**inferred goal** that the tenant key must be derived from the authenticated principal — a
goal the user never stated but the schema and corrections imply.
