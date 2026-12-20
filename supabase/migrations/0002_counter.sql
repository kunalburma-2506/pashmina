-- Pashmina: counter screen sync (Meal Pass, Phase 2).
-- Run after 0001_init.sql.
--
-- The counter device checks passes OFFLINE and remembers them. When it is online it
-- sends them to /api/counter/sync. That route checks every pass signature, checks the
-- caller is a mess manager, and only then calls record_meal_passes with the SERVICE
-- key. Browsers can't call record_meal_passes directly, so nobody can record passes
-- that were never signed (not even with a manager login).
--
-- What happens to each pass sent:
--   recorded      saved; the student's booking becomes "consumed"
--   skipped_meal  saved, but the student had skipped this meal (so they were not
--                 charged). The booking stays "skipped" so the manager can decide.
--   inactive      saved, but the student's account is paused (not charged either)
--   duplicate     another counter had already accepted this pass (shared screenshot?)
--   too_old       a real pass for a meal more than 7 days ago (counter was offline
--                 too long): not saved, shown to the mess office as "sent too late"
--   rejected      not this manager's hostel, a future meal, unknown student,
--                 or broken data
-- Sending the same pass again from the same counter gives the same answer (safe retry).

create index if not exists meal_passes_meal_idx on public.meal_passes (meal_id);

-- An earlier draft of this function took (jsonb, text) and could be called from the
-- browser. Remove it wherever it was installed.
drop function if exists public.record_meal_passes(jsonb, text);

create function public.record_meal_passes(p_entries jsonb, p_counter_id text, p_manager_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_entry jsonb;
  v_out jsonb := '[]'::jsonb;
  v_meal_id uuid;
  v_student_id uuid;
  v_used_at timestamptz;
  v_ok boolean;
  v_hostel uuid;
  v_active boolean;
  v_meal_date date;
  v_inserted integer;
  v_existing public.meal_passes;
  v_status public.booking_status;
  v_result text;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  -- The caller must manage at least one hostel. Otherwise refuse the whole batch,
  -- so the counter keeps its passes and retries after a proper login.
  if p_manager_id is null
     or not exists (select 1 from public.hostels where mess_manager_id = p_manager_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) > 200 then
    raise exception 'send between 0 and 200 passes at a time' using errcode = '22023';
  end if;
  if p_counter_id is null or length(p_counter_id) < 4 or length(p_counter_id) > 100 then
    raise exception 'bad counter id' using errcode = '22023';
  end if;

  for v_entry in select value from jsonb_array_elements(p_entries) loop
    v_ok := true;
    v_result := null;
    v_hostel := null;
    v_meal_date := null;
    v_active := null;
    v_status := null;
    begin
      v_meal_id := (v_entry ->> 'meal_id')::uuid;
      v_student_id := (v_entry ->> 'student_id')::uuid;
      v_used_at := coalesce((v_entry ->> 'used_at')::timestamptz, now());
    exception when others then
      v_ok := false;
    end;

    if v_ok then
      -- The meal must belong to a hostel this person manages, and not be in the future.
      -- Counters can stay offline for days (they keep a week of meals), so passes up to
      -- 7 days old are still accepted.
      select m.hostel_id, m.date into v_hostel, v_meal_date
        from public.meals m join public.hostels h on h.id = m.hostel_id
        where m.id = v_meal_id and h.mess_manager_id = p_manager_id;
      if v_meal_date > v_today then
        v_hostel := null;
      end if;
      -- ...and the student must live in that hostel.
      select s.active into v_active
        from public.students s where s.id = v_student_id and s.hostel_id = v_hostel;
      if v_hostel is null or v_active is null then
        v_ok := false;
      end if;
    end if;

    if not v_ok then
      v_result := 'rejected';
    elsif v_meal_date < v_today - 7 then
      v_result := 'too_old';
    else
      -- A counter clock can be wrong; never accept a time in the future.
      if v_used_at > now() then
        v_used_at := now();
      end if;

      insert into public.meal_passes (meal_id, student_id, used_at, counter_id)
        values (v_meal_id, v_student_id, v_used_at, p_counter_id)
        on conflict (meal_id, student_id) do nothing;
      get diagnostics v_inserted = row_count;

      if v_inserted = 0 then
        select * into v_existing from public.meal_passes
          where meal_id = v_meal_id and student_id = v_student_id;
        if v_existing.counter_id is distinct from p_counter_id then
          v_result := 'duplicate';
        end if;
      end if;

      if v_result is null then
        -- One atomic step: mark eaten unless skipped. The upsert locks the row, so a
        -- Skip tapped at the same moment can't slip in between a check and a write.
        insert into public.bookings (student_id, meal_id, status)
          values (v_student_id, v_meal_id, 'consumed')
          on conflict (student_id, meal_id)
          do update set status = 'consumed', updated_at = now()
          where public.bookings.status <> 'skipped'
          returning status into v_status;
        if v_status is null then
          v_result := 'skipped_meal'; -- the row exists and is "skipped"
        elsif not v_active then
          v_result := 'inactive';
        else
          v_result := 'recorded';
        end if;
      end if;
    end if;

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'meal_id', v_entry ->> 'meal_id',
      'student_id', v_entry ->> 'student_id',
      'result', v_result
    ));
  end loop;
  return v_out;
