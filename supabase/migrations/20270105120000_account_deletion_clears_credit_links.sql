-- Deleting an account that had generated cards or extracted a file failed with
-- GENERATION_JOB_OWNER_MISSING (or the extraction job's equivalent), so the
-- request stayed pending and was retried for ever.
--
-- Deleting the auth user deletes the account's decks, credit records and sources
-- before the jobs under them. Deleting a credit record clears the link on its job
-- (ON DELETE SET NULL), and that UPDATE ran these guards while the job's source
-- was already gone, so they found no owner and refused. With the source still
-- there they put the link back instead, pointing at a record that no longer existed.
--
-- A link being cleared because its credit record is gone is now let through. The
-- foreign key means that is only ever its own doing: for any ordinary write the
-- record still exists, and the rest of each guard is unchanged.

create or replace function private.guard_generation_job_billing_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_id uuid;
  linked_transaction_id uuid;
  request_role text := private.request_database_role();
begin
  if tg_op = 'UPDATE'
    and old.credit_transaction_id is not null
    and new.credit_transaction_id is null
    and new.source_id = old.source_id
    and new.plan_priority = old.plan_priority
    and not exists (
      select 1
      from public.ai_credit_transactions tx
      where tx.id = old.credit_transaction_id
    )
  then
    return new;
  end if;

  select p.user_id
  into owner_id
  from public.sources s
  join public.projects p on p.id = s.project_id
  where s.id = new.source_id;

  if owner_id is null then
    raise exception 'GENERATION_JOB_OWNER_MISSING';
  end if;

  -- Queue priority is always database-derived. Plus is deliberately normal
  -- priority; only an active Pro account receives paid queue priority.
  new.plan_priority := private.plan_queue_priority(owner_id);

  if tg_op = 'INSERT' then
    select tx.id
    into linked_transaction_id
    from public.ai_credit_transactions tx
    where tx.user_id = owner_id
      and tx.resource_type = 'generation_job'
      and tx.resource_id = new.id
    order by tx.created_at
    limit 1;
    new.credit_transaction_id := linked_transaction_id;
  elsif new.credit_transaction_id is distinct from old.credit_transaction_id then
    if request_role <> 'service_role' then
      new.credit_transaction_id := old.credit_transaction_id;
    elsif new.credit_transaction_id is not null and not exists (
      select 1
      from public.ai_credit_transactions tx
      where tx.id = new.credit_transaction_id
        and tx.user_id = owner_id
        and tx.resource_type = 'generation_job'
        and tx.resource_id = new.id
    ) then
      raise exception 'GENERATION_JOB_CREDIT_TRANSACTION_MISMATCH';
    end if;
  end if;

  return new;
end;
$$;

create or replace function private.guard_source_extraction_job_billing_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_id uuid;
  linked_transaction_id uuid;
  request_role text := private.request_database_role();
begin
  if tg_op = 'UPDATE'
    and old.credit_transaction_id is not null
    and new.credit_transaction_id is null
    and new.source_id = old.source_id
    and new.plan_priority = old.plan_priority
    and not exists (
      select 1
      from public.ai_credit_transactions tx
      where tx.id = old.credit_transaction_id
    )
  then
    return new;
  end if;

  select p.user_id
  into owner_id
  from public.sources s
  join public.projects p on p.id = s.project_id
  where s.id = new.source_id;

  if owner_id is null then
    raise exception 'SOURCE_EXTRACTION_JOB_OWNER_MISSING';
  end if;

  new.plan_priority := private.plan_queue_priority(owner_id);

  if tg_op = 'INSERT' then
    select tx.id
    into linked_transaction_id
    from public.ai_credit_transactions tx
    where tx.user_id = owner_id
      and tx.resource_type = 'source_extraction_job'
      and tx.resource_id = new.id
    order by tx.created_at
    limit 1;
    new.credit_transaction_id := linked_transaction_id;
  elsif new.credit_transaction_id is distinct from old.credit_transaction_id then
    if request_role <> 'service_role' then
      new.credit_transaction_id := old.credit_transaction_id;
    elsif new.credit_transaction_id is not null and not exists (
      select 1
      from public.ai_credit_transactions tx
      where tx.id = new.credit_transaction_id
        and tx.user_id = owner_id
        and tx.resource_type = 'source_extraction_job'
        and tx.resource_id = new.id
    ) then
      raise exception 'SOURCE_EXTRACTION_JOB_CREDIT_TRANSACTION_MISMATCH';
    end if;
  end if;

  return new;
end;
$$;

revoke execute on function private.guard_generation_job_billing_fields() from public;
revoke execute on function private.guard_source_extraction_job_billing_fields() from public;
