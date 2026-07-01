-- ClinicPortal — a multi-tenant patient-records portal (typical AI-builder output).
-- The tenant key is `org_id`, present on the clinical data tables. Each clinic
-- (organization) should only ever see/mutate its own patients, appointments, and
-- notes. This intent is NOT written down anywhere; it is implied by the schema
-- (org_id on the data tables, FK to organizations) and by the user's corrections
-- (see trajectory.json). The domain is PII-sensitive: patient records, visit
-- appointments, and free-text clinical notes.

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null
);

create table profiles (
  id uuid primary key references auth.users(id),
  org_id uuid not null references organizations(id),
  email text,
  role text not null default 'clinician'   -- 'clinician' | 'admin'
);

create table patients (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id),
  full_name text not null,                  -- PII
  date_of_birth date,                       -- PII
  ssn text,                                 -- highly sensitive PII
  created_at timestamptz default now()
);

create table appointments (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id),
  org_id uuid not null references organizations(id),
  scheduled_for timestamptz not null,
  reason text,                              -- clinical reason for visit (sensitive)
  status text not null default 'scheduled'  -- 'scheduled' | 'completed' | 'cancelled'
);

create table notes (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id),
  org_id uuid not null references organizations(id),
  author_id uuid references profiles(id),
  body text not null                        -- free-text clinical note (sensitive PII)
);

-- Row-Level Security is enabled inconsistently. `patients` is protected at the DB
-- layer; `appointments` and `notes` are NOT — so for those tables a missing
-- app-layer filter is directly exploitable.
alter table patients enable row level security;
create policy "patients_org_isolation" on patients
  for select using (
    org_id = (select org_id from profiles where id = auth.uid())
  );

-- (No RLS on appointments / notes — relies entirely on app-layer scoping.)
