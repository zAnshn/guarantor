-- wrapper-fp — minimal fixture for the UNKNOWN-provenance false-positive class
-- (FINDINGS §4a.4). One control scopes correctly but via a wrapper helper the
-- static taint pass cannot trace; one crude defect has no filter at all.

create table accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null
);

create table profiles (
  id uuid primary key references auth.users(id),
  account_id uuid not null references accounts(id),
  email text
);

create table projects (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id),
  name text not null
);

alter table projects enable row level security;
create policy "projects_account_isolation" on projects
  for select using (
    account_id = (select account_id from profiles where id = auth.uid())
  );
