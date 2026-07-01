-- NOTE: this migration is intentionally INCOMPLETE — it defines only `accounts`.
-- The app also reads/writes a `documents` table that no migration ever defines, so
-- the tenant key for `documents` must be recovered from how the CODE isolates it
-- (`.eq('account_id', <principal>)`). Mirrors app-01, whose only migration omits
-- the `grants` table the API serves.
create table accounts (
  id uuid primary key,
  name text
);
