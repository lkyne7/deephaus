-- GitHub contribution calendar for Luke's Claude dashboard (the Contributions heatmap).
-- The dashboard can only read data through connectors and claude.ai has no GitHub connector,
-- so it runs `select day as date, contributions from dashboard.github_contribution_calendar()` through the Supabase
-- connector each time it opens, and this function asks GitHub for the calendar.
--
-- Needs a GitHub token saved in Vault under the name `github_dashboard_token`
-- (Supabase dashboard > Project Settings > Vault). Without it the function raises an error
-- that says so. Nothing in the app uses this; the schema is closed to the app's API roles.

-- Supabase ships the http extension; local test databases (PGlite) don't, so only
-- create it where it exists. The function body only touches it when it runs.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'http') then
    create extension if not exists http with schema extensions;
  end if;
end;
$$;

create schema if not exists dashboard;
revoke all on schema dashboard from public, anon, authenticated, service_role;

create or replace function dashboard.github_contribution_calendar()
returns table (day text, contributions integer)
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
  v_query constant text := 'query($from: DateTime!, $to: DateTime!) { viewer { createdAt contributionsCollection(from: $from, to: $to) { contributionCalendar { weeks { contributionDays { date contributionCount } } } } } }';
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

  return query select e.key, e.value::int from jsonb_each_text(v_days) e order by e.key;
end;
$$;

revoke all on function dashboard.github_contribution_calendar() from public, anon, authenticated, service_role;

comment on function dashboard.github_contribution_calendar() is
  'Daily GitHub contribution counts for the token''s account, for the Claude dashboard heatmap. Token: Vault secret github_dashboard_token.';
