-- Pashmina: give one meal's price back to everybody at once (the food wasn't served, or was
-- bad), and one list of every change admins made to wallets. Both only for the head admin.

alter table public.wallet_changes add column batch uuid; -- the same for all lines of one refund for everybody
create index wallet_changes_newest_idx on public.wallet_changes (created_at desc);

-- "Ravi (phone ending 0002)": who is making this change. Admins can rename themselves, but
-- not change their own number.
create function public.admin_signature() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((
    select name || ' (phone ending ' || right(phone, 4) || ')' from public.admins where auth_user_id = auth.uid()
  ), 'Mess manager')
$$;

-- The meals of the last days that were charged, newest first, to choose from.
create function public.charged_meals(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_hostel uuid := public.my_managed_hostel();
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if v_hostel is null or not public.is_head_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc, x.type desc), '[]') from (
      select m.id, m.date, m.type,
        count(*)::int as charged,
        count(r.id)::int as refunded,
        coalesce(sum(t.amount_paise) filter (where r.id is null), 0)::bigint as left_paise
      from public.meals m
      join public.wallet_transactions t on t.meal_id = m.id and t.kind = 'meal' and t.status = 'paid'
      left join public.wallet_transactions r on r.meal_id = m.id and r.student_id = t.student_id and r.kind = 'refund'
      where m.hostel_id = v_hostel and m.date between v_today - least(greatest(coalesce(p_days, 7), 1), 31) and v_today + 1
      group by m.id
    ) x
  );
end;
$$;

-- Give the price back to everyone who paid for this meal and hasn't had it back yet. Doing it
-- twice, or again after a lost answer, never pays anyone twice.
create function public.refund_everyone(p_meal uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_hostel uuid := public.my_managed_hostel();
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
  v_by text;
  v_batch uuid := gen_random_uuid();
  v_people integer;
  v_total bigint;
begin
  if v_hostel is null or not public.is_head_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if length(v_reason) not between 3 and 200 then
    return jsonb_build_object('ok', false, 'reason', 'bad_reason');
  end if;
  if not exists (select 1 from public.meals where id = p_meal and hostel_id = v_hostel) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_by := public.admin_signature();

  -- Not at the same moment as the cutoff charge, which also changes everyone's wallet.
  perform pg_advisory_xact_lock(hashtext('pashmina:run_meal_jobs'));
  -- Then wait for changes to single wallets, always in the same order.
  perform 1 from public.wallets w
    where w.student_id in (select t.student_id from public.wallet_transactions t where t.meal_id = p_meal and t.kind = 'meal')
    order by w.student_id for update;

  with given as (
    insert into public.wallet_transactions (student_id, amount_paise, kind, status, meal_id, reason)
      select t.student_id, t.amount_paise, 'refund', 'paid', p_meal, v_reason
      from public.wallet_transactions t
      where t.meal_id = p_meal and t.kind = 'meal' and t.status = 'paid'
      on conflict (student_id, meal_id) where kind = 'refund' do nothing
      returning id, student_id, amount_paise
  ), noted as (
    insert into public.wallet_changes (tx_id, request_key, made_by, made_by_name, batch)
      select id, gen_random_uuid(), auth.uid(), v_by, v_batch from given
  ), credited as (
    update public.wallets w set balance_paise = w.balance_paise + g.amount_paise
      from given g where w.student_id = g.student_id
  )
  select count(*)::int, coalesce(sum(amount_paise), 0)::bigint into v_people, v_total from given;
  return jsonb_build_object('ok', true, 'people', v_people, 'total_paise', v_total);
end;
$$;

-- Every refund and correction, newest first, 50 at a time. A refund for everybody is one line.
create function public.money_changes(p_before timestamptz default null) returns jsonb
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
    order by min(c.created_at) desc, 1 limit 51
  ) x;
  return jsonb_build_object('lines', v_lines - 50, 'more', jsonb_array_length(v_lines) > 50);
end;
$$;

revoke execute on function
  public.admin_signature(), public.charged_meals(integer), public.refund_everyone(uuid, text), public.money_changes(timestamptz)
  from public, anon, authenticated;
grant execute on function
  public.charged_meals(integer), public.refund_everyone(uuid, text), public.money_changes(timestamptz)
  to authenticated;