end;
$$;

-- Plates served so far for a meal (all counters). Mess manager of that hostel only.
create function public.meal_served_count(p_meal_id uuid) returns integer
language plpgsql stable security definer set search_path = public as $$
declare
  v_ok boolean;
begin
  select true into v_ok
    from public.meals m join public.hostels h on h.id = m.hostel_id
    where m.id = p_meal_id and h.mess_manager_id = auth.uid();
  if v_ok is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return (select count(*)::int from public.meal_passes where meal_id = p_meal_id);
end;
$$;

-- set_booking, updated: a Skip can never overwrite a meal the counter has already
-- marked as eaten, even if both happen at the same moment (the upsert decides).
create or replace function public.set_booking(p_meal_id uuid, p_status text, p_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_student public.students;
  v_meal public.meals;
  v_key text;
  v_saved jsonb;
  v_current public.booking_status;
  v_written public.booking_status;
  v_result jsonb;
begin
  select * into v_student from public.students where auth_user_id = auth.uid();
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_linked');
  end if;
  if p_status not in ('booked', 'skipped') then
    return jsonb_build_object('ok', false, 'reason', 'bad_status');
  end if;
  if p_key is null or length(p_key) < 8 or length(p_key) > 200 then
    return jsonb_build_object('ok', false, 'reason', 'bad_key');
  end if;

  -- Rule 4: same tap again -> same answer, nothing written twice.
  v_key := v_student.id::text || ':' || p_key;
  select result into v_saved from public.idempotency_keys where key = v_key;
  if found then
    return v_saved;
  end if;

  select * into v_meal from public.meals where id = p_meal_id;
  select status into v_current from public.bookings
    where student_id = v_student.id and meal_id = p_meal_id for update;

  -- Same order of checks as refuseReason() in lib/rules/booking.ts
  if v_meal.id is null or v_meal.hostel_id <> v_student.hostel_id then
    v_result := jsonb_build_object('ok', false, 'reason', 'wrong_hostel');
  elsif not v_student.active then
    v_result := jsonb_build_object('ok', false, 'reason', 'inactive');
  elsif v_meal.closed or now() >= v_meal.cutoff_at then
    v_result := jsonb_build_object('ok', false, 'reason', 'past_cutoff');
  elsif v_current = 'consumed' then
    v_result := jsonb_build_object('ok', false, 'reason', 'already_consumed');
  else
    insert into public.bookings (student_id, meal_id, status)
      values (v_student.id, p_meal_id, p_status::public.booking_status)
      on conflict (student_id, meal_id)
      do update set status = excluded.status, updated_at = now()
      where public.bookings.status <> 'consumed'
      returning status into v_written;
    if v_written is null then
      v_result := jsonb_build_object('ok', false, 'reason', 'already_consumed');
    else
      v_result := jsonb_build_object('ok', true, 'status', p_status);
    end if;
  end if;

  insert into public.idempotency_keys (key, student_id, result)
    values (v_key, v_student.id, v_result)
    on conflict (key) do nothing;
  return v_result;
end;
$$;

-- Who may call what. record_meal_passes: the server (service_role) ONLY.
revoke execute on function public.record_meal_passes(jsonb, text, uuid) from public, anon, authenticated;
grant execute on function public.record_meal_passes(jsonb, text, uuid) to service_role;
revoke execute on function public.meal_served_count(uuid) from public, anon;
grant execute on function public.meal_served_count(uuid) to authenticated;
