-- Pashmina: first database migration.
-- Run this in the Supabase SQL editor (or `supabase db push`).
-- Rules in plain words live in plan.md (section 3); the same rules are tested in
-- tests/booking.test.ts and tests/wallet.test.ts.
--
-- Safety model:
--   * Row Level Security (RLS) is ON for every table.
--   * Students can only READ their own rows. They never write tables directly:
--     they call the functions below, which check cutoff and hostel.
--   * Money moves only from the server (service role key), never from the browser.
--   * The mess manager gets numbers (headcounts) only, never phones or wallets.

-- gen_random_uuid() is built into Postgres 13+, so no extension is needed.

-- ---------------------------------------------------------------- tables

create table public.hostels (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  mess_manager_id uuid references auth.users(id) on delete set null
);

create table public.students (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  -- digits only, with country code, e.g. 919876543210 (same format Supabase Auth uses)
  phone text not null unique check (phone ~ '^[0-9]{10,15}$'),
  hostel_id uuid not null references public.hostels(id),
  room text,
  active boolean not null default true,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index students_hostel_idx on public.students (hostel_id) where active;

create type public.meal_type as enum ('breakfast', 'lunch', 'snacks', 'dinner');

create table public.meals (
  id uuid primary key default gen_random_uuid(),
  hostel_id uuid not null references public.hostels(id),
  date date not null,
  type public.meal_type not null,
  cutoff_at timestamptz not null,
  price_paise integer not null check (price_paise >= 0),
  closed boolean not null default false, -- true once the cutoff charge has run
  unique (hostel_id, date, type)
);
create index meals_open_idx on public.meals (cutoff_at) where not closed;

create type public.booking_status as enum ('booked', 'skipped', 'consumed');

-- A missing row means "booked" (opt-out). Only changes are written.
create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  meal_id uuid not null references public.meals(id) on delete cascade,
  status public.booking_status not null,
  updated_at timestamptz not null default now(),
  unique (student_id, meal_id)
);
create index bookings_meal_status_idx on public.bookings (meal_id, status);

-- Remembers the answer for each tap so a retried tap changes nothing twice.
create table public.idempotency_keys (
  key text primary key,
  student_id uuid not null references public.students(id) on delete cascade,
  result jsonb not null,
  created_at timestamptz not null default now()
);

create table public.wallets (
  student_id uuid primary key references public.students(id) on delete cascade,
  balance_paise bigint not null default 0
);

create type public.tx_kind as enum ('topup', 'meal', 'refund');
create type public.tx_status as enum ('pending', 'paid', 'failed');

