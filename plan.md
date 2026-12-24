# Pashmina — plan

> *Mess food, woven in calmly.* A hostel mess app for students, built so the busiest
> five minutes before cutoff feel as calm as any other time.

---

## 1. Essence

**What Pashmina is.** A mess app made for students first. Your meals are on by default,
you skip what you won't eat with one tap, and your money always shows where it is.
The mess manager sees a headcount they can trust, so less food goes in the bin.

**Who it is for.** Pilot: **one real hostel**, its students and its mess manager.

**Identity (how it looks, sounds and feels).**
- *Name.* A pashmina shawl is soft and warm, and it is woven thread by thread. The
  app's words come from that: meals are **threads** in your week, the wallet history is
  **the Ledger Thread**, and the weekly skip screen is **the Loom**.
- *Look.* Warm and handmade, not a corporate dashboard. Palette: walnut brown `#4A2C2A`,
  saffron `#E3A72F`, madder red `#A23B2A`, chinar leaf orange `#D9622B`, and wool
  cream `#F6EFE4` as the background. A thin woven border pattern at the top of each
  screen. Rounded cards, large tap targets, one main action per screen.
- *Tone.* Short, kind, plain sentences. "Lunch is on for you." / "Skipped. You have
  till 11:00 to change your mind." / "Your ₹200 is on its way. We'll check again in
  2 minutes." Never "Error 500". Never a spinner without words.

**Pashmina's own ideas (what makes it different).**
1. **Meal Pass** — a signed QR code for each meal. It is made on the server while you
   are online and saved on your phone, so it shows even with no signal at the counter.
   The counter device checks the signature **offline** with a public key, remembers
   which passes it has already accepted, and syncs later. A bad hostel wifi moment no
   longer stops a queue.
2. **Ledger Thread** — every rupee shows as a thread with clear steps:
   *started → waiting for bank → paid* (or *failed, money not taken*). Payments stuck in
   "waiting" are **re-checked automatically** with the payment gateway, so a student
   never stares at "loading" forever, and never pays twice.
3. **The Loom (weekly skip planner)** — see the whole week as a grid and skip several
   meals in one tap ("going home Fri night to Sun lunch"). Each meal still respects its
   own cutoff, and the app tells you plainly which ones it could not skip.
4. **Saved Plates** — a small counter students see: "Your hostel saved 214 plates this
   month by skipping early." It turns skipping into a good deed, which is exactly the
   behaviour the mess manager needs.

**Validation reference (checklist only).** An existing B2B hostel/campus product in
India (SpaceBasic) was used **only** to find pain points worth solving. Pashmina copies
none of its branding, wording or design. Signals noted from its public reviews (about
3.1 stars on Play, ~1.1K reviews, 100K+ downloads):
- [ ] Payment status stuck on loading → **Ledger Thread** with auto re-check
- [ ] Same OTP on every login → a **fresh OTP that expires** for every login
- [ ] Crashes during mess coupon allotment → **opt-out booking** + **Meal Pass**, so
      there is no "allotment rush" at all
- [ ] Admin side: slow migration, limited dashboards → simple CSV import of students
      and a headcount screen that does one job well

*Caution:* the review research rests on about 5 reviews read in depth. These are
**signals, not statistics**.

---

## 2. Scope

**v1 (Phase 1–2)**
- **Opt-out meals:** every meal is booked for you by default. Tap to skip before the
  cutoff. Tap again to undo before the cutoff.
- **The Loom:** skip many meals of the week in one tap.
- **Wallet + Ledger Thread:** prepaid wallet, top-ups through Razorpay hosted checkout
  (test mode first), every transaction shown as pending / paid / failed.
- **Phone OTP login:** a new OTP for every login, valid for a few minutes only.
- **Meal Pass:** signed QR per meal, works offline at the counter.
- **Mess manager headcount:** live count per meal (booked, skipped), nothing else.
- **Saved Plates counter** for students.

**Later**
- Meal ratings and photo feedback
- Cutoff reminders ("Dinner closes in 30 min")
- Wastage dashboard for the manager (cooked vs eaten vs saved)
- Menu voting
- Local languages (Hindi first, then others the pilot hostel asks for)
- Guest meal booking
- Diet tags (veg, Jain, egg, vegan)
- Medical / special meals

**Out of scope** (not now, maybe never)
- Smart ID cards, visitor logs, attendance, multi-campus setups, any hardware.

---

## 3. Mess booking design (why it stays fast in a rush)

**Why apps lag at mess time.** Hundreds of students open the app in the same few
minutes before cutoff. Each tap writes to the database, re-loads the whole menu, and
checks payments in the same request. One slow step blocks everyone.

**How Pashmina avoids it.**

