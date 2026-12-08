-- Admin access: who on the Dekki team may run admin tasks, a record of what
-- they did, and verified Community decks.
--
-- A role is a row in staff_roles. Nobody can add one through the app: the
-- table has no policies, so only the service role (the server, or someone
-- with database access) reads or writes it. Removing the row takes the role
-- away at once; nothing is cached in sign-in tokens.
--
-- Grant the first admin by hand, in the SQL editor:
--   insert into public.staff_roles (user_id, note)
--   select id, 'founder' from auth.users where email = '<email>';

create table if not exists public.staff_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'admin' check (role in ('admin')),
  note text check (note is null or char_length(note) <= 200),
  granted_by uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now()
);

alter table public.staff_roles enable row level security;
revoke all on public.staff_roles from anon, authenticated;
grant all on public.staff_roles to service_role;

-- For policies and functions that run as the signed-in person. It only
-- answers for the caller, so nobody can probe who else is an admin.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.staff_roles s
    where s.user_id = (select auth.uid()) and s.role = 'admin'
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

-- Every admin action, written by the server before it answers. The target
-- is kept as text with no foreign key, so the record outlives a deleted
-- account or deck. No email or other personal detail goes in `details`.
create table if not exists public.admin_actions (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references auth.users(id) on delete set null,
  action text not null check (action in (
    'delete_user', 'verify_deck', 'unverify_deck', 'remove_deck'
  )),
  target_type text not null check (target_type in ('user', 'deck')),
  target_id text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_admin_actions_created on public.admin_actions(created_at desc);
create index if not exists idx_admin_actions_target on public.admin_actions(target_type, target_id);

alter table public.admin_actions enable row level security;
revoke all on public.admin_actions from anon, authenticated;
grant all on public.admin_actions to service_role;

-- Verified Community decks: checked by the Dekki team. Shown as a badge on
-- web and phone.
alter table public.deck_publications
  add column if not exists verified_at timestamptz,
  add column if not exists verified_by uuid references auth.users(id) on delete set null;

-- Publishers may update their own listing row, so the columns need a guard:
-- only the server's service role sets or clears verification.
create or replace function public.guard_deck_verification()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      if new.verified_at is not null or new.verified_by is not null then
        raise exception 'Only the Dekki team can verify a deck' using errcode = '42501';
      end if;
    elsif new.verified_at is distinct from old.verified_at
       or new.verified_by is distinct from old.verified_by then
      raise exception 'Only the Dekki team can verify a deck' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists deck_publications_guard_verification on public.deck_publications;
create trigger deck_publications_guard_verification
  before insert or update on public.deck_publications
  for each row execute function public.guard_deck_verification();

-- Find accounts by email, username or id for the admin page. Service role
-- only: it reads auth.users.
create or replace function public.admin_search_users(p_query text, p_limit integer default 25)
returns table (
  id uuid,
  email text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  username text,
  full_name text,
  plan text,
  billing_status text,
  is_admin boolean,
  deletion_status text
)
language sql
stable
security definer
set search_path = ''
as $$
  with q as (select lower(trim(coalesce(p_query, ''))) as needle)
  select u.id,
         u.email::text,
         u.created_at,
         u.last_sign_in_at,
         p.username,
         p.full_name,
         coalesce(b.plan, 'basic'),
         coalesce(b.status, 'inactive'),
         exists (select 1 from public.staff_roles s where s.user_id = u.id),
         d.status
    from auth.users u
    cross join q
    left join public.user_profiles p on p.user_id = u.id
    left join public.billing_accounts b on b.user_id = u.id
    left join public.account_deletion_requests d on d.user_id = u.id
   where q.needle = ''
      or lower(u.email) like '%' || q.needle || '%'
      or lower(p.username) like '%' || q.needle || '%'
      or u.id::text = q.needle
   order by u.created_at desc
   limit least(greatest(coalesce(p_limit, 25), 1), 100);
$$;

revoke all on function public.admin_search_users(text, integer) from public, anon, authenticated;
grant execute on function public.admin_search_users(text, integer) to service_role;
