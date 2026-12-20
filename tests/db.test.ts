// Runs the real migration + seed inside PGlite (Postgres compiled to WebAssembly),
// with a tiny stand-in for Supabase's auth schema and roles. This checks RLS and the
// booking/wallet database functions without needing a Supabase project.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const migration = readFileSync(join(root, "supabase/migrations/0001_init.sql"), "utf8");
const seed = readFileSync(join(root, "supabase/seed.sql"), "utf8");

// Minimal copy of what Supabase provides: roles, auth.users and auth.uid().
const supabaseShim = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, phone text);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
`;
// Supabase grants every role full table rights by default and relies on RLS.
// We copy that worst case, so these tests prove RLS is what protects the data.
const supabaseGrants = `
  grant all on all tables in schema public to anon, authenticated, service_role;
`;

const HOSTEL = "00000000-0000-4000-8000-000000000001";
const OTHER_HOSTEL = "00000000-0000-4000-8000-000000000002";
const ASHA_USER = "10000000-0000-4000-8000-000000000001";
const RAVI_USER = "10000000-0000-4000-8000-000000000002";
const MANAGER_USER = "10000000-0000-4000-8000-000000000003";
const STRANGER_USER = "10000000-0000-4000-8000-000000000004";

let db: PGlite;

async function asUser(userId: string | null, role = "authenticated") {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ""]);
  await db.query(`set role ${role}`);
}
async function asAdmin() {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claim.sub', '', false)");
}
async function one<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<T>(sql, params);
  return res.rows[0];
}
async function mealId(type: string, offsetDays = 0, hostel = HOSTEL): Promise<string> {
  await asAdmin();
  const row = await one<{ id: string }>(
    "select id from meals where hostel_id = $1 and type = $2::meal_type and date = current_date + $3::int",
    [hostel, type, offsetDays],
  );
  return row.id;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(supabaseShim);
  await db.exec(migration);
  await db.exec(supabaseGrants);
  await db.exec(seed);

  // Two test students with real auth users, a manager, and a stranger.
  await db.exec(`
    insert into auth.users (id, phone) values
      ('${ASHA_USER}', '919999000001'),
      ('${RAVI_USER}', '919999000002'),
      ('${MANAGER_USER}', '919000000000'),
      ('${STRANGER_USER}', '918888888888');
    update hostels set mess_manager_id = '${MANAGER_USER}' where id = '${HOSTEL}';
    insert into hostels (id, name) values ('${OTHER_HOSTEL}', 'Deodar House (fake)');
    -- One meal whose cutoff is still ahead, one already past, one in another hostel.
    update meals set cutoff_at = now() + interval '1 hour' where hostel_id = '${HOSTEL}' and date = current_date and type = 'dinner';
    update meals set cutoff_at = now() - interval '1 hour' where hostel_id = '${HOSTEL}' and date = current_date and type = 'breakfast';
    update meals set cutoff_at = now() + interval '1 day' where hostel_id = '${HOSTEL}' and date > current_date;
    insert into meals (hostel_id, date, type, cutoff_at, price_paise)
      values ('${OTHER_HOSTEL}', current_date, 'dinner', now() + interval '1 hour', 7000);
  `);
}, 60_000);

describe("seed data", () => {
  it("has 2,000 fake students, 7 days of 4 meals, and a menu", async () => {
    await asAdmin();
    expect((await one<{ n: number }>("select count(*)::int as n from students")).n).toBe(2000);
    expect((await one<{ n: number }>(`select count(*)::int as n from meals where hostel_id = '${HOSTEL}'`)).n).toBe(28);
    expect((await one<{ n: number }>("select count(*)::int as n from menu_items")).n).toBeGreaterThanOrEqual(28);
  });
});

describe("login linking", () => {
  it("claim_student links a phone that is on the hostel list", async () => {
    await asUser(ASHA_USER);
    const a = await one<{ id: string | null }>("select claim_student() as id");
    expect(a.id).toBeTruthy();
    expect(await one("select claim_student() as id")).toEqual(a); // second login: same student
    await asUser(RAVI_USER);
    expect((await one<{ id: string | null }>("select claim_student() as id")).id).toBeTruthy();
  });

  it("a phone not on the list gets nothing", async () => {
    await asUser(STRANGER_USER);
    expect((await one<{ id: string | null }>("select claim_student() as id")).id).toBeNull();
  });
});

describe("RLS: students only see their own data", () => {
  it("a student sees exactly one student row: their own", async () => {
    await asUser(ASHA_USER);
    const rows = (await db.query<{ phone: string }>("select phone from students")).rows;
    expect(rows).toEqual([{ phone: "919999000001" }]);
  });

  it("a stranger sees no students, meals or wallets", async () => {
    await asUser(STRANGER_USER);
    expect((await db.query("select * from students")).rows).toHaveLength(0);
    expect((await db.query("select * from meals")).rows).toHaveLength(0);
    expect((await db.query("select * from wallets")).rows).toHaveLength(0);
  });

  it("a student sees only their own hostel's meals", async () => {
    await asUser(ASHA_USER);
    const n = await one<{ n: number }>(`select count(*)::int as n from meals where hostel_id <> '${HOSTEL}'`);
    expect(n.n).toBe(0);
  });

  it("the browser cannot write bookings or wallets directly", async () => {
    const dinner = await mealId("dinner");
    await asUser(ASHA_USER);
    await expect(
      db.query("insert into bookings (student_id, meal_id, status) values (my_student_id(), $1, 'skipped')", [dinner]),
    ).rejects.toThrow(/row-level security/);
    const upd = await db.query("update wallets set balance_paise = 99999999");
    expect(upd.affectedRows ?? 0).toBe(0);
  });

  it("not even signed-out visitors can call booking functions", async () => {
    const dinner = await mealId("dinner");
    await asUser(null, "anon");
    await expect(db.query("select set_booking($1, 'skipped', 'anon-tap-123')", [dinner])).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("booking functions (same rules as lib/rules/booking.ts)", () => {
  it("rule 2 + 4: skip before cutoff works, and the same tap twice writes once", async () => {
    const dinner = await mealId("dinner");
    await asUser(ASHA_USER);
    const first = await one<{ r: unknown }>("select set_booking($1, 'skipped', 'tap-asha-0001') as r", [dinner]);
    expect(first.r).toEqual({ ok: true, status: "skipped" });
    const again = await one<{ r: unknown }>("select set_booking($1, 'skipped', 'tap-asha-0001') as r", [dinner]);
    expect(again.r).toEqual(first.r);
    const rows = await db.query("select status from bookings where meal_id = $1", [dinner]);
    expect(rows.rows).toEqual([{ status: "skipped" }]);
  });

  it("rule 4: a repeated old tap does not undo a newer change", async () => {
    const dinner = await mealId("dinner");
    await asUser(ASHA_USER);
    await db.query("select set_booking($1, 'booked', 'tap-asha-0002')", [dinner]);
    await db.query("select set_booking($1, 'skipped', 'tap-asha-0001')", [dinner]); // replay of the first tap
    const row = await one<{ status: string }>("select status from bookings where meal_id = $1", [dinner]);
    expect(row.status).toBe("booked");
  });

  it("rule 2: skipping after cutoff is refused", async () => {
    const breakfast = await mealId("breakfast");
    await asUser(ASHA_USER);
    const r = await one<{ r: unknown }>("select set_booking($1, 'skipped', 'tap-asha-0003') as r", [breakfast]);
    expect(r.r).toEqual({ ok: false, reason: "past_cutoff" });
  });

  it("rule 5: another hostel's meal is refused", async () => {
    const other = await mealId("dinner", 0, OTHER_HOSTEL);
    await asUser(ASHA_USER);
    const r = await one<{ r: unknown }>("select set_booking($1, 'skipped', 'tap-asha-0004') as r", [other]);
    expect(r.r).toEqual({ ok: false, reason: "wrong_hostel" });
  });

  it("rule 5: an inactive student is refused", async () => {
    await asAdmin();
    await db.query("update students set active = false where phone = '919999000002'");
    const dinner = await mealId("dinner");
    await asUser(RAVI_USER);
    const r = await one<{ r: unknown }>("select set_booking($1, 'skipped', 'tap-ravi-0001') as r", [dinner]);
    expect(r.r).toEqual({ ok: false, reason: "inactive" });
    await asAdmin();
    await db.query("update students set active = true where phone = '919999000002'");
  });

  it("a stranger is told their phone is not linked", async () => {
    const dinner = await mealId("dinner");
    await asUser(STRANGER_USER);
    const r = await one<{ r: unknown }>("select set_booking($1, 'skipped', 'tap-stranger-1') as r", [dinner]);
    expect(r.r).toEqual({ ok: false, reason: "not_linked" });
  });

  it("rule 6: the Loom skips future meals and reports the past one", async () => {
    const ids = [await mealId("breakfast"), await mealId("lunch", 1), await mealId("dinner", 1)];
    await asUser(ASHA_USER);
    const r = await one<{ r: { ok: boolean; reason?: string; meal_id: string }[] }>(
      "select set_bookings_bulk($1::uuid[], 'skipped', 'loom-asha-0001') as r",
      [ids],
    );
    expect(r.r.map((x) => x.ok)).toEqual([false, true, true]);
    expect(r.r[0].reason).toBe("past_cutoff");
  });

  it("Saved Plates counts skips in my hostel", async () => {
    await asUser(ASHA_USER);
    const r = await one<{ n: number }>("select saved_plates(current_date) as n");
    expect(r.n).toBe(2); // the two Loom skips (tonight's dinner was un-skipped)
  });
});

describe("manager headcount (rule 10)", () => {
  it("the manager gets numbers for their hostel", async () => {
    const lunch = await mealId("lunch", 1);
    await asUser(MANAGER_USER);
    const r = await one<{ booked: number; skipped: number }>("select * from meal_headcount($1)", [lunch]);
    // 2,000 students, every 50th inactive = 1,960 active; Asha skipped this lunch.
    expect(r).toEqual({ booked: 1959, skipped: 1 });
  });

  it("a student cannot ask for headcounts", async () => {
    const lunch = await mealId("lunch", 1);
    await asUser(ASHA_USER);
    await expect(db.query("select * from meal_headcount($1)", [lunch])).rejects.toThrow(/not allowed/);
  });
});

describe("money (server only)", () => {
  it("students cannot run the cutoff charge or settle top-ups", async () => {
    const dinner = await mealId("dinner");
    await asUser(ASHA_USER);
    await expect(db.query("select close_meal($1)", [dinner])).rejects.toThrow(/permission denied/);
    await expect(db.query("select settle_topup('order_x', 'paid')")).rejects.toThrow(/permission denied/);
  });

  it("rule 8: cutoff charges non-skippers once, even if run twice", async () => {
    const breakfast = await mealId("breakfast"); // cutoff already passed
    await asAdmin();
    await db.query("insert into bookings (student_id, meal_id, status) select id, $1, 'skipped' from students where phone = '919999000002'", [breakfast]);
    await asUser(null, "service_role");
    const first = await one<{ n: number }>("select close_meal($1) as n", [breakfast]);
    expect(first.n).toBe(1959); // 1,960 active minus Ravi who skipped
    const second = await one<{ n: number }>("select close_meal($1) as n", [breakfast]);
    expect(second.n).toBe(0);
    await asAdmin();
    const ravi = await one<{ b: number }>("select balance_paise::int as b from wallets w join students s on s.id = w.student_id where s.phone = '919999000002'");
    const asha = await one<{ b: number }>("select balance_paise::int as b from wallets w join students s on s.id = w.student_id where s.phone = '919999000001'");
    expect(ravi.b).toBe(100000);
    expect(asha.b).toBe(100000 - 4000);
  });

  it("the cutoff charge does nothing for a meal still open", async () => {
    const dinner = await mealId("dinner");
    await asUser(null, "service_role");
    expect((await one<{ n: number }>("select close_meal($1) as n", [dinner])).n).toBe(0);
    await asAdmin();
    expect((await one<{ closed: boolean }>("select closed from meals where id = $1", [dinner])).closed).toBe(false);
  });

  it("wallet rules 2 + 4: a paid confirmation credits once; failed stays failed", async () => {
    await asAdmin();
    await db.exec(`
      insert into wallet_transactions (student_id, amount_paise, kind, status, gateway_ref)
      select id, 20000, 'topup', 'pending', 'order_test_1' from students where phone = '919999000001';
      insert into wallet_transactions (student_id, amount_paise, kind, status, gateway_ref)
      select id, 30000, 'topup', 'pending', 'order_test_2' from students where phone = '919999000001';
    `);
    await asUser(null, "service_role");
    expect((await one<{ r: string }>("select settle_topup('order_test_1', 'paid') as r")).r).toBe("credited");
    expect((await one<{ r: string }>("select settle_topup('order_test_1', 'paid') as r")).r).toBe("no_change");
    expect((await one<{ r: string }>("select settle_topup('order_test_2', 'failed') as r")).r).toBe("failed");
    expect((await one<{ r: string }>("select settle_topup('order_test_2', 'paid') as r")).r).toBe("no_change");
    await asUser(ASHA_USER);
    const w = await one<{ b: number }>("select balance_paise::int as b from wallets");
    expect(w.b).toBe(100000 - 4000 + 20000);
    const tx = await db.query<{ status: string }>("select status from wallet_transactions where kind = 'topup' order by amount_paise");
    expect(tx.rows.map((r) => r.status)).toEqual(["paid", "failed"]);
  });
});
