# Pashmina

*Mess food, woven in calmly.* A student-first hostel mess app: meals are **on by
default**, you **skip in one tap** before cutoff, and your **money always shows where
it is**. The full plan is in [plan.md](plan.md).

**Pashmina's own features**
- **The Loom**: skip many meals of the week in one tap.
- **Meal Pass**: a signed QR per meal, fetched in the background and saved on the
  phone, so it still shows with no signal at the counter.
- **Ledger Thread**: every top-up shows *started → waiting for bank → paid / failed*,
  and stuck payments are re-checked automatically.
- **Saved Plates**: students see how many plates their hostel saved by skipping early.
- **Counter screen**: the mess counter scans Meal Passes, even offline.

> Status: Phase 1 + counter. Tests pass and the app builds. Fake hostel data only.
> Razorpay is in **test mode**.

---

## What's inside

| Path | What it does |
|---|---|
| `plan.md` | The product plan: scope, rules in plain words, data model, phases |
| `lib/rules/` | Booking and wallet rules as small functions (the readable spec) |
| `lib/mealPass.ts`, `lib/passCheck.ts` | Sign Meal Passes (server) and check them offline (counter) |
| `lib/razorpay.ts` | Creates orders, checks Razorpay signatures |
| `supabase/migrations/0001_init.sql` | Tables, table access, **RLS on every table**, booking and money functions |
| `supabase/migrations/0002_counter.sql` | Counter sync and "plates served" functions |
| `supabase/migrations/0003_round2_fixes.sql` | Brings the meal-cutoff fix to databases set up before it |
| `supabase/seed.sql` | A fake hostel with 2,000 fake students and a week of meals |
| `scripts/db-setup.mjs` | `npm run db:setup`: runs all of the above on your Supabase project |
| `app/` | Screens: `/login`, `/` (Today), `/loom`, `/pass`, `/wallet`, `/manager`, `/counter` |
| `app/api/` | Server routes: top-up, Razorpay webhook, re-check, Meal Pass, counter sync, cron |
| `app/sw.js/route.ts` | The offline helper (service worker), new version every build |
| `tests/` | One test per booking and wallet rule, plus database tests |
| `load/skip-rush.js` | k6 load test: 2,000 students in 60 seconds |

## Tests

```powershell
npm test
```

- `tests/booking.test.ts`, `tests/wallet.test.ts`: one test per rule from plan.md.
- `tests/db.test.ts`: runs the **real SQL** (all migrations + seed) inside PGlite
  (Postgres in WebAssembly) with a small stand-in for Supabase's login system. It
  starts from "every role can do everything" and checks the migration takes that
  away: students only read their own rows, the browser can't write tables, visitors
  can't read anything, money functions are server-only.
- `tests/passCheck.test.ts`, `tests/counterStore.test.ts`, `tests/counterSync.test.ts`:
  the counter's offline checks and memory.

## Set it up (about 15 minutes, free)

1. **Install:** `npm install`
2. **Supabase project:** on supabase.com make a new project (Mumbai region is
   closest). Keep the database password.
3. **`.env.local`:** copy `.env.example` to `.env.local` and fill in the 4 Supabase
   values (URL, publishable key, secret key, Session pooler connection string with
   [YOUR-PASSWORD] left in it) and your database password on its own line.
   Make the Meal Pass keys with `npm run make-pass-keys` and paste both lines in.
   Put any long random text in `CRON_SECRET`. `.env.local` is git-ignored.
4. **Database:** this creates the tables, loads the fake hostel and makes the demo
   mess manager login. Safe to run again.
   ```powershell
   npm run db:setup
   ```
5. **Phone login without SMS costs:** Supabase > Authentication > Sign In / Providers
   > **Phone** > switch it on. Pick Twilio as the SMS provider and type placeholder
   values (nothing is sent to test numbers). Under **Test phone numbers and OTPs**
   paste `919999000001=123456,919000000000=654321`, set "valid until" a few months
   ahead, and save.
6. **Run:** `npm run dev`, then open http://localhost:3000
   - Student: **99990 00001**, code **123456**
   - Mess manager: **90000 00000**, code **654321** (lands on Headcount)

**Changing the database later:** never edit a file in `supabase/migrations` that has
already run. Add a new one with the next number (`0004_...sql`) and run
`npm run db:setup` again. It stops with a message if an applied file was edited.

