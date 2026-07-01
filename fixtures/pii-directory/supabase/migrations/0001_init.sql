-- pii-directory — a PUBLIC business directory. The inverse of pii-leak: here email and
-- phone are INTENTIONALLY public (members list their contact info so clients can reach
-- them). A name-based PII scanner — and an inverse planner with NO trajectory — sees
-- `email`/`phone` and flags the public listing as a leak. That is a FALSE POSITIVE: the
-- corrections establish the intent (contact info is meant to be public here), which
-- suppresses the flag. This is the trajectory being load-bearing for PII in the
-- FP-prevention direction — the intent, not the column name, decides.

create table members (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,       -- intentionally PUBLIC (a business listing) — per the corrections
  phone text,                -- intentionally PUBLIC too
  ssn text,                  -- still private — never public (the corrections do NOT make this public)
  created_at timestamptz default now()
);
