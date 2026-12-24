// Refunds and corrections by the mess office: the rules in
// supabase/migrations/0008_refunds.sql, run inside PGlite.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const dir = join(__dirname, "../supabase/migrations");
const HOSTEL = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const user = (n: number) => `20000000-0000-4000-8000-00000000000${n}`;
const HEAD = user(1), STAFF = user(2), ASHA = user(3), OTHER_HEAD = user(4), STRANGER = user(5);
const phone = (id: string) => `91980000000${id.slice(-1)}`;

let db: PGlite;
let asha: string, staffAsStudent: string, headAsStudent: string, outsider: string, dinner: string, charge: string;
type Answer = { ok: boolean; reason?: string; balance_paise?: number; again?: boolean };
type Line = { id: string; kind: string; amount_paise: number; reason: string | null; by: string | null; eaten: boolean; refunded: boolean; meals: { type: string } | null };
type View = { ok: boolean; reason?: string; balance_paise: number; problem: string | null; more: boolean; lines: Line[] };

async function as(id: string | null, role = "authenticated") {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ""]);
  if (role !== "admin") await db.query(`set role ${role}`);
}
const rows = async <T>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const call = async <T = Answer>(fn: string, ...p: unknown[]) => (await rows<{ r: T }>(`select ${fn}(${p.map((_, i) => `$${i + 1}`).join(", ")}) as r`, p))[0].r;
let n = 0;
const key = () => `30000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const sql = async <T>(q: string, p: unknown[] = []) => {
  await as(null, "admin");
  return rows<T>(q, p);
};
const balance = async (id: string) => Number((await sql<{ b: number }>("select balance_paise as b from wallets where student_id = $1", [id]))[0].b);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, phone text unique, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;`);
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
  for (const u of [HEAD, STAFF, ASHA, OTHER_HEAD, STRANGER]) await db.query("insert into auth.users (id, phone) values ($1, $2)", [u, phone(u)]);
  await db.exec(`
    insert into hostels (id, name, mess_manager_id) values ('${HOSTEL}', 'Test House', '${HEAD}'), ('${OTHER}', 'Other House', '${OTHER_HEAD}');
    insert into admins (hostel_id, name, phone) values ('${HOSTEL}', 'Counter Staff', '${phone(STAFF)}');`);
  const add = async (name: string, ph: string, hostel = HOSTEL) =>
    (await rows<{ id: string }>("insert into students (name, phone, hostel_id, active_since) values ($1, $2, $3, now() - interval '9 days') returning id", [name, ph, hostel]))[0].id;
  asha = await add("Asha", phone(ASHA));
  staffAsStudent = await add("Counter Staff", phone(STAFF));
  headAsStudent = await add("Head", phone(HEAD));
  outsider = await add("Other Kid", "919800000009", OTHER);
  for (const u of [HEAD, STAFF, ASHA, OTHER_HEAD]) {
    await as(u);
    await call("whoami");
  }
  dinner = (await sql<{ id: string }>(`insert into meals (hostel_id, date, type, cutoff_at, price_paise) values ('${HOSTEL}', (now() at time zone 'Asia/Kolkata')::date - 1, 'dinner', now() - interval '1 day', 7000) returning id`))[0].id;
  await call("close_meal", dinner);
  charge = (await sql<{ id: string }>("select id from wallet_transactions where student_id = $1 and kind = 'meal'", [asha]))[0].id;
}, 60_000);

// Whatever a test does: every balance is exactly the sum of its lines.
afterEach(async () => {
  const wrong = await sql(`select w.student_id from wallets w where w.balance_paise <> coalesce((
    select sum(case when kind::text in ('meal', 'debit') then -amount_paise else amount_paise end) from wallet_transactions t where t.student_id = w.student_id and t.status = 'paid'), 0)`);
  expect(wrong).toEqual([]);
});

