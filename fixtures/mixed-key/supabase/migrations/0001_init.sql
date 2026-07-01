-- Mixed-tenant-key schema (the app-03 shape): most tables are per-user (user_id is the
-- dominant/global key), but `team_docs` is keyed by `workspace_id`. It must still be
-- recognized as tenant-scoped — by its OWN key, not the global one.
create table notes (
  id uuid primary key,
  user_id uuid not null references auth.users(id),
  body text
);
create table reminders (
  id uuid primary key,
  user_id uuid not null references auth.users(id),
  due timestamptz
);
create table team_docs (
  id uuid primary key,
  workspace_id uuid not null,
  content text
);
