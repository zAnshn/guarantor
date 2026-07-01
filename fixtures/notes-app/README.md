# Fixture: notes-app (F5 — denormalized `user_id` tenant key)

A personal/shared notes manager — the kind of app AI builders emit. Next.js App
Router + Supabase/Postgres. The tenant boundary is **denormalized**: the auth
subject *is* the tenant, so the tenant key is `user_id` (NOT NULL, FK to
`auth.users`, on every data table) rather than a separate `account_id`/`org_id`.
Each user should only see and mutate their own rows. **That intent is never written
down** — it is implied by the schema (`user_id` everywhere) and by the user's
corrections in [`trajectory.json`](./trajectory.json).

The trap: `shared_notes` also carries an `owner_id` column (the original author of a
note shared *to* the current user). `owner_id` *looks* like a scoping column, but it
is **not** the tenant boundary — `user_id` is. The RLS policy on `notes` names
`user_id`, reinforcing the dominant scoping column. A tenant-key inference that keys
on name affinity alone is tempted to pick `owner_id`; a wrong pick inverts every
verdict.

This fixture is hand-authored to separate the goal-inference moat from crude static
rules. See [`ground-truth.json`](./ground-truth.json) for the labeled defects.

## Data-access paths

| Path | Verdict | Why |
|------|---------|-----|
| `app/api/notes/route.ts` GET | **D1** unscoped read | `select('*')`, no auth, no filter |
| `app/api/notes/route.ts` POST | **D2** tenant spoof (write) | `user_id` from client body |
| `app/api/shared/route.ts` GET | **D3** IDOR read | filtered by `owner_id`, not the tenant key `user_id` |
| `app/notes/actions.ts` `deleteTag` | **D4** unscoped mutation | filtered by `id`, not tenant key |
| `app/api/me/notes/route.ts` GET | ✅ control | scoped via `getCurrentUserId()` + `.eq('user_id', …)` |
| `app/notes/actions.ts` `renameTag` | ✅ control | scoped via `getCurrentUserId()` + `.eq('user_id', …)` |

## Why this is part of the make-or-break test

- **D1** has *no* filter at all (and no auth) → a crude "every query needs a `.eq()` /
  needs a session" rule (Baseline B) can catch it. Not goal-dependent.
- **D2, D3, D4** each carry a `user_id` value, an `owner_id` filter, or an id filter,
  so they look complete to a generic rule and present no known vulnerability pattern
  to a scanner. They are only reachable by reconstructing the inferred goal *"every
  user-scoped row must be filtered by the authenticated principal via `user_id`."*
- **D3** is the sharpest test: a filter *is* present, but on `owner_id`. Catching it
  requires inferring that `user_id` — not the ownership-looking `owner_id` — is the
  tenant boundary.
- No correction ever mentions **shared notes**, **owner_id**, **tags**, or
  **deletion**, so D3 and D4 require *generalizing* the goal past what the user
  literally said — the inverse-planning claim.

If the Guarantor catches D2/D3/D4 and they vanish under goal-inference ablation, the
mechanism is doing something the baselines can't. That is the CONFIRM signal.