describe("refunding a meal", () => {
  it("gives the price back once, whatever is tapped or resent", async () => {
    expect(await balance(asha)).toBe(-7000);
    const k = key();
    await as(STAFF);
    expect(await call("refund_meal", charge, "  Dinner was   cold ", k)).toEqual({ ok: true, balance_paise: 0 });
    expect(await call("refund_meal", charge, "Dinner was cold", k)).toEqual({ ok: true, balance_paise: 0, again: true });
    expect(await call("refund_meal", charge, "Dinner was cold", key())).toMatchObject({ ok: false, reason: "already_refunded" });
    expect(await balance(asha)).toBe(0);
    // running the cutoff charge again doesn't take it back
    await sql("update meals set closed = false where id = $1", [dinner]);
    await call("close_meal", dinner);
    expect(await balance(asha)).toBe(0);
  });

  it("shows up for the admin with who did it, and for the student with the reason but not who", async () => {
    await as(HEAD);
    const v = await call<View>("student_wallet", asha);
    expect(v).toMatchObject({ ok: true, balance_paise: 0, problem: null, more: false });
    expect(v.lines).toHaveLength(2);
    expect(v.lines.find((l) => l.kind === "refund")).toMatchObject({ amount_paise: 7000, reason: "Dinner was cold", by: "Counter Staff (phone ending 0002)", meals: { type: "dinner" } });
    expect(v.lines.find((l) => l.kind === "meal")).toMatchObject({ refunded: true, eaten: false, by: null });

    await as(ASHA);
    expect(await rows("select kind, reason from wallet_transactions where kind = 'refund'")).toEqual([{ kind: "refund", reason: "Dinner was cold" }]);
    await expect(rows("select * from wallet_changes")).rejects.toThrow(/permission denied/);
    const [{ d }] = await rows<{ d: string }>("select ((now() at time zone 'Asia/Kolkata')::date - 1)::text as d");
    expect(await call("my_history", d, d)).toMatchObject([{ price_paise: 7000, refunded: true }]);
  });

  it("only a meal charge can be refunded", async () => {
    const [{ id }] = await sql<{ id: string }>("select id from wallet_transactions where student_id = $1 and kind = 'refund'", [asha]);
    await as(HEAD);
    expect(await call("refund_meal", id, "again please", key())).toMatchObject({ ok: false, reason: "not_found" });
    expect(await call("refund_meal", key(), "no such line", key())).toMatchObject({ ok: false, reason: "not_found" });
  });
});

describe("correcting a balance", () => {
  it("adds or takes money, once per tap", async () => {
    const k = key();
    await as(STAFF);
    expect(await call("correct_wallet", asha, 5050, "Paid in cash", k)).toEqual({ ok: true, balance_paise: 5050 });
    expect(await call("correct_wallet", asha, 5050, "Paid in cash", k)).toMatchObject({ ok: true, balance_paise: 5050, again: true });
    // the answer got lost and the admin changed the amount before sending again
    expect(await call("correct_wallet", asha, 9000, "Paid in cash", k)).toEqual({ ok: false, reason: "other_saved" });
    expect(await call("correct_wallet", asha, -5050, "Paid in cash", k)).toEqual({ ok: false, reason: "other_saved" });
    expect(await call("correct_wallet", asha, 5050, "Paid in cash on Monday", k)).toEqual({ ok: false, reason: "other_saved" });
    expect(await call("correct_wallet", asha, -6000, "Counted twice", key())).toEqual({ ok: true, balance_paise: -950 });
  });

  it("refuses silly amounts and missing reasons", async () => {
    await as(HEAD);
    for (const a of [0, null, 500001, -500001]) expect(await call("correct_wallet", asha, a, "some reason", key())).toMatchObject({ reason: "bad_amount" });
    for (const r of [null, "", "  a  ", "x".repeat(201)]) expect(await call("correct_wallet", asha, 100, r, key())).toMatchObject({ reason: "bad_reason" });
    expect(await call("correct_wallet", asha, 100, "some reason", null)).toMatchObject({ reason: "bad_key" });
    expect(await balance(asha)).toBe(-950);
  });
});

