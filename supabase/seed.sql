-- Fake hostel for development and the load test. NO real people.
-- All student phone numbers start with 9199990 and are made up.
-- Run after ALL files in supabase/migrations (`npm run db:setup` does both).
-- Safe to run again: nothing that already exists is changed.

insert into public.hostels (id, name)
values ('00000000-0000-4000-8000-000000000001', 'Chinar House (fake pilot hostel)')
on conflict (id) do nothing;

-- 2,000 fake students: Student 0001 ... Student 2000, phones 919999000001 ...
-- (Each new student gets a ₹0 wallet automatically.)
insert into public.students (name, phone, hostel_id, room, active)
select
  'Student ' || lpad(n::text, 4, '0'),
  '9199990' || lpad(n::text, 5, '0'),
  '00000000-0000-4000-8000-000000000001',
  'R-' || (100 + (n % 300))::text,
  n % 50 <> 0 -- every 50th student is inactive, to exercise the "active" rule
from generate_series(1, 2000) as n
on conflict (phone) do nothing;

-- Fake students start with ₹1,000 of fake money (only wallets never used yet).
update public.wallets w
set balance_paise = 100000
from public.students s
where s.id = w.student_id
  and s.phone like '9199990%'
  and w.balance_paise = 0
  and not exists (select 1 from public.wallet_transactions t where t.student_id = s.id);

-- Meals and menu for today and the next 6 days (India dates). The cron job keeps
-- adding the coming days, so meals never run out.
select public.ensure_meals('00000000-0000-4000-8000-000000000001', 7);

-- To log in yourself, add YOUR number (10 digits are fine; 91 is added for you):
-- insert into public.students (name, phone, hostel_id, room)
-- values ('Your Name', '98XXXXXXXX', '00000000-0000-4000-8000-000000000001', 'R-101');
--
-- The demo mess manager (phone 91 90000 00000) is created by `npm run db:setup`.
