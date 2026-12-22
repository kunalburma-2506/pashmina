// Runs the real migration + seed inside PGlite (Postgres compiled to WebAssembly),
// with a tiny stand-in for Supabase's auth schema and roles. This checks RLS and the
// booking/wallet database functions without needing a Supabase project.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const migrationsDir = join(root, "supabase/migrations");
// Every migration, in order (0001_init.sql, 0002_counter.sql, ...).
const migration = readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(join(migrationsDir, f), "utf8"))
  .join("\n");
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
// Older Supabase projects gave every role full rights on new tables by default;
// newer ones give none. Start from the WORST case (everything granted): the
// migration must take away what it shouldn't have, and RLS protects the rows.
// (The migration's own "revoke ... grant select" lines are what we test.)
const supabaseOldDefaults = `
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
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
    "select id from meals where hostel_id = $1 and type = $2::meal_type and date = (now() at time zone 'Asia/Kolkata')::date + $3::int",
    [hostel, type, offsetDays],
  );
  return row.id;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(supabaseShim);
  await db.exec(supabaseOldDefaults);
  await db.exec(migration);
  await db.exec(seed);
  // The fake students have lived here for a month (the charge skips anyone who joined after a cutoff).
  await db.exec("update students set active_since = now() - interval '30 days'");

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
    -- The seed never creates meals whose cutoff has passed, so make sure all 4 of
    -- today's meals exist for these tests (then set their cutoffs below).
    insert into meals (hostel_id, date, type, cutoff_at, price_paise)
      select '${HOSTEL}', (now() at time zone 'Asia/Kolkata')::date, t::meal_type, now(),
             case t when 'breakfast' then 4000 when 'snacks' then 2500 else 7000 end
      from unnest(array['breakfast','lunch','snacks','dinner']) as t
      on conflict (hostel_id, date, type) do nothing;
    update meals set cutoff_at = now() + interval '1 hour' where hostel_id = '${HOSTEL}' and date = (now() at time zone 'Asia/Kolkata')::date and type in ('lunch', 'snacks');
    update meals set cutoff_at = now() + interval '1 hour' where hostel_id = '${HOSTEL}' and date = (now() at time zone 'Asia/Kolkata')::date and type = 'dinner';
    update meals set cutoff_at = now() - interval '1 hour' where hostel_id = '${HOSTEL}' and date = (now() at time zone 'Asia/Kolkata')::date and type = 'breakfast';
    update meals set cutoff_at = now() + interval '1 day' where hostel_id = '${HOSTEL}' and date > (now() at time zone 'Asia/Kolkata')::date;
    insert into meals (hostel_id, date, type, cutoff_at, price_paise)
      values ('${OTHER_HOSTEL}', (now() at time zone 'Asia/Kolkata')::date, 'dinner', now() + interval '1 hour', 7000);
  `);
}, 60_000);

