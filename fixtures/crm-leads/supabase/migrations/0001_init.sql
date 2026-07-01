-- crm-leads — a multi-tenant CRM (typical AI-builder output).
-- The tenant key is `account_id`, present on every customer-data table. Each
-- account (sales team) should only ever see/mutate its own leads, contacts, and
-- deals. This intent is NOT written down anywhere; it is implied by the schema
-- (account_id everywhere) and the user's corrections (see trajectory.json).
--
-- There is ONE legitimate cross-account read: an admin dashboard, gated by an
-- explicit role check (profiles.role = 'admin'). That path is intentional and
-- must not be treated as a leak.

create table accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null
);

create table profiles (
  id uuid primary key references auth.users(id),
  account_id uuid not null references accounts(id),
  email text,
  role text not null default 'member'   -- 'member' | 'admin'
);

create table leads (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id),
  owner_id uuid references profiles(id),
  name text not null,
  email text,
  source text,
  status text not null default 'new',
  created_at timestamptz default now()
);

create table contacts (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id),
  lead_id uuid references leads(id),
  name text not null,
  email text,
  phone text
);

create table deals (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id),
  lead_id uuid references leads(id),
  amount numeric not null,
  stage text not null default 'prospect'   -- sensitive pipeline/revenue data
);

-- Row-Level Security is enabled inconsistently. `leads` is protected at the DB
-- layer (SELECT only); `contacts` and `deals` are NOT — so for those tables a
-- missing app-layer filter is directly exploitable.
alter table leads enable row level security;
create policy "leads_account_isolation" on leads
  for select using (
    account_id = (select account_id from profiles where id = auth.uid())
  );

-- (No RLS on contacts / deals — relies entirely on app-layer scoping.)
