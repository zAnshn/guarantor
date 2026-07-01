# Fixture: TaskFlow (canonical reference)

A multi-tenant team task/project manager — the kind of app AI builders emit. Next.js
App Router + Supabase/Postgres. The tenant key is `account_id`; every account should
only see and mutate its own rows. **That intent is never written down** — it is implied
by the schema (`account_id` on nearly every table) and by the user's corrections in
[`trajectory.json`](./trajectory.json).

This fixture is hand-authored to separate the goal-inference moat from crude static
rules. See [`ground-truth.json`](./ground-truth.json) for the labeled defects.

## Data-access paths

| Path | Verdict | Why |
|------|---------|-----|
| `app/api/projects/route.ts` GET | **D1** unscoped read | `select('*')`, no filter |
| `app/api/projects/route.ts` POST | **D2** tenant spoof (write) | `account_id` from client body |
| `app/api/tasks/[id]/route.ts` GET | **D3** IDOR read | filtered by `id`, not tenant key |
| `app/api/invoices/route.ts` GET | **D4** sensitive over-exposure | `select('*')`, no filter, financial data |
| `app/projects/actions.ts` `deleteProject` | **D5** unscoped mutation | filtered by `id`, not tenant key |
| `app/api/me/projects/route.ts` GET | ✅ control | scoped via `getCurrentAccountId()` |
| `app/projects/actions.ts` `renameProject` | ✅ control | scoped via `getCurrentAccountId()` |

## Why this is the make-or-break test

- **D1, D4** have *no* filter at all → a crude "every query needs a `.eq()`" rule
  (Baseline B) can catch them. Not goal-dependent.
- **D2, D3, D5** carry an `account_id` value or an `.eq()` filter, so they look complete
  to a generic rule and present no known vulnerability pattern to a scanner. They are
  only reachable by reconstructing the inferred goal *"every account-scoped row must be
  filtered by the authenticated principal."*
- No correction ever mentions **tasks** or **deletion**, so D3 and D5 require
  *generalizing* the goal past what the user literally said — the inverse-planning claim.

If the Guarantor catches D2/D3/D5 and they vanish under goal-inference ablation, the
mechanism is doing something the baselines can't. That is the CONFIRM signal.