describe("seed data", () => {
  // Tomorrow's breakfast closes at 10 pm tonight, so after 10 pm the seed rightly leaves
  // it out. It is not counted here, so this test gives the same answer at any hour.
  it("has 2,000 fake students, the next 6 days of meals, and a menu", async () => {
    await asAdmin();
    expect((await one<{ n: number }>("select count(*)::int as n from students")).n).toBe(2000);
    expect(
      (await one<{ n: number }>(
        `select count(*)::int as n from meals where hostel_id = '${HOSTEL}' and date between (now() at time zone 'Asia/Kolkata')::date + 1 and (now() at time zone 'Asia/Kolkata')::date + 6
           and not (type = 'breakfast' and date = (now() at time zone 'Asia/Kolkata')::date + 1)`,
      )).n,
    ).toBe(6 * 4 - 1);
    expect((await one<{ n: number }>("select count(*)::int as n from menu_items")).n).toBeGreaterThanOrEqual(6 * 4 - 1);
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
    ).rejects.toThrow(/permission denied/);
    await expect(db.query("update wallets set balance_paise = 99999999")).rejects.toThrow(/permission denied/);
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
    const r = await one<{ n: number }>("select saved_plates((now() at time zone 'Asia/Kolkata')::date) as n");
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

  it("wallet rules 2 + 4: a paid confirmation credits once; a late real payment still credits", async () => {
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
    // Razorpay later confirms the money WAS taken: it must be credited, once.
    expect((await one<{ r: string }>("select settle_topup('order_test_2', 'paid') as r")).r).toBe("credited");
    expect((await one<{ r: string }>("select settle_topup('order_test_2', 'paid') as r")).r).toBe("no_change");
    // ...but a paid top-up never becomes failed.
    expect((await one<{ r: string }>("select settle_topup('order_test_1', 'failed') as r")).r).toBe("no_change");
    await asUser(ASHA_USER);
    const w = await one<{ b: number }>("select balance_paise::int as b from wallets");
    expect(w.b).toBe(100000 - 4000 + 20000 + 30000);
    const tx = await db.query<{ status: string }>("select status from wallet_transactions where kind = 'topup' order by amount_paise");
    expect(tx.rows.map((r) => r.status)).toEqual(["paid", "paid"]);
  });
});

describe("counter sync (record_meal_passes, 0002_counter.sql)", () => {
  const COUNTER_A = "counter-aaaa";
  const COUNTER_B = "counter-bbbb";
  const now = () => new Date().toISOString();

  async function studentId(phone: string): Promise<string> {
    await asAdmin();
    return (await one<{ id: string }>("select id from students where phone = $1", [phone])).id;
  }
  // The sync route calls this with the SERVICE key, after checking the signature
  // and that the caller is a manager. We do the same here.
  async function record(entries: unknown[], counter = COUNTER_A, manager: string | null = MANAGER_USER) {
    await asUser(null, "service_role");
    const r = await one<{ r: { meal_id: string; student_id: string; result: string }[] }>(
      "select record_meal_passes($1::jsonb, $2, $3) as r",
      [JSON.stringify(entries), counter, manager],
    );
    return r.r.map((x) => x.result);
  }
  async function bookingStatus(mealIdValue: string, student: string) {
    await asAdmin();
    return (await one<{ status: string }>("select status from bookings where meal_id = $1 and student_id = $2", [mealIdValue, student]))
      ?.status;
  }

  it("records a pass and marks the booking eaten", async () => {
    const lunch = await mealId("lunch");
    const kabir = await studentId("919999000003");
    expect(await record([{ meal_id: lunch, student_id: kabir, used_at: now() }])).toEqual(["recorded"]);
    expect(await bookingStatus(lunch, kabir)).toBe("consumed");
  });

  it("the same pass sent again by the same counter gets the same answer", async () => {
    const lunch = await mealId("lunch");
    const kabir = await studentId("919999000003");
    expect(await record([{ meal_id: lunch, student_id: kabir, used_at: now() }])).toEqual(["recorded"]);
    await asAdmin();
    expect((await one<{ n: number }>("select count(*)::int as n from meal_passes where meal_id = $1", [lunch])).n).toBe(1);
  });

  it("the same pass from a second counter is a duplicate", async () => {
    const lunch = await mealId("lunch");
    const kabir = await studentId("919999000003");
    expect(await record([{ meal_id: lunch, student_id: kabir, used_at: now() }], COUNTER_B)).toEqual(["duplicate"]);
  });

  it("a student who had skipped is flagged and their skip is kept (not charged)", async () => {
    const lunch = await mealId("lunch");
    const asha = await studentId("919999000001");
    await asAdmin();
    await db.query("insert into bookings (student_id, meal_id, status) values ($1, $2, 'skipped')", [asha, lunch]);
    expect(await record([{ meal_id: lunch, student_id: asha, used_at: now() }])).toEqual(["skipped_meal"]);
    expect(await record([{ meal_id: lunch, student_id: asha, used_at: now() }])).toEqual(["skipped_meal"]);
    expect(await bookingStatus(lunch, asha)).toBe("skipped");
  });

  it("a paused student's pass is saved but flagged", async () => {
    const snacks = await mealId("snacks");
    const paused = await studentId("919999000050"); // every 50th seeded student is inactive
    expect(await record([{ meal_id: snacks, student_id: paused, used_at: now() }])).toEqual(["inactive"]);
    expect(await bookingStatus(snacks, paused)).toBe("consumed");
  });

  it("rejects another hostel, a future day, unknown students and broken data, but keeps the good ones", async () => {
    const lunch = await mealId("lunch");
    const tomorrow = await mealId("lunch", 1);
    const other = await mealId("dinner", 0, OTHER_HOSTEL);
    const ravi = await studentId("919999000002");
    const results = await record([
      { meal_id: other, student_id: ravi, used_at: now() },
      { meal_id: tomorrow, student_id: ravi, used_at: now() },
      { meal_id: lunch, student_id: "99999999-0000-4000-8000-000000000000", used_at: now() },
      { meal_id: "not-a-uuid", student_id: ravi },
      { meal_id: lunch, student_id: ravi, used_at: "garbage-time" },
      { meal_id: lunch, student_id: ravi, used_at: now() },
    ]);
    expect(results).toEqual(["rejected", "rejected", "rejected", "rejected", "rejected", "recorded"]);
    expect(await bookingStatus(tomorrow, ravi)).toBeUndefined(); // tomorrow untouched: Ravi can still skip it
  });

  it("a time in the future is saved as now", async () => {
    const snacks = await mealId("snacks");
    const ravi = await studentId("919999000002");
    await record([{ meal_id: snacks, student_id: ravi, used_at: "2099-01-01T00:00:00Z" }]);
    await asAdmin();
    const p = await one<{ future: boolean }>(
      "select used_at > now() as future from meal_passes where meal_id = $1 and student_id = $2",
      [snacks, ravi],
    );
    expect(p.future).toBe(false);
  });

  it("refuses the whole batch if the caller isn't a manager (so the counter keeps its passes)", async () => {
    const lunch = await mealId("lunch");
    const ravi = await studentId("919999000002");
    await expect(record([{ meal_id: lunch, student_id: ravi }], COUNTER_A, ASHA_USER)).rejects.toThrow(/not allowed/);
    await expect(record([{ meal_id: lunch, student_id: ravi }], COUNTER_A, null)).rejects.toThrow(/not allowed/);
  });

  it("browsers can't call it directly, not even with the manager's login", async () => {
    const lunch = await mealId("lunch");
    const asha = await studentId("919999000001");
    const entries = JSON.stringify([{ meal_id: lunch, student_id: asha }]);
    for (const [user, role] of [
      [MANAGER_USER, "authenticated"],
      [ASHA_USER, "authenticated"],
      [null, "anon"],
    ] as const) {
      await asUser(user, role);
      await expect(db.query("select record_meal_passes($1::jsonb, 'counter-x1', $2)", [entries, MANAGER_USER])).rejects.toThrow(
        /permission denied/,
      );
    }
    await asUser(ASHA_USER);
    await expect(db.query("select meal_served_count($1)", [lunch])).rejects.toThrow(/not allowed/);
    await expect(db.query("select * from meal_passes")).rejects.toThrow(/permission denied/);
  });

  it("refuses oversized batches and bad counter ids", async () => {
    const many = Array.from({ length: 201 }, () => ({}));
    await expect(record(many)).rejects.toThrow(/200/);
    await expect(record([], "x")).rejects.toThrow(/counter id/);
  });

  it("a Skip can't undo a meal the counter already marked as eaten", async () => {
    const dinner = await mealId("dinner"); // cutoff still ahead
    const asha = await studentId("919999000001");
    expect(await record([{ meal_id: dinner, student_id: asha, used_at: now() }])).toEqual(["recorded"]);
    await asUser(ASHA_USER);
    const r = await one<{ r: unknown }>("select set_booking($1, 'skipped', 'tap-after-eating-1') as r", [dinner]);
    expect(r.r).toEqual({ ok: false, reason: "already_consumed" });
    expect(await bookingStatus(dinner, asha)).toBe("consumed");
  });

  it("the manager sees how many plates were served", async () => {
    const lunch = await mealId("lunch");
    await asUser(MANAGER_USER);
    expect((await one<{ n: number }>("select meal_served_count($1) as n", [lunch])).n).toBe(3); // Kabir, Asha, Ravi
  });
});

describe("counter sync: late syncs (counter offline for days)", () => {
  const TODAY = "(now() at time zone 'Asia/Kolkata')::date";
  async function pastMeal(daysAgo: number, type: string): Promise<string> {
    await asAdmin();
    const r = await one<{ id: string }>(
      `insert into meals (hostel_id, date, type, cutoff_at, price_paise)
       values ($1, ${TODAY} - $2::int, $3::meal_type, now() - ($2::int || ' days')::interval, 7000) returning id`,
      [HOSTEL, daysAgo, type],
    );
    return r.id;
  }
  async function send(mealIdValue: string, phone: string) {
    await asAdmin();
    const student = (await one<{ id: string }>("select id from students where phone = $1", [phone])).id;
    await asUser(null, "service_role");
    const r = await one<{ r: { result: string }[] }>("select record_meal_passes($1::jsonb, 'counter-late', $2) as r", [
      JSON.stringify([{ meal_id: mealIdValue, student_id: student, used_at: new Date().toISOString() }]),
      MANAGER_USER,
    ]);
    return r.r[0].result;
  }

  it("a pass from 3 days ago (counter was offline) is still recorded", async () => {
    expect(await send(await pastMeal(3, "lunch"), "919999000004")).toBe("recorded");
  });

  it("a pass from over a week ago comes back as too_old, not as a fake", async () => {
    const old = await pastMeal(10, "lunch");
    expect(await send(old, "919999000004")).toBe("too_old");
    await asAdmin();
    expect((await one<{ n: number }>("select count(*)::int as n from meal_passes where meal_id = $1", [old])).n).toBe(0);
  });

  it("the old browser-callable version of the function no longer exists", async () => {
    await asAdmin();
    const r = await one<{ n: number }>(
      "select count(*)::int as n from pg_proc where proname = 'record_meal_passes' and pronargs = 2",
    );
    expect(r.n).toBe(0);
  });
});


describe("audit fixes: access, phones, wallets, meals, whoami", () => {
  it("signed-in users can only READ tables, and visitors can't even read", async () => {
    await asUser(ASHA_USER);
    await expect(db.query("select count(*) from meals")).resolves.toBeTruthy();
    await expect(db.query("delete from wallet_transactions")).rejects.toThrow(/permission denied/);
    await expect(db.query("update students set active = true")).rejects.toThrow(/permission denied/);
    await expect(db.query("select * from idempotency_keys")).rejects.toThrow(/permission denied/);
    await asUser(null, "anon");
    await expect(db.query("select * from meals")).rejects.toThrow(/permission denied/);
    await expect(db.query("select * from students")).rejects.toThrow(/permission denied/);
  });

  it("the server key can read and write the tables it needs", async () => {
    await asUser(null, "service_role");
    await expect(db.query("select count(*) from hostels")).resolves.toBeTruthy();
    await expect(
      db.query("update wallet_transactions set updated_at = updated_at where false"),
    ).resolves.toBeTruthy();
  });

  it("a 10-digit phone gets 91 added, so it matches Supabase logins", async () => {
    await asAdmin();
    const r = await one<{ phone: string }>(
      "insert into students (name, phone, hostel_id) values ('Ten Digit', '98765 43210', $1) returning phone",
      [HOSTEL],
    );
    expect(r.phone).toBe("919876543210");
    await expect(
      db.query("insert into students (name, phone, hostel_id) values ('Bad', '12345', $1)", [HOSTEL]),
    ).rejects.toThrow(/check/);
  });

  it("every new student gets a wallet automatically", async () => {
    await asAdmin();
    const r = await one<{ b: number }>(
      "select w.balance_paise::int as b from wallets w join students s on s.id = w.student_id where s.phone = '919876543210'",
    );
    expect(r.b).toBe(0);
  });

  it("whoami links a student, and tells a manager apart", async () => {
    await asUser(RAVI_USER);
    const ravi = await one<{ w: { student_id: string | null; manager: boolean } }>("select whoami() as w");
    expect(ravi.w.student_id).toBeTruthy();
    expect(ravi.w.manager).toBe(false);
    await asUser(MANAGER_USER);
    expect((await one<{ w: unknown }>("select whoami() as w")).w).toMatchObject({ student_id: null, manager: true, head: true, hostel: { id: HOSTEL } });
    await asUser(STRANGER_USER);
    expect((await one<{ w: unknown }>("select whoami() as w")).w).toEqual({ student_id: null, active: null, manager: false, head: false, hostel: null });
  });

  it("ensure_meals adds the coming days and never duplicates", async () => {
    // Meals the tests made by hand have no dishes, and an empty menu is copied as empty.
    await asAdmin();
    await db.exec("insert into menu_items (meal_id, name, diet_tag) select id, 'Test dish', 'veg' from meals m where not exists (select 1 from menu_items i where i.meal_id = m.id)");
    await asUser(null, "service_role");
    const first = await one<{ n: number }>("select ensure_meals($1, 10) as n", [HOSTEL]);
    expect(first.n).toBe(3 * 4); // days 8-10 were new; days 1-7 came from the seed
    const again = await one<{ n: number }>("select ensure_meals($1, 10) as n", [HOSTEL]);
    expect(again.n).toBe(0);
    await asAdmin();
    const menu = await one<{ n: number }>(
      "select count(*)::int as n from meals m where m.hostel_id = $1 and not exists (select 1 from menu_items i where i.meal_id = m.id) and m.date > (now() at time zone 'Asia/Kolkata')::date",
      [HOSTEL],
    );
    expect(menu.n).toBe(0);
    await asUser(MANAGER_USER);
    await expect(db.query("select ensure_meals($1, 7)", [HOSTEL])).rejects.toThrow(/permission denied/);
  });

  it("the cutoff charge also charges a student whose wallet row was missing", async () => {
    await asAdmin();
    const student = (
      await one<{ id: string }>("insert into students (name, phone, hostel_id, active_since) values ('No Wallet', '9811111111', $1, now() - interval '30 days') returning id", [HOSTEL])
    ).id;
    await db.query("delete from wallets where student_id = $1", [student]);
    const meal = (
      await one<{ id: string }>(
        "insert into meals (hostel_id, date, type, cutoff_at, price_paise) values ($1, (now() at time zone 'Asia/Kolkata')::date - 2, 'snacks', now() - interval '2 days', 2500) returning id",
        [HOSTEL],
      )
    ).id;
    await asUser(null, "service_role");
    await db.query("select close_meal($1)", [meal]);
    await asAdmin();
    const w = await one<{ b: number }>("select balance_paise::int as b from wallets where student_id = $1", [student]);
    expect(w.b).toBe(-2500);
  });
});


describe("round 2: meals are never created after their cutoff", () => {
  it("a hostel added in the middle of the day gets no past meals and is charged nothing", async () => {
    await asAdmin();
    const hostel = (await one<{ id: string }>("insert into hostels (name) values ('Midday House (fake)') returning id")).id;
    await db.query(
      "insert into students (name, phone, hostel_id) values ('Mid One', '9822222201', $1), ('Mid Two', '9822222202', $1)",
      [hostel],
    );
    await db.query("update wallets set balance_paise = 100000 where student_id in (select id from students where hostel_id = $1)", [hostel]);
    await asUser(null, "service_role");
    await db.query("select ensure_meals($1, 7)", [hostel]);
    await asAdmin();
    const past = await one<{ n: number }>("select count(*)::int as n from meals where hostel_id = $1 and cutoff_at <= now()", [hostel]);
    expect(past.n).toBe(0);
    // What the cron does next: close every meal whose cutoff has passed.
    const due = (await db.query<{ id: string }>("select id from meals where hostel_id = $1 and not closed and cutoff_at <= now()", [hostel])).rows;
    await asUser(null, "service_role");
    for (const m of due) await db.query("select close_meal($1)", [m.id]);
    await asAdmin();
    const balances = (await db.query<{ b: number }>("select balance_paise::int as b from wallets w join students s on s.id = w.student_id where s.hostel_id = $1", [hostel])).rows;
    expect(balances.map((r) => r.b)).toEqual([100000, 100000]);
  });
});

describe("the background job (run_meal_jobs)", () => {
  type JobResult = { ok: boolean; mealsAdded: number; mealsClosed: number; charged: number; waiting: number; errors: { step: string; id: string; error: string }[] };
  const runJob = async () => {
    await asUser(null, "service_role");
    const r = (await one<{ r: JobResult }>("select run_meal_jobs() as r")).r;
    await asAdmin();
    return r;
  };
  const openDueMeals = async () => (await one<{ n: number }>("select count(*)::int as n from meals where not closed and cutoff_at <= now()")).n;
  const balance = async (phone: string) =>
    (await one<{ b: number }>("select balance_paise::int as b from wallets w join students s on s.id = w.student_id where s.phone = $1", [phone])).b;
  /** A hostel with two students, one of whom skips, and meals whose cutoffs are the given hours ago. */
  async function lateHostel(tag: string, hoursAgo: number[]) {
    await asAdmin();
    const hostel = (await one<{ id: string }>("insert into hostels (name) values ($1) returning id", [`Late House ${tag} (fake)`])).id;
    await db.query("insert into students (name, phone, hostel_id, active_since) values ('Eats', $2, $1, now() - interval '30 days'), ('Skips', $3, $1, now() - interval '30 days')", [hostel, `9198333${tag}01`, `9198333${tag}02`]);
    const meals: string[] = [];
    for (const [i, h] of hoursAgo.entries()) {
      const m = await one<{ id: string }>(
        "insert into meals (hostel_id, date, type, cutoff_at, price_paise) values ($1, (now() at time zone 'Asia/Kolkata')::date - 10 - $2::int, 'lunch', now() - make_interval(hours => $3::int), 7000) returning id",
        [hostel, i, h],
      );
      meals.push(m.id);
      await db.query("insert into bookings (student_id, meal_id, status) select id, $1, 'skipped' from students where phone = $2", [m.id, `9198333${tag}02`]);
    }
    return { hostel, meals, eats: `9198333${tag}01`, skips: `9198333${tag}02` };
  }

  it("catches up on every missed meal in one run, charges only who didn't skip, and adds next week's meals", async () => {
    await runJob(); // clear anything the earlier tests left open
    const h = await lateHostel("100", [30, 6, 1]); // the job was off for more than a day
    const r = await runJob();
    expect(r).toMatchObject({ ok: true, mealsClosed: 3, charged: 3, errors: [] });
    expect(r.mealsAdded).toBeGreaterThan(20); // the new hostel had no coming meals at all
    expect(await balance(h.eats)).toBe(-21000);
    expect(await balance(h.skips)).toBe(0);
    expect(await openDueMeals()).toBe(0);

    // Running it again straight away changes nothing.
    expect(await runJob()).toMatchObject({ ok: true, mealsAdded: 0, mealsClosed: 0, charged: 0 });
    expect(await balance(h.eats)).toBe(-21000);
  });

  it("one meal that fails doesn't stop the others, is reported, and is retried next time", async () => {
    const h = await lateHostel("200", [5, 4, 3]);
    await db.exec(`
      create function public.test_break() returns trigger language plpgsql as $$
      begin if new.meal_id = '${h.meals[1]}' then raise exception 'test: broken meal'; end if; return new; end $$;
      create trigger test_break before insert on public.wallet_transactions for each row execute function public.test_break();`);
    const r = await runJob();
    expect(r.ok).toBe(false);
    expect(r.mealsClosed).toBe(2);
    expect(r.errors).toEqual([{ step: "close_meal", id: h.meals[1], error: "test: broken meal" }]);
    expect(await balance(h.eats)).toBe(-14000); // the broken meal took no money
    const bad = await one<{ ok: Date | null; run: Date }>("select last_ok_at as ok, last_run_at as run from job_status where name = 'meals'");
    expect(bad.ok!.getTime()).toBeLessThan(bad.run.getTime()); // "last good run" stays at the earlier one

    await db.exec("drop trigger test_break on public.wallet_transactions; drop function public.test_break();");
    expect(await runJob()).toMatchObject({ ok: true, mealsClosed: 1, charged: 1 });
    expect(await balance(h.eats)).toBe(-21000);
    const good = await one<{ same: boolean }>("select last_ok_at = last_run_at as same from job_status where name = 'meals'");
    expect(good.same).toBe(true);
  });

  it("someone who joined or came back after a cutoff pays only for what they ate", async () => {
    const h = await lateHostel("300", [50, 26, 2]);
    await db.query("insert into students (name, phone, hostel_id) values ('New Today', '919833330003', $1)", [h.hostel]);
    await db.query("insert into students (name, phone, hostel_id, active, active_since) values ('Was Away', '919833330004', $1, false, now() - interval '30 days')", [h.hostel]);
    await db.query("update students set active = true where phone = '919833330004'"); // back from a pause, just now
    // The new student was served at the last of the three meals.
    await db.query("insert into bookings (student_id, meal_id, status) select id, $1, 'consumed' from students where phone = '919833330003'", [h.meals[2]]);
    expect((await runJob()).ok).toBe(true);
    expect(await balance("919833330003")).toBe(-7000);
    expect(await balance("919833330004")).toBe(0);
    expect(await balance(h.eats)).toBe(-21000);
  });

  it("a long backlog is worked off over several runs, keeping what is done", async () => {
    const h = await lateHostel("400", [9, 8, 7, 6]);
    // Make every charge slow, so the 4-second budget runs out part-way.
    await db.exec(`
      create function public.test_slow() returns trigger language plpgsql as $$
      begin if new.meal_id = any('{${h.meals.join(",")}}'::uuid[]) then perform pg_sleep(2.2); end if; return new; end $$;
      create trigger test_slow before insert on public.wallet_transactions for each row execute function public.test_slow();`);
    const first = await runJob();
    expect(first).toMatchObject({ ok: true, mealsClosed: 2, waiting: 2 });
    expect(await balance(h.eats)).toBe(-14000);
    await db.exec("drop trigger test_slow on public.wallet_transactions; drop function public.test_slow();");
    expect(await runJob()).toMatchObject({ mealsClosed: 2, waiting: 0 });
    expect(await balance(h.eats)).toBe(-28000);
  }, 30_000);

  it("only the server can run the jobs or read how they went", async () => {
    for (const [user, role] of [[ASHA_USER, "authenticated"], [MANAGER_USER, "authenticated"], [null, "anon"]] as const) {
      await asUser(user, role);
      await expect(db.query("select run_meal_jobs()")).rejects.toThrow(/permission denied/);
      await expect(db.query("select run_nightly_cleanup()")).rejects.toThrow(/permission denied/);
      await expect(db.query("select * from job_status")).rejects.toThrow(/permission denied/);
    }
    await asAdmin();
  });

  it("the nightly clean-up forgets taps older than a week and nothing else", async () => {
    await asAdmin();
    await db.query("delete from idempotency_keys");
    await db.query(
      "insert into idempotency_keys (key, student_id, result, created_at) select k, (select id from students limit 1), '{}', now() - a from (values ('old', interval '8 days'), ('recent', interval '6 days'), ('new', interval '0')) as v(k, a)",
    );
    await asUser(null, "service_role");
    expect((await one<{ n: number }>("select run_nightly_cleanup() as n")).n).toBe(1);
    await asAdmin();
    expect((await db.query<{ key: string }>("select key from idempotency_keys order by key")).rows.map((r) => r.key)).toEqual(["new", "recent"]);
  });
});