| Cause of lag | Pashmina's fix |
|---|---|
| Everyone "books" at once | **Opt-out**: nobody needs to book. Only skips are written, which are far fewer. A meal with no row for you means "booked". |
| One request does too much | A skip only checks: *is it before cutoff?* and *is this your hostel?* Money is **not** touched when you skip. Top-ups are a separate flow. |
| Double taps, retries on bad wifi | Unique `(student_id, meal_id)` row + an **idempotency key** per tap, so the same tap sent twice changes nothing the second time. |
| Big screens on slow phones | The week's menu is cached on the phone (PWA). Answers are tiny JSON. |
| Waiting for the server to feel done | **Optimistic UI**: the screen shows "Skipped" at once and retries in the background. If it truly fails, it says so in plain words and flips back. |
| Live counts hammer the database | Phase 1: counts come from one indexed query. If the load test shows this is slow, add **Upstash Redis** live counters with queued database writes (Phase 1 stretch). |
| Counter queue needs the internet | **Meal Pass**: signed QR checked offline, synced later. |
| Stuck payments | **Ledger Thread re-check**: pending top-ups older than 2 minutes are re-checked with Razorpay automatically. |

**Targets**
- On-screen confirmation in **under 1 second** (optimistic UI).
- Server p95 **under 500 ms** for skip/undo.
- **k6 load test:** 2,000 students tapping within 60 seconds, on seeded fake data.

**Booking rules in plain words** (each one has its own test):
1. If you have not skipped a meal, you are booked for it.
2. You can skip a meal only before its cutoff time.
3. You can undo a skip only before its cutoff time.
4. Sending the same tap twice (same idempotency key) changes things only once.
5. You can only skip meals of your own hostel, and only if your account is active.
6. In the Loom, each meal is checked on its own; meals past cutoff are reported back as
   "could not skip", the rest are skipped.
7. Skipping never needs wallet money.
8. At cutoff, every meal you did not skip is charged once (proposal, see decisions).
9. A skip after cutoff is not possible, so there is no late refund by default
   (proposal, see decisions).
10. Headcount for a meal = active students of the hostel − students who skipped it.

**Wallet rules in plain words**
1. A top-up starts as *pending*.
2. *Pending* can become *paid* or *failed*. *Paid* never changes again. *Failed* can
   still become *paid*, but only if Razorpay later confirms a real payment: money is
   never taken without being credited.
3. Only a payment confirmation that is **signed by Razorpay** (webhook signature or a
   direct status check with our secret key) can mark a top-up *paid*.
4. The same confirmation arriving twice credits the wallet only once.
5. Pending top-ups older than 2 minutes are re-checked, also when the student's app is closed. They are marked
   *failed — no money taken* only when Razorpay itself says nobody paid (30 minutes
   with no attempt, or 4 days for an attempt that never completed: Razorpay gives a slow bank 3). If Razorpay can't
   be reached, the top-up stays pending: an outage never turns a payment into "failed".
6. An admin can give back the price of a charged meal, **once** per student and meal. It goes
   to the wallet, not to a bank.
7. An admin can correct a balance by hand (add or take, at most ₹5,000 at a time). Every
   change needs a reason, which the student sees; admins also see who made it.
8. Lines are never edited or deleted, so a balance is always the sum of its lines.
9. Staff can't change their own wallet if they also eat at the mess. The head admin can.

**Decisions for the mess manager** (ask before Phase 1 ends)
- Cutoff time for each meal (e.g. breakfast 10 pm the night before, lunch 10:30 am…)
- How many meals per day (3 or 4, is there evening snacks?)
- When to charge: at booking, or **at cutoff for meals not skipped** (Pashmina's
  proposal, because then skipping never touches money)
- What happens if the balance is too low at cutoff (allow small dues? block the pass?)
- Refund rule for late skips (proposal: none, because skips close at cutoff)
- A student who skipped a meal but still ate it (the counter flags this): charge them, warn them, or let it go?

---

## 4. Data model

All money is stored in **paise** (whole numbers), never decimals.

| Table | Columns |
|---|---|
| `hostels` | id, name, mess_manager_id |
| `students` | id, name, phone, hostel_id, room, active, auth_user_id (set on first login) |
| `meals` | id, hostel_id, date, type (breakfast/lunch/snacks/dinner), cutoff_at, price_paise, closed (charged at cutoff) |
| `bookings` | id, student_id, meal_id, status `booked\|skipped\|consumed`, updated_at, **unique(student_id, meal_id)** — a missing row means booked |
| `idempotency_keys` | key (primary key), student_id, result, created_at |
| `wallets` | student_id, balance_paise |
| `wallet_transactions` | id, student_id, amount_paise, kind `topup\|meal\|refund\|starting\|credit\|debit`, reason, status `pending\|paid\|failed`, gateway_ref, meal_id, created_at, updated_at — unique(gateway_ref), unique(student_id, meal_id) for meal charges and for refunds |
| `wallet_changes` | tx_id, request_key (unique), made_by, made_by_name, created_at: who made a refund or correction |
| `menu_items` | id, meal_id, name, diet_tag |
| `meal_passes` (counter sync) | meal_id, student_id, used_at, counter_id — unique(meal_id, student_id) |

