-- notes-app — a personal/shared notes manager (typical AI-builder output).
-- The tenant boundary here is DENORMALIZED: the auth subject IS the tenant. There
-- is no separate `accounts` table. The tenant key is `user_id` (a uuid that
-- REFERENCES auth.users) and it is NOT NULL on every data table. Each user should
-- only ever see/mutate their own rows. This intent is NOT written down anywhere;
-- it is implied by the schema (`user_id` everywhere) and by the user's corrections
-- (see trajectory.json).
--
-- The trap: `shared_notes` ALSO carries an `owner_id` column. `owner_id` LOOKS like
-- an ownership/scoping column, but it is NOT the tenant boundary — it records who
-- originally authored a note that was shared TO the current user. The principal
-- boundary is still `user_id`. A naive reader (or a tenant-key inference that keys
-- on name affinity alone) is tempted to scope by `owner_id`; that is wrong.

create table profiles (
  id uuid primary key references auth.users(id),
  user_id uuid not null references auth.users(id),  -- denormalized tenant key == auth subject
  email text,
  display_name text
);

create table notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  title text not null,
  body text,
  created_at timestamptz default now()
);

create table shared_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),   -- the recipient: the actual tenant boundary
  owner_id uuid not null references auth.users(id),  -- CONFOUNDER: the original author, NOT the boundary
  note_id uuid not null references notes(id),
  can_edit boolean not null default false
);

create table tags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  label text not null,
  color text
);

-- Row-Level Security is enabled inconsistently. `notes` is protected at the DB
-- layer (the policy names `user_id`, reinforcing that user_id — NOT owner_id — is
-- the dominant scoping column). `shared_notes` and `tags` are NOT protected — so
-- for those tables a missing or wrong-column app-layer filter is directly
-- exploitable.
alter table notes enable row level security;
create policy "notes_user_isolation" on notes
  for select using (
    user_id = auth.uid()
  );

-- (No RLS on shared_notes / tags — relies entirely on app-layer scoping.)
