// End-to-end test of `npm run db:schedule` (scripts/db-schedule.mjs) against PGlite
// pretending to be a Postgres server. PGlite has no pg_cron, so a small stand-in with
// the same functions records what the script asks for.
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const root = join(__dirname, "..");
let db: PGlite;
let sql: PGLiteSocketServer;
let env: NodeJS.ProcessEnv;

async function schedule(...args: string[]) {
  try {
    const { stdout, stderr } = await run(process.execPath, [join(root, "scripts/db-schedule.mjs"), ...args], { cwd: root, env, timeout: 60_000 });
    return { ok: true, out: stdout + stderr };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { ok: false, out: (err.stdout ?? "") + (err.stderr ?? "") };
  }
}
const jobs = async () => (await db.query<{ jobname: string; schedule: string; command: string; active: boolean }>("select jobname, schedule, command, active from cron.job order by jobname")).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key default gen_random_uuid(), phone text unique);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);
  sql = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1" });
  await sql.start();
  const port = Number(sql.getServerConn().split(":").pop());
  env = { ...process.env, SUPABASE_DB_URL: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`, SUPABASE_DB_PASSWORD: "" };
}, 60_000);

afterAll(async () => {
  await sql?.stop();
  await db?.close();
});

describe("npm run db:schedule", () => {
  it("asks for db:setup first on a database without the job", async () => {
    const r = await schedule();
    expect(r.ok).toBe(false);
    expect(r.out).toContain("Run npm run db:setup first");
  }, 60_000);

  it("says how to switch the timer on by hand if the database doesn't allow it", async () => {
    const dir = join(root, "supabase/migrations");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    const r = await schedule();
    expect(r.ok).toBe(false);
    expect(r.out).toContain("Integrations > Cron");
    const s = await schedule("status");
    expect(s.ok, s.out).toBe(true);
    expect(s.out).toContain("pashmina-meals: off");
    expect((await schedule("off")).out).toContain("already off");
  }, 60_000);

  it("turns on once however often it is run, and wakes a paused job", async () => {
    await db.exec(`
      create schema cron;
      create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text, active boolean default true);
      create table cron.job_run_details (jobid bigint, status text, return_message text, start_time timestamptz, end_time timestamptz);
      create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql as $$
        insert into cron.job (jobname, schedule, command) values ($1, $2, $3)
        on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid $$;
      create function cron.unschedule(job_id bigint) returns boolean language sql as $$ delete from cron.job where jobid = $1 returning true $$;
      create function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null)
        returns void language sql as $$ update cron.job set active = coalesce($6, active) where jobid = $1 $$;
      insert into public.hostels (id, name) values ('00000000-0000-4000-8000-0000000000aa', 'Timer House (fake)');
      insert into public.meals (hostel_id, date, type, cutoff_at, price_paise) values ('00000000-0000-4000-8000-0000000000aa', current_date - 1, 'dinner', now() - interval '20 hours', 7000);`);
    const first = await schedule();
    expect(first.ok, first.out).toBe(true);
    expect(first.out).toContain("1 meal(s) already past their cutoff will be charged");
    await db.exec("update cron.job set active = false where jobname = 'pashmina-meals'");
    expect((await schedule("status")).out).toContain("paused");
    const second = await schedule("on");
    expect(second.ok, second.out).toBe(true);
    expect(await jobs()).toEqual([
      { jobname: "pashmina-cleanup", schedule: "30 21 * * *", command: "select public.run_nightly_cleanup()", active: true },
      { jobname: "pashmina-meals", schedule: "*/5 * * * *", command: "select public.run_meal_jobs()", active: true },
    ]);
  }, 60_000);

  it("the exact commands it schedules work, and old timer history is cleaned up", async () => {
    await db.exec(`insert into cron.job_run_details select jobid, 'succeeded', '', now() - interval '9 days', now() - interval '9 days' from cron.job;
      insert into cron.job_run_details select jobid, 'failed', 'connection lost', now(), now() from cron.job where jobname = 'pashmina-meals';`);
    for (const j of await jobs()) await db.exec(j.command);
    expect((await db.query<{ n: number }>("select count(*)::int as n from cron.job_run_details")).rows[0].n).toBe(1);
    const r = await schedule("status");
    expect(r.ok, r.out).toBe(true);
    expect(r.out).toContain("pashmina-meals: on, every 5 minutes");
    expect(r.out).toContain("waiting to be charged: none");
    expect(r.out).toContain("broke off: connection lost");
    expect(r.out).not.toContain("last run: never");
  }, 60_000);

  it("turns off only Pashmina's jobs", async () => {
    await db.exec("insert into cron.job (jobname, schedule, command) values ('someone-elses', '* * * * *', 'select 1')");
    const r = await schedule("off");
    expect(r.ok, r.out).toBe(true);
    expect(r.out).toContain("Off.");
    expect((await jobs()).map((j) => j.jobname)).toEqual(["someone-elses"]);
    expect((await schedule("sideways")).ok).toBe(false);
  }, 60_000);
});
