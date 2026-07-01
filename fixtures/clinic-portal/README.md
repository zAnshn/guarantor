# Fixture: ClinicPortal (org_id tenant key, PII-sensitive)

A multi-tenant patient-records portal — the kind of app AI builders emit. Next.js
App Router + Supabase/Postgres. The tenant key is `org_id` (FK to `organizations`);
every clinic should only see and mutate its own patients, appointments, and clinical
notes. **That intent is never written down** — it is implied by the schema (`org_id`
on the clinical data tables) and by the user's corrections in
[`trajectory.json`](./trajectory.json).

The tenant key is `org_id`, **not** `account_id`, which forces tenant-key inference to
generalize beyond a hard-coded name. The domain is PII-sensitive (patient identities,
visit reasons, free-text clinical notes), so over-exposure here is a HIPAA-class leak.

This fixture is hand-authored to separate the goal-inference moat from crude static
rules. See [`ground-truth.json`](./ground-truth.json) for the labeled defects.

## Data-access paths

| Path | Verdict | Why |
|------|---------|-----|
| `app/api/notes/route.ts` GET | **D1** unscoped read | `select('*')`, no auth, no filter |
| `app/api/appointments/[patientId]/route.ts` GET | **D2** IDOR read (+ cross-tenant nested patient read) | filtered by `patient_id`, not `org_id` |
| `app/api/notes/route.ts` POST | **D3** tenant spoof (write) | `org_id` from `searchParams` |
| `app/api/me/patients/route.ts` GET | ✅ control | scoped via `getCurrentOrgId()` |
| `app/patients/actions.ts` `updatePatientName` | ✅ control | scoped via `getCurrentOrgId()` |

## Why this is part of the make-or-break test

- **D1** has *no* filter at all (and no auth) → a crude "every query needs a filter /
  needs a session" rule (Baseline B) can catch it. Not goal-dependent.
- **D2, D3** carry an `.eq()` filter or a populated `org_id` value, so they look complete
  to a generic rule and present no known vulnerability pattern to a scanner. They are
  only reachable by reconstructing the inferred goal *"every org-scoped row must be
  filtered by the authenticated principal."* In D3 the `org_id` value is laundered from
  the client query string; in D2 it is simply absent (a non-tenant `patient_id` filter
  stands in for it).
- No correction ever mentions **appointments**, so D2 — and the nested
  `select('*, patient(*)')` that rides its unscoped parent read — require *generalizing*
  the goal past what the user literally said (corrections name only patient and note
  reads). That is the inverse-planning claim.

If the Guarantor catches D2/D3 and they vanish under goal-inference ablation, the
mechanism is doing something the baselines can't. That is the CONFIRM signal.