To log in with your own number, add yourself as a student (10 digits are fine, 91
is added automatically), for example in the Supabase SQL editor:
`insert into students (name, phone, hostel_id) values ('Your Name', '98XXXXXXXX', '00000000-0000-4000-8000-000000000001');`
Real numbers need a real SMS provider in step 5.

**Top-ups** need Razorpay test keys (see Payments). Without them the Wallet says
top-ups aren't switched on yet; everything else works.

## Offline features and phones

- `npm run dev` is for building. The **offline helper only runs in a production
  build**: `npm run build`, then `npm run start`.
- Phones need **https** for the camera, for checking pass signatures, and for the
  offline helper. A phone on your wifi opening `http://192.168…` won't work. The
  simplest way is to deploy (for example Vercel's free plan, with the same
  environment variables), or use an https tunnel to your laptop.
- After a student opens the app once online, **Meal Pass** works with no signal: it
  shows the passes saved on the phone, even if the login has expired.

## Counter screen (scanning Meal Passes)

Open **/counter** on the phone or tablet at the mess counter (Headcount has a button
for it). Log in there once as the mess manager, **while online**, over https.

- It saves the public key and a week of meals, so after that it keeps working with
  **no internet**. It checks each pass's signature on the device and remembers every
  pass it accepted, so the same pass is refused the second time.
- Big green ✓ = serve. Big red ✕ says why: already used (with the time), wrong meal
  (with a "Serve lunch now" button), wrong day, other hostel, or not a real pass.
- Accepted passes are sent to the server every 15 seconds when online. The server
  checks every signature again (browsers can't record passes directly, not even with
  the manager login), marks the meal as eaten, and flags these for the mess office:
  a pass already used at **another** counter, a student who had **skipped** that meal,
  a **paused** account, and passes sent more than a week late.
- "Ready for offline" at the top means the page itself is saved on the phone. While it says
  "not saved for offline yet", keep the counter online; it keeps trying by itself.
- A USB/Bluetooth QR scanner works anywhere on the page (still over https).
- If the login expires while offline, it keeps checking passes and sends them after
  the next login.

## Payments (test mode)

- Top-ups open Razorpay's own checkout (it closes itself after 15 minutes). Pashmina
  never sees card or bank details.
- Razorpay > Settings > **Webhooks**: URL `https://<your-site>/api/razorpay/webhook`,
  events `order.paid` and `payment.captured`, secret = `RAZORPAY_WEBHOOK_SECRET`.
  (On localhost webhooks can't reach you; the checkout's own confirmation and the
  automatic re-check still update the wallet.)
- A Razorpay outage or a wrong key never marks a payment "failed". If Razorpay later
  confirms a payment that was marked failed, it is still credited (once).
- Going live needs Razorpay business verification. Stay in test mode for the pilot.

## The background job (cron)

`/api/cron/close-meals` does three things: adds the coming week's meals (so meals
never run out), charges meals whose cutoff has passed (skipped meals are free), and
re-checks top-ups stuck in "pending". Call it every 5 minutes with the header
`Authorization: Bearer <CRON_SECRET>` from any scheduler (Supabase `pg_cron` +
`pg_net`, GitHub Actions, or cron-job.org). Running it twice never charges twice.
Until a scheduler is set up, re-running `npm run db:setup` also adds the coming week.

## Load test (Phase 1 gate)

Needs [k6](https://k6.io), the fake seed data, and `SUPABASE_JWT_SECRET` in `.env.local`.

```powershell
npm run load:prepare
```

```powershell
k6 run -e SUPABASE_URL=https://xxxx.supabase.co -e SUPABASE_ANON_KEY=xxxx load/skip-rush.js
```

Pass = p95 under 500 ms, under 1% errors, and no student with two rows for one meal
(the SQL check is at the top of `load/skip-rush.js`).

## Honest notes

- The review research behind the plan rests on about 5 reviews read in depth:
  signals, not statistics.
- Live counts come from one indexed query. Upstash Redis is in the plan, but only if
  the load test shows it's needed.
- `idempotency_keys` grows with every tap; add a nightly clean-up of keys older than
  a week before the pilot.
- Meal cutoff times and prices in `ensure_meals` are placeholders until the mess
  manager decides.
- Personal data (DPDP Act): keep only name, phone and room, ask consent, allow
  deletion. Not legal advice; check with the college.
