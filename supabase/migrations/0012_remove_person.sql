-- Pashmina: remove someone's details for good, when they leave or ask for it. Only the head
-- admin. With a student go their meals, scans, wallet and its whole history; with everyone
-- their login code and login. What stays is one line without a name: that someone was
-- removed, when, by whom, and how much was left in the wallet.

create table public.removals (
  id uuid primary key default gen_random_uuid(),
  hostel_id uuid not null references public.hostels(id) on delete cascade,
  kind text not null check (kind in ('student', 'admin')),
  balance_paise bigint not null default 0,
  made_by_name text not null,
  created_at timestamptz not null default now()
);
create index removals_newest_idx on public.removals (hostel_id, created_at desc);
alter table public.removals enable row level security; -- no policies: only the functions below
revoke all on public.removals from anon, authenticated;
grant all on public.removals to service_role;

-- p_balance: what the head admin saw in the student's wallet. If it isn't that any more,
-- nothing is removed, so money that has just arrived can't disappear unseen.
-- The answer's "stays": they still have another place here (student or admin), so they can
-- still log in, and the app must say so.
create function public.remove_person(p_kind text, p_id uuid, p_balance bigint default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_hostel uuid := public.my_managed_hostel();
  v_by text;
  v_phone text;
  v_login uuid;
  v_balance bigint := 0;
  v_stays boolean := true;
begin
  if v_hostel is null or p_kind not in ('student', 'admin') or not public.is_head_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_by := public.admin_signature();
  -- Not at the same moment as the cutoff charge, or as a change to people and codes.
  perform pg_advisory_xact_lock(hashtext('pashmina:run_meal_jobs'));
  perform pg_advisory_xact_lock(hashtext('pashmina:codes'));

  if p_kind = 'student' then
    select phone, auth_user_id into v_phone, v_login from public.students where id = p_id and hostel_id = v_hostel for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
    select balance_paise into v_balance from public.wallets where student_id = p_id for update;
    v_balance := coalesce(v_balance, 0);
    -- A payment on its way would have no wallet to arrive in.
    if exists (select 1 from public.wallet_transactions where student_id = p_id and kind = 'topup' and status = 'pending') then
      return jsonb_build_object('ok', false, 'reason', 'payment_waiting');
    end if;
    if p_balance is distinct from v_balance then
      return jsonb_build_object('ok', false, 'reason', 'balance_changed', 'balance_paise', v_balance);
    end if;
    delete from public.students where id = p_id; -- takes meals, scans and wallet with it
  else
    select phone, auth_user_id into v_phone, v_login from public.admins where id = p_id and hostel_id = v_hostel for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
    if v_login = auth.uid() or exists (
      select 1 from public.hostels h join auth.users u on u.id = h.mess_manager_id where u.id = v_login or u.phone = v_phone
    ) then
      return jsonb_build_object('ok', false, 'reason', 'thats_you');
    end if;
    delete from public.admins where id = p_id;
  end if;

  -- The login goes too, unless the same number still has another place: a student who is also
  -- an admin keeps the one that wasn't removed, and can go on logging in.
  if not exists (select 1 from public.students where phone = v_phone or auth_user_id = v_login)
     and not exists (select 1 from public.admins where phone = v_phone or auth_user_id = v_login)
     and not exists (select 1 from public.hostels h join auth.users u on u.id = h.mess_manager_id where u.id = v_login or u.phone = v_phone) then
    delete from public.login_codes where phone = v_phone;
    delete from auth.users where id = v_login or phone = v_phone;
    v_stays := false;
  end if;
  -- And logins that belong to nobody any more: when someone's number was changed, the login
  -- of the old number stayed behind.
  delete from auth.users u where u.phone is not null
    and not exists (select 1 from public.students s where s.auth_user_id = u.id or s.phone = u.phone)
    and not exists (select 1 from public.admins a where a.auth_user_id = u.id or a.phone = u.phone)
    and not exists (select 1 from public.hostels h where h.mess_manager_id = u.id);

  insert into public.removals (hostel_id, kind, balance_paise, made_by_name) values (v_hostel, p_kind, v_balance, v_by);
  return jsonb_build_object('ok', true, 'stays', v_stays);
end;
$$;

-- As in 0011, plus the removals.
create or replace function public.money_changes(p_before timestamptz default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_hostel uuid := public.my_managed_hostel();
  v_lines jsonb;
begin
  if v_hostel is null or not public.is_head_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id), '[]') into v_lines from (
    select coalesce(c.batch, c.tx_id) as id, min(c.created_at) as created_at, c.batch is not null as everyone,
      count(*)::int as people, sum(t.amount_paise)::bigint as amount_paise,
      min(t.kind::text) as kind, min(t.reason) as reason, min(c.made_by_name) as by,
      case when c.batch is null then min(s.name) end as student,
      case when c.batch is null then min(s.room) end as room,
      (select jsonb_build_object('type', m.type, 'date', m.date) from public.meals m where m.id = min(t.meal_id::text)::uuid) as meals
    from public.wallet_changes c
    join public.wallet_transactions t on t.id = c.tx_id
    join public.students s on s.id = t.student_id
    where s.hostel_id = v_hostel and (p_before is null or c.created_at < p_before)
    group by coalesce(c.batch, c.tx_id), c.batch
    union all
    select r.id, r.created_at, false, 1, r.balance_paise, 'removed', r.kind, r.made_by_name, null, null, null
    from public.removals r where r.hostel_id = v_hostel and (p_before is null or r.created_at < p_before)
    order by 2 desc, 1 limit 51
  ) x;
  return jsonb_build_object('lines', v_lines - 50, 'more', jsonb_array_length(v_lines) > 50);
end;
$$;

revoke execute on function public.remove_person(text, uuid, bigint) from public, anon, authenticated;
grant execute on function public.remove_person(text, uuid, bigint) to authenticated;
