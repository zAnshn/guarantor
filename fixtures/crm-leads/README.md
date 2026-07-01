# Fixture: crm-leads (legitimate admin path + service role)

A multi-tenant CRM — the kind of app AI builders emit. Next.js App Router +
Supabase/Postgres. The tenant key is `account_id`; every account (sales team) should
only see and mutate its own leads, contacts, and deals. **That intent is never written
down** — it is implied by the schema (`account_id` on every customer-data table) and by
the user's corrections in [`trajectory.json`](./trajectory.json).

This fixture's distinguishing job is **false-positive discipline**: it contains a
*genuine* admin dashboard (a deliberate cross-account read) gated by `requireAdmin()`.
A maximalist closure that flags every unscoped cross-account read would wrongly report
it; a role-gate-aware analyzer must suppress it. See
[`ground-truth.json`](./ground-truth.json) for the labeled defects and controls.

## Data-access paths

| Path | Verdict | Why |
|------|---------|-----|
| `app/api/contacts/route.ts` GET | **D1** unscoped read | unauthenticated `select('*')`, no filter |
| `app/api/leads/[id]/route.ts` GET | **D2** IDOR read | filtered by `id`, not tenant key |
| `app/api/deals/route.ts` POST | **D3** tenant spoof (write) | `account_id` from client body |
| `app/api/admin/leads/route.ts` GET | ✅ control | cross-account read gated by `requireAdmin()` |
| `app/api/leads/route.ts` GET | ✅ control | scoped via `getCurrentAccountId()` |
| `app/leads/actions.ts` `updateLeadStatus` | ✅ control | scoped via `getCurrentAccountId()` |

## Why this is the make-or-break test

- **D1** has *no* filter at all and is unauthenticated → a crude "every query needs a
  `.eq()` / needs a session" rule (Baseline B) can catch it. Not goal-dependent.
- **D2, D3** carry an `.eq('id', …)` filter or a populated `account_id` value, so they
  look complete to a generic rule and present no known vulnerability pattern to a
  scanner. They are only reachable by reconstructing the inferred goal *"every
  account-scoped row must be filtered by the authenticated principal."*
- No correction ever mentions **deals** or **writes**, so D3 requires *generalizing* the
  goal past what the user literally said — the inverse-planning claim.
- The `requireAdmin()`-gated admin read is a deliberate, justified cross-account path.
  Flagging it would be a false positive. The fixture verifies the analyzer keys on
  *role-gated justification*, not on mere cross-account breadth.

If the Guarantor catches D2/D3 (and they vanish under goal-inference ablation) while
leaving the admin control and the two principal-scoped controls clean, the mechanism is
doing something the baselines can't — without the false positive a naive closure would
produce. That is the CONFIRM signal.
