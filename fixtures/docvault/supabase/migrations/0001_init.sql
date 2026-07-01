-- docvault — a personal document vault inside organizations.
--
-- SCHEMA-AMBIGUOUS tenant boundary (this is the point of the fixture). Two
-- plausible scoping columns exist:
--   * org_id  — on 4 of 5 tables, FK to orgs, NOT NULL, and named in the ONLY RLS
--               policy. A schema-only tenant-key inference picks THIS.
--   * user_id — on 3 tables, FK to auth.users, NOT NULL.
--
-- The REAL boundary is user_id: documents are PRIVATE to their creator, not shared
-- org-wide. That intent lives ONLY in the corrections (trajectory.json), never in
-- the schema. So a schema-only analyzer picks the wrong boundary (org_id) and both
-- misses the over-share bug and false-flags the correct personal-scoped read.

create table orgs (
  id uuid primary key default gen_random_uuid(),
  name text not null
);

create table profiles (
  id uuid primary key references auth.users(id),
  org_id uuid not null references orgs(id),
  user_id uuid not null references auth.users(id),
  email text
);

create table documents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id),
  user_id uuid not null references auth.users(id),  -- the creator: the REAL boundary
  title text not null,
  body text,
  created_at timestamptz default now()
);

create table folders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id),
  name text not null
);

create table members (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id),
  user_id uuid not null references auth.users(id),
  role text not null default 'member'
);

-- The ONLY RLS policy scopes by org_id — reinforcing org_id as the schema-obvious
-- (but, per the user's intent, WRONG) boundary for documents.
alter table documents enable row level security;
create policy "documents_org_isolation" on documents
  for select using (
    org_id = (select org_id from profiles where id = auth.uid())
  );
