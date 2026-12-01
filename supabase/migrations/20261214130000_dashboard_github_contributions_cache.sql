-- Keep the last GitHub contribution calendar the dashboard heatmap fetched, and fall back to it
-- when GitHub can't be reached (no token in Vault yet, an expired token, a timeout or a GitHub
-- outage). Before this the heatmap failed outright in those cases.
--
-- Each successful fetch replaces the saved copy. The connector may run queries read-only; then
-- the save is skipped and the live answer is still returned. Rows now carry `fetched_at`, so the
-- page can say whether it shows live data or a saved copy.

create table if not exists dashboard.github_contribution_days (
  day date primary key,
  contributions integer not null,
  fetched_at timestamptz not null default now()
);
alter table dashboard.github_contribution_days enable row level security;
revoke all on table dashboard.github_contribution_days from public, anon, authenticated, service_role;

-- The result gains a column, which create or replace can't do.
drop function if exists dashboard.github_contribution_calendar();

create function dashboard.github_contribution_calendar()
returns table (day text, contributions integer, fetched_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text;
  v_res record; -- extensions.http_response
  v_body jsonb;
  v_days jsonb := '{}'::jsonb;
  v_start date;
  v_end date;
  v_today date := (now() at time zone 'utc')::date;
  v_live boolean := false;
  v_error text;
  v_query constant text := 'query($from: DateTime!, $to: DateTime!) { viewer { createdAt contributionsCollection(from: $from, to: $to) { contributionCalendar { weeks { contributionDays { date contributionCount } } } } } }';
begin
  begin
    select s.decrypted_secret into v_token
    from vault.decrypted_secrets s
    where s.name = 'github_dashboard_token'
    limit 1;
    if v_token is null or btrim(v_token) = '' then
      raise exception 'No GitHub token in Vault: add a secret named github_dashboard_token';
    end if;

    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '20000');

    v_start := null;
    loop
      -- The first call covers today only and tells us when the account was made.
      v_end := case when v_start is null then v_today
                    else least((v_start + interval '1 year' - interval '1 day')::date, v_today) end;

      select * into v_res from extensions.http((
        'POST',
        'https://api.github.com/graphql',
        array[
          extensions.http_header('Authorization', 'Bearer ' || v_token),
          extensions.http_header('User-Agent', 'dashboard-contributions')
        ],
        'application/json',
        jsonb_build_object(
          'query', v_query,
          'variables', jsonb_build_object(
            'from', coalesce(v_start, v_today)::text || 'T00:00:00Z',
            'to', v_end::text || 'T23:59:59Z'
          )
        )::text
      )::extensions.http_request);

      if v_res.status <> 200 then
        raise exception 'GitHub answered %: %', v_res.status, left(v_res.content, 300);
      end if;
      v_body := v_res.content::jsonb;
      if v_body ? 'errors' then
        raise exception 'GitHub error: %', left(v_body -> 'errors' ->> 0, 300);
      end if;

      if v_start is null then
        v_start := (v_body #>> '{data,viewer,createdAt}')::date;
        continue;
      end if;

      v_days := v_days || coalesce((
        select jsonb_object_agg(d ->> 'date', (d ->> 'contributionCount')::int)
        from jsonb_array_elements(v_body #> '{data,viewer,contributionsCollection,contributionCalendar,weeks}') w,
             jsonb_array_elements(w -> 'contributionDays') d
        where (d ->> 'date')::date between v_start and v_end
      ), '{}'::jsonb);

      exit when v_end >= v_today;
      v_start := v_end + 1;
    end loop;
    v_live := true;
  exception when others then
    v_error := sqlerrm;
  end;

  if v_live then
    begin
      delete from dashboard.github_contribution_days;
      insert into dashboard.github_contribution_days (day, contributions, fetched_at)
      select e.key::date, e.value::int, now() from jsonb_each_text(v_days) e;
    exception when others then
      null; -- read-only connection: return the live answer without saving it
    end;
    return query select e.key, e.value::int, now() from jsonb_each_text(v_days) e order by e.key;
    return;
  end if;

  if not exists (select 1 from dashboard.github_contribution_days) then
    raise exception '%', v_error;
  end if;
  return query
    select c.day::text, c.contributions, c.fetched_at
    from dashboard.github_contribution_days c
    order by c.day;
end;
$$;

revoke all on function dashboard.github_contribution_calendar() from public, anon, authenticated, service_role;

comment on function dashboard.github_contribution_calendar() is
  'Daily GitHub contribution counts for the token''s account, for the Claude dashboard heatmap. Token: Vault secret github_dashboard_token. Falls back to the last saved copy in dashboard.github_contribution_days when GitHub can''t be reached.';
