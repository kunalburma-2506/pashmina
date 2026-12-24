# Pashmina

*Mess food, woven in calmly.* A student-first hostel mess app: meals are **on by
default**, you **skip in one tap** before cutoff, and your **money always shows where
it is**. The full plan is in [plan.md](plan.md).

**Pashmina's own features**
- **Two sides, one app**: the first page asks *Student* or *Admin*.
- **Today, woven**: the home screen shows the day as cloth, one thread per meal. Skip a
  meal and its thread is pulled out.
- **Plan my week** (the Loom): skip many meals of the week in one tap.
- **Booking history**: every meal, with the time your pass was scanned.
- **Meal Pass**: a signed QR per meal, fetched in the background and saved on the
  phone, so it still shows with no signal at the counter.
- **Ledger Thread**: every top-up shows *started → waiting for bank → paid / failed*,
  and stuck payments are re-checked automatically.
- **Saved Plates**: students see how many plates their hostel saved by skipping early.
- **Counter screen**: scans Meal Passes, even offline, and picks the meal by the clock.
- **Mess office**: edit the menu and serving times, add people, make login codes.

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
| `supabase/migrations/0004_meal_jobs.sql` | The background job: next week's meals, cutoff charge, nightly clean-up |
| `supabase/migrations/0005_people_menu.sql` | Admins, profiles, history, login codes, menu editing, serving times |
| `supabase/migrations/0006_permanent_codes.sql` | Permanent login codes, test money for new students |
| `supabase/seed.sql` | A fake hostel with 2,000 fake students and a week of meals |
| `scripts/db-setup.mjs` | `npm run db:setup`: runs all of the above on your Supabase project |
| `scripts/db-backup.mjs` | `npm run db:backup` and `npm run db:restore`: a private copy of all data on this PC |
| `scripts/db-schedule.mjs` | `npm run db:schedule`: turns the background job on or off, or shows how it's going |
| `scripts/head-admin.mjs` | `npm run head-admin <number>`: makes you the head admin and prints a login code |
| `app/` | Student screens: `/`, `/meals`, `/loom`, `/pass`, `/history`, `/wallet`, `/me`. Admin: `/manager`, `/counter`, `/menu`, `/people`, `/account`. First page: `/login` |
| `lib/serving.ts` | Which meal is being served now (the counter and the home screens use it) |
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
   ahead, and save. Only for trying it out: remove them again before the app is public.
6. **Run:** `npm run dev`, then open http://localhost:3000
   - Student: **99990 00001**, code **123456**
   - Admin: **90000 00000**, code **654321**

**Changing the database later:** never edit a file in `supabase/migrations` that has
already run. Add a new one with the next number (`0013_...sql`) and run
`npm run db:setup` again. It stops with a message if an applied file was edited. The made-up
hostel is only added to a database that has none, so what you removed stays away.

## Real people and login codes

**1. Make yourself the head admin** with your own number. It prints a login code:

```powershell
npm run head-admin 98XXXXXXXX
```

In the app choose **Admin**, type your number, then the code. The code is permanent: keep it
like a password. Run the command again only to replace it. The demo admin is paused.

**2. Add students and other admins** in the app under **People**. Each person gets a login
code of their own (like K7QM-4XPD), shown once: send it to them. It keeps working until you
tap **Replace the code**, which also logs them out everywhere. Codes are stored scrambled,
so nobody can look one up later. Only the head admin can add admins or make their codes.

**Refunds and wrong charges:** People > the student > **Wallet and refunds**. Give back the
price of a meal (once per meal), or add or take money with **Correct the balance**. It always
needs a reason, which the student sees. Money goes into the Pashmina wallet, not to a bank.
Staff can't change their own wallet; the head admin can. Nothing is ever deleted, except when
a person is removed for good.
The head admin also has Profile > **Refunds and money changes**: every change anyone made, and
**Refund a meal for everyone**.

**When someone leaves:** People > the person > **Remove for good** (head admin only). It deletes
their details, meals, wallet history and login. Their lines also leave **Refunds and money
changes**, and a refund for everyone then counts one person less. Someone who is both a student and
an admin has to be removed in both lists. Pay back real money that is left first: the wallet
is gone afterwards. To stop meals and charges only for a while, pause them instead. Old backup
files still hold them, so delete those too if someone asked to be removed.

**Prices and skip deadlines:** Menu > **Prices and skip times** (head admin only). They count from
tomorrow. 0 means free: such a meal is never charged.

**Trying it with friends?** `npm run test-money 1000` gives every new student 1,000 rupees of
test money. Turn it off before real use: `npm run test-money off`.

**3. Before real people use it**, remove the test numbers in Supabase (Authentication >
Sign In / Providers > Phone). Their codes are printed in this public file.

**Codes by SMS** cost money, with any SMS company. The app is ready for it: put real
Twilio details in the same Supabase page and "Text me a code" starts working. Until then it
tells people to ask the mess office.

**Top-ups** need Razorpay test keys (see Payments). Without them the Wallet says
top-ups aren't switched on yet; everything else works.

## Backups

Supabase's free plan may not keep backups for you. This saves everything in one file, in the
folder `Pashmina-Backups` next to this one:

```powershell
npm run db:backup
```

Do it before every database change, and once a week in real use. The file holds real names,
phone numbers and wallets: keep it private and never put it in this project.

