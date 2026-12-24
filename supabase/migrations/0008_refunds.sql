-- Pashmina: refunds and corrections by the mess office.
-- Money that moved is never edited or deleted. Giving a meal's price back, or putting a
-- wrong balance right, is always a NEW line in the student's wallet, with the reason (the
-- student sees it) and, for the admins, who did it.

alter type public.tx_kind add value if not exists 'credit'; -- the office added money
alter type public.tx_kind add value if not exists 'debit';  -- the office took money out

alter table public.wallet_transactions add column reason text check (length(reason) between 3 and 200);
-- A meal can only be given back once per student.
create unique index wallet_tx_one_refund_per_meal
  on public.wallet_transactions (student_id, meal_id) where kind = 'refund';

-- Who made each change. Apart from the wallet, because students can read their own wallet
-- lines but needn't see which member of staff it was.
create table public.wallet_changes (
  tx_id uuid primary key references public.wallet_transactions(id) on delete cascade,
  request_key uuid not null unique, -- the same tap sent twice changes the money once
  made_by uuid references auth.users(id) on delete set null,
  -- As it was then, also when that admin has left. Admins can rename themselves but not change
  -- their own number, so its last digits are kept too.
  made_by_name text not null,
  created_at timestamptz not null default now()
);
alter table public.wallet_changes enable row level security; -- no policies: only the functions below
revoke all on public.wallet_changes from anon, authenticated;
grant all on public.wallet_changes to service_role;

-- May the logged-in admin change this student's money? null = yes, otherwise why not.
-- Staff can't change their own wallet, if they also eat here. The head admin can.
create function public.wallet_change_problem(p_student uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_hostel uuid := public.my_managed_hostel();
  v_student public.students;
begin
  if v_hostel is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into v_student from public.students where id = p_student and hostel_id = v_hostel;
  if not found then
    return 'not_found';
  end if;
  if not public.is_head_admin() and (
    v_student.auth_user_id = auth.uid()
    or exists (select 1 from public.admins a where a.auth_user_id = auth.uid() and a.phone = v_student.phone)
  ) then
    return 'own_wallet';
  end if;
  return null;
end;
$$;

-- The rule above goes by phone number, so staff can't move a student's place to or from their
-- own number either: they could fill that wallet while it looks like someone else's.
create function public.keep_own_student_phone() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_head_admin() and exists (
    select 1 from public.admins a where a.auth_user_id = auth.uid() and a.phone in (old.phone, new.phone)
  ) then
    raise exception 'own student number' using errcode = '42501';
  end if;
  return new;
end;
$$;
-- (runs after students_normalize_phone, which comes first in the alphabet)
create trigger students_own_phone before update of phone on public.students
  for each row when (old.phone is distinct from new.phone) execute function public.keep_own_student_phone();

-- One student's balance and newest wallet lines, for an admin of their hostel.
create function public.student_wallet(p_student uuid, p_limit integer default 40) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_problem text := public.wallet_change_problem(p_student);
  v_limit integer := least(greatest(coalesce(p_limit, 40), 1), 400);
  v_lines jsonb;
begin
  if v_problem = 'not_found' then
    return jsonb_build_object('ok', false, 'reason', v_problem);
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id), '[]') into v_lines from (
    select t.id, t.amount_paise, t.kind, t.status, t.created_at, t.reason, c.made_by_name as by,
      case when m.id is not null then jsonb_build_object('type', m.type, 'date', m.date) end as meals,
      t.kind = 'meal' and (
        exists (select 1 from public.meal_passes p where p.student_id = p_student and p.meal_id = t.meal_id)
        or exists (select 1 from public.bookings b where b.student_id = p_student and b.meal_id = t.meal_id and b.status = 'consumed')
      ) as eaten,
      t.kind = 'meal' and exists (
        select 1 from public.wallet_transactions r
        where r.student_id = p_student and r.meal_id = t.meal_id and r.kind = 'refund'
      ) as refunded
    from public.wallet_transactions t
    left join public.meals m on m.id = t.meal_id
    left join public.wallet_changes c on c.tx_id = t.id
    where t.student_id = p_student
    order by t.created_at desc, t.id limit v_limit
  ) x;
  return jsonb_build_object(
    'ok', true,
    'balance_paise', coalesce((select balance_paise from public.wallets where student_id = p_student), 0),
    'problem', v_problem, -- 'own_wallet': may look, not change
    'lines', v_lines,
    'more', (select count(*) from public.wallet_transactions where student_id = p_student) > v_limit
  );
end;
$$;