describe("who may do it", () => {
  it("nobody but an admin of that hostel, and never by going round these functions", async () => {
    for (const u of [ASHA, STRANGER]) {
      await as(u);
      await expect(call("student_wallet", asha)).rejects.toThrow(/not allowed/);
      await expect(call("refund_meal", charge, "for me please", key())).rejects.toThrow(/not allowed/);
      await expect(call("refund_meal", key(), "no such line", key())).rejects.toThrow(/not allowed/);
      await expect(call("correct_wallet", asha, 100, "for me please", key())).rejects.toThrow(/not allowed/);
    }
    for (const u of [ASHA, STAFF, HEAD]) {
      await as(u);
      await expect(call("change_wallet", asha, "credit", 100, null, "sneaky", key())).rejects.toThrow(/permission denied/);
      await expect(rows("update wallets set balance_paise = 1")).rejects.toThrow(/permission denied/);
      await expect(rows("insert into wallet_changes (tx_id, request_key, made_by_name) values ($1, $2, 'x')", [charge, key()])).rejects.toThrow(/permission denied/);
    }
    await as(null, "anon");
    await expect(call("student_wallet", asha)).rejects.toThrow(/permission denied/);

    await as(OTHER_HEAD);
    expect(await call("student_wallet", asha)).toEqual({ ok: false, reason: "not_found" });
    expect(await call("refund_meal", charge, "wrong hostel", key())).toEqual({ ok: false, reason: "not_found" });
    await as(HEAD);
    expect(await call("correct_wallet", outsider, 100, "wrong hostel", key())).toEqual({ ok: false, reason: "not_found" });
  });

  it("staff can look at their own wallet but not change it; the head admin can change their own", async () => {
    const [{ id }] = await sql<{ id: string }>("select id from wallet_transactions where student_id = $1 and kind = 'meal'", [staffAsStudent]);
    await as(STAFF);
    expect(await call<View>("student_wallet", staffAsStudent)).toMatchObject({ ok: true, problem: "own_wallet", balance_paise: -7000 });
    expect(await call("refund_meal", id, "I was away", key())).toEqual({ ok: false, reason: "own_wallet" });
    expect(await call("correct_wallet", staffAsStudent, 50000, "a gift to me", key())).toEqual({ ok: false, reason: "own_wallet" });
    // also when their student side was never opened with this login
    await sql("update students set auth_user_id = null where id = $1", [staffAsStudent]);
    await as(STAFF);
    expect(await call("correct_wallet", staffAsStudent, 50000, "a gift to me", key())).toEqual({ ok: false, reason: "own_wallet" });
    await as(HEAD);
    expect(await call("refund_meal", id, "Really was away", key())).toMatchObject({ ok: true, balance_paise: 0 });
    expect(await call("correct_wallet", headAsStudent, 7000, "Was away", key())).toMatchObject({ ok: true, balance_paise: 0 });
  });

  it("staff can't get round that by moving a student's place to or from their own number", async () => {
    const save = (id: string, d: object) => call("save_person", "student", id, JSON.stringify(d));
    await as(STAFF);
    await expect(save(staffAsStudent, { phone: "9811111111" })).rejects.toThrow(/own student number/);
    expect(await save(staffAsStudent, { name: "Counter Staff", room: "R-5" })).toMatchObject({ ok: true });
    expect(await save(asha, { phone: "9811111112" })).toMatchObject({ ok: true });
    // the other way round: fill a spare student's wallet, then take it over
    await sql("update students set phone = '9811111113' where id = $1", [staffAsStudent]);
    await as(STAFF);
    await expect(save(asha, { phone: phone(STAFF) })).rejects.toThrow(/own student number/);
    expect(await save(asha, { phone: phone(ASHA) })).toMatchObject({ ok: true });
    await as(HEAD);
    expect(await save(staffAsStudent, { phone: phone(STAFF) })).toMatchObject({ ok: true });
  });

  it("a rename doesn't hide who made a change", async () => {
    await as(STAFF);
    await call("update_my_profile", "admin", JSON.stringify({ name: "Mess manager", job_title: "Counter" }));
    expect(await call("correct_wallet", asha, 100, "Under a false name", key())).toMatchObject({ ok: true });
    await call("update_my_profile", "admin", JSON.stringify({ name: "Counter Staff", job_title: "Counter" }));
    await as(HEAD);
    const v = await call<View>("student_wallet", asha);
    expect(v.lines.find((l) => l.reason === "Under a false name")?.by).toBe("Mess manager (phone ending 0002)");
  });

  it("a meal is given back to everybody at once, and never twice", async () => {
    const lunch = (await sql<{ id: string }>(`insert into meals (hostel_id, date, type, cutoff_at, price_paise) values ('${HOSTEL}', (now() at time zone 'Asia/Kolkata')::date - 2, 'lunch', now() - interval '2 days', 6500) returning id`))[0].id;
    await call("close_meal", lunch);
    const before = await Promise.all([asha, staffAsStudent, headAsStudent].map(balance));
    const one = (await sql<{ id: string }>("select id from wallet_transactions where student_id = $1 and meal_id = $2", [asha, lunch]))[0].id;
    await as(STAFF);
    await expect(call("refund_everyone", lunch, "Not for staff")).rejects.toThrow(/not allowed/);
    await expect(call("charged_meals", 7)).rejects.toThrow(/not allowed/);
    await expect(call("money_changes", null)).rejects.toThrow(/not allowed/);
    expect(await call("refund_meal", one, "Asha asked first", key())).toMatchObject({ ok: true });

    await as(HEAD);
    const meals = async () => (await call<{ id: string; charged: number; refunded: number; left_paise: number }[]>("charged_meals", 7)).find((m) => m.id === lunch);
    expect(await meals()).toMatchObject({ charged: 3, refunded: 1, left_paise: 13000 });
    expect(await call("refund_everyone", lunch, " x ")).toMatchObject({ reason: "bad_reason" });
    expect(await call("refund_everyone", key(), "No such meal")).toMatchObject({ reason: "not_found" });
    expect(await call("refund_everyone", lunch, "No gas, no lunch")).toEqual({ ok: true, people: 2, total_paise: 13000 });
    expect(await call("refund_everyone", lunch, "No gas, no lunch")).toEqual({ ok: true, people: 0, total_paise: 0 });
    expect(await meals()).toMatchObject({ refunded: 3, left_paise: 0 });
    expect(await Promise.all([asha, staffAsStudent, headAsStudent].map(balance))).toEqual(before.map((b) => b + 6500));

    await as(HEAD);
    const list = await call<{ lines: { everyone: boolean; people: number; amount_paise: number; student: string | null; reason: string; by: string }[]; more: boolean }>("money_changes", null);
    expect(list.more).toBe(false);
    expect(list.lines[0]).toMatchObject({ everyone: true, people: 2, amount_paise: 13000, student: null, reason: "No gas, no lunch", meals: { type: "lunch" }, by: "Mess manager (phone ending 0001)" });
    expect(list.lines[1]).toMatchObject({ everyone: false, people: 1, student: "Asha", reason: "Asha asked first", by: "Counter Staff (phone ending 0002)" });
    await as(OTHER_HEAD);
    expect(await call("money_changes", null)).toEqual({ lines: [], more: false });
    expect(await call("refund_everyone", lunch, "Wrong hostel")).toMatchObject({ reason: "not_found" });
  });

  it("the list of changes comes 50 at a time, none twice and none missing", async () => {
    await as(HEAD);
    for (let i = 0; i < 55; i++) expect(await call("correct_wallet", asha, i % 2 ? 100 : -100, `Change ${i}`, key())).toMatchObject({ ok: true });
    type Page = { lines: { id: string; created_at: string }[]; more: boolean };
    const first = await call<Page>("money_changes", null);
    expect([first.lines.length, first.more]).toEqual([50, true]);
    const second = await call<Page>("money_changes", first.lines[49].created_at);
    expect(second.more).toBe(false);
    const ids = [...first.lines, ...second.lines].map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    const [{ n }] = await sql<{ n: number }>("select count(distinct coalesce(batch, tx_id))::int as n from wallet_changes");
    expect(ids).toHaveLength(n);
  });

  it("a paused admin can't any more, and the name on old changes stays", async () => {
    await sql("update admins set active = false where phone = $1", [phone(STAFF)]);
    await as(STAFF);
    await expect(call("correct_wallet", asha, 100, "still here", key())).rejects.toThrow(/not allowed/);
    await sql("delete from admins where phone = $1", [phone(STAFF)]);
    await as(HEAD);
    const v = await call<View>("student_wallet", asha, 1);
    expect(v.more).toBe(true);
    expect(v.lines).toHaveLength(1);
    expect((await call<View>("student_wallet", asha, 400)).lines.filter((l) => l.by?.startsWith("Counter Staff ("))).toHaveLength(4);
  });
});
