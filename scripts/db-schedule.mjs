// Turns Pashmina's background job on or off inside the database (Supabase's built-in
// timer, pg_cron), so no website or PC has to stay on for it.
//   npm run db:schedule           turn it on: every 5 minutes, plus a clean-up each night
//   npm run db:schedule off       turn it off
//   npm run db:schedule status    show whether it is on and how the last runs went
// Turning it on CHARGES WALLETS: every meal whose cutoff has passed is charged to the
// students who didn't skip it, starting with the ones already waiting.
import pg from "pg";
import { buildDbUrl, clientOptions, connectionHint, PASSWORD_MISSING } from "./db-url.mjs";

const JOBS = [
  { name: "pashmina-meals", schedule: "*/5 * * * *", command: "select public.run_meal_jobs()", says: "every 5 minutes" },
  // pg_cron uses GMT: 21:30 GMT is 3:00 am in India.
  { name: "pashmina-cleanup", schedule: "30 21 * * *", command: "select public.run_nightly_cleanup()", says: "every night at 3:00 am" },
];
const names = JOBS.map((j) => j.name);

const action = process.argv[2] ?? "on";
if (!["on", "off", "status"].includes(action)) {
  console.error(`"${action}" isn't something I can do. Use: npm run db:schedule, npm run db:schedule off, or npm run db:schedule status`);
  process.exit(1);
}
const dbUrl = buildDbUrl();
if (!dbUrl) {
  console.error(dbUrl === "" ? PASSWORD_MISSING : "Missing in .env.local: SUPABASE_DB_URL");
  process.exit(1);
}

const client = new pg.Client(clientOptions(dbUrl));
const rows = async (sql, params) => (await client.query(sql, params)).rows;
const timerReady = async () => (await rows("select to_regclass('cron.job') is not null as yes"))[0].yes;
const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "never");

async function turnOn() {
  const [{ ready }] = await rows("select to_regprocedure('public.run_meal_jobs()') is not null as ready");
  if (!ready) throw new Error("This database doesn't have the background job yet. Run npm run db:setup first, then this again.");

  if (!(await timerReady())) {
    try {
      // Straight from Supabase's instructions: supabase.com/docs/guides/cron/install
      await client.query("create extension if not exists pg_cron with schema pg_catalog");
      await client.query("grant usage on schema cron to postgres");
      await client.query("grant all privileges on all tables in schema cron to postgres");
    } catch (e) {
      throw new Error(
        `Couldn't switch on the database timer (${e.message}).\n` +
          "Switch it on by hand: Supabase > Integrations > Cron > enable pg_cron. Then run npm run db:schedule again.",
      );
    }
  }
  const [{ n }] = await rows("select count(*)::int as n from public.meals where not closed and cutoff_at <= now()");
  // Same name = replaced, so running this again never makes a second job.
  await client.query("begin");
  try {
    for (const j of JOBS) await client.query("select cron.schedule($1, $2, $3)", [j.name, j.schedule, j.command]);
    // A job paused in the Supabase dashboard stays paused when replaced: wake it up.
    await client.query("select cron.alter_job(job_id := jobid, active := true) from cron.job where jobname = any($1) and not active", [names]);
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  }
  for (const j of JOBS) console.log(`  ✓ ${j.name}: ${j.says}`);
  console.log(n ? `\nOn. ${n} meal(s) already past their cutoff will be charged in the next few minutes.` : "\nOn. No meals are waiting to be charged.");
  console.log("See how it's going: npm run db:schedule status     Turn it off: npm run db:schedule off");
}

async function turnOff() {
  const removed = (await timerReady()) ? await rows("select jobname, cron.unschedule(jobid) from cron.job where jobname = any($1)", [names]) : [];
  console.log(removed.length ? "Off. Meals past their cutoff are no longer charged by themselves." : "It was already off.");
}

async function status() {
  const jobs = (await timerReady()) ? await rows("select jobname, active from cron.job where jobname = any($1)", [names]) : [];
  for (const j of JOBS) {
    const found = jobs.find((x) => x.jobname === j.name);
    console.log(`  ${j.name}: ${found ? (found.active ? `on, ${j.says}` : "paused in the Supabase dashboard") : "off"}`);
  }
  if ((await rows("select to_regclass('public.job_status') is not null as yes"))[0].yes) {
    const [s] = await rows("select * from public.job_status where name = 'meals'");
    console.log(`  last run: ${when(s?.last_run_at)}     last run without problems: ${when(s?.last_ok_at)}`);
    for (const e of s?.last_result.errors ?? []) console.log(`  ✕ ${e.step} failed for ${e.id}: ${e.error}`);
  }
  const [{ n, oldest }] = await rows("select count(*)::int as n, min(cutoff_at) as oldest from public.meals where not closed and cutoff_at <= now()");
  console.log(n ? `  waiting to be charged: ${n} meal(s), the oldest since ${when(oldest)}` : "  waiting to be charged: none");
  if (jobs.length) {
    // Runs that broke off completely never reach job_status: the timer keeps those.
    const failed = await rows(
      `select d.start_time, d.return_message from cron.job_run_details d join cron.job j using (jobid)
       where j.jobname = any($1) and d.status = 'failed' order by d.start_time desc limit 3`,
      [names],
    );
    for (const f of failed) console.log(`  ✕ a run at ${when(f.start_time)} broke off: ${f.return_message}`);
  }
}

try {
  await client.connect();
  await { on: turnOn, off: turnOff, status }[action]();
} catch (e) {
  console.error(`\nFailed: ${e.message}`);
  const hint = connectionHint(e);
  if (hint) console.error(hint);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
