-- Monthly AI allowances move from 150 / 3,000 / 7,500 to 100 / 2,000 / 5,000
-- (2026-12-08 pricing), kept in step with apps/web/src/lib/billing/plans.ts.
-- Plus stays 20x and Pro 50x Basic, so PLAN_USAGE_MULTIPLE doesn't change.
-- Credit charges were repriced at the same time so each credit costs about
-- the same to serve; people see only a percent of their limit.
--
-- As before, rows for the current month pick up the new allowance on their
-- next reservation (private.reserve_ai_credits sets it to
-- greatest(new allowance, used + reserved)).

create or replace function private.plan_credit_allowance(target_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case coalesce((
    select ba.plan
    from public.billing_accounts ba
    where ba.user_id = target_user_id
      and ba.status in ('trialing', 'active', 'grace_period', 'billing_issue')
      and (ba.expires_at is null or ba.expires_at > now())
  ), 'basic')
    when 'pro' then 5000
    when 'plus' then 2000
    else 100
  end;
$$;

revoke execute on function private.plan_credit_allowance(uuid) from public;
