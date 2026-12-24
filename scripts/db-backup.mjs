// A copy of everything in the database, on this computer, and back again.
//   npm run db:backup                 saves a file in the folder Pashmina-Backups, next to this one
//   npm run db:restore <that file>    puts it into an EMPTY database (npm run db:setup empty)
// The file holds real names, phone numbers and wallets: keep it private, never in this project.
// Not in it: Supabase's own logins. People log in again with their number and code, and are
// linked to their old place by themselves.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import pg from "pg";
import { buildDbUrl, clientOptions, connectionHint, PASSWORD_MISSING } from "./db-url.mjs";

const [action, file] = process.argv.slice(2);
if (action !== "backup" && !(action === "restore" && file)) {
  console.error("Use: npm run db:backup, or npm run db:restore <the backup file>");
  process.exit(1);
}
const dbUrl = buildDbUrl();
if (!dbUrl) {
  console.error(dbUrl === "" ? PASSWORD_MISSING : "Missing in .env.local: SUPABASE_DB_URL");
  process.exit(1);
}
// Only useful for a moment, or about this database itself.
const LEFT_OUT = ["idempotency_keys", "job_status", "_pashmina_migrations"];
const ROWS_AT_ONCE = 2000;
// Backups from before migration 0010 don't hold these yet. What every hostel had then:
const OLD_RULES = {
  breakfast: { price_paise: 4000, skip_until: "22:00", skip_day_before: true },
  lunch: { price_paise: 7000, skip_until: "10:30", skip_day_before: false },
  snacks: { price_paise: 2500, skip_until: "15:00", skip_day_before: false },
  dinner: { price_paise: 7000, skip_until: "18:00", skip_day_before: false },
};

const client = new pg.Client(clientOptions(dbUrl));
const rows = async (sql, params) => (await client.query(sql, params)).rows;
const name = (x) => `"${x.replaceAll('"', '""')}"`;

/** Our tables, each one after the tables it points to. */
async function tables() {
  const all = (await rows("select tablename as t from pg_tables where schemaname = 'public'")).map((r) => r.t).filter((t) => !LEFT_OUT.includes(t)).sort();
  const links = await rows(`select c.conrelid::regclass::text as t, c.confrelid::regclass::text as needs from pg_constraint c
    where c.contype = 'f' and c.connamespace = 'public'::regnamespace and c.conrelid <> c.confrelid and c.confrelid in (select oid from pg_class where relnamespace = 'public'::regnamespace)`);
  const done = [];
  while (done.length < all.length) {
    const next = all.filter((t) => !done.includes(t) && links.every((l) => l.t.replace("public.", "") !== t || done.includes(l.needs.replace("public.", ""))));
    if (!next.length) throw new Error("The tables point to each other in a circle.");
    done.push(...next);
  }
  return done;
}

async function backup() {
  // One moment in time, even if someone books a meal meanwhile.
  await client.query("begin isolation level repeatable read read only");
  const data = {};
  for (const t of await tables()) data[t] = (await rows(`select to_jsonb(x) as r from public.${name(t)} x`)).map((r) => r.r);
  const migrations = (await rows("select name from public._pashmina_migrations order by name")).map((r) => r.name);
  await client.query("commit");
  const dir = resolve(process.env.PASHMINA_BACKUP_DIR || "../Pashmina-Backups");
  mkdirSync(dir, { recursive: true });
  const at = new Date();
  const path = join(dir, `pashmina-${at.toLocaleString("sv-SE", { timeZone: "Asia/Kolkata" }).replace(" ", "-").replaceAll(":", "")}.json.gz`);
  writeFileSync(path, gzipSync(JSON.stringify({ app: "pashmina", at: at.toISOString(), migrations, data })), { flag: "wx" });
  console.log(`  ✓ ${data.students.length} students, ${data.wallet_transactions.length} wallet lines, ${data.bookings.length} bookings`);
  console.log(`\nSaved: ${path}\nIt holds names, phone numbers and wallets. Keep it private.`);
}

