-- The admin page's list of accounts, with filters, sorting and paging.
--
-- It replaces admin_search_users on the page; that function stays, because
-- deleting an account still looks the account up with it.
--
-- `plan` is the plan the account has now: a lapsed Pro account is Basic, as
-- everywhere else in the app (lib/billing/access.ts has the same rule).
-- `last_active_at` is the latest of the last sign-in, the last review and the
-- last AI request. A sign-in alone says little: the apps stay signed in.
--
-- Service role only: it reads auth.users.

create or replace function public.admin_list_users(
  p_query text default '',
  p_plan text default 'all',
  p_subscription text default 'all',
  p_activity text default 'all',
  p_joined_days integer default null,
  p_account text default 'all',
  p_sort text default 'newest',
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  id uuid,
  email text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  last_studied_at timestamptz,
  last_active_at timestamptz,
  username text,
  full_name text,
  avatar_url text,
  university_name text,
  university_verified boolean,
  plan text,
  billing_status text,
  will_renew boolean,
  is_admin boolean,
  deletion_status text,
  review_count bigint,
  deck_count bigint,
  published_count bigint,
  total_count bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with q as (
    select lower(trim(coalesce(p_query, ''))) as needle
  ),
  accounts as (
    select u.id,
           u.email::text as email,
           u.created_at,
           u.last_sign_in_at,
           studied.at as last_studied_at,
           greatest(u.last_sign_in_at, studied.at, asked.at) as last_active_at,
           p.username,
           p.full_name,
           p.avatar_url,
           p.university_name,
           p.university_email_verified_at is not null as university_verified,
           case when paid.now then b.plan else 'basic' end as plan,
           case
             when b.user_id is null then 'inactive'
             when b.expires_at <= now() then 'expired'
             else b.status
           end as billing_status,
           paid.now and b.will_renew as will_renew,
           paid.now as is_paid,
           exists (select 1 from public.staff_roles s where s.user_id = u.id) as is_admin,
           d.status as deletion_status,
           coalesce(st.review_log_count, 0)::bigint as review_count,
           (select count(*) from public.projects pr where pr.user_id = u.id) as deck_count,
           (select count(*) from public.deck_publications dp where dp.publisher_id = u.id) as published_count
      from auth.users u
      cross join q
      left join public.user_profiles p on p.user_id = u.id
      left join public.billing_accounts b on b.user_id = u.id
      left join public.account_deletion_requests d on d.user_id = u.id
      left join public.user_stats st on st.user_id = u.id
      cross join lateral (
        select coalesce(
          b.plan in ('plus', 'pro')
            and b.status in ('trialing', 'active', 'grace_period', 'billing_issue')
            and (b.expires_at is null or b.expires_at > now()),
          false
        ) as now
      ) paid
      left join lateral (
        -- A phone with its clock ahead can't make an account active tomorrow.
        select least(r.review, now()) as at
          from public.review_logs r
         where r.user_id = u.id and not r.undone
         order by r.review desc
         limit 1
      ) studied on true
      left join lateral (
        select t.created_at as at
          from public.ai_credit_transactions t
         where t.user_id = u.id
         order by t.created_at desc
         limit 1
      ) asked on true
     where (p_joined_days is null or u.created_at >= now() - make_interval(days => p_joined_days))
       and (
         q.needle = ''
         or position(q.needle in lower(coalesce(u.email, ''))) > 0
         or position(q.needle in lower(coalesce(p.username, ''))) > 0
         or position(q.needle in lower(coalesce(p.full_name, ''))) > 0
         or u.id::text = q.needle
       )
  )
  select a.id, a.email, a.created_at, a.last_sign_in_at, a.last_studied_at, a.last_active_at,
         a.username, a.full_name, a.avatar_url, a.university_name, a.university_verified,
         a.plan, a.billing_status, a.will_renew, a.is_admin, a.deletion_status,
         a.review_count, a.deck_count, a.published_count,
         count(*) over () as total_count
    from accounts a
   where (coalesce(p_plan, 'all') = 'all' or a.plan = p_plan)
     and case coalesce(p_subscription, 'all')
           when 'all' then true
           when 'renews' then a.is_paid and a.will_renew
           when 'ends' then a.is_paid and not a.will_renew
           when 'trial' then a.is_paid and a.billing_status = 'trialing'
           when 'payment' then a.is_paid and a.billing_status in ('grace_period', 'billing_issue')
           when 'lapsed' then a.billing_status = 'expired'
           else false
         end
     and case coalesce(p_activity, 'all')
           when 'all' then true
           when 'day' then a.last_active_at >= now() - interval '1 day'
           when 'week' then a.last_active_at >= now() - interval '7 days'
           when 'month' then a.last_active_at >= now() - interval '30 days'
           when 'quiet' then a.last_active_at is null or a.last_active_at < now() - interval '30 days'
           when 'never_studied' then a.last_studied_at is null
           else false
         end
     and case coalesce(p_account, 'all')
           when 'all' then true
           when 'admin' then a.is_admin
           when 'publisher' then a.published_count > 0
           when 'university' then a.university_verified
           when 'deleting' then a.deletion_status in ('pending', 'processing')
           else false
         end
   order by
     case when p_sort = 'active' then a.last_active_at end desc nulls last,
     case when p_sort = 'reviews' then a.review_count end desc nulls last,
     case when p_sort = 'oldest' then a.created_at end asc nulls last,
     a.created_at desc,
     a.id
   limit least(greatest(coalesce(p_limit, 50), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.admin_list_users(text, text, text, text, integer, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.admin_list_users(text, text, text, text, integer, text, text, integer, integer)
  to service_role;
