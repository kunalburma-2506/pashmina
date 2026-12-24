-- Pashmina: each hostel sets its own meal prices and skip deadlines. Until now they were
-- fixed inside ensure_meals.

alter table public.meal_times
  add column price_paise integer check (price_paise between 0 and 100000),
  add column skip_until time,                              -- India time
  add column skip_day_before boolean not null default false; -- true = the evening before
-- What every hostel had so far.
update public.meal_times set
  price_paise = case type when 'breakfast' then 4000 when 'snacks' then 2500 else 7000 end,
  skip_until = case type when 'breakfast' then time '22:00' when 'lunch' then '10:30' when 'snacks' then '15:00' else '18:00' end,
  skip_day_before = type = 'breakfast';
alter table public.meal_times alter column price_paise set not null, alter column skip_until set not null;

create or replace function public.default_meal_times() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.meal_times (hostel_id, type, serve_from, serve_to, price_paise, skip_until, skip_day_before) values
    (new.id, 'breakfast', '07:15', '08:25', 4000, '22:00', true),
    (new.id, 'lunch', '12:15', '14:00', 7000, '10:30', false),
    (new.id, 'snacks', '16:15', '17:00', 2500, '15:00', false),
    (new.id, 'dinner', '19:15', '20:25', 7000, '18:00', false)
  on conflict do nothing;
  return new;
end;
$$;

-- As in 0005, with the hostel's own prices and deadlines.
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
    select p_hostel_id, d::date, t.type,
           ((d::date - t.skip_day_before::int + t.skip_until) at time zone 'Asia/Kolkata'), t.price_paise
    from generate_series(v_today, v_today + (p_days - 1), interval '1 day') as d
    join public.meal_times t on t.hostel_id = p_hostel_id
    -- Never create a meal whose cutoff has already passed: nobody could skip it, and
    -- the cutoff charge would bill everyone for it straight away.
    where ((d::date - t.skip_day_before::int + t.skip_until) at time zone 'Asia/Kolkata') > now()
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

-- As in 0005, but a meal can't start before its skip deadline.
create or replace function public.set_meal_times(p_times jsonb) returns jsonb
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
    -- Food can't be served while students may still skip it.
    if exists (
      select 1 from jsonb_to_recordset(p_times) as t(type public.meal_type, serve_from time, serve_to time)
      join public.meal_times r on r.hostel_id = v_hostel and r.type = t.type
      where not r.skip_day_before and r.skip_until > t.serve_from
    ) then
      return jsonb_build_object('ok', false, 'reason', 'before_deadline');
    end if;
  exception when data_exception or invalid_text_representation or invalid_parameter_value then
    return jsonb_build_object('ok', false, 'reason', 'bad_times');
  end;
  update public.meal_times r set serve_from = t.serve_from, serve_to = t.serve_to -- every hostel has all 4
    from jsonb_to_recordset(p_times) as t(type public.meal_type, serve_from time, serve_to time)
    where r.hostel_id = v_hostel and r.type = t.type;
  return jsonb_build_object('ok', true);
end;
$$;

-- Change prices and skip deadlines: only the head admin, because it changes what everyone
-- pays. p_rules: the 4 meals, each {type, price_paise, skip_until "10:30", skip_day_before}.
-- It counts for coming meals from tomorrow on. A meal keeps its old price and deadline if its
-- deadline is over, or if the new one would leave less than an hour to skip. A single meal
-- whose price was changed by hand (0 = cancelled) is left as it is.
create function public.set_meal_rules(p_rules jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_hostel uuid := public.my_managed_hostel();
  v_changed integer;
  v_from date;
begin
  if v_hostel is null or not public.is_head_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  begin
    if jsonb_array_length(p_rules) <> 4 or (
      select count(distinct r.type)
      from jsonb_to_recordset(p_rules) as r(type public.meal_type, price_paise integer, skip_until time, skip_day_before boolean)
      where r.price_paise between 0 and 100000 and r.skip_until is not null and r.skip_day_before is not null
    ) <> 4 then
      return jsonb_build_object('ok', false, 'reason', 'bad_rules');
    end if;
    if exists (
      select 1 from jsonb_to_recordset(p_rules) as r(type public.meal_type, price_paise integer, skip_until time, skip_day_before boolean)
      join public.meal_times t on t.hostel_id = v_hostel and t.type = r.type
      where not r.skip_day_before and r.skip_until > t.serve_from
    ) then
      return jsonb_build_object('ok', false, 'reason', 'after_start');
    end if;
  exception when data_exception or invalid_text_representation or invalid_parameter_value then
    return jsonb_build_object('ok', false, 'reason', 'bad_rules');
  end;

  -- First the meals, while meal_times still holds the old prices to compare with.
  with changed as (
    update public.meals m
      set price_paise = r.price_paise,
          cutoff_at = (m.date - r.skip_day_before::int + r.skip_until) at time zone 'Asia/Kolkata'
      from public.meal_times t
      join jsonb_to_recordset(p_rules) as r(type public.meal_type, price_paise integer, skip_until time, skip_day_before boolean) on r.type = t.type
      where m.hostel_id = v_hostel and t.hostel_id = v_hostel and t.type = m.type
        and m.price_paise = t.price_paise
        and m.date > (now() at time zone 'Asia/Kolkata')::date
        and not m.closed and m.cutoff_at > now()
        and (m.date - r.skip_day_before::int + r.skip_until) at time zone 'Asia/Kolkata' > now() + interval '1 hour'
        and (m.price_paise, m.cutoff_at) is distinct from
            (r.price_paise, (m.date - r.skip_day_before::int + r.skip_until) at time zone 'Asia/Kolkata')
      returning m.date
  )
  select count(*)::int, min(date) into v_changed, v_from from changed;

  update public.meal_times t set price_paise = r.price_paise, skip_until = r.skip_until, skip_day_before = r.skip_day_before
    from jsonb_to_recordset(p_rules) as r(type public.meal_type, price_paise integer, skip_until time, skip_day_before boolean)
    where t.hostel_id = v_hostel and t.type = r.type;
  return jsonb_build_object('ok', true, 'changed', v_changed, 'from', v_from);
end;
$$;

revoke execute on function public.set_meal_rules(jsonb) from public, anon, authenticated;
grant execute on function public.set_meal_rules(jsonb) to authenticated;