create table public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  amount_paise bigint not null check (amount_paise > 0),
  kind public.tx_kind not null,
  status public.tx_status not null default 'pending',
  gateway_ref text unique, -- Razorpay order id for top-ups
  meal_id uuid references public.meals(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- A meal can only be charged once per student.
create unique index wallet_tx_one_charge_per_meal
  on public.wallet_transactions (student_id, meal_id) where kind = 'meal';
create index wallet_tx_student_idx on public.wallet_transactions (student_id, created_at desc);
create index wallet_tx_pending_idx on public.wallet_transactions (created_at) where status = 'pending';

create table public.menu_items (
  id uuid primary key default gen_random_uuid(),
  meal_id uuid not null references public.meals(id) on delete cascade,
  name text not null,
  diet_tag text
);
create index menu_items_meal_idx on public.menu_items (meal_id);

-- Filled by the counter device when it syncs accepted Meal Passes (Phase 2).
create table public.meal_passes (
  meal_id uuid not null references public.meals(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  used_at timestamptz not null,
  counter_id text,
  primary key (meal_id, student_id)
);

-- ---------------------------------------------------------------- helpers

-- The student row of whoever is logged in (null for managers / strangers).
create function public.my_student_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.students where auth_user_id = auth.uid()
$$;

create function public.my_hostel_id() returns uuid
language sql stable security definer set search_path = public as $$
  select hostel_id from public.students where auth_user_id = auth.uid()
$$;

-- ---------------------------------------------------------------- RLS

alter table public.hostels enable row level security;
alter table public.students enable row level security;
alter table public.meals enable row level security;
alter table public.bookings enable row level security;
alter table public.idempotency_keys enable row level security;
alter table public.wallets enable row level security;
alter table public.wallet_transactions enable row level security;
alter table public.menu_items enable row level security;
alter table public.meal_passes enable row level security;

-- Read-only policies. No insert/update/delete policies exist, so the browser
-- cannot write any table directly.
create policy "hostel: own or managed" on public.hostels for select to authenticated
  using (id = public.my_hostel_id() or mess_manager_id = auth.uid());

create policy "student: only me" on public.students for select to authenticated
  using (auth_user_id = auth.uid());

create policy "meals: my hostel or managed" on public.meals for select to authenticated
  using (
    hostel_id = public.my_hostel_id()
    or hostel_id in (select id from public.hostels where mess_manager_id = auth.uid())
  );

create policy "menu: my hostel or managed" on public.menu_items for select to authenticated
  using (meal_id in (select id from public.meals)); -- meals RLS already limits this

create policy "bookings: only mine" on public.bookings for select to authenticated
  using (student_id = public.my_student_id());

create policy "wallet: only mine" on public.wallets for select to authenticated
  using (student_id = public.my_student_id());

create policy "transactions: only mine" on public.wallet_transactions for select to authenticated
  using (student_id = public.my_student_id());

-- idempotency_keys and meal_passes: no policies = no browser access at all.

-- ---------------------------------------------------------------- student functions

-- First login: link the logged-in phone to a student the hostel already added.
-- Returns the student id, or null if this phone is not on the hostel list.
create function public.claim_student() returns uuid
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
    insert into public.wallets (student_id) values (v_id) on conflict do nothing;
  end if;
  return v_id;
end;
$$;

-- Skip ("skipped") or undo ("booked") one meal. Booking rules 2, 3, 4, 5, 7.
-- Returns {"ok":true,"status":...} or {"ok":false,"reason":...}.
create function public.set_booking(p_meal_id uuid, p_status text, p_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_student public.students;
  v_meal public.meals;
  v_key text;
  v_saved jsonb;
  v_current public.booking_status;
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
      do update set status = excluded.status, updated_at = now();
    v_result := jsonb_build_object('ok', true, 'status', p_status);
  end if;

  insert into public.idempotency_keys (key, student_id, result)
    values (v_key, v_student.id, v_result)
    on conflict (key) do nothing;
  return v_result;
end;
$$;

-- The Loom: change many meals in one tap. Rule 6: each meal is checked on its own.
-- Returns [{"meal_id":..., "ok":..., "status"/"reason":...}, ...]
create function public.set_bookings_bulk(p_meal_ids uuid[], p_status text, p_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_out jsonb := '[]'::jsonb;
begin
  if p_meal_ids is null or array_length(p_meal_ids, 1) > 40 then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;
  foreach v_id in array p_meal_ids loop
    v_out := v_out || jsonb_build_array(
      public.set_booking(v_id, p_status, p_key || ':' || v_id::text)
        || jsonb_build_object('meal_id', v_id)
    );
  end loop;
  return v_out;
end;
$$;

-- Saved Plates: how many meals this hostel skipped (= plates not wasted) since a date.
create function public.saved_plates(p_since date) returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int
  from public.bookings b
  join public.meals m on m.id = b.meal_id
  where b.status = 'skipped'
    and m.hostel_id = public.my_hostel_id()
    and m.date >= p_since
$$;

-- ---------------------------------------------------------------- manager functions

-- Headcount for a meal. Rule 10. Only the mess manager of that hostel may ask.
create function public.meal_headcount(p_meal_id uuid)
returns table (booked integer, skipped integer)
language plpgsql stable security definer set search_path = public as $$
declare
  v_hostel uuid;
begin
  select m.hostel_id into v_hostel
    from public.meals m join public.hostels h on h.id = m.hostel_id
    where m.id = p_meal_id and h.mess_manager_id = auth.uid();
  if v_hostel is null then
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

-- ---------------------------------------------------------------- server-only functions

-- Cutoff charge. Rule 8: every active student who did not skip pays once.
-- Safe to run twice: the unique index stops a second charge.
create function public.close_meal(p_meal_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  with charged as (
    insert into public.wallet_transactions (student_id, amount_paise, kind, status, meal_id)
    select s.id, m.price_paise, 'meal', 'paid', m.id
    from public.meals m
    join public.students s on s.hostel_id = m.hostel_id and s.active
    where m.id = p_meal_id
      and m.price_paise > 0
      and now() >= m.cutoff_at
      and not exists (
        select 1 from public.bookings b
        where b.student_id = s.id and b.meal_id = m.id and b.status = 'skipped'
      )
    on conflict (student_id, meal_id) where kind = 'meal' do nothing
    returning student_id, amount_paise
  ), debited as (
    update public.wallets w set balance_paise = w.balance_paise - c.amount_paise
    from charged c where w.student_id = c.student_id
    returning 1
  )
  select count(*) into v_count from debited;

  update public.meals set closed = true where id = p_meal_id and now() >= cutoff_at;
  return v_count;
end;
$$;

-- Move a top-up from pending to paid/failed. Wallet rules 2 and 4:
-- only a pending row changes, so a repeated confirmation credits nothing.
create function public.settle_topup(p_gateway_ref text, p_status text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_student uuid;
  v_amount bigint;
begin
  if p_status not in ('paid', 'failed') then
    raise exception 'bad status';
  end if;
  update public.wallet_transactions
    set status = p_status::public.tx_status, updated_at = now()
    where gateway_ref = p_gateway_ref and kind = 'topup' and status = 'pending'
    returning student_id, amount_paise into v_student, v_amount;
  if v_student is null then
    return 'no_change';
  end if;
  if p_status = 'paid' then
    insert into public.wallets (student_id, balance_paise) values (v_student, v_amount)
      on conflict (student_id) do update set balance_paise = public.wallets.balance_paise + excluded.balance_paise;
    return 'credited';
  end if;
  return 'failed';
end;
$$;

-- ---------------------------------------------------------------- who may call what

revoke execute on all functions in schema public from public, anon;

grant execute on function public.my_student_id() to authenticated;
grant execute on function public.my_hostel_id() to authenticated;
grant execute on function public.claim_student() to authenticated;
grant execute on function public.set_booking(uuid, text, text) to authenticated;
grant execute on function public.set_bookings_bulk(uuid[], text, text) to authenticated;
grant execute on function public.saved_plates(date) to authenticated;
grant execute on function public.meal_headcount(uuid) to authenticated;

-- Money functions: server (service_role) only.
revoke execute on function public.close_meal(uuid) from authenticated;
revoke execute on function public.settle_topup(text, text) from authenticated;
grant execute on function public.close_meal(uuid) to service_role;
grant execute on function public.settle_topup(text, text) to service_role;
