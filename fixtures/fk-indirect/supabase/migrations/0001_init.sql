create table workspaces ( id uuid primary key, name text );
create table documents (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id),
  title text
);
-- doc_links is a JUNCTION: no workspace_id of its own; it inherits isolation via
-- source_doc_id -> documents (which is workspace-scoped). It must be scoped by the FK,
-- never faulted for a "missing workspace_id" column it doesn't carry.
create table doc_links (
  id uuid primary key,
  source_doc_id uuid not null references documents(id),
  target text
);
