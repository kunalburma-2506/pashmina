// One-command database setup for a Supabase project (FAKE data only).
//   npm run db:setup          for a new database, and again after every database change
//   npm run db:setup empty    only the tables (before npm run db:restore)
// It:
//   1. runs every file in supabase/migrations once, in order (remembers what ran).
//   Then, only in a database without any hostel yet:
//   2. loads the fake hostel from supabase/seed.sql,
//   3. creates the demo mess manager login (phone 91 90000 00000) and makes it the
//      manager of the fake hostel.
//   So made-up students you removed never come back.
// Needs in .env.local: SUPABASE_DB_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
// and SUPABASE_DB_PASSWORD when SUPABASE_DB_URL still shows [YOUR-PASSWORD].
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { buildDbUrl, clientOptions, connectionHint, PASSWORD_MISSING } from "./db-url.mjs";

const DEMO_MANAGER_PHONE = "919000000000";
const DEMO_STUDENT_PHONE = "919999000001";
const HOSTEL_ID = "00000000-0000-4000-8000-000000000001";

const dbUrl = buildDbUrl();
if (dbUrl === "") {
  console.error(PASSWORD_MISSING);
  process.exit(1);
}
const apiUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const missing = [
  ["SUPABASE_DB_URL", dbUrl],
  ["NEXT_PUBLIC_SUPABASE_URL", apiUrl],
  ["SUPABASE_SERVICE_ROLE_KEY", serviceKey],
]
  .filter(([, v]) => !v)
  .map(([k]) => k);
if (missing.length) {
  console.error(`Missing in .env.local: ${missing.join(", ")}`);
  process.exit(1);
}

const client = new pg.Client(clientOptions(dbUrl));

// If a database was set up by hand (SQL editor) before this script, recognise what
// is already there instead of failing on "already exists".
// Each check looks for something only the CURRENT version of that file creates.
const ALREADY_THERE = {
  "0001_init.sql": "select to_regprocedure('public.ensure_meals(uuid,integer)') is not null as done",
  "0002_counter.sql": "select to_regprocedure('public.record_meal_passes(jsonb,text,uuid)') is not null as done",
  "0004_meal_jobs.sql": "select to_regprocedure('public.run_nightly_cleanup()') is not null as done",
  "0005_people_menu.sql": "select to_regprocedure('public.set_meal_times(jsonb)') is not null as done",
  "0006_permanent_codes.sql": "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'hostels' and column_name = 'starting_paise') as done",
  "0007_day_counts.sql": "select to_regprocedure('public.day_counts(date,date)') is not null as done",
  "0008_refunds.sql": "select to_regprocedure('public.correct_wallet(uuid,bigint,text,uuid)') is not null as done",
  "0009_topup_timer.sql": "select to_regprocedure('public.check_topups()') is not null as done",
  "0010_meal_prices.sql": "select to_regprocedure('public.set_meal_rules(jsonb)') is not null as done",
  "0011_money_overview.sql": "select to_regprocedure('public.money_changes(timestamptz)') is not null as done",
  "0012_remove_person.sql": "select to_regprocedure('public.remove_person(text,uuid,bigint)') is not null as done",
};

async function adminFetch(path, init = {}) {
  const res = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { ok: res.ok, status: res.status, body };
}

