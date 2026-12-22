-- Pashmina: login codes that don't run out, and test money for new students.

-- ---------------------------------------------------------------- permanent login codes

-- Until now a code worked once, for 10 minutes. Now each person has ONE code of their own
-- that keeps working until the mess office makes a new one. expires_at = null means
-- permanent; codes from before this file still run out the old way.
-- It is still kept only in scrambled form, so it can be replaced but never looked up.
alter table public.login_codes alter column expires_at drop not null;

create or replace function public.save_login_code(p_admin uuid, p_kind text, p_person uuid, p_phone text, p_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_target jsonb;
  v_had boolean;
begin
  -- One at a time with other changes to people and codes, and only then check who this
  -- number belongs to: it may be becoming an admin at this very moment.
  perform pg_advisory_xact_lock(hashtext('pashmina:codes'));
  v_target := public.login_code_target(p_admin, p_kind, p_person);
  if not (v_target ->> 'ok')::boolean or v_target ->> 'phone' <> p_phone then
    return jsonb_build_object('ok', false, 'reason', coalesce(v_target ->> 'reason', 'not_allowed'));
  end if;
  v_had := exists (select 1 from public.login_codes where phone = p_phone and expires_at is null);
  insert into public.login_codes as c (phone, code_hash, created_by, expires_at)
    values (p_phone, p_hash, p_admin, null)
    on conflict (phone) do update set code_hash = excluded.code_hash, created_by = excluded.created_by,
      created_at = now(), expires_at = null, wrong_tries = 0, used_at = null; -- a new code replaces the old one
  -- Replacing a code usually means the old one got out: whoever used it must be out too.
  -- After the change, so nobody can slip in with the old code in between.
  if v_had then
    perform public.end_logins(array[p_phone]);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Try a code. The answer never says WHY it failed (wrong, replaced, or no such number).
create or replace function public.use_login_code(p_phone text, p_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_code public.login_codes;
begin
  select * into v_code from public.login_codes where phone = p_phone for update;
  if not found or (v_code.expires_at is not null and (v_code.used_at is not null or v_code.expires_at <= now())) then
    return jsonb_build_object('ok', false);
  end if;
  if v_code.code_hash <> p_hash then
    update public.login_codes set wrong_tries = wrong_tries + 1 where phone = p_phone;
    return jsonb_build_object('ok', false);
  end if;
  update public.login_codes set used_at = now() where phone = p_phone; -- used_at = last used
  return jsonb_build_object('ok', true,
    'user_id', (select id from auth.users where phone = p_phone),
    'email', (select email from auth.users where phone = p_phone));
end;
$$;

-- As in 0005, plus: does this person have a permanent code?
create or replace function public.list_people(p_kind text, p_search text default '') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_hostel uuid := public.my_managed_hostel();
  -- % and _ typed by a person are ordinary letters, not wildcards
  v_like text := '%' || replace(replace(replace(btrim(coalesce(p_search, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_digits text := regexp_replace(coalesce(p_search, ''), '[^0-9]', '', 'g');
  v_out jsonb;
begin
  if v_hostel is null or (p_kind = 'admin' and not public.is_head_admin()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_kind = 'admin' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.name, x.id), '[]') into v_out from (
      select a.id, a.name, a.phone, a.job_title, a.active, a.auth_user_id is not null as joined,
        a.auth_user_id is not distinct from auth.uid() as me,
        exists (select 1 from public.login_codes c where c.phone = a.phone and c.expires_at is null) as has_code
      from public.admins a where a.hostel_id = v_hostel order by a.name, a.id limit 50
    ) x;
  else
    select coalesce(jsonb_agg(to_jsonb(x) order by x.old_admin_code desc, x.name, x.id), '[]') into v_out from (
      select s.id, s.name, s.phone, s.room, s.active, s.auth_user_id is not null as joined,
        exists (select 1 from public.login_codes c where c.phone = s.phone and c.expires_at is null) as has_code,
        -- Their code was made by someone who isn't an admin here any more, but who may still
        -- have it. These come first, so the head admin finds them all.
        exists (
          select 1 from public.login_codes c
          where c.phone = s.phone and c.expires_at is null and not public.manages_hostel(c.created_by, v_hostel)
        ) as old_admin_code
      from public.students s
      where s.hostel_id = v_hostel
        and (s.name ilike v_like or s.room ilike v_like or (length(v_digits) >= 3 and p_search ~ '^[0-9 +-]+$' and s.phone like '%' || v_digits || '%'))
      order by old_admin_code desc, s.name, s.id limit 30
    ) x;
  end if;
  return v_out;
end;
$$;

-- As in 0005, but renaming or pausing someone no longer takes their code away.
create or replace function public.save_person(p_kind text, p_id uuid, p_details jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_hostel uuid := public.my_managed_hostel();
  v_was jsonb;
  v_new jsonb;
  v_name text;
  v_phone text;
  v_room text;
  v_job text;
  v_active boolean;
  v_id uuid;
  v_old_phone text;
begin
  if v_hostel is null or p_kind not in ('student', 'admin') or (p_kind = 'admin' and not public.is_head_admin()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('pashmina:codes')); -- see save_login_code
  if p_id is not null then
    if p_kind = 'student' then
      select to_jsonb(s) into v_was from public.students s where id = p_id and hostel_id = v_hostel for update;
    else
      select to_jsonb(a) into v_was from public.admins a where id = p_id and hostel_id = v_hostel for update;
    end if;
    if v_was is null then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
  end if;
  v_old_phone := v_was ->> 'phone';
  v_new := coalesce(v_was, '{}') || coalesce(p_details, '{}');
  v_name := btrim(regexp_replace(coalesce(v_new ->> 'name', ''), '\s+', ' ', 'g'));
  v_phone := regexp_replace(coalesce(v_new ->> 'phone', ''), '[^0-9]', '', 'g');
  v_room := nullif(btrim(coalesce(v_new ->> 'room', '')), '');
  v_job := coalesce(nullif(btrim(coalesce(v_new ->> 'job_title', '')), ''), 'Mess staff');
  v_active := coalesce((v_new ->> 'active')::boolean, true);

  if length(v_name) not between 1 and 80 then
    return jsonb_build_object('ok', false, 'reason', 'bad_name');
  end if;
  if length(v_phone) = 10 then
    v_phone := '91' || v_phone;
  end if;
  if v_phone !~ '^91[6-9][0-9]{9}$' then
    return jsonb_build_object('ok', false, 'reason', 'bad_phone');
  end if;
  if length(v_room) > 20 or length(v_job) > 60 then
    return jsonb_build_object('ok', false, 'reason', 'bad_details');
  end if;
  -- The head admin can't pause themself or move their own login by accident.
  if p_kind = 'admin' and (v_was ->> 'auth_user_id')::uuid = auth.uid() and (not v_active or v_phone <> v_old_phone) then
    return jsonb_build_object('ok', false, 'reason', 'thats_you');
  end if;

  begin
    if p_kind = 'student' and p_id is null then
      insert into public.students (name, phone, hostel_id, room, active)
        values (v_name, v_phone, v_hostel, v_room, v_active) returning id into v_id;
    elsif p_kind = 'student' then
      -- A new number is a new login: whoever had the old number must not stay in.
      update public.students set name = v_name, room = v_room, active = v_active, phone = v_phone,
          auth_user_id = case when phone = v_phone then auth_user_id end
        where id = p_id returning id into v_id;
    elsif p_id is null then
      insert into public.admins (name, phone, hostel_id, job_title, active)
        values (v_name, v_phone, v_hostel, v_job, v_active) returning id into v_id;
    else
      update public.admins set name = v_name, job_title = v_job, active = v_active, phone = v_phone,
          auth_user_id = case when phone = v_phone then auth_user_id end
        where id = p_id returning id into v_id;
    end if;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'phone_taken');
  end;

  -- What was opened with a phone before this change must not open more than it was meant
  -- to: their code, and logins someone may already have made with one.
  -- Pausing or renaming someone keeps their code: what a login may do is decided by the
  -- "active" switch, not by the code.
  delete from public.login_codes c
    where (p_kind = 'admin' and p_id is null and c.phone = v_phone)
       or (v_old_phone <> v_phone and c.phone in (v_old_phone, v_phone)
           -- Staff who list an admin's number as a student can't take that admin's code away.
           and (p_kind = 'admin' or not (
             exists (select 1 from public.admins a where a.phone = c.phone)
             or exists (select 1 from public.hostels h join auth.users u on u.id = h.mess_manager_id where u.phone = c.phone)
           )));
  if p_id is null or v_old_phone <> v_phone then
    -- Also for a new student: before being listed, their number may have been used by a
    -- stranger. But staff who list an admin's number as a student don't log that admin out.
    perform public.end_logins(array(
      select x from unnest(array[v_old_phone, v_phone]) as x
      where p_kind = 'admin' or not exists (
        select 1 from auth.users u
        where u.phone = x and (
          exists (select 1 from public.admins a where a.auth_user_id = u.id)
          or exists (select 1 from public.hostels h where h.mess_manager_id = u.id)
        )
      )
    ));
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- ---------------------------------------------------------------- test money

-- What a newly added student's wallet starts with (0 = nothing, the normal case). For
-- trying the app with friends: npm run test-money 1000, and npm run test-money off.
alter table public.hostels add column starting_paise integer not null default 0
  check (starting_paise between 0 and 1000000);
alter type public.tx_kind add value if not exists 'starting';

create or replace function public.create_student_wallet() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_start integer := coalesce((select starting_paise from public.hostels where id = new.hostel_id), 0);
begin
  insert into public.wallets (student_id, balance_paise) values (new.id, v_start) on conflict do nothing;
  if found and v_start > 0 then
    -- shown in the wallet like everything else, so every balance can be explained
    insert into public.wallet_transactions (student_id, amount_paise, kind, status)
      values (new.id, v_start, 'starting', 'paid');
  end if;
  return new;
end;
$$;
