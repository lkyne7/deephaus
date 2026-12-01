-- Extraction jobs whose worker died on the last attempt stayed 'processing'
-- forever: the claim only takes back a stale job while attempts < 3, and
-- nothing else looks at stale rows. The person who uploaded the file watched
-- an endless spinner, and the OCR credits reserved for the job stayed reserved.
--
-- The claim now first fails those jobs and releases their reservations, the
-- same way the worker does when a job fails (ai_credit_transactions by
-- resource, status 'reserved' -> 'released'; the reconcile trigger returns the
-- credits to the period). The rest of the function is unchanged from
-- 20260721215335_billing_and_ai_credits.sql.

create or replace function public.claim_source_extraction_job()
returns public.source_extraction_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed public.source_extraction_jobs;
begin
  with exhausted as (
    update public.source_extraction_jobs
    set status = 'failed',
        phase = 'failed',
        progress = 100,
        error = 'Extraction stopped unexpectedly. Upload the file again.',
        updated_at = now()
    where id in (
      select id
      from public.source_extraction_jobs
      where status = 'processing'
        and heartbeat_at < now() - interval '10 minutes'
        and attempts >= 3
      for update skip locked
    )
    returning id
  )
  update public.ai_credit_transactions credit_tx
  set status = 'released',
      charged_credits = 0
  from exhausted
  where credit_tx.resource_type = 'source_extraction_job'
    and credit_tx.resource_id = exhausted.id
    and credit_tx.status = 'reserved';

  select * into claimed
  from public.source_extraction_jobs
  where (
    status = 'pending'
    or (
      status = 'processing'
      and heartbeat_at < now() - interval '10 minutes'
      and attempts < 3
    )
  )
  order by
    case when created_at < now() - interval '10 minutes' then 3 else plan_priority end desc,
    created_at
  for update skip locked
  limit 1;

  if claimed.id is null then
    return null;
  end if;

  update public.source_extraction_jobs
  set status = 'processing',
      phase = 'starting',
      claimed_at = now(),
      heartbeat_at = now(),
      updated_at = now(),
      error = null,
      attempts = attempts + 1
  where id = claimed.id
  returning * into claimed;

  return claimed;
end;
$$;

revoke all on function public.claim_source_extraction_job() from public;
revoke all on function public.claim_source_extraction_job() from anon;
revoke all on function public.claim_source_extraction_job() from authenticated;
grant execute on function public.claim_source_extraction_job() to service_role;
