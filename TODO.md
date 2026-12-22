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
  - [ ] Counter in airplane mode: **not confirmed yet**. The last try on 22 Dec 2026
        showed something unexpected; what it was isn't known. The same steps passed in a
        phone-sized browser on the PC (pass text pasted, no camera).
        To pass: green tick while offline, 1 waiting, then 0 after reconnecting,
        and the scan is in the database.
  - [ ] Run `npm run build` first, so the phone gets the new "couldn't text a code" message.
        Then check that message on screen.
- [ ] Razorpay **test** keys in `.env.local` to try top-ups.
- [ ] A scheduler for `/api/cron/close-meals` (cutoff charges, next week's meals).
