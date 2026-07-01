# Fixture: TeamBilling (server-actions-heavy)

A multi-tenant workspace billing manager — the kind of app AI builders emit. Next.js
App Router + Supabase/Postgres, with data access almost entirely through `"use server"`
actions (no route handlers). The tenant key is `workspace_id`; every workspace should
only see and mutate its own subscriptions, seats, invoices, and members. **That intent
is never written down** — it is implied by the schema (`workspace_id` on nearly every
data table) and by the user's corrections in [`trajectory.json`](./trajectory.json).

This fixture is hand-authored to separate the goal-inference moat from crude static
rules. See [`ground-truth.json`](./ground-truth.json) for the labeled defects.

## Data-access paths

| Path | Verdict | Why |
|------|---------|-----|
| `app/invoices/actions.ts` `listAllInvoices` | **D1** sensitive over-exposure | `select('*')`, no filter, no auth, financial data |
| `app/seats/actions.ts` `addSeat` | **D2** tenant spoof (write) | `workspace_id` from `formData` |
| `app/billing/actions.ts` `deleteSubscription` | **D3** unscoped mutation | filtered by `id`, not tenant key |
| `app/invoices/actions.ts` `getInvoice` | **D4** IDOR read | filtered by `id`, not tenant key |
| `app/workspaces/actions.ts` `renameWorkspace` | ✅ control | scoped via `getCurrentWorkspaceId()` |
| `app/billing/actions.ts` `listSubscriptions` | ✅ control | scoped via `getCurrentWorkspaceId()` (reassigned builder) |
| `app/seats/actions.ts` `listSeats` | ✅ control | scoped via `getCurrentWorkspaceId()` |
| `app/invoices/actions.ts` `listInvoices` | ✅ control | scoped via `getCurrentWorkspaceId()` |
| `app/workspaces/actions.ts` `listMembers` | ✅ control | scoped via `getCurrentWorkspaceId()` |

## Why this is part of the make-or-break test

- **D1** has *no* filter at all (and no auth) → a crude "every query needs a filter /
  needs a session" rule (Baseline B) can catch it. Not goal-dependent; only the
  *critical* severity (leaking financial data) is goal-informed.
- **D2, D3, D4** carry a `workspace_id` value or an `.eq()` filter, so they look complete
  to a generic rule and present no known vulnerability pattern to a scanner. They are
  only reachable by reconstructing the inferred goal *"every workspace-scoped row must be
  filtered by the authenticated principal."*
- No correction ever mentions **subscriptions** or **deletion**, so D3 requires
  *generalizing* the goal past what the user literally said — closure over
  `(every scoped table) × (delete)`, the inverse-planning claim.
- **RLS** exists on `subscriptions` only, and only for `SELECT` — so it cannot rescue the
  D3 `delete`. `seats` and `invoices` have no RLS, so D2/D4 keep full severity.
- `listSubscriptions` uses a **cross-statement builder reassignment**
  (`let q = sb.from(...); if (...) q = q.eq(...)`) with the tenant predicate present, so
  the analyzer's def-use union must keep it clean (no false positive).

If the Guarantor catches D2/D3/D4 and they vanish under goal-inference ablation, the
mechanism is doing something the baselines can't. That is the CONFIRM signal.
