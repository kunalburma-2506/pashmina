-- Pashmina: a paid top-up reaches the wallet even if the student closed the app.
-- Only the website can ask Razorpay whether a payment went through, and until now it did
-- that only while the student's Wallet was open. Now the database's own timer looks every
-- minute, and wakes the website when a top-up is still waiting.
-- This file only ADDS the function. Turn it on with: npm run db:schedule payments

create function public.check_topups() returns text
language plpgsql security definer set search_path = public as $$
declare
  v_site text;
  v_secret text;
  v_request bigint;
begin
  -- Nothing waiting: nobody is disturbed. A top-up is left alone for its first 2 minutes (the
  -- student may still be paying). After half an hour few payments still arrive, so from then
  -- on it is asked about every 10 minutes instead of every minute.
  if not exists (
    select 1 from public.wallet_transactions
    where kind = 'topup' and status = 'pending' and gateway_ref is not null
      and created_at < now() - interval '2 minutes'
      and (created_at > now() - interval '35 minutes' or extract(minute from now())::int % 10 = 0)
  ) then
    return 'nothing waiting';
  end if;

  -- pg_net (calls a website) and the vault (keeps the secret unreadable) belong to Supabase.
  if to_regnamespace('net') is null or to_regclass('vault.decrypted_secrets') is null then
    return 'not set up';
  end if;
  execute 'select max(decrypted_secret) filter (where name = ''pashmina_site''), max(decrypted_secret) filter (where name = ''pashmina_cron_secret'') from vault.decrypted_secrets'
    into v_site, v_secret;
  if v_site is null or v_secret is null then
    return 'not set up';
  end if;

  execute 'select net.http_post(url := $1, headers := $2, timeout_milliseconds := 60000)'
    into v_request
    using v_site || '/api/cron/topups', jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret);
  -- The answer comes later, in net._http_response: npm run db:schedule status shows it.
  insert into public.job_status as j (name, last_run_at, last_result)
    values ('topups', now(), jsonb_build_object('request', v_request))
    on conflict (name) do update set last_run_at = excluded.last_run_at, last_result = excluded.last_result;
  return 'asked';
end;
$$;
revoke execute on function public.check_topups() from public, anon, authenticated, service_role;
