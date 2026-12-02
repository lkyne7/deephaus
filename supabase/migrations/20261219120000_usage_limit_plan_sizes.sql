-- Usage limits: Plus is 20x and Pro 50x Basic's monthly AI usage.
--
-- Monthly allowances move from 250 / 3,000 / 8,000 to 150 / 3,000 / 7,500
-- (kept in step with apps/web/src/lib/billing/plans.ts and
-- PLAN_USAGE_MULTIPLE in packages/shared). People see only a percent of their
-- limit, never these numbers.
--
-- Existing rows for the current month pick up the new allowance on their next
-- reservation (private.reserve_ai_credits sets it to
-- greatest(new allowance, used + reserved)), so a Basic account that already
-- used more than 150 this month stays blocked until the month resets instead of
-- violating the period check.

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
    when 'pro' then 7500
    when 'plus' then 3000
    else 150
  end;
$$;

revoke execute on function private.plan_credit_allowance(uuid) from public;