async function restore() {
  let saved;
  try {
    saved = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8"));
  } catch (e) {
    throw new Error(`Can't read that backup file (${e.message}).`);
  }
  if (saved.app !== "pashmina") throw new Error("That isn't a Pashmina backup.");
  if (!(await rows("select to_regclass('public.hostels') is not null as yes"))[0].yes) throw new Error("This database has no tables yet. Run npm run db:setup empty first, then this again.");
  if ((await rows("select 1 from public.hostels limit 1")).length) throw new Error("This database isn't empty, and a restore never writes over anything. Use a new Supabase project, or see README, Backups.");

  await client.query("begin");
  try {
    const here = await tables();
    const unknown = Object.keys(saved.data).filter((t) => !here.includes(t));
    if (unknown.length) throw new Error(`This backup is from a newer version of Pashmina (it has ${unknown.join(", ")}). Get that version first.`);
    // Logins belong to Supabase. In a new project they are gone; the link is made again at the next login.
    const logins = await rows(`select c.conrelid::regclass::text as t, a.attname as col from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.connamespace = 'public'::regnamespace and c.confrelid = 'auth.users'::regclass`);
    const known = new Set((await rows("select id from auth.users")).map((r) => r.id));
    for (const t of here) {
      const list = saved.data[t] ?? [];
      const loginCols = logins.filter((l) => l.t.replace("public.", "") === t).map((l) => l.col);
      for (const r of list) for (const c of loginCols) if (r[c] && !known.has(r[c])) r[c] = null;
      if (!list.length) continue;
      if (t === "meal_times") for (const r of list) if (!("price_paise" in r)) Object.assign(r, OLD_RULES[r.type]);
      const cols = Object.keys(list[0]).map(name).join(", ");
      // Without the automatic steps (a wallet for every new student and so on): those rows are in the file too.
      await client.query(`alter table public.${name(t)} disable trigger user`);
      for (let i = 0; i < list.length; i += ROWS_AT_ONCE) {
        await client.query(`insert into public.${name(t)} (${cols}) select ${cols} from jsonb_populate_recordset(null::public.${name(t)}, $1::jsonb)`, [JSON.stringify(list.slice(i, i + ROWS_AT_ONCE))]);
      }
      await client.query(`alter table public.${name(t)} enable trigger user`);
      const [{ n }] = await rows(`select count(*)::int as n from public.${name(t)}`);
      if (n !== list.length) throw new Error(`${t}: ${n} rows arrived instead of ${list.length}.`);
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw new Error(`Nothing was restored: ${e.message}`);
  }
  console.log(`  ✓ everything from ${saved.at} is back: ${saved.data.students.length} students, ${saved.data.wallet_transactions.length} wallet lines`);
  if ((await rows("select 1 from public.hostels where mess_manager_id is null")).length) console.log("\nThe head admin has no login here yet: npm run head-admin 98XXXXXXXX\nIn a new Supabase project, everyone else needs a new login code too (People).");
  const [{ n: missed }] = await rows("select count(*)::int as n from public.meals where not closed and cutoff_at > $1 and cutoff_at <= now()", [saved.at]);
  if (missed) {
    console.log(`\nCareful: the deadlines of ${missed} meals have passed since this backup, and skips made after it are gone.\nnpm run db:schedule will charge those meals to everyone who hadn't skipped them before. Give the money back\nafterwards: Profile > Refunds and money changes, or People > the student.`);
  }
  console.log("\nMeals aren't charged by themselves until you run: npm run db:schedule     Payments: npm run db:schedule payments");
}

try {
  await client.connect();
  await { backup, restore }[action]();
} catch (e) {
  console.error(`\nFailed: ${e.message}`);
  const hint = connectionHint(e);
  if (hint) console.error(hint);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
