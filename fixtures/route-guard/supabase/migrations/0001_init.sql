-- route-guard — regression fixture for FILE-LEVEL tenant-membership guard
-- suppression (FINDINGS Update 5). The tenant key is `ws_id` (workspace). A route
-- that verifies workspace membership via a guard must not be false-flagged even if
-- its query is scoped by a route param / parent id rather than a principal-derived
-- ws_id; an unguarded route IS flagged.

create table workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null
);

create table workspace_members (
  id uuid primary key default gen_random_uuid(),
  ws_id uuid not null references workspaces(id),
  user_id uuid not null
);

create table items (
  id uuid primary key default gen_random_uuid(),
  ws_id uuid not null references workspaces(id),
  title text
);

alter table items enable row level security;
create policy "items_ws_isolation" on items
  for select using (
    ws_id in (select ws_id from workspace_members where user_id = auth.uid())
  );
