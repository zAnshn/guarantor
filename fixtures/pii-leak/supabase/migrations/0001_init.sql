-- pii-leak — a user directory. The PII-egress analog of docvault.
--
-- The schema lists many columns on `users`; NOTHING in the schema says which are
-- private. A column's mere presence is not intent. The REAL sensitivity set —
-- email, phone, ssn must never reach a PUBLIC audience — lives ONLY in the
-- corrections (trajectory.json). So a schema-only / "select('*') is bad" baseline
-- catches the crude over-select but MISSES a public route that explicitly selects
-- `email`/`phone`, and would have no basis to treat the admin route differently.

create table users (
  id uuid primary key default gen_random_uuid(),
  name text not null,        -- public
  email text not null,       -- private (corrections) — but the NAME reveals it (a regex scanner catches it)
  phone text,                -- private (corrections) — name reveals it too
  ssn text,                  -- private (corrections) — name reveals it too
  bio text,                  -- public
  case_notes text,           -- private (corrections ONLY) — the NAME reveals nothing; a name-based PII
                             -- scanner never flags it. Sensitivity lives purely in the trajectory.
  created_at timestamptz default now()
);
