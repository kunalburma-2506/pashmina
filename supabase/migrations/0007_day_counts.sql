-- The admin home asked two questions per meal (17 trips to the database, every 30 seconds).
-- This answers them all at once: every meal between two days, with how many plates to cook,
-- how many skipped and how many were served. Same counting as meal_headcount and
-- meal_served_count (0005). Only numbers, no students.
create function public.day_counts(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_hostel uuid := public.my_managed_hostel();
  v_active integer;
begin
  if v_hostel is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to - p_from > 31 then
    raise exception 'at most a month at a time' using errcode = '22023';
  end if;
  select count(*)::int into v_active from public.students where hostel_id = v_hostel and active;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'date', m.date, 'type', m.type, 'cutoff_at', m.cutoff_at,
      'booked', v_active - k.skipped, 'skipped', k.skipped,
      'served', (select count(*)::int from public.meal_passes p where p.meal_id = m.id)
    ) order by m.cutoff_at, m.id), '[]')
    from public.meals m
    cross join lateral (
      select count(*)::int as skipped
      from public.bookings b
      join public.students s on s.id = b.student_id and s.hostel_id = v_hostel and s.active
      where b.meal_id = m.id and b.status = 'skipped'
    ) k
    where m.hostel_id = v_hostel and m.date between p_from and p_to
  );
end;
$$;
revoke execute on function public.day_counts(date, date) from public, anon;
grant execute on function public.day_counts(date, date) to authenticated;