**Row Level Security on every table, from day one.**
- A student reads only their own student row, bookings, wallet and transactions, and
  the meals/menu of their own hostel.
- Students **cannot write** bookings or wallets directly. They change bookings only
  through database functions that check the cutoff and the hostel.
- Wallet balance changes only from the server (webhook / re-check / cutoff charge)
  using the service key, or through the database functions for refunds and corrections,
  which check that an admin of that hostel is asking.
- Admins see the names, numbers and rooms of their own hostel's students, and one student's
  wallet at a time when they open it (to refund or correct it). All through database
  functions that check who is asking, never by reading the tables.

---

## 5. Stack

| Part | Choice | Why |
|---|---|---|
| App | **Next.js PWA** (TypeScript) | One codebase for phone and laptop, installable, works with weak internet |
| Database + login | **Supabase** (Postgres, Auth phone OTP, RLS) | Free tier, RLS built in, fresh expiring OTPs |
| Live counters | **Upstash Redis** | Only if the load test needs it |
| Payments | **Razorpay hosted checkout, test mode** | We never see card or bank details |
| Meal Pass | Ed25519 signatures (Node `crypto` on the server, `@noble/ed25519` on the counter), QR read with `jsQR` | Counter can verify but cannot forge passes; QR reading works on Android and iPhone browsers |
| Tests | **Vitest** for rules, **k6** for load | Fast, simple |
| Later | Flutter or a PWA wrapper for the Play Store | Only after the pilot works |

All secrets live in environment variables (`.env.local`, git-ignored). `.env.example`
lists the names with no values.

---

## 6. Phases and gates

**Phase 0 — Validate**
- [x] Read 50 reviews of the existing product
- [x] Asked 10 students what hurts at mess time
- [x] Asked the mess manager what they need
- [x] Checked how the current system works

Findings: ______________________________________________

**Gate:** one hostel agrees to pilot Pashmina.

**Phase 1 — Core booking**
- Supabase schema with RLS, booking functions, seeded fake hostel (2,000 students)
- Phone OTP login (fresh OTP each time), student linked by phone on first login
- Today screen with optimistic skip/undo, the Loom, Meal Pass
- Wallet + Ledger Thread with Razorpay test mode, webhook and auto re-check
- One test per booking rule and per wallet rule
- k6 script for 2,000 students in 60 s

**Gate:** load test passes on seeded data (p95 < 500 ms, no errors, no double rows).

**Phase 2 — Insight**
- Manager headcount screen, Saved Plates counter, cutoff charge job
- Counter screen that scans Meal Passes offline and syncs (built: `/counter`)

**Gate:** the mess manager uses Pashmina's headcount for real meals.

**Phase 3 — Extras**
- Ratings and photos, reminders, wastage dashboard, menu voting, languages, guest
  meals, diet tags, medical meals

**Gate:** ready to open to more hostels.

---

## 7. Vibe-coding rules

1. Write each booking and wallet rule in plain words first, then one test per rule.
2. Secrets only in environment variables. Never in code, never in git.
3. RLS on every table from day one.
4. Fake hostel data only, until the load test passes.
5. Read every line of AI-written code for **login, payments and permissions** before it
   is merged. If a line is unclear, ask until it is clear.
6. Commit small and often, with clear messages.
7. Money in paise as whole numbers. Times stored in UTC, shown in IST.

---

## 8. Risks

| Risk | What we do |
|---|---|
| No warden or mess manager says yes | Phase 0 gate: no pilot, no build beyond Phase 1 |
| Personal data (India's DPDP Act) | Collect the minimum (name, phone, room). Ask consent, allow deletion, keep a short privacy note. Some first-years may be under 18 and may need guardian consent. *This is not legal advice; check with the college.* |
| Card or bank details | Never touched: Razorpay hosted checkout only |
| Live payments | Razorpay live mode needs business verification; stay in test mode until a legal entity (college or registered owner) is sorted |
| Existing college system | Needs admin approval before replacing or connecting to it |
| SMS cost for OTP | Supabase phone login needs an SMS provider; choose one and check its free/paid limits before the pilot |
| Thin research | ~5 reviews read in depth: treat them as signals, re-check with the pilot hostel |
| Offline Meal Pass reuse | Counter remembers accepted passes and syncs; a pass is only valid for its own meal and date. Two counters offline could each accept the same pass once (e.g. a shared screenshot): the sync flags it as a duplicate for the mess office |
