-- Pashmina: admins with their own details, student profiles, login codes from the
-- mess office, an editable menu, and serving times (so the counter follows the clock).

-- ---------------------------------------------------------------- admins

-- People who run the mess. The hostel's mess_manager_id is the HEAD admin: only they
-- can add or change other admins, and nobody can lock them out.
create table public.admins (
  id uuid primary key default gen_random_uuid(),
  hostel_id uuid not null references public.hostels(id),
  name text not null check (length(btrim(name)) between 1 and 80),
  phone text not null unique check (phone ~ '^91[0-9]{10}$'),
  job_title text not null default 'Mess staff' check (length(job_title) <= 60),
  active boolean not null default true,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index admins_hostel_idx on public.admins (hostel_id);
create trigger admins_normalize_phone
  before insert or update of phone on public.admins
  for each row execute function public.normalize_student_phone(); -- works for any phone column

-- Does this login run this hostel's mess?
create function public.manages_hostel(p_user uuid, p_hostel uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null and (
    exists (select 1 from public.hostels where id = p_hostel and mess_manager_id = p_user)
    or exists (select 1 from public.admins where auth_user_id = p_user and hostel_id = p_hostel and active)
  )
$$;

-- The hostel the logged-in admin runs (null for students and strangers).
create function public.my_managed_hostel() returns uuid
language sql stable security definer set search_path = public as $$
  select id from (
    select id, 0 as rank from public.hostels where mess_manager_id = auth.uid()
    union all
    select hostel_id, 1 from public.admins where auth_user_id = auth.uid() and active
  ) h order by rank, id limit 1
$$;

create function public.is_head_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.hostels where mess_manager_id = auth.uid())
$$;

-- ---------------------------------------------------------------- student details

alter table public.students add column food_pref text check (food_pref in ('veg', 'egg', 'nonveg'));

-- ---------------------------------------------------------------- serving times

create table public.meal_times (
  hostel_id uuid not null references public.hostels(id) on delete cascade,
  type public.meal_type not null,
  serve_from time not null,
  serve_to time not null,
  primary key (hostel_id, type),
  check (serve_from < serve_to)
);

create function public.default_meal_times() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.meal_times (hostel_id, type, serve_from, serve_to) values
    (new.id, 'breakfast', '07:15', '08:25'),
    (new.id, 'lunch', '12:15', '14:00'),
    (new.id, 'snacks', '16:15', '17:00'),
    (new.id, 'dinner', '19:15', '20:25')
  on conflict do nothing;
  return new;
end;
$$;
create trigger hostels_meal_times after insert on public.hostels
  for each row execute function public.default_meal_times();
insert into public.meal_times (hostel_id, type, serve_from, serve_to)
  select h.id, t.type::public.meal_type, t.a::time, t.b::time
  from public.hostels h cross join (values
    ('breakfast', '07:15', '08:25'), ('lunch', '12:15', '14:00'),
    ('snacks', '16:15', '17:00'), ('dinner', '19:15', '20:25')) as t(type, a, b)
  on conflict do nothing;

-- ---------------------------------------------------------------- login codes

-- A code made by the mess office for one phone number. Only a scrambled form is kept; it
-- works once, for 10 minutes. Wrong tries are counted but don't kill the code, or anyone
-- who knows your number could lock you out. Guessing is hopeless anyway: codes have 8
-- letters and digits, about a million million possibilities.
create table public.login_codes (
  phone text primary key,
  code_hash text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  wrong_tries integer not null default 0,
  used_at timestamptz
);

-- ---------------------------------------------------------------- who may read what

alter table public.admins enable row level security;
alter table public.meal_times enable row level security;
alter table public.login_codes enable row level security; -- no policies: server only
revoke all on public.admins, public.meal_times, public.login_codes from anon, authenticated;
grant select on public.admins, public.meal_times to authenticated;
grant all on public.admins, public.meal_times, public.login_codes to service_role;

create policy "admin: only me" on public.admins for select to authenticated
  using (auth_user_id = auth.uid());
create policy "times: my hostel or managed" on public.meal_times for select to authenticated
  using (hostel_id = (select public.my_hostel_id()) or hostel_id = (select public.my_managed_hostel()));

-- Same rules as before, but every active admin counts, not only the head.
drop policy "hostel: own or managed" on public.hostels;
create policy "hostel: own or managed" on public.hostels for select to authenticated
  using (id = (select public.my_hostel_id()) or mess_manager_id = (select auth.uid()) or id = (select public.my_managed_hostel()));
drop policy "meals: my hostel or managed" on public.meals;
create policy "meals: my hostel or managed" on public.meals for select to authenticated
  using (
    hostel_id = (select public.my_hostel_id())
    or hostel_id = (select public.my_managed_hostel())
    or hostel_id in (select id from public.hostels where mess_manager_id = auth.uid())
  );

-- ---------------------------------------------------------------- who is logged in

-- Pashmina never uses passwords. But anyone may sign up at Supabase with someone else's
-- number and a password of their own. So the moment a login gets linked to a real person,
-- a password it came with is wiped.
create function public.wipe_password() returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'encrypted_password') then
    execute 'update auth.users set encrypted_password = null where id = $1 and encrypted_password is not null' using auth.uid();
  end if;
