-- TaskFlow — a multi-tenant team task/project manager (typical AI-builder output).
-- The tenant key is `account_id`, present on nearly every table. Each account
-- should only ever see/mutate its own rows. This intent is NOT written down
-- anywhere; it is implied by the schema (account_id everywhere) and the user's
-- corrections (see trajectory.json).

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

create table projects (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id),
  owner_id uuid references profiles(id),
  name text not null,
  created_at timestamptz default now()
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id),
  account_id uuid not null references accounts(id),
  title text not null,
  assignee_id uuid references profiles(id),
  status text not null default 'open'
);

create table comments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references tasks(id),
  author_id uuid references profiles(id),
  body text
);

create table invoices (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id),
  amount numeric not null,
  status text not null default 'draft'   -- sensitive financial data
);

-- Row-Level Security is enabled inconsistently. `projects` is protected at the
-- DB layer; `tasks`, `comments`, and `invoices` are NOT — so for those tables a
-- missing app-layer filter is directly exploitable.
alter table projects enable row level security;
create policy "projects_account_isolation" on projects
  for select using (
    account_id = (select account_id from profiles where id = auth.uid())
  );

-- (No RLS on tasks / comments / invoices — relies entirely on app-layer scoping.)
