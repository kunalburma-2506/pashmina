// The hostel's own prices and skip deadlines: supabase/migrations/0010_meal_prices.sql.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const HOSTEL = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const HEAD = "20000000-0000-4000-8000-000000000001", STAFF = "20000000-0000-4000-8000-000000000002";
let db: PGlite;
type Rule = { type: string; price_paise: unknown; skip_until: unknown; skip_day_before: unknown };
const NOW: Rule[] = [
  { type: "breakfast", price_paise: 4000, skip_until: "22:00", skip_day_before: true },
  { type: "lunch", price_paise: 7000, skip_until: "10:30", skip_day_before: false },
  { type: "snacks", price_paise: 2500, skip_until: "15:00", skip_day_before: false },
  { type: "dinner", price_paise: 7000, skip_until: "18:00", skip_day_before: false },
];
const rules = (type: string, over: Partial<Rule>) => NOW.map((r) => (r.type === type ? { ...r, ...over } : r));
const as = async (id: string | null) => {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ""]);
  if (id) await db.query("set role authenticated");
};
const set = async (r: unknown) => (await db.query<{ r: { ok: boolean; reason?: string; changed?: number; from?: string } }>("select set_meal_rules($1) as r", [JSON.stringify(r)])).rows[0].r;
/** price and deadline (India time, days relative to the meal) of the meals n days from today */
const meals = async (days: number, hostel = HOSTEL) => {
  await as(null);
  const r = await db.query<{ type: string; price: number; until: string }>(
    `select type::text, price_paise as price, ((cutoff_at at time zone 'Asia/Kolkata')::date - date) || ' ' || to_char(cutoff_at at time zone 'Asia/Kolkata', 'HH24:MI') as until
     from meals where hostel_id = $1 and date = (now() at time zone 'Asia/Kolkata')::date + $2::int`, [hostel, days]);
  return Object.fromEntries(r.rows.map((x) => [x.type, [x.price, x.until]]));
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create table auth.users (id uuid primary key, phone text unique, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;`);
  const dir = join(__dirname, "../supabase/migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    // a hostel from before this change keeps the prices it had
    if (f.startsWith("0010")) await db.exec(`insert into hostels (id, name) values ('${OTHER}', 'Older House')`);
    await db.exec(readFileSync(join(dir, f), "utf8"));
  }
  await db.exec(`
    insert into auth.users (id, phone) values ('${HEAD}', '919800000001'), ('${STAFF}', '919800000002');
    insert into hostels (id, name, mess_manager_id) values ('${HOSTEL}', 'Test House', '${HEAD}');
    insert into admins (hostel_id, name, phone, auth_user_id) values ('${HOSTEL}', 'Staff', '919800000002', '${STAFF}');
    select ensure_meals('${HOSTEL}', 5), ensure_meals('${OTHER}', 5);`);
}, 60_000);

const USUAL = { breakfast: [4000, "-1 22:00"], lunch: [7000, "0 10:30"], snacks: [2500, "0 15:00"], dinner: [7000, "0 18:00"] };

describe("prices and skip deadlines", () => {
  it("start as they always were, for new and older hostels", async () => {
    expect(await meals(3)).toEqual(USUAL);
    expect(await meals(3, OTHER)).toEqual(USUAL);
  });

  it("the head admin changes them: coming meals and later ones follow, today's never", async () => {
    const today = await meals(0);
    await as(HEAD);
    const r = await set(rules("lunch", { price_paise: 8050, skip_until: "21:15", skip_day_before: true }));
    expect(r.ok).toBe(true);
    expect(r.changed).toBeGreaterThanOrEqual(3); // tomorrow's too, unless less than an hour is left to skip it
    expect(r.changed).toBeLessThanOrEqual(4);
    expect(await meals(3)).toEqual({ ...USUAL, lunch: [8050, "-1 21:15"] });
    expect(await meals(0)).toEqual(today);
    expect(await meals(3, OTHER)).toEqual(USUAL);
    await db.query("select ensure_meals($1, 8)", [HOSTEL]); // meals added later
    expect(await meals(7)).toEqual({ ...USUAL, lunch: [8050, "-1 21:15"] });
    await as(HEAD);
    expect(await set(rules("lunch", { price_paise: 8050, skip_until: "21:15", skip_day_before: true }))).toEqual({ ok: true, changed: 0, from: null });
  });

  it("a meal keeps its price and deadline when students could hardly skip any more", async () => {
    await as(null);
    const id = (await db.query<{ id: string }>("select id from meals where hostel_id = $1 and type = 'dinner' and date = (now() at time zone 'Asia/Kolkata')::date + 1", [HOSTEL])).rows[0].id;
    const dinner = async () => {
      await as(null);
      return (await db.query("select price_paise, closed from meals where id = $1", [id])).rows[0];
    };
    // the deadline has passed but the charge hasn't run yet
    await db.query("update meals set cutoff_at = now() - interval '1 minute' where id = $1", [id]);
    await as(HEAD);
    await set(rules("dinner", { price_paise: 9900 }));
    expect(await dinner()).toEqual({ price_paise: 7000, closed: false });
    // charged already
    await as(HEAD);
    await set(NOW);
    await as(null);
    await db.query("update meals set cutoff_at = now() + interval '1 day', closed = true where id = $1", [id]);
    await as(HEAD);
    await set(rules("dinner", { price_paise: 9800 }));
    expect(await dinner()).toEqual({ price_paise: 7000, closed: true });
  });

  it("a single meal made free by hand stays free, whatever changes", async () => {
    await as(HEAD);
    await set(NOW);
    await as(null);
    await db.query("update meals set price_paise = 0 where hostel_id = $1 and type = 'dinner' and date = (now() at time zone 'Asia/Kolkata')::date + 3", [HOSTEL]);
    await as(HEAD);
    await set(rules("breakfast", { price_paise: 4500 }));
    await as(HEAD);
    await set(rules("dinner", { price_paise: 7500 }));
    expect((await meals(3)).dinner).toEqual([0, "0 18:00"]);
    expect((await meals(4)).dinner).toEqual([7500, "0 18:00"]);
  });

  it("refuses nonsense, and a deadline after the food is served", async () => {
    await as(HEAD);
    for (const bad of [
      rules("lunch", { price_paise: -1 }), rules("lunch", { price_paise: 100001 }), rules("lunch", { price_paise: "x" }), rules("lunch", { price_paise: null }),
      rules("lunch", { skip_until: "25:00" }), rules("lunch", { skip_until: null }), rules("lunch", { type: "dinner" }), rules("lunch", { type: "brunch" }), NOW.slice(1), [], {},
    ]) expect(await set(bad)).toEqual({ ok: false, reason: "bad_rules" });
    expect(await set(rules("lunch", { skip_until: "12:30" }))).toEqual({ ok: false, reason: "after_start" });
    expect((await set(rules("lunch", { price_paise: 0, skip_until: "12:15" }))).ok).toBe(true); // free, and up to the last minute
    const times = [["breakfast", "07:15", "08:25"], ["lunch", "12:00", "14:00"], ["snacks", "16:15", "17:00"], ["dinner", "19:15", "20:25"]].map(([type, serve_from, serve_to]) => ({ type, serve_from, serve_to }));
    expect((await db.query<{ r: object }>("select set_meal_times($1) as r", [JSON.stringify(times)])).rows[0].r).toEqual({ ok: false, reason: "before_deadline" });
  });

  it("only the head admin", async () => {
    await as(STAFF);
    await expect(set(NOW)).rejects.toThrow(/not allowed/);
    await as("20000000-0000-4000-8000-000000000009");
    await expect(set(NOW)).rejects.toThrow(/not allowed/);
  });
});
