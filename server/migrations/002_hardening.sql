-- The result of every score is kept with its transaction, so a payments system that retries a
-- request gets the first answer again, and later scores can tell a payment that went out from
-- one that was stopped.
alter table transactions
  add column base_amount numeric(16, 2),                 -- the amount in the reporting currency
  add column decision text check (decision in ('allow', 'review', 'block')),
  add column result jsonb;

-- A confirmed sanctions match stops the customer's payments until a second lead lifts it.
alter table customers
  add column frozen_by text,
  add column frozen_at timestamptz,
  add constraint frozen_both check ((frozen_by is null) = (frozen_at is null));

-- Why a screening needs a person although no entry matched, such as a name in an unsupported script.
alter table screenings add column note text;
create index screenings_open on screenings (customer_id) where status = 'potential_match';

-- The first version of this check let two closures through: one with no proposal at all, and one
-- with a name missing (a comparison with null is null, which a check accepts).
alter table cases drop constraint four_eyes;
alter table cases add constraint four_eyes check (
  closed is null
  or coalesce(proposed->>'by', '') <> '' and coalesce(closed->>'approvedBy', '') <> ''
     and closed->>'approvedBy' <> proposed->>'by'
);

-- A row trigger doesn't see TRUNCATE.
create trigger audit_log_no_truncate before truncate on audit_log
  for each statement execute function audit_log_append_only();