-- The one place where an admin's change moves money. p_amount is always positive; the kind
-- says which way it goes. Only called by the two functions after it, which check first.
create function public.change_wallet(p_student uuid, p_kind public.tx_kind, p_amount bigint, p_meal uuid, p_reason text, p_key uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
  v_balance bigint;
  v_before public.wallet_transactions;
  v_tx uuid;
begin
  if length(v_reason) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'reason', 'bad_reason');
  end if;
  if p_key is null then
    return jsonb_build_object('ok', false, 'reason', 'bad_key');
  end if;
  -- One change at a time per wallet, so the checks below can't be overtaken.
  insert into public.wallets (student_id) values (p_student) on conflict do nothing;
  select balance_paise into v_balance from public.wallets where student_id = p_student for update;

  -- The same tap again (its answer got lost): say what happened, change nothing.
  select t.* into v_before from public.wallet_changes c join public.wallet_transactions t on t.id = c.tx_id
    where c.request_key = p_key;
  if found then
    if v_before.student_id = p_student and v_before.kind = p_kind and v_before.amount_paise = p_amount
       and v_before.meal_id is not distinct from p_meal and v_before.reason = v_reason then
      return jsonb_build_object('ok', true, 'balance_paise', v_balance, 'again', true);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'other_saved'); -- the first try was saved, with other details
  end if;
  if p_kind = 'refund' and exists (
    select 1 from public.wallet_transactions where student_id = p_student and meal_id = p_meal and kind = 'refund'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'already_refunded');
  end if;

  insert into public.wallet_transactions (student_id, amount_paise, kind, status, meal_id, reason)
    values (p_student, p_amount, p_kind, 'paid', p_meal, v_reason) returning id into v_tx;
  insert into public.wallet_changes (tx_id, request_key, made_by, made_by_name)
    values (v_tx, p_key, auth.uid(), coalesce((
      select name || ' (phone ending ' || right(phone, 4) || ')' from public.admins where auth_user_id = auth.uid()
    ), 'Mess manager'));
  update public.wallets set balance_paise = balance_paise + case when p_kind::text = 'debit' then -p_amount else p_amount end
    where student_id = p_student returning balance_paise into v_balance;
  return jsonb_build_object('ok', true, 'balance_paise', v_balance);
end;
$$;

-- Give back the whole price of one charged meal. It goes to the wallet, not to a bank.
create function public.refund_meal(p_tx uuid, p_reason text, p_key uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tx public.wallet_transactions;
  v_problem text;
begin
  select * into v_tx from public.wallet_transactions where id = p_tx and kind = 'meal' and status = 'paid';
  -- also when nothing was found, so someone who isn't an admin learns nothing
  v_problem := public.wallet_change_problem(v_tx.student_id);
  if v_problem is not null then
    return jsonb_build_object('ok', false, 'reason', v_problem);
  end if;
  return public.change_wallet(v_tx.student_id, 'refund', v_tx.amount_paise, v_tx.meal_id, p_reason, p_key);
end;
$$;

-- Put a wrong balance right: p_amount_paise above 0 adds money, below 0 takes it out.
-- At most 5,000 rupees at a time, so a slip of the finger stays small.
create function public.correct_wallet(p_student uuid, p_amount_paise bigint, p_reason text, p_key uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_problem text := public.wallet_change_problem(p_student);
begin
  if v_problem is not null then
    return jsonb_build_object('ok', false, 'reason', v_problem);
  end if;
  if p_amount_paise is null or p_amount_paise = 0 or p_amount_paise not between -500000 and 500000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_amount');
  end if;
  return public.change_wallet(p_student, case when p_amount_paise > 0 then 'credit' else 'debit' end::public.tx_kind,
    abs(p_amount_paise), null, p_reason, p_key);
end;
$$;

-- As in 0005, plus: was this meal's price given back?
create or replace function public.my_history(p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'date', m.date, 'type', m.type, 'cutoff_at', m.cutoff_at,
      'status', coalesce(b.status::text, 'booked'), 'changed_at', b.updated_at, 'scanned_at', p.used_at,
      'price_paise', t.amount_paise,
      'refunded', exists (
        select 1 from public.wallet_transactions r where r.student_id = s.id and r.meal_id = m.id and r.kind = 'refund'
      )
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

revoke execute on function
  public.wallet_change_problem(uuid), public.keep_own_student_phone(), public.change_wallet(uuid, public.tx_kind, bigint, uuid, text, uuid),
  public.student_wallet(uuid, integer), public.refund_meal(uuid, text, uuid), public.correct_wallet(uuid, bigint, text, uuid)
  from public, anon, authenticated;
grant execute on function
  public.student_wallet(uuid, integer), public.refund_meal(uuid, text, uuid), public.correct_wallet(uuid, bigint, text, uuid)
  to authenticated;
