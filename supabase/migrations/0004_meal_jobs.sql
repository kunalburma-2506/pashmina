-- Pashmina: the background job, runnable by the database itself.
-- Before this, only the web route /api/cron/close-meals did this work, so nothing
-- happened unless something called that address every few minutes.
-- This file only ADDS the functions. Nothing runs by itself until you turn the
-- schedule on with: npm run db:schedule

-- What happened the last time each job ran, so a failing job can be noticed.
create table public.job_status (
  name text primary key,
  last_run_at timestamptz not null,
  last_ok_at timestamptz,
  last_result jsonb not null
);
alter table public.job_status enable row level security; -- no policies: the app can't read it
revoke all on public.job_status from anon, authenticated;
grant select on public.job_status to service_role;

-- Since when has this student been getting meals? Needed because the job can run long
-- after a cutoff, and someone added today must not pay for last week's meals.
alter table public.students add column active_since timestamptz not null default now();
update public.students set active_since = created_at;

create function public.note_reactivation() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.active and not old.active then
    new.active_since := now();
  end if;
  return new;
end;
$$;
create trigger students_reactivated before update of active on public.students
  for each row execute function public.note_reactivation();
revoke execute on function public.note_reactivation() from public, anon, authenticated;

-- The cutoff charge from 0001, now also looking at active_since.
create or replace function public.close_meal(p_meal_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_meal public.meals;
  v_count integer;
begin
  -- Lock the meal. This waits for any skip still being saved (set_booking holds a
  -- share lock on the meal), and a skip arriving later sees the meal closed.
  select * into v_meal from public.meals where id = p_meal_id for update;
  if v_meal.id is null or now() < v_meal.cutoff_at then
    return 0;
  end if;

  -- Every active student gets a wallet first, so every charge really comes out of one.
  insert into public.wallets (student_id)
    select id from public.students where hostel_id = v_meal.hostel_id and active
    on conflict do nothing;

  with charged as (
    insert into public.wallet_transactions (student_id, amount_paise, kind, status, meal_id)
    select s.id, v_meal.price_paise, 'meal', 'paid', v_meal.id
    from public.students s
    where s.hostel_id = v_meal.hostel_id
      and s.active
      and v_meal.price_paise > 0
      -- Joined (or came back from a pause) after the cutoff: they could not have skipped
      -- it, so it's only theirs to pay for if they ate it.
      and (s.active_since <= v_meal.cutoff_at or exists (
        select 1 from public.bookings e
        where e.student_id = s.id and e.meal_id = v_meal.id and e.status = 'consumed'
      ))
      and not exists (
        select 1 from public.bookings b
        where b.student_id = s.id and b.meal_id = v_meal.id and b.status = 'skipped'
      )
    on conflict (student_id, meal_id) where kind = 'meal' do nothing
    returning student_id, amount_paise
  ), debited as (
    update public.wallets w set balance_paise = w.balance_paise - c.amount_paise
    from charged c where w.student_id = c.student_id
    returning 1
  )
  select count(*) into v_count from debited;

  update public.meals set closed = true where id = p_meal_id;
  return v_count;
end;
$$;
revoke execute on function public.close_meal(uuid) from public, anon, authenticated;
grant execute on function public.close_meal(uuid) to service_role;

-- 1. Adds the coming week's meals for every hostel (meals never run out).
-- 2. Runs the cutoff charge (booking rule 8) for every meal whose cutoff has passed.
-- Safe to run as often as you like: close_meal never charges a student twice.
create function public.run_meal_jobs() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_added integer := 0;
  v_closed integer := 0;
  v_tried integer := 0;
  v_charged integer := 0;
  v_errors jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  -- Two runs at the same moment: the second one has nothing to do.
  if not pg_try_advisory_xact_lock(hashtext('pashmina:run_meal_jobs')) then
    return jsonb_build_object('ok', true, 'busy', true);
  end if;

  -- Each hostel and each meal stands alone: if one fails, the others still get done
  -- and the failed one is tried again next time.
  for v_id in select id from public.hostels order by id loop
    begin
      v_added := v_added + public.ensure_meals(v_id, 7);
    exception when others then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('step', 'ensure_meals', 'id', v_id, 'error', sqlerrm));
    end;
  end loop;

  for v_id in
    select id from public.meals where not closed and cutoff_at <= now() order by cutoff_at, id limit 50
  loop
    -- One run is one transaction. After a long break, stop after a few seconds so what
    -- is done gets saved, instead of being timed out and undone. The next run goes on.
    exit when v_tried > 0 and clock_timestamp() > now() + interval '4 seconds';
    v_tried := v_tried + 1;
    begin
      v_charged := v_charged + public.close_meal(v_id);
      v_closed := v_closed + 1;
    exception when others then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('step', 'close_meal', 'id', v_id, 'error', sqlerrm));
    end;
  end loop;

  v_result := jsonb_build_object(
    'ok', jsonb_array_length(v_errors) = 0,
    'mealsAdded', v_added, 'mealsClosed', v_closed, 'charged', v_charged,
    'waiting', (select count(*) from public.meals where not closed and cutoff_at <= now()), 'errors', v_errors
  );
  insert into public.job_status as j (name, last_run_at, last_ok_at, last_result)
    values ('meals', now(), case when jsonb_array_length(v_errors) = 0 then now() end, v_result)
    on conflict (name) do update set
      last_run_at = excluded.last_run_at,
      last_ok_at = coalesce(excluded.last_ok_at, j.last_ok_at),
      last_result = excluded.last_result;
  return v_result;
end;
$$;

-- Once a night: forget taps older than a week (they are only kept so a retried tap
-- isn't done twice), and the timer's own old run history, which it never deletes.
create function public.run_nightly_cleanup() returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_deleted integer;
begin
  delete from public.idempotency_keys where created_at < now() - interval '7 days';
  get diagnostics v_deleted = row_count;
  if to_regclass('cron.job_run_details') is not null then
    execute 'delete from cron.job_run_details where end_time < now() - interval ''7 days''';
  end if;
  return v_deleted;
end;
$$;

-- Money and housekeeping: server only.
revoke execute on function public.run_meal_jobs() from public, anon, authenticated;
revoke execute on function public.run_nightly_cleanup() from public, anon, authenticated;
grant execute on function public.run_meal_jobs() to service_role;
grant execute on function public.run_nightly_cleanup() to service_role;
