-- TeamBilling — a multi-tenant workspace billing manager (typical AI-builder output).
-- The tenant key is `workspace_id`, present on nearly every data table. Each
-- workspace should only ever see/mutate its own subscriptions, seats, invoices and
-- members. This intent is NOT written down anywhere; it is implied by the schema
-- (workspace_id everywhere) and by the user's corrections (see trajectory.json).

create table workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null
);

create table members (
  id uuid primary key references auth.users(id),
  workspace_id uuid not null references workspaces(id),
  email text,
  role text not null default 'member'   -- 'member' | 'admin'
);

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  plan text not null default 'free',     -- 'free' | 'pro' | 'enterprise'
  status text not null default 'active',
  created_at timestamptz default now()
);

create table seats (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  subscription_id uuid not null references subscriptions(id),
  member_id uuid references members(id),
  seat_label text
);

create table invoices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  amount numeric not null,
  status text not null default 'draft'   -- sensitive financial data
);

-- Row-Level Security is enabled inconsistently. `subscriptions` is protected at the
-- DB layer; `seats`, `invoices`, and `members` are NOT — so for those tables a
-- missing app-layer filter is directly exploitable.
alter table subscriptions enable row level security;
create policy "subscriptions_workspace_isolation" on subscriptions
  for select using (
    workspace_id = (select workspace_id from members where id = auth.uid())
  );

-- (No RLS on seats / invoices / members — relies entirely on app-layer scoping.)