async function main() {
  await client.connect();
  console.log("Connected to the database.");

  // 1. Migrations, each only once.
  await client.query("create table if not exists public._pashmina_migrations (name text primary key, ran_at timestamptz not null default now())");
  await client.query("alter table public._pashmina_migrations enable row level security"); // not readable by the app
  // A fingerprint of each file as it was run: an applied migration must never change.
  await client.query("alter table public._pashmina_migrations add column if not exists checksum text");
  const dir = "supabase/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(dir, file), "utf8");
    const checksum = createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
    const done = await client.query("select checksum from public._pashmina_migrations where name = $1", [file]);
    if (done.rowCount) {
      const recorded = done.rows[0].checksum;
      if (!recorded) {
        // ran before fingerprints existed: remember how it looks now
        await client.query("update public._pashmina_migrations set checksum = $2 where name = $1", [file, checksum]);
      } else if (recorded !== checksum) {
        throw new Error(
          `${file} was changed after it already ran on this database, so the change would never reach it.\n` +
            "Undo the edit to that file and put the change in a NEW migration file instead (the next number up).",
        );
      }
      console.log(`  ✓ ${file} (already done)`);
      continue;
    }
    if (file === "0001_init.sql") {
      const old = await client.query(
        "select to_regclass('public.hostels') is not null and to_regprocedure('public.ensure_meals(uuid,integer)') is null as old",
      );
      if (old.rows[0]?.old) {
        throw new Error(
          "This database was made with an older Pashmina version, which can't be upgraded in place.\n" +
            "It only holds fake data, so the simplest fix is a fresh start: in Supabase > SQL editor run\n" +
            "  drop schema public cascade; create schema public; grant usage on schema public to anon, authenticated, service_role;\n" +
            "then run npm run db:setup again.",
        );
      }
    }
    if (ALREADY_THERE[file] && (await client.query(ALREADY_THERE[file])).rows[0]?.done) {
      await client.query("insert into public._pashmina_migrations (name, checksum) values ($1, $2)", [file, checksum]);
      console.log(`  ✓ ${file} (was already in the database, marked as done)`);
      continue;
    }
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into public._pashmina_migrations (name, checksum) values ($1, $2)", [file, checksum]);
      await client.query("commit");
      console.log(`  ✓ ${file}`);
    } catch (e) {
      await client.query("rollback");
      throw new Error(`${file} failed: ${e.message}`);
    }
  }

  if (process.argv[2] === "empty") return console.log("\nDone. Only the tables, no made-up hostel.");
  const [{ used, waiting }] = (await client.query("select exists (select 1 from public.hostels) as used, exists (select 1 from public.hostels where id = $1 and mess_manager_id is null) as waiting", [HOSTEL_ID])).rows;
  if (used && !waiting) return console.log("\nDone. The database is up to date. It already has a hostel, so that and its head admin are left unchanged.");

  // 2. Fake hostel (the seed skips rows that already exist).
  if (!used) await client.query(readFileSync("supabase/seed.sql", "utf8"));
  const counts = await client.query(
    "select (select count(*) from public.students)::int as students, (select count(*) from public.meals)::int as meals",
  );
  console.log(`  ✓ fake hostel: ${counts.rows[0].students} students, ${counts.rows[0].meals} meals`);

  // 3. Demo mess manager login.
  let managerId = (await client.query("select id from auth.users where phone = $1", [DEMO_MANAGER_PHONE])).rows[0]?.id;
  if (!managerId) {
    const created = await adminFetch("/auth/v1/admin/users", {
      method: "POST",
      body: JSON.stringify({ phone: DEMO_MANAGER_PHONE, phone_confirm: true }),
    });
    if (!created.ok) throw new Error(`Couldn't create the manager login (${created.status}): ${JSON.stringify(created.body)}`);
    managerId = created.body.id;
  }
  // Only if the fake hostel has no manager yet: never replace one you set yourself.
  const assigned = await client.query(
    "update public.hostels set mess_manager_id = $1 where id = $2 and mess_manager_id is null returning id",
    [managerId, HOSTEL_ID],
  );
  const current = await client.query("select mess_manager_id from public.hostels where id = $1", [HOSTEL_ID]);
  if (assigned.rowCount || current.rows[0]?.mess_manager_id === managerId) {
    console.log(`  ✓ demo manager login ready (phone +91 ${DEMO_MANAGER_PHONE.slice(2)})`);
  } else {
    console.log("  ✓ the fake hostel already has a manager you chose; left unchanged");
  }

  console.log(`
Done! Now turn on phone login with free test numbers (no SMS is sent):
  1. Supabase > Authentication > Sign In / Providers > Phone > switch it ON.
  2. SMS provider: pick Twilio and type any placeholder values
     (e.g. AC00000000000000000000000000000000 / test / test). Nothing is sent to test numbers.
  3. "Test phone numbers and OTPs": paste this one line:
     ${DEMO_STUDENT_PHONE}=123456,${DEMO_MANAGER_PHONE}=654321
  4. Set "valid until" a few months ahead, then Save.
Then: npm run dev  and log in at http://localhost:3000
  Student: 99990 00001, code 123456     Mess manager: 90000 00000, code 654321`);
}

main()
  .catch((e) => {
    console.error(`\nSetup failed: ${e.message}`);
    const hint = connectionHint(e);
    if (hint) console.error(hint);
    process.exitCode = 1;
  })
  .finally(() => client.end().catch(() => {}));
