-- Pashmina: round-2 fixes for databases set up before them.
-- 0001_init.sql was changed after some databases had already run it, so those
-- databases never got the change. This file brings it to everyone. Running it on a
-- database that already has it changes nothing.
--
-- From now on: never edit a migration that may already have run. Put every new
-- database change in a NEW numbered file (0004_..., 0005_...). npm run db:setup
-- refuses to continue if an applied file was changed.

-- ensure_meals: never create a meal whose cutoff has already passed (nobody could
-- skip it, and the cutoff charge would bill everyone for it straight away).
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
  ), menu as (
    insert into public.menu_items (meal_id, name, diet_tag)
    select n.id, v.name, v.tag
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
    returning 1
  )
  select count(*) into v_count from new_meals;
  return v_count;
end;
$$;

revoke execute on function public.ensure_meals(uuid, integer) from public, anon, authenticated;
grant execute on function public.ensure_meals(uuid, integer) to service_role;
