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
- [ ] Round-3 review fixes (say "apply the round-3 fixes"):
  - new database changes go in a new migration file (so old databases get them)
  - counter: a short server hiccup shouldn't ask to log in again
  - one test fails if run between 10 pm and midnight
- [ ] Try the app on a real phone over **https** (camera, offline Meal Pass).
- [ ] Razorpay **test** keys in `.env.local` to try top-ups.
- [ ] A scheduler for `/api/cron/close-meals` (cutoff charges, next week's meals).
