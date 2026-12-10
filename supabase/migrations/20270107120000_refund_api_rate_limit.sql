-- Give back one use of a rate limit, for work that was counted and then failed on
-- our side. University codes are counted before the email goes out, so that
-- parallel requests cannot pass the daily limit; an email that never left should
-- not cost the person one of their codes.

create or replace function public.refund_api_rate_limit(p_key text) returns void
language sql
security definer
set search_path = ''
as $$
  update private.api_rate_windows
  set count = count - 1
  where key = p_key and count > 0 and expires_at > clock_timestamp();
$$;

revoke all on function public.refund_api_rate_limit(text) from public, anon, authenticated;
grant execute on function public.refund_api_rate_limit(text) to service_role;
