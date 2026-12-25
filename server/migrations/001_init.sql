-- Riskdesk schema. Money is numeric(14,2); hits and matches are jsonb because each rule
-- explains itself with its own details.

create table if not exists customers (
  id text primary key,
  name text not null,
  country char(2) not null,
  dob date,
  created_at timestamptz not null,
  risk_tier text not null check (risk_tier in ('low', 'medium', 'high')),
  pep boolean not null default false
);

create table if not exists profile_changes (
  id bigserial primary key,
  customer_id text not null references customers(id),
  kind text not null check (kind in ('password_reset', 'email_change', 'phone_change')),
  at timestamptz not null
);
create index if not exists profile_changes_customer on profile_changes (customer_id, at desc);

create table if not exists transactions (
  id text primary key,
  customer_id text not null references customers(id),
  kind text not null check (kind in ('deposit', 'withdrawal', 'transfer_out', 'transfer_in', 'card_charge')),
  amount numeric(14, 2) not null check (amount > 0),
  currency char(3) not null,
  counterparty text,
  country char(2),
  device_id text,
  ip inet,
  status text not null check (status in ('completed', 'declined')),
  created_at timestamptz not null
);
-- The three lookups behind every score: a customer's history, a device's users and a payee's payers.
create index if not exists tx_customer_time on transactions (customer_id, created_at desc);
create index if not exists tx_device on transactions (device_id, created_at) where device_id is not null;
create index if not exists tx_counterparty_time on transactions (counterparty, created_at desc) where counterparty is not null;

create table if not exists alerts (
  id text primary key,
  transaction_id text not null unique references transactions(id),
  customer_id text not null references customers(id),
  score int not null,
  decision text not null check (decision in ('review', 'block')),
  hits jsonb not null,
  status text not null check (status in ('open', 'in_case', 'closed')),
  case_id text,
  created_at timestamptz not null
);
create index if not exists alerts_queue on alerts (status, score desc, created_at desc);

create table if not exists cases (
  id text primary key,
  customer_id text not null references customers(id),
  alert_ids text[] not null,
  status text not null check (status in ('open', 'pending_approval', 'closed')),
  priority text not null,
  assignee text,
  opened_at timestamptz not null,
  due_at timestamptz not null,
  proposed jsonb,
  closed jsonb,
  notes jsonb not null default '[]',
  -- Maker-checker in the database too: whoever proposed a closure can't be the approver.
  constraint four_eyes check (closed is null or proposed is null or closed->>'approvedBy' <> proposed->>'by')
);

create table if not exists screenings (
  id text primary key,
  customer_id text not null references customers(id),
  at timestamptz not null,
  matches jsonb not null,
  status text not null check (status in ('clear', 'potential_match', 'confirmed', 'dismissed')),
  reviewed_by text
);

create table if not exists audit_log (
  seq bigint primary key,
  at timestamptz not null,
  actor text not null,
  action text not null,
  entity text not null,
  entity_id text not null,
  data jsonb not null,
  prev_hash char(64) not null,
  hash char(64) not null unique
);
create index if not exists audit_entity on audit_log (entity, entity_id, seq);

-- The log is append-only for the application role: updates and deletes are refused.
create or replace function audit_log_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log is append-only';
end $$;
drop trigger if exists audit_log_no_change on audit_log;
create trigger audit_log_no_change before update or delete on audit_log
  for each row execute function audit_log_append_only();
