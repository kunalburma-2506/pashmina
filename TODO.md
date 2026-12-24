# Pashmina routine (keep doing this)

## Pushing to GitHub: never all at once
- [ ] Don't run `git push` yourself. Just commit.
- [ ] The separate project **Github Profile Maxxing** does it, at **7 am** and **11 pm**. It pushes
      at most 2 commits a day in total, oldest first, and only if the type check and all
      tests pass. Pull requests, issues and code reviews happen there too.
- [ ] What was pushed and what is waiting: `PUSHES.md` in that project.
- [ ] The PC must be on (and you logged in). If it was asleep, the push runs soon after.

## Code reviews
- [ ] The automatic check (type check + tests) runs before every daily push.
- [ ] After a bigger change, ask Claude: **"review the code"**.

## Still to do
- [x] Round-3 review, first part:
  - new database changes go in a new migration file (so old databases get them)
  - counter: a short server hiccup shouldn't ask to log in again
  - one test failed if run between 10 pm and midnight
- [x] Round-3 review, the rest:
  - Log out forgets the login at once, even with no signal
  - The offline copy is only ever one complete version of the app
  - Today, Loom and Wallet show what's saved straight away, and retry by themselves
  - A save whose answer got lost is checked instead of saying "nothing changed"
  - A failed first offline save is tried again
  - Headcount always has the button to the counter
- [ ] Try the app on a real phone over **https**:
  - [x] Manager login (test number) and the camera scan. Each pass worked once only.
  - [x] A camera scan on the phone reaches the database (4 seconds, online).
  - [x] The plain "couldn't text a code" message shows (checked in a phone-sized browser).
  - [ ] Counter in **airplane mode on a real phone**: not done yet. No app bug found so far.
        On the PC it passes: phone-sized browser, simulated camera, offline for 33 seconds,
        green tick, second scan refused, then sent and recorded.
        Needs a phone that is NOT giving this PC its internet: airplane mode would cut off
        the PC too. Close old Pashmina tabs first; each test link has a new address.
- [x] New look, a Student / Admin first page, profiles, booking history, menu editor,
      serving times, people and login codes, counter that follows the clock.
- [x] New screens on a real phone: they open, and a camera scan reached the database in 3 seconds.
- [x] Online on Vercel with its own https address (`npx vercel --prod` after every change).
      Checked there: login, login codes, offline pass, and an offline scan sent later.
- [x] The test numbers are removed from the real Supabase project (23 Dec 2026), so the codes in
      the README no longer work there. To try the student side: People > Add yourself or a friend.
- [x] Permanent login codes: everyone has their own, made when they are added. Lost or leaked:
      People > the person > Replace the code. "Needs a new code" means an admin who left knows it.
- [ ] Trying it with friends: new students start with 1000 rupees of **test money** (on since 23 Dec 2026).
      Switch it off before real use: `npm run test-money off`.
- [x] Faster (24 Dec 2026): saved pages open at once, tabs share one login check, the admin home asks
      one question instead of 17. A new version now shows from the **second** time a phone opens the app.
- [x] Logo (24 Dec 2026): the four-meal bowl, on the app icons, the login page, the opening screen and
      the shared-link picture. All of them are drawn from `public/logo.svg`; if it changes, give the
      picture files new names, or phones may keep showing the old ones.
- [x] Refunds and corrections (24 Dec 2026): People > the student > Wallet and refunds. Each one needs a
      reason and is kept for good, with who made it.
- [x] `npm run db:setup` no longer brings removed made-up students back (24 Dec 2026).
- [x] Prices and skip deadlines can be changed in the app: Menu > Prices and skip times (24 Dec 2026).
- [x] Backups: `npm run db:backup`, and `npm run db:restore` into an empty database (24 Dec 2026).
- [x] Privacy page `/privacy`, linked on the login page and the student's profile. The college should read it.
- [x] The 2,000 made-up students are removed from the real database (24 Dec 2026). They are still in the backup of that day.
- [ ] Before real use: the real menu, prices, times and hostel name; test money off.
- [ ] Before full use with 2,000 students: write the backup in pieces. In one piece it gets too big after
      about 4 months, when Supabase's free plan is full too.
- [ ] A button for the head admin to remove a person's details for good (now only by hand in Supabase).
- [x] Android APK made (24 Dec 2026, version 1.0.0). See README, "Android app (APK)".
- [ ] Try the APK on a real Android phone: opens without a browser bar, camera scan, a test top-up.
- [ ] During 2027 Google will ask for verified developers for apps installed outside its store, in every
      country. A free "limited distribution" account covers up to 50 phones.
- [x] Refund one meal for everybody at once, and one list of all changes, for the head admin (24 Dec 2026).
- [ ] Try it on a real iPhone (Safari > Share > Add to Home Screen). Never done yet.
- [ ] Real SMS codes: needs a paid Twilio account (see README, "Real people and login codes").
- [x] Top-ups work with Razorpay **test** keys (a pretend payment was added to the wallet).
- [x] A payment is credited even if the student closes the app halfway (24 Dec 2026): the database's
      timer looks every minute. How it's going: `npm run db:schedule status`.
- [ ] Optional: the Razorpay webhook (README, Payments) makes that seconds instead of minutes.
- [x] A scheduler for the background job (cutoff charges, next week's meals): built and tested.
- [x] Meal charging is **on** since 23 Dec 2026, every 5 minutes. The first run was checked by hand.
      Off again: `npm run db:schedule off`.
