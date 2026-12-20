# Pashmina

*Mess food, woven in calmly.* A student-first hostel mess app: meals are **on by
default**, you **skip in one tap** before cutoff, and your **money always shows where
it is**. The full plan is in [plan.md](plan.md).

**Pashmina's own features**
- **The Loom**: skip many meals of the week in one tap.
- **Meal Pass**: a signed QR per meal that still shows with no signal.
- **Ledger Thread**: every top-up shows *started → waiting for bank → paid / failed*,
  and stuck payments are re-checked automatically.
- **Saved Plates**: students see how many plates their hostel saved by skipping early.

> Status: **Phase 1 scaffold**. All tests pass and the app builds, but it has
> **not yet been run against a real Supabase project or Razorpay test account**
> (no keys were set while building). Fake hostel data only.

---

## What's inside

| Folder | What it does |
|---|---|
| `plan.md` | The product plan: scope, rules in plain words, data model, phases |
| `lib/rules/` | Booking and wallet rules as small functions (the readable spec) |
| `lib/mealPass.ts` | Signs and checks Meal Pass QR codes (Ed25519) |
| `lib/razorpay.ts` | Creates orders, checks Razorpay signatures |
| `supabase/migrations/0001_init.sql` | Tables, **RLS on every table**, booking and money functions |
| `supabase/seed.sql` | A fake hostel with 2,000 fake students and a week of meals |
| `app/` | Screens: `/login`, `/` (Today), `/loom`, `/pass`, `/wallet`, `/manager`, `/counter` |
| `app/api/` | Server routes: top-up, Razorpay webhook, re-check, Meal Pass, cron |
| `tests/` | One test per booking and wallet rule, plus database tests |
| `load/skip-rush.js` | k6 load test: 2,000 students in 60 seconds |

## Tests

```powershell
npm test
```

- `tests/booking.test.ts` and `tests/wallet.test.ts`: one test per rule from plan.md.
- `tests/db.test.ts`: runs the **real SQL migration and seed** inside PGlite (Postgres
  in WebAssembly) with a small stand-in for Supabase's login system. It checks RLS
  (students only see their own rows, the browser can't write tables), the cutoff,
  same-tap-twice, the Loom, headcounts, the cutoff charge, and that a payment is
  credited only once.
- `tests/mealPass.test.ts`, `tests/razorpay.test.ts`: signatures.

## Run it on your laptop

1. Install: `npm install`
2. Make a free Supabase project. In **SQL editor**, run
   `supabase/migrations/0001_init.sql`, then `supabase/seed.sql`.
   In `seed.sql` there are commented lines to add **your own phone number** so you
   can log in.
3. Supabase > **Authentication > Providers > Phone**: turn it on and pick an SMS
   provider (Twilio, MessageBird, Vonage…). Set the OTP expiry to a few minutes.
   Every "Send code" press creates a **new** code.
4. Razorpay: make an account, switch to **Test Mode**, copy the test API keys.
5. Copy `.env.example` to `.env.local` and fill it in. Make the Meal Pass keys with:
   ```powershell
   npm run make-pass-keys
   ```
   `.env.local` is git-ignored. Never paste keys into code.
6. Start: `npm run dev`, open http://localhost:3000

**Mess manager:** log in once with the manager's phone, then run the commented
`update public.hostels ...` line at the end of `seed.sql`. They will land on
`/manager`, which shows numbers only.

## Counter screen (scanning Meal Passes)

Open **/counter** on the phone or tablet at the mess counter (the manager's Headcount
screen has a button for it). Log in there once as the mess manager, **while online**.

- It saves the public key and a week of meals, so after that it keeps working with
  **no internet**: it checks each pass's signature on the device and remembers every
  pass it accepted, so the same pass is refused the second time.
- Big green ✓ = serve. Big red ✕ says why: already used (with the time), wrong meal,
  wrong day, other hostel, or not a real pass.
- Accepted passes are sent to the server every 15 seconds when online. The server
  checks every signature again (browsers can't record passes directly, not even with
  the manager login), marks the meal as eaten, and flags these for the mess office:
  a pass already used at **another** counter, a student who had **skipped** that meal,
  a **paused** account, and passes sent more than a week late.
- "Ready for offline" at the top means the page itself is saved on the phone, so it
  opens even with no internet.
- A counter left open in two tabs shares one memory, so a pass can't slip through twice.
- The camera needs **https** (or localhost). A USB/Bluetooth QR scanner that types
  into the text box also works.
- Keep the counter logged in. If its login expires while offline, it still checks
  passes and sends them once you log in again.

## Payments (test mode)

- Top-ups open Razorpay's own checkout. Pashmina never sees card or bank details.
- Razorpay > Settings > **Webhooks**: URL `https://<your-site>/api/razorpay/webhook`,
  events `order.paid` and `payment.captured`, secret = `RAZORPAY_WEBHOOK_SECRET`.
  (On localhost, webhooks can't reach you; the checkout's own confirmation and the
  automatic re-check still update the wallet.)
- Going live needs Razorpay business verification. Stay in test mode for the pilot
  until that is sorted.

## Cutoff charge and stuck payments

`/api/cron/close-meals` charges meals whose cutoff has passed (skipped meals are free)
and re-checks top-ups stuck in "pending". Call it every 5 minutes with header
`Authorization: Bearer <CRON_SECRET>` from any scheduler (Supabase `pg_cron` + `pg_net`,
GitHub Actions, or cron-job.org). Running it twice never charges twice.

## Load test (Phase 1 gate)

Needs [k6](https://k6.io) and the fake seed data.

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
- Personal data (DPDP Act): keep only name, phone and room, ask consent, allow
  deletion. Not legal advice; check with the college.
