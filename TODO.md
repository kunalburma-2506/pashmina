# Pashmina routine (keep doing this)

## Pushing to GitHub: never all at once
- [ ] Don't run `git push` yourself. Just commit.
- [ ] Every day at **8 pm** the Windows task **"Pashmina daily push"** does it:
  1. **Pulls and checks** GitHub: GitHub's history must match this PC's. If GitHub
     has something this PC doesn't, it stops and pushes nothing.
  2. **Collects** every commit not yet on GitHub (oldest first).
  3. **Checks** the next **2 commits** in a separate folder: type check + all tests.
  4. **Pushes them only if everything passed**, then confirms GitHub shows them.
- [ ] Look at the log now and then: `C:\Users\Kunal\Pashmina-push\push-log.txt`
  - "NOT PUSHED" or "STOPPED" → ask Claude to look at the log and fix it.
- [ ] The PC must be on (and you logged in) at 8 pm; otherwise it runs at next login.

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
- [ ] Before real people use it: `npm run head-admin <your number>`, then remove the test
      numbers in Supabase (their codes are public in the README).
- [ ] Real SMS codes: needs a paid Twilio account (see README, "Real people and login codes").
- [ ] Razorpay **test** keys in `.env.local` to try top-ups.
- [x] A scheduler for the background job (cutoff charges, next week's meals): built and tested.
- [ ] **Turn it on** for the real database (already set up): `npm run db:schedule`.
      It starts charging wallets, so it is your decision.
