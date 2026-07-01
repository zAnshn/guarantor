create table accounts (
  id uuid primary key,
  name text
);

create table documents (
  id uuid primary key,
  account_id uuid not null references accounts(id),
  title text,
  body text
);
