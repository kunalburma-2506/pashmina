// One-command database setup for a Supabase project (FAKE data only).
//   npm run db:setup
// It:
//   1. runs every file in supabase/migrations once, in order (remembers what ran),
//   2. loads the fake hostel from supabase/seed.sql (safe to run again),
//   3. creates the demo mess manager login (phone 91 90000 00000) and makes it the
//      manager of the fake hostel.
// Needs in .env.local: SUPABASE_DB_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
// and SUPABASE_DB_PASSWORD when SUPABASE_DB_URL still shows [YOUR-PASSWORD].
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const DEMO_MANAGER_PHONE = "919000000000";
const DEMO_STUDENT_PHONE = "919999000001";
const HOSTEL_ID = "00000000-0000-4000-8000-000000000001";

/**
 * The connection string. If the password is given on its own line
 * (SUPABASE_DB_PASSWORD), it is put into the address here, with special
 * characters (@ # / ? :) encoded automatically.
 */
function buildDbUrl() {
  const raw = process.env.SUPABASE_DB_URL?.trim();
  const password = process.env.SUPABASE_DB_PASSWORD;
  if (!raw) return null;
  const hasPlaceholder = /\[YOUR[-_A-Z]*PASSWORD\]/i.test(raw);
  if (!password) return hasPlaceholder ? "" : raw;
  const u = new URL(raw.replace(/\[YOUR[-_A-Z]*PASSWORD\]/i, "x"));
  u.password = encodeURIComponent(password);
  return u.toString();
}
const dbUrl = buildDbUrl();
if (dbUrl === "") {
  console.error("SUPABASE_DB_URL still shows [YOUR-PASSWORD]: put your database password on the SUPABASE_DB_PASSWORD line in .env.local.");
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

// Supabase needs SSL; a local test database (localhost) does not.
const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl);
const client = new pg.Client({ connectionString: dbUrl, ssl: isLocal ? false : { rejectUnauthorized: false } });

// If a database was set up by hand (SQL editor) before this script, recognise what
// is already there instead of failing on "already exists".
// Each check looks for something only the CURRENT version of that file creates.
const ALREADY_THERE = {
  "0001_init.sql": "select to_regprocedure('public.ensure_meals(uuid,integer)') is not null as done",
  "0002_counter.sql": "select to_regprocedure('public.record_meal_passes(jsonb,text,uuid)') is not null as done",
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

  // 2. Fake hostel (the seed skips rows that already exist).
  await client.query(readFileSync("supabase/seed.sql", "utf8"));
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
    if (["ENOTFOUND", "ENETUNREACH", "EAI_AGAIN"].includes(e.code)) {
      console.error(
        "Hint: use the 'Session pooler' connection string (Supabase > Connect), not 'Direct connection'.\n" +
          "The direct one needs IPv6, which most home and hostel networks don't have.",
      );
    } else if (/password authentication failed/i.test(e.message)) {
      console.error("Hint: the database password is wrong. Check SUPABASE_DB_PASSWORD in .env.local (Supabase > Project Settings > Database lets you reset it).");
    }
    process.exitCode = 1;
  })
  .finally(() => client.end().catch(() => {}));