**Putting one back** works only into an empty database, so it can never write over anything:

1. If the old project still runs, stop its timers: `npm run db:schedule off` and
   `npm run db:schedule payments off`.
2. Make a new Supabase project, put its settings in `.env.local`, and switch on phone login
   there ("Set it up", step 5, without the test numbers).
3. `npm run db:setup empty`
4. `npm run db:restore` and the path of the file.
5. `npm run head-admin 98XXXXXXXX` with the head admin's number.
6. `npm run vercel:env`, then `npx vercel --prod`: only now does the online app use the new
   project. Log in there once to check it.
7. Everyone needs a new login code (People), because codes only work with the old project's key.
8. Last, the timers ("The background job"). Meals whose deadline passed since the backup are then
   charged, also to students who skipped them after it: those skips aren't in the file. Give
   that money back under Profile > **Refunds and money changes**.

## Offline features and phones

- `npm run dev` is for building. The **offline helper only runs in a production
  build**: `npm run build`, then `npm run start`.
- Phones need **https** for the camera, for checking pass signatures, and for the
  offline helper. A phone on your wifi opening `http://192.168…` won't work. The
  simplest way is to deploy (for example Vercel's free plan, with the same
  environment variables), or use an https tunnel to your laptop.
- After a student opens the app once online, **Meal Pass** works with no signal: it
  shows the passes saved on the phone, even if the login has expired.

## Put it online (Vercel, free plan)

Gives the app its own https address, so the camera and offline mode work on every phone.
Uploads straight from this computer; it does not need GitHub.

1. `npx vercel login`, then `npx vercel link` (make a new project called pashmina).
2. `npm run vercel:env` sends the settings the online app needs. The database password
   stays on your computer.
3. `npx vercel --prod` puts it online. Run this again after every change. If there is a new
   file in `supabase/migrations`, run `npm run db:setup` **first**: the new app may need it.

The address is public. Do "Real people and login codes" above first, or anyone can log in
with the demo admin number.

## Android app (APK)

The APK only opens the website full screen, so it never needs a new version when the app
changes. Made with PWABuilder (pwabuilder.com) as `app.vercel.pashmina_lovat.twa`.

- `public/.well-known/assetlinks.json` tells Android that the app belongs to this website.
  Without it, or with another signing key, a browser bar shows at the top.
- The signing key is **not** in this project and must never be: keep it safe, because a newer
  APK only installs over the old one with the same key.
- Another web address, name or icon does need a new APK.

## Counter screen (scanning Meal Passes)

Open **/counter** on the phone or tablet at the mess counter (the admin home has a button
for it). Log in there once as an admin, **while online**, over https.

- It picks the meal by the clock: Breakfast in the morning, then each next meal from 30
  minutes before it starts. You can pick another by hand; that holds until the next meal.
  Set the serving times under **Menu > Times**.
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
- **Optional**, a payment then arrives in seconds instead of minutes (see "The background job"
  for the check that needs nothing at Razorpay). Razorpay > Settings > **Webhooks**: URL `https://<your-site>/api/razorpay/webhook`,
  events `order.paid` and `payment.captured`, secret = `RAZORPAY_WEBHOOK_SECRET`.
  (On localhost webhooks can't reach you; the checkout's own confirmation and the
  automatic re-check still update the wallet.)
- A Razorpay outage or a wrong key never marks a payment "failed". If Razorpay later
  confirms a payment that was marked failed, it is still credited (once).
- Going live needs Razorpay business verification. Stay in test mode for the pilot.

## The background job

Every few minutes something has to add the coming week's meals (so meals never run
out) and charge the meals whose cutoff has passed (skipped meals are free). The
database can do this by itself, with Supabase's built-in timer. No website or PC has
to stay on.

Turn it on (run `npm run db:setup` once before, so the database has the job):

```powershell
npm run db:schedule
```

- **It charges wallets.** Meals already past their cutoff are charged first.
- See how it's going: `npm run db:schedule status`. It shows the last run, anything
  that failed, and how many meals are still waiting.
- Turn it off: `npm run db:schedule off`.
- No student is ever charged twice for a meal, however often the job runs. If one meal
  fails, the others still go through and that one is tried again 5 minutes later.
- Someone added (or un-paused) after a cutoff pays for that meal only if they ate it.
- Every night at 3 am it also deletes week-old records of taps and of its own runs.

**Payments when the student closes the app.** Only the website can ask Razorpay whether a
payment went through. So the timer looks every minute, and wakes the website when a top-up
is waiting. The money arrives within a few minutes, whatever the student does. Once the app
is online, put its address in `.env.local` as `PASHMINA_SITE_URL` and run:

```powershell
npm run db:schedule payments
```

- Run it again after changing `CRON_SECRET` or the address. The secret is kept in Supabase's
  vault.
- `npm run db:schedule off` stops charging meals but not this. This one is turned off with
  `npm run db:schedule payments off`.
- Without it, a top-up closed halfway waits until the student opens the Wallet again.
- Another scheduler can do the same: call `/api/cron/topups` (POST) with the header
  `Authorization: Bearer <CRON_SECRET>`.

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
- The meal prices and skip deadlines a new hostel starts with are placeholders until the head
  admin sets the real ones.
- Personal data (DPDP Act): the page `/privacy` says what is kept. The head admin can
  remove someone's details. Asking consent is still done by hand. Not legal advice; check with the college.
