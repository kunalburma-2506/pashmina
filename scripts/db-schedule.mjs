// Turns Pashmina's background job on or off inside the database (Supabase's built-in
// timer, pg_cron), so no website or PC has to stay on for it.
//   npm run db:schedule           turn it on: every 5 minutes, plus a clean-up each night
//   npm run db:schedule off       turn it off
//   npm run db:schedule status    show whether it is on and how the last runs went
//   npm run db:schedule payments      also look for paid top-ups every minute, so the money
//                                     arrives even if the student closed the app
//   npm run db:schedule payments off  stop looking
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
// Apart from the others: "off" stops charging, but money students paid must still arrive.
const PAYMENTS = { name: "pashmina-topups", schedule: "* * * * *", command: "select public.check_topups()", says: "every minute" };

const action = process.argv.slice(2).join(" ") || "on";
if (!["on", "off", "status", "payments", "payments off"].includes(action)) {
  console.error(`"${action}" isn't something I can do. Use: npm run db:schedule, and after it nothing, off, status, payments or payments off`);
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

  await startTimer();
  const [{ n }] = await rows("select count(*)::int as n from public.meals where not closed and cutoff_at <= now()");
  await addJobs(JOBS);
  for (const j of JOBS) console.log(`  ✓ ${j.name}: ${j.says}`);
  console.log(n ? `\nOn. ${n} meal(s) already past their cutoff will be charged in the next few minutes.` : "\nOn. No meals are waiting to be charged.");
  console.log("See how it's going: npm run db:schedule status     Turn it off: npm run db:schedule off");
}

async function startTimer() {
  if (!(await timerReady())) {
    try {
      // Straight from Supabase's instructions: supabase.com/docs/guides/cron/install
      await client.query("create extension if not exists pg_cron with schema pg_catalog");
      await client.query("grant usage on schema cron to postgres");
      await client.query("grant all privileges on all tables in schema cron to postgres");
    } catch (e) {
      throw new Error(
        `Couldn't switch on the database timer (${e.message}).\n` +
          "Switch it on by hand: Supabase > Integrations > Cron > enable pg_cron. Then run this again.",
      );
    }
  }
}

async function addJobs(jobs) {
  // Same name = replaced, so running this again never makes a second job.
  await client.query("begin");
  try {
    for (const j of jobs) await client.query("select cron.schedule($1, $2, $3)", [j.name, j.schedule, j.command]);
    // A job paused in the Supabase dashboard stays paused when replaced: wake it up.
    await client.query("select cron.alter_job(job_id := jobid, active := true) from cron.job where jobname = any($1) and not active", [jobs.map((j) => j.name)]);
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  }
}

async function paymentsOn() {
  const [{ ready }] = await rows("select to_regprocedure('public.check_topups()') is not null as ready");
  if (!ready) throw new Error("This database doesn't have the payment check yet. Run npm run db:setup first, then this again.");
  const site = (process.env.PASHMINA_SITE_URL ?? "").trim().replace(/\/+$/, "");
  const secret = (process.env.CRON_SECRET ?? "").trim();
  if (!site || !secret) throw new Error(`Missing in .env.local: ${[!site && "PASHMINA_SITE_URL (the address of the online app)", !secret && "CRON_SECRET"].filter(Boolean).join(", ")}`);
  // The secret travels with every call, so never over an open connection.
  if (!/^https:\/\/[^/]+$/.test(site) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(site)) throw new Error("PASHMINA_SITE_URL must look like https://your-app.vercel.app, with nothing after it.");

  // Try it once from here: a timer that is refused every minute would help nobody.
  let status, why = "";
  try {
    status = (await fetch(`${site}/api/cron/topups`, { method: "POST", redirect: "error", headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(60_000) })).status;
  } catch (e) {
    why = e.message;
  }
  if (status === 401) throw new Error("The online app has another CRON_SECRET. Run npm run vercel:env, put the app online again, then run this again.");
  if (status === 404) throw new Error("The online app is too old for this. Put it online again (npx vercel --prod), then run this again.");
  if (status !== 200) throw new Error(`The online app couldn't check payments (${status ?? why}).`);

  await startTimer();
  if (!(await rows("select to_regnamespace('net') is not null as yes"))[0].yes) await client.query("create extension if not exists pg_net with schema extensions");
  // Kept in Supabase's vault, not in the timer's own list, where it would be readable.
  for (const [name, value] of [["pashmina_site", site], ["pashmina_cron_secret", secret]]) {
    const [old] = await rows("select id from vault.secrets where name = $1", [name]);
    if (old) await client.query("select vault.update_secret($1, $2)", [old.id, value]);
    else await client.query("select vault.create_secret($1, $2)", [value, name]);
  }
  await addJobs([PAYMENTS]);
  console.log(`  ✓ ${PAYMENTS.name}: ${PAYMENTS.says}\n\nOn. A paid top-up now reaches the wallet within a few minutes, also when the student closed the app.`);
}

async function paymentsOff() {
  const removed = (await timerReady()) ? await rows("select cron.unschedule(jobid) from cron.job where jobname = $1", [PAYMENTS.name]) : [];
  console.log(removed.length ? "Off. A top-up closed halfway now waits until the student opens the Wallet again." : "It was already off.");
}

async function turnOff() {
  const removed = (await timerReady()) ? await rows("select jobname, cron.unschedule(jobid) from cron.job where jobname = any($1)", [names]) : [];
  console.log(removed.length ? "Off. Meals past their cutoff are no longer charged by themselves." : "It was already off.");
}

async function status() {
  const jobs = (await timerReady()) ? await rows("select jobname, active from cron.job where jobname = any($1)", [[...names, PAYMENTS.name]]) : [];
  for (const j of [...JOBS, PAYMENTS]) {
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
  const [p] = await rows("select count(*)::int as n, min(created_at) as oldest from public.wallet_transactions where kind = 'topup' and status = 'pending' and created_at < now() - interval '5 minutes'");
  console.log(p.n ? `  payments still waiting for the bank: ${p.n}, the oldest since ${when(p.oldest)}` : "  payments still waiting for the bank: none");
  if ((await rows("select to_regclass('net._http_response') is not null as yes"))[0].yes) {
    const [a] = await rows("select s.last_run_at, r.id, r.status_code, r.error_msg from public.job_status s left join net._http_response r on r.id = (s.last_result ->> 'request')::bigint where s.name = 'topups'");
    // Supabase keeps the answers for 6 hours.
    if (a) console.log(`  last payment check: ${when(a.last_run_at)}${!a.id ? "" : a.status_code === 200 ? ", worked" : `, ✕ failed (${a.status_code ?? a.error_msg ?? "no answer"})`}`);
  }
  if (jobs.length) {
    // Runs that broke off completely never reach job_status: the timer keeps those.
    const failed = await rows(
      `select d.start_time, d.return_message from cron.job_run_details d join cron.job j using (jobid)
       where j.jobname = any($1) and d.status = 'failed' order by d.start_time desc limit 3`,
      [[...names, PAYMENTS.name]],
    );
    for (const f of failed) console.log(`  ✕ a run at ${when(f.start_time)} broke off: ${f.return_message}`);
  }
}

try {
  await client.connect();
  await { on: turnOn, off: turnOff, status, payments: paymentsOn, "payments off": paymentsOff }[action]();
} catch (e) {
  console.error(`\nFailed: ${e.message}`);
  const hint = connectionHint(e);
  if (hint) console.error(hint);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
