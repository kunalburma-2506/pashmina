// npm run db:backup and npm run db:restore, for real: a used database into a file, the file
// into an empty one, and then every row compared.
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, expect, it } from "vitest";

const run = promisify(execFile);
const root = join(__dirname, "..");
const HEAD = "20000000-0000-4000-8000-000000000001", GONE = "20000000-0000-4000-8000-000000000002";
const HOSTEL = "00000000-0000-4000-8000-0000000000a1";
const dir = mkdtempSync(join(tmpdir(), "pashmina-backup-"));
let used: PGlite, empty: PGlite;
const servers: PGLiteSocketServer[] = [];
const address = new Map<PGlite, string>();

async function database(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create table auth.users (id uuid primary key, phone text unique, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table public._pashmina_migrations (name text primary key);`);
  const files = join(root, "supabase/migrations");
  for (const f of readdirSync(files).filter((x) => x.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(join(files, f), "utf8"));
    await db.query("insert into _pashmina_migrations values ($1)", [f]);
  }
  const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1" });
  await server.start();
  servers.push(server);
  address.set(db, `postgresql://postgres:postgres@127.0.0.1:${Number(server.getServerConn().split(":").pop())}/postgres`);
  return db;
}
async function script(db: PGlite, ...args: string[]) {
  const env = { ...process.env, SUPABASE_DB_URL: address.get(db), SUPABASE_DB_PASSWORD: "", PASHMINA_BACKUP_DIR: dir };
  try {
    const r = await run(process.execPath, [join(root, "scripts/db-backup.mjs"), ...args], { cwd: root, env, timeout: 60_000 });
    return { ok: true, out: r.stdout + r.stderr };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { ok: false, out: (err.stdout ?? "") + (err.stderr ?? "") };
  }
}
/** every row of every table, as text */
async function everything(db: PGlite) {
  const tables = (await db.query<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.t);
  const out: Record<string, string[]> = {};
  for (const t of tables) if (!["idempotency_keys", "job_status", "_pashmina_migrations"].includes(t)) out[t] = (await db.query<{ r: string }>(`select to_jsonb(x)::text as r from public."${t}" x order by 1`)).rows.map((r) => r.r);
  return out;
}

beforeAll(async () => {
  [used, empty] = await Promise.all([database(), database()]);
  await used.exec(`
    insert into auth.users (id, phone) values ('${HEAD}', '919800000001'), ('${GONE}', '919800000002');
    insert into hostels (id, name, mess_manager_id, starting_paise) values ('${HOSTEL}', 'Test House, "quotes" & हॉस्टल', '${HEAD}', 100000);
    insert into students (name, phone, hostel_id, room, auth_user_id) select 'Student ' || n, '98000' || lpad(n::text, 5, '0'), '${HOSTEL}', 'R-' || n, case n when 2 then '${GONE}'::uuid end from generate_series(1, 2100) n;
    select ensure_meals('${HOSTEL}', 3);
    insert into meals (hostel_id, date, type, cutoff_at, price_paise) values ('${HOSTEL}', current_date - 3, 'dinner', now() - interval '3 days', 6050);
    update students set active_since = now() - interval '9 days';
    insert into bookings (student_id, meal_id, status) select s.id, m.id, 'skipped' from students s, meals m where s.room = 'R-7' and m.type = 'dinner';
    select close_meal(id) from meals where cutoff_at < now();
    insert into login_codes (phone, code_hash, created_by) values ('919800000001', 'hash', '${HEAD}');
    select set_config('request.jwt.claim.sub', '${HEAD}', false);
    select whoami();
    select refund_everyone(id, 'No gas') from meals where price_paise = 6050;
    select correct_wallet(id, -1234, 'Counted twice', gen_random_uuid()) from students where room = 'R-9';`);
  await empty.exec(`insert into auth.users (id, phone) values ('${HEAD}', '919800000001')`); // only the head still has a login
}, 60_000);
afterAll(async () => {
  for (const s of servers) await s.stop();
  await Promise.all([used?.close(), empty?.close()]);
  rmSync(dir, { recursive: true, force: true });
});

it("a backup put into an empty database gives back every row exactly", async () => {
  const made = await script(used, "backup");
  expect(made.ok, made.out).toBe(true);
  const [file] = readdirSync(dir);
  expect(file).toMatch(/^pashmina-\d{4}-\d\d-\d\d-\d{6}\.json\.gz$/);

  const back = await script(empty, "restore", join(dir, file));
  expect(back.ok, back.out).toBe(true);
  expect(back.out).toContain("2100 students");
  const [a, b] = await Promise.all([everything(used), everything(empty)]);
  expect(Object.keys(b)).toEqual(Object.keys(a));
  for (const t of Object.keys(a)) {
    // someone without a login here is linked again when they next log in
    expect(b[t], t).toEqual(a[t].map((r) => r.replace(`"auth_user_id": "${GONE}"`, '"auth_user_id": null')).sort());
  }
  expect(a.wallet_changes.length).toBeGreaterThan(2000);
  // the automatic steps work again afterwards
  await empty.query("insert into students (name, phone, hostel_id) values ('New', '9811111111', $1)", [HOSTEL]);
  expect((await empty.query("select balance_paise::int as b from wallets w join students s on s.id = w.student_id where s.name = 'New'")).rows).toEqual([{ b: 100000 }]);

  // never over something that is there
  const again = await script(used, "restore", join(dir, file));
  expect(again.ok).toBe(false);
  expect(again.out).toContain("isn't empty");
}, 120_000);

it("a backup from before a hostel had its own prices still works", async () => {
  const file = readdirSync(dir).find((f) => f.startsWith("pashmina-"))!;
  const saved = JSON.parse(gunzipSync(readFileSync(join(dir, file))).toString());
  for (const r of saved.data.meal_times) for (const k of ["price_paise", "skip_until", "skip_day_before"]) delete r[k];
  for (const r of saved.data.wallet_changes) delete r.batch;
  saved.at = new Date(Date.now() - 5 * 86_400_000).toISOString();
  saved.data.meals.at(-1).closed = false;
  saved.data.meals.at(-1).cutoff_at = new Date(Date.now() - 86_400_000).toISOString();
  const old = join(dir, "old.json.gz");
  writeFileSync(old, gzipSync(JSON.stringify(saved)));
  await empty.exec("truncate hostels, login_codes cascade");
  const r = await script(empty, "restore", old);
  expect(r.ok, r.out).toBe(true);
  expect(r.out).toContain("the deadlines of 1 meals have passed");
  const rules = await empty.query("select type::text, price_paise, skip_until::text, skip_day_before from meal_times where type in ('breakfast', 'dinner') order by type");
  expect(rules.rows).toEqual([
    { type: "breakfast", price_paise: 4000, skip_until: "22:00:00", skip_day_before: true },
    { type: "dinner", price_paise: 7000, skip_until: "18:00:00", skip_day_before: false },
  ]);
}, 120_000);

it("a file that isn't a backup changes nothing", async () => {
  const wrong = join(dir, "wrong.json.gz");
  writeFileSync(wrong, "hello");
  const r = await script(empty, "restore", wrong);
  expect(r.ok).toBe(false);
  expect(r.out).toContain("Can't read that backup file");
  expect((await script(empty, "restore")).out).toContain("Use: npm run db:backup");
}, 60_000);
