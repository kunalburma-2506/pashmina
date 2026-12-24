// Removing someone's details for good: supabase/migrations/0012_remove_person.sql.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const HOSTEL = "00000000-0000-4000-8000-0000000000a1", OTHER = "00000000-0000-4000-8000-0000000000a2";
const login = (n: number) => `20000000-0000-4000-8000-00000000000${n}`;
const phone = (n: number) => `91980000000${n}`;
const HEAD = login(1), STAFF = login(2), ASHA = login(3), BOTH = login(4), OTHER_HEAD = login(5);
let db: PGlite;
const id: Record<string, string> = {};
type Answer = { ok: boolean; reason?: string; balance_paise?: number };

const as = async (who: string | null) => {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who ?? ""]);
  if (who) await db.query("set role authenticated");
};
const rows = async <T>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const call = async <T = Answer>(fn: string, ...p: unknown[]) => (await rows<{ r: T }>(`select ${fn}(${p.map((_, i) => `$${i + 1}`).join(", ")}) as r`, p))[0].r;
const sql = async <T>(q: string, p: unknown[] = []) => {
  await as(null);
  return rows<T>(q, p);
};
/** in how many rows of the whole database does this text still stand? */
async function traces(text: string) {
  const tables = await sql<{ t: string }>("select schemaname || '.' || tablename as t from pg_tables where schemaname in ('public', 'auth')");
  const found: string[] = [];
  for (const { t } of tables) if ((await rows<{ n: number }>(`select count(*)::int as n from ${t} x where x::text like '%' || $1 || '%'`, [text]))[0].n) found.push(t);
  return found;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create table auth.users (id uuid primary key, phone text unique, email text);
    create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;`);
  const dir = join(__dirname, "../supabase/migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
  for (let n = 1; n <= 5; n++) await db.query("insert into auth.users (id, phone) values ($1, $2)", [login(n), phone(n)]);
  await db.exec(`
    insert into auth.sessions (user_id) select id from auth.users;
    insert into hostels (id, name, mess_manager_id, starting_paise) values ('${HOSTEL}', 'Test House', '${HEAD}', 100000), ('${OTHER}', 'Other House', '${OTHER_HEAD}', 0);
    insert into admins (hostel_id, name, phone) values ('${HOSTEL}', 'Staff', '${phone(2)}'), ('${HOSTEL}', 'Both Admin', '${phone(4)}');
    insert into students (name, phone, hostel_id, active_since) values ('Asha', '${phone(3)}', '${HOSTEL}', now() - interval '9 days'), ('Both', '${phone(4)}', '${HOSTEL}', now() - interval '9 days'),
      ('Never Came', '9811111111', '${HOSTEL}', now()), ('Head Eats', '${phone(1)}', '${HOSTEL}', now()), ('Other Kid', '9811111112', '${OTHER}', now());
    insert into login_codes (phone, code_hash, created_by) values ('${phone(3)}', 'h', '${HEAD}'), ('${phone(4)}', 'h', '${HEAD}'), ('${phone(1)}', 'h', '${HEAD}');
    insert into meals (hostel_id, date, type, cutoff_at, price_paise) values ('${HOSTEL}', current_date - 1, 'dinner', now() - interval '1 day', 7000);`);
  for (const u of [HEAD, STAFF, ASHA, BOTH]) {
    await as(u);
    await call("whoami");
  }
  for (const r of await sql<{ k: string; id: string }>("select 's:' || name as k, id from students union all select 'a:' || name, id from admins")) id[r.k] = r.id;
  const [meal] = await sql<{ id: string }>("select id from meals where price_paise = 7000 and cutoff_at < now()");
  await db.query("select close_meal($1)", [meal.id]);
  await db.query("insert into bookings (student_id, meal_id, status) values ($1, $2, 'consumed')", [id["s:Asha"], meal.id]);
  await db.query("insert into meal_passes (meal_id, student_id, used_at, counter_id) values ($1, $2, now(), 'counter-1')", [meal.id, id["s:Asha"]]);
}, 60_000);

describe("removing a student", () => {
  it("only the head admin of that hostel", async () => {
    for (const u of [STAFF, ASHA]) {
      await as(u);
      await expect(call("remove_person", "student", id["s:Asha"], 93000)).rejects.toThrow(/not allowed/);
      await expect(rows("select * from removals")).rejects.toThrow(/permission denied/);
    }
    await as(OTHER_HEAD);
    expect(await call("remove_person", "student", id["s:Asha"], 93000)).toEqual({ ok: false, reason: "not_found" });
    await as(HEAD);
    expect(await call("remove_person", "student", id["s:Other Kid"], 0)).toEqual({ ok: false, reason: "not_found" });
    await expect(call("remove_person", "hostel", id["s:Asha"], 0)).rejects.toThrow(/not allowed/);
  });

  it("not while a payment is on its way, nor with another balance than the one that was shown", async () => {
    await sql("insert into wallet_transactions (student_id, amount_paise, kind, gateway_ref) values ($1, 5000, 'topup', 'order_1')", [id["s:Asha"]]);
    await as(HEAD);
    expect(await call("remove_person", "student", id["s:Asha"], 93000)).toEqual({ ok: false, reason: "payment_waiting" });
    await sql("select settle_topup('order_1', 'paid')");
    await as(HEAD);
    for (const seen of [93000, null]) expect(await call("remove_person", "student", id["s:Asha"], seen)).toEqual({ ok: false, reason: "balance_changed", balance_paise: 98000 });
  });

  it("nothing of them is left anywhere, and the list says it happened without a name", async () => {
    await as(HEAD);
    expect(await call("correct_wallet", id["s:Asha"], -1000, "Counted twice", "30000000-0000-4000-8000-000000000001")).toMatchObject({ ok: true });
    // her number was changed once: the login of the old one must not stay behind
    await call("save_person", "student", id["s:Asha"], JSON.stringify({ phone: "9811111119" }));
    expect(await traces(phone(3))).toEqual(["auth.users"]);
    await as(HEAD);
    expect(await call("remove_person", "student", id["s:Asha"], 97000)).toEqual({ ok: true, stays: false });
    for (const text of ["Asha", id["s:Asha"], ASHA, phone(3), "9811111119"]) expect(await traces(text), text).toEqual([]);
    await as(HEAD);
    const list = await call<{ lines: object[] }>("money_changes", null);
    expect(list.lines).toEqual([expect.objectContaining({ kind: "removed", reason: "student", amount_paise: 97000, student: null, by: "Mess manager (phone ending 0001)" })]);
    // a second tap after a lost answer
    expect(await call("remove_person", "student", id["s:Asha"], 97000)).toEqual({ ok: false, reason: "not_found" });
    // their old login, still open on a phone for up to an hour, opens nothing
    await as(ASHA);
    expect(await call("whoami")).toMatchObject({ student_id: null, manager: false });
    // and the number can be added again, as someone new
    await as(HEAD);
    expect(await call("save_person", "student", null, JSON.stringify({ name: "Someone New", phone: phone(3) }))).toMatchObject({ ok: true });
  });

  it("someone who never logged in, and someone who is also an admin and keeps that", async () => {
    await as(HEAD);
    expect(await call("remove_person", "student", id["s:Never Came"], 100000)).toEqual({ ok: true, stays: false });
    expect(await call("remove_person", "student", id["s:Both"], 93000)).toEqual({ ok: true, stays: true });
    expect(await call("remove_person", "student", id["s:Head Eats"], 100000)).toEqual({ ok: true, stays: true });
    for (const n of [1, 4]) expect(await sql("select (select count(*)::int from auth.users where phone = $1) as login, (select count(*)::int from login_codes where phone = $1) as code", [phone(n)])).toEqual([{ login: 1, code: 1 }]);
    await as(BOTH);
    expect(await call("whoami")).toMatchObject({ student_id: null, manager: true });
  });
});

describe("removing an admin", () => {
  it("ends their access; the head admin can't be removed", async () => {
    const [{ id: head }] = await sql<{ id: string }>("select id from admins where phone = $1", [phone(1)]);
    await as(HEAD);
    expect(await call("remove_person", "admin", head)).toEqual({ ok: false, reason: "thats_you" });
    expect(await call("remove_person", "admin", id["a:Staff"])).toEqual({ ok: true, stays: false });
    expect(await traces(phone(2))).toEqual([]);
    await as(STAFF);
    expect(await call("whoami")).toMatchObject({ manager: false });
  });
});
