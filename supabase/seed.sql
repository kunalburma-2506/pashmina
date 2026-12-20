-- Fake hostel for development and the load test. NO real people.
-- All phone numbers start with 9199990 and are made up.
-- Run after the migration (Supabase SQL editor, or `supabase db reset`).

insert into public.hostels (id, name)
values ('00000000-0000-4000-8000-000000000001', 'Chinar House (fake pilot hostel)')
on conflict (id) do nothing;

-- 2,000 fake students: Student 0001 ... Student 2000, phones 919999000001 ...
insert into public.students (name, phone, hostel_id, room, active)
select
  'Student ' || lpad(n::text, 4, '0'),
  '9199990' || lpad(n::text, 5, '0'),
  '00000000-0000-4000-8000-000000000001',
  'R-' || (100 + (n % 300))::text,
  n % 50 <> 0 -- every 50th student is inactive, to exercise the "active" rule
from generate_series(1, 2000) as n
on conflict (phone) do nothing;

-- Everyone starts with ₹1,000 of fake money.
insert into public.wallets (student_id, balance_paise)
select id, 100000 from public.students
on conflict (student_id) do nothing;

-- Meals for today and the next 6 days. Cutoffs are in India time (IST):
--   breakfast: 10:00 pm the night before, lunch: 10:30 am,
--   snacks: 3:00 pm, dinner: 6:00 pm  (ask the mess manager for real times)
insert into public.meals (hostel_id, date, type, cutoff_at, price_paise)
select
  '00000000-0000-4000-8000-000000000001',
  d::date,
  t.type::public.meal_type,
  ((d::date + t.cutoff_offset) at time zone 'Asia/Kolkata'),
  t.price_paise
from generate_series((now() at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date + 6, interval '1 day') as d  -- India's dates, not the server's (UTC)
cross join (values
  ('breakfast', interval '-2 hours', 4000),
  ('lunch',     interval '10 hours 30 minutes', 7000),
  ('snacks',    interval '15 hours', 2500),
  ('dinner',    interval '18 hours', 7000)
) as t(type, cutoff_offset, price_paise)
on conflict (hostel_id, date, type) do nothing;

-- A simple rotating menu.
insert into public.menu_items (meal_id, name, diet_tag)
select m.id, item.name, item.tag
from public.meals m
cross join lateral (
  select * from (values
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
  where v.type = m.type::text and v.rot = (extract(doy from m.date)::int % 3)
) as item
where not exists (select 1 from public.menu_items mi where mi.meal_id = m.id);

-- To log in yourself during development, add YOUR number (digits, with 91):
-- insert into public.students (name, phone, hostel_id, room)
-- values ('Your Name', '91XXXXXXXXXX', '00000000-0000-4000-8000-000000000001', 'R-101');
-- insert into public.wallets (student_id, balance_paise)
-- select id, 100000 from public.students where phone = '91XXXXXXXXXX';
--
-- To make yourself the mess manager (after logging in once):
-- update public.hostels set mess_manager_id = (select id from auth.users where phone = '91XXXXXXXXXX')
-- where id = '00000000-0000-4000-8000-000000000001';