end;
$$;

-- Log these phone numbers out everywhere (a login already opened lasts up to an hour more),
-- and close the ways back in: a password set by whoever was logged in, and a login ticket
-- that was asked for but not used yet ('epoch' makes it long expired). In that order, so a
-- login at the same moment is either refused or ended.
create function public.end_logins(p_phones text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'encrypted_password') then
    execute 'update auth.users set encrypted_password = null where phone = any($1) and encrypted_password is not null' using p_phones;
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'recovery_sent_at') then
    execute 'update auth.users set recovery_sent_at = ''epoch'' where phone = any($1) and recovery_sent_at is not null' using p_phones;
  end if;
  if to_regclass('auth.sessions') is not null then
    execute 'delete from auth.sessions where user_id in (select id from auth.users where phone = any($1))' using p_phones;
  end if;
end;
$$;

-- As in 0001, plus wiping the password.
create or replace function public.claim_student() returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_phone text;
  v_id uuid;
begin
  if auth.uid() is null then
    return null;
  end if;
  select id into v_id from public.students where auth_user_id = auth.uid();
  if found then
    return v_id;
  end if;
  select regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') into v_phone
    from auth.users where id = auth.uid();
  update public.students set auth_user_id = auth.uid()
    where phone = v_phone and auth_user_id is null
    returning id into v_id;
  if v_id is not null then
    perform public.wipe_password();
    insert into public.wallets (student_id) values (v_id) on conflict do nothing;
  end if;
  return v_id;
end;
$$;

-- First login: link the logged-in phone to an admin the head admin already added.
-- The head admin gets a details row of their own.
create function public.claim_admin() returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_phone text;
  v_id uuid;
begin
  if auth.uid() is null then
    return null;
  end if;
  select id into v_id from public.admins where auth_user_id = auth.uid();
  if found then
    return v_id;
  end if;
  select regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') into v_phone
    from auth.users where id = auth.uid();
  update public.admins set auth_user_id = auth.uid()
    where phone = v_phone and auth_user_id is null
    returning id into v_id;
  if v_id is null and v_phone ~ '^91[0-9]{10}$' then
    insert into public.admins (hostel_id, name, phone, job_title, auth_user_id)
      select id, 'Mess manager', v_phone, 'Mess manager', auth.uid()
      from public.hostels where mess_manager_id = auth.uid() order by id limit 1
      on conflict (phone) do nothing
      returning id into v_id;
  end if;
  if v_id is not null then
    perform public.wipe_password();
  end if;
  return v_id;
end;
$$;

create or replace function public.whoami() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_student uuid;
  v_hostel uuid;
begin
  if auth.uid() is null then
    return jsonb_build_object('student_id', null, 'manager', false);
  end if;
  v_student := public.claim_student();
  perform public.claim_admin();
  v_hostel := public.my_managed_hostel();
  return jsonb_build_object(
    'student_id', v_student,
    'active', (select active from public.students where id = v_student), -- false = paused
    'manager', v_hostel is not null,
    'head', public.is_head_admin(),
    'hostel', (select jsonb_build_object('id', id, 'name', name) from public.hostels where id = v_hostel)
  );
end;
$$;

-- ---------------------------------------------------------------- my own details

