// One-command database setup for a Supabase project (FAKE data only).
//   npm run db:setup
// It:
//   1. runs every file in supabase/migrations once, in order (remembers what ran),
//   2. loads the fake hostel from supabase/seed.sql (safe to run again),
//   3. creates the demo mess manager login (phone 91 90000 00000) and makes it the
//      manager of the fake hostel.
// Needs in .env.local: SUPABASE_DB_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const DEMO_MANAGER_PHONE = "919000000000";
const DEMO_STUDENT_PHONE = "919999000001";
const HOSTEL_ID = "00000000-0000-4000-8000-000000000001";

const dbUrl = process.env.SUPABASE_DB_URL;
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

const client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });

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
  const dir = "supabase/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const done = await client.query("select 1 from public._pashmina_migrations where name = $1", [file]);
    if (done.rowCount) {
      console.log(`  ✓ ${file} (already done)`);
      continue;
    }
    const sql = readFileSync(join(dir, file), "utf8");
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into public._pashmina_migrations (name) values ($1)", [file]);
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
  await client.query("update public.hostels set mess_manager_id = $1 where id = $2", [managerId, HOSTEL_ID]);
  console.log(`  ✓ demo manager login ready (phone +91 ${DEMO_MANAGER_PHONE.slice(2)})`);

  console.log(`
Done. Next, in Supabase > Authentication > Sign In / Providers > Phone, add these
test phone numbers (no SMS is sent; the code is fixed):
  ${DEMO_STUDENT_PHONE}=123456   (a fake student)
  ${DEMO_MANAGER_PHONE}=654321   (the mess manager)
Then run: npm run dev   and log in with 99990 00001 / 123456 or 90000 00000 / 654321.`);
}

main()
  .catch((e) => {
    console.error(`\nSetup failed: ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => client.end().catch(() => {}));