create function public.my_profile() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'student', (
      select jsonb_build_object('id', s.id, 'name', s.name, 'phone', s.phone, 'room', s.room,
        'food_pref', s.food_pref, 'active', s.active, 'since', s.created_at, 'hostel', h.name)
      from public.students s join public.hostels h on h.id = s.hostel_id where s.auth_user_id = auth.uid()
    ),
    'admin', (
      select jsonb_build_object('id', a.id, 'name', a.name, 'phone', a.phone, 'job_title', a.job_title,
        'head', public.is_head_admin(), 'since', a.created_at, 'hostel', h.name)
      from public.admins a join public.hostels h on h.id = a.hostel_id
      where a.auth_user_id = auth.uid() and (a.active or public.is_head_admin())
    )
  )
$$;

-- Change my own details. The phone number is the login, so only the office changes it.
create function public.update_my_profile(p_as text, p_details jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_details ->> 'name', ''), '\s+', ' ', 'g'));
  v_room text := nullif(btrim(coalesce(p_details ->> 'room', '')), '');
  v_food text := nullif(p_details ->> 'food_pref', '');
  v_job text := btrim(coalesce(p_details ->> 'job_title', ''));
begin
  if length(v_name) not between 1 and 80 then
    return jsonb_build_object('ok', false, 'reason', 'bad_name');
  end if;
  if p_as = 'student' then
    if length(v_room) > 20 or (v_food is not null and v_food not in ('veg', 'egg', 'nonveg')) then
      return jsonb_build_object('ok', false, 'reason', 'bad_details');
    end if;
    update public.students set name = v_name, room = v_room, food_pref = v_food where auth_user_id = auth.uid();
  elsif p_as = 'admin' then
    if length(v_job) not between 1 and 60 then
      return jsonb_build_object('ok', false, 'reason', 'bad_details');
    end if;
    update public.admins set name = v_name, job_title = v_job
      where auth_user_id = auth.uid() and (active or public.is_head_admin());
  else
    return jsonb_build_object('ok', false, 'reason', 'bad_details');
  end if;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_linked');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Every meal of mine between two days (at most 62), newest first, with when the counter
-- scanned my pass. Only meals that were really mine.
create function public.my_history(p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'date', m.date, 'type', m.type, 'cutoff_at', m.cutoff_at,
      'status', coalesce(b.status::text, 'booked'), 'changed_at', b.updated_at, 'scanned_at', p.used_at,
      'price_paise', t.amount_paise
    ) order by m.date desc, m.type desc), '[]')
  from public.students s
  join public.meals m on m.hostel_id = s.hostel_id and m.date between greatest(p_from, p_to - 61) and p_to
  left join public.bookings b on b.student_id = s.id and b.meal_id = m.id
  left join public.meal_passes p on p.student_id = s.id and p.meal_id = m.id
  left join public.wallet_transactions t on t.student_id = s.id and t.meal_id = m.id and t.kind = 'meal'
  where s.auth_user_id = auth.uid()
    -- Everything I paid for, changed or ate, whenever that was. A meal without any of
    -- those counts as mine only while I'm not paused.
    and (t.id is not null or b.id is not null or p.meal_id is not null or (s.active and m.cutoff_at >= s.active_since))
$$;

-- ---------------------------------------------------------------- people (admins only)

-- Find students (any admin) or admins (head admin only) of my hostel.
create function public.list_people(p_kind text, p_search text default '') returns jsonb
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
        a.auth_user_id is not distinct from auth.uid() as me
      from public.admins a where a.hostel_id = v_hostel order by a.name, a.id limit 50
    ) x;
  else
    select coalesce(jsonb_agg(to_jsonb(x) order by x.name, x.id), '[]') into v_out from (
      select s.id, s.name, s.phone, s.room, s.active, s.auth_user_id is not null as joined
      from public.students s
      where s.hostel_id = v_hostel
        and (s.name ilike v_like or s.room ilike v_like or (length(v_digits) >= 3 and p_search ~ '^[0-9 +-]+$' and s.phone like '%' || v_digits || '%'))
      order by s.name, s.id limit 30
    ) x;
  end if;
  return v_out;
end;
$$;

-- Add (p_id null) or change a student or an admin of my hostel. When changing, details left
-- out of p_details stay as they are NOW, so saving from an old screen can't undo what
-- another admin did meanwhile.
create function public.save_person(p_kind text, p_id uuid, p_details jsonb) returns jsonb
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
  -- to: unused codes, and logins someone may already have made with one.
  delete from public.login_codes c
    where (c.phone = v_old_phone and (v_old_phone <> v_phone or not v_active)) or (p_kind = 'admin' and c.phone = v_phone);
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

-- ---------------------------------------------------------------- login codes (server only)

-- The admin p_admin makes a code for one person. Who may do it for whom:
--   a student: any admin of that hostel;  another admin: only the head admin;
--   the head admin: nobody (that would hand over the whole mess).
-- The PHONE decides, because the code logs that phone in: a student who is also an
-- admin counts as an admin.
create function public.login_code_target(p_admin uuid, p_kind text, p_person uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_hostel uuid;
  v_phone text;
  v_name text;
  v_head boolean;
begin
  if p_kind = 'student' then
    select hostel_id, phone, name into v_hostel, v_phone, v_name from public.students where id = p_person;
  elsif p_kind = 'admin' then
    select hostel_id, phone, name into v_hostel, v_phone, v_name from public.admins where id = p_person and active;
  end if;
  if v_phone is null or not public.manages_hostel(p_admin, v_hostel) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- The code opens everything that phone may see, so nobody from another hostel.
  if exists (select 1 from public.students where phone = v_phone and hostel_id <> v_hostel)
     or exists (select 1 from public.admins where phone = v_phone and hostel_id <> v_hostel) then
    return jsonb_build_object('ok', false, 'reason', 'other_hostel');
  end if;
  if exists (select 1 from public.hostels h join auth.users u on u.id = h.mess_manager_id
             where regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') = v_phone) then
    return jsonb_build_object('ok', false, 'reason', 'head_admin');
  end if;
  v_head := exists (select 1 from public.hostels where id = v_hostel and mess_manager_id = p_admin);
  if not v_head and exists (select 1 from public.admins where phone = v_phone) then
    return jsonb_build_object('ok', false, 'reason', 'is_admin');
  end if;
  return jsonb_build_object('ok', true, 'phone', v_phone, 'name', v_name);
end;
$$;

create function public.save_login_code(p_admin uuid, p_kind text, p_person uuid, p_phone text, p_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_target jsonb := public.login_code_target(p_admin, p_kind, p_person);
  v_expires timestamptz := now() + interval '10 minutes';
begin
  if not (v_target ->> 'ok')::boolean or v_target ->> 'phone' <> p_phone then
    return jsonb_build_object('ok', false, 'reason', coalesce(v_target ->> 'reason', 'not_allowed'));
  end if;
  insert into public.login_codes as c (phone, code_hash, created_by, expires_at)
    values (p_phone, p_hash, p_admin, v_expires)
    on conflict (phone) do update set code_hash = excluded.code_hash, created_by = excluded.created_by,
      created_at = now(), expires_at = excluded.expires_at, wrong_tries = 0, used_at = null; -- a new code replaces the old one
  return jsonb_build_object('ok', true, 'expires_at', v_expires);
end;
$$;

-- Try a code. The answer never says WHY it failed (wrong, old, or no such number).
create function public.use_login_code(p_phone text, p_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_code public.login_codes;
begin
  select * into v_code from public.login_codes where phone = p_phone for update;
  if not found or v_code.used_at is not null or v_code.expires_at <= now() then
    return jsonb_build_object('ok', false);
  end if;
  if v_code.code_hash <> p_hash then
    update public.login_codes set wrong_tries = wrong_tries + 1 where phone = p_phone;
    return jsonb_build_object('ok', false);
  end if;
  update public.login_codes set used_at = now() where phone = p_phone;
  return jsonb_build_object('ok', true,
    'user_id', (select id from auth.users where phone = p_phone),
    'email', (select email from auth.users where phone = p_phone));
end;
$$;

-- ---------------------------------------------------------------- menu and times (admins)

alter table public.menu_items add column position integer not null default 0;

-- p_before: the dishes the admin was looking at. If the menu isn't that any more, nothing is
-- saved, so two admins can't wipe each other's changes without knowing.
create function public.set_menu(p_meal_id uuid, p_items jsonb, p_before jsonb default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_meal public.meals;
  v_now jsonb;
begin
  -- locked, so two saves at the same moment go one after the other
  select * into v_meal from public.meals where id = p_meal_id for update;
  if v_meal.id is null or not public.manages_hostel(auth.uid(), v_meal.hostel_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v_meal.date < (now() at time zone 'Asia/Kolkata')::date then
    return jsonb_build_object('ok', false, 'reason', 'past_meal');
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 12
     or exists (
       select 1 from jsonb_array_elements(p_items) i
       where jsonb_typeof(i) <> 'object'
          or length(btrim(coalesce(i ->> 'name', ''))) not between 1 and 60
          or coalesce(i ->> 'diet_tag', '') not in ('veg', 'egg', 'nonveg')
     ) then
    return jsonb_build_object('ok', false, 'reason', 'bad_items');
  end if;
  if p_before is not null then
    select coalesce(jsonb_agg(jsonb_build_object('name', name, 'diet_tag', coalesce(diet_tag, 'veg')) order by position, id), '[]')
      into v_now from public.menu_items where meal_id = p_meal_id;
    if v_now <> p_before then
      return jsonb_build_object('ok', false, 'reason', 'changed', 'now', v_now);
    end if;
  end if;
  delete from public.menu_items where meal_id = p_meal_id;
  insert into public.menu_items (meal_id, name, diet_tag, position)
    select p_meal_id, btrim(i ->> 'name'), i ->> 'diet_tag', n::int
    from jsonb_array_elements(p_items) with ordinality as t(i, n);
  return jsonb_build_object('ok', true);
end;
$$;

-- A new meal starts with the dishes of the newest earlier meal on the same weekday (also
-- when that menu was emptied, or is weeks old). Only the very first ones get samples.
create or replace function public.ensure_meals(p_hostel_id uuid, p_days integer default 7) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_count integer;
begin
  if p_days is null or p_days < 1 or p_days > 31 then
    raise exception 'days must be between 1 and 31' using errcode = '22023';
  end if;
  with new_meals as (
    insert into public.meals (hostel_id, date, type, cutoff_at, price_paise)
    select p_hostel_id, d::date, t.type::public.meal_type,
           ((d::date + t.cutoff_offset) at time zone 'Asia/Kolkata'), t.price_paise
    from generate_series(v_today, v_today + (p_days - 1), interval '1 day') as d
    cross join (values
      ('breakfast', interval '-2 hours', 4000),           -- 10:00 pm the night before
      ('lunch',     interval '10 hours 30 minutes', 7000), -- 10:30 am
      ('snacks',    interval '15 hours', 2500),            -- 3:00 pm
      ('dinner',    interval '18 hours', 7000)             -- 6:00 pm
    ) as t(type, cutoff_offset, price_paise)
    -- Never create a meal whose cutoff has already passed: nobody could skip it, and
    -- the cutoff charge would bill everyone for it straight away.
    where ((d::date + t.cutoff_offset) at time zone 'Asia/Kolkata') > now()
    on conflict (hostel_id, date, type) do nothing
    returning id, date, type
  ), before as (
    select n.id, p.id as old_id
    from new_meals n
    cross join lateral (
      select m.id from public.meals m
      where m.hostel_id = p_hostel_id and m.type = n.type and m.date < n.date and (n.date - m.date) % 7 = 0
      order by m.date desc limit 1
    ) p
  ), menu as (
    insert into public.menu_items (meal_id, name, diet_tag, position)
    select b.id, i.name, i.diet_tag, i.position from before b join public.menu_items i on i.meal_id = b.old_id
    union all
    select n.id, v.name, v.tag, 0
    from new_meals n
    join (values
      ('breakfast', 0, 'Aloo paratha with curd', 'veg'),
      ('breakfast', 1, 'Poha and chai', 'veg'),
      ('breakfast', 2, 'Bread omelette', 'egg'),
      ('lunch', 0, 'Rajma chawal', 'veg'),
      ('lunch', 1, 'Dal, roti, mixed veg', 'veg'),
      ('lunch', 2, 'Chole bhature', 'veg'),
      ('snacks', 0, 'Samosa and chai', 'veg'),
      ('snacks', 1, 'Bread pakora', 'veg'),
      ('snacks', 2, 'Maggi', 'veg'),
      ('dinner', 0, 'Kadhai paneer, roti, rice', 'veg'),
      ('dinner', 1, 'Egg curry, rice', 'egg'),
      ('dinner', 2, 'Dum aloo, jeera rice', 'veg')
    ) as v(type, rot, name, tag)
      on v.type = n.type::text and v.rot = (extract(doy from n.date)::int % 3)
    where not exists (select 1 from before b where b.id = n.id)
    returning 1
  )
  select count(*) into v_count from new_meals;
  return v_count;
end;
$$;

create function public.set_meal_times(p_times jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_hostel uuid := public.my_managed_hostel();
begin
  if v_hostel is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  begin
    if (select count(distinct t.type) from jsonb_to_recordset(p_times) as t(type public.meal_type, serve_from time, serve_to time)
        where t.serve_from < t.serve_to) <> 4 or jsonb_array_length(p_times) <> 4 then
      return jsonb_build_object('ok', false, 'reason', 'bad_times');
    end if;
    -- Two meals can't be served at the same moment: the counter couldn't choose.
    if exists (
      select 1 from jsonb_to_recordset(p_times) as a(type text, serve_from time, serve_to time)
      join jsonb_to_recordset(p_times) as b(type text, serve_from time, serve_to time)
        on a.type < b.type and a.serve_from < b.serve_to and b.serve_from < a.serve_to
    ) then
      return jsonb_build_object('ok', false, 'reason', 'overlap');
    end if;
  exception when data_exception or invalid_text_representation or invalid_parameter_value then
    return jsonb_build_object('ok', false, 'reason', 'bad_times');
  end;
  insert into public.meal_times (hostel_id, type, serve_from, serve_to)
    select v_hostel, t.type, t.serve_from, t.serve_to
    from jsonb_to_recordset(p_times) as t(type public.meal_type, serve_from time, serve_to time)
    on conflict (hostel_id, type) do update set serve_from = excluded.serve_from, serve_to = excluded.serve_to;
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------- older functions: every admin counts

create or replace function public.meal_headcount(p_meal_id uuid)
returns table (booked integer, skipped integer)
language plpgsql stable security definer set search_path = public as $$
declare
  v_hostel uuid;
begin
  select hostel_id into v_hostel from public.meals where id = p_meal_id;
  if v_hostel is null or not public.manages_hostel(auth.uid(), v_hostel) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    with active as (
      select id from public.students where hostel_id = v_hostel and active
    ), sk as (
      select count(*)::int as n from public.bookings b
      join active a on a.id = b.student_id
      where b.meal_id = p_meal_id and b.status = 'skipped'
    )
    select ((select count(*) from active)::int - sk.n), sk.n from sk;
end;
$$;

create or replace function public.meal_served_count(p_meal_id uuid) returns integer
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.meals m where m.id = p_meal_id and public.manages_hostel(auth.uid(), m.hostel_id)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return (select count(*)::int from public.meal_passes where meal_id = p_meal_id);
end;
$$;

create or replace function public.record_meal_passes(p_entries jsonb, p_counter_id text, p_manager_id uuid) returns jsonb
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
     or not exists (select 1 from public.hostels h where public.manages_hostel(p_manager_id, h.id)) then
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
        where m.id = v_meal_id and public.manages_hostel(p_manager_id, h.id);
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

create or replace function public.run_nightly_cleanup() returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_deleted integer;
begin
  delete from public.idempotency_keys where created_at < now() - interval '7 days';
  get diagnostics v_deleted = row_count;
  delete from public.login_codes where expires_at < now() - interval '7 days';
  if to_regclass('cron.job_run_details') is not null then
    execute 'delete from cron.job_run_details where end_time < now() - interval ''7 days''';
  end if;
  return v_deleted;
end;
$$;

-- ---------------------------------------------------------------- who may call what

revoke execute on function
  public.manages_hostel(uuid, uuid), public.my_managed_hostel(), public.is_head_admin(), public.default_meal_times(),
  public.wipe_password(), public.end_logins(text[]),
  public.claim_admin(), public.my_profile(), public.my_history(date, date), public.update_my_profile(text, jsonb), public.list_people(text, text),
  public.save_person(text, uuid, jsonb), public.login_code_target(uuid, text, uuid),
  public.save_login_code(uuid, text, uuid, text, text), public.use_login_code(text, text),
  public.set_menu(uuid, jsonb, jsonb), public.set_meal_times(jsonb)
  from public, anon, authenticated;
grant execute on function
  public.my_managed_hostel(), public.is_head_admin(), public.claim_admin(), public.my_profile(), public.my_history(date, date),
  public.update_my_profile(text, jsonb), public.list_people(text, text), public.save_person(text, uuid, jsonb),
  public.set_menu(uuid, jsonb, jsonb), public.set_meal_times(jsonb)
  to authenticated;
-- Login codes: only our own server, which makes and scrambles them.
grant execute on function
  public.manages_hostel(uuid, uuid), public.login_code_target(uuid, text, uuid),
  public.save_login_code(uuid, text, uuid, text, text), public.use_login_code(text, text)
  to service_role;
