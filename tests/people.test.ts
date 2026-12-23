// Admins, profiles, login codes, menus and serving times: the database rules in
// supabase/migrations/0005_people_menu.sql, run inside PGlite.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const dir = join(__dirname, "../supabase/migrations");
const HOSTEL = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const user = (n: number) => `20000000-0000-4000-8000-00000000000${n}`;
const HEAD = user(1), STAFF = user(2), ASHA = user(3), RAVI = user(4), OTHER_HEAD = user(5), STRANGER = user(6);
const PHONE = { head: "919800000001", staff: "919800000002", asha: "919800000003", ravi: "919800000004", otherHead: "919800000005", other: "919800000007" };

let db: PGlite;
type Answer = { ok: boolean; reason?: string; id?: string } & Record<string, unknown>;

async function as(id: string | null, role = "authenticated") {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ""]);
  if (role !== "admin") await db.query(`set role ${role}`);
}
const row = async <T>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0];
const call = async <T = Answer>(fn: string, ...p: unknown[]) =>
  (await row<{ r: T }>(`select ${fn}(${p.map((_, i) => `$${i + 1}`).join(", ")}) as r`, p.map((x) => (x && typeof x === "object" ? JSON.stringify(x) : x)))).r;
const idOf = async (table: "students" | "admins", phone: string) => {
  await as(null, "admin");
  return (await row<{ id: string }>(`select id from ${table} where phone = $1`, [phone])).id;
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, phone text unique, email text, encrypted_password text, recovery_sent_at timestamptz);
    create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id));
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;`);
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
  await db.exec(`
    insert into auth.users (id, phone) values ('${HEAD}', '${PHONE.head}'), ('${STAFF}', '${PHONE.staff}'), ('${ASHA}', '${PHONE.asha}'),
      ('${RAVI}', '${PHONE.ravi}'), ('${OTHER_HEAD}', '${PHONE.otherHead}'), ('${STRANGER}', '919800000006');
    insert into hostels (id, name, mess_manager_id) values ('${HOSTEL}', 'Test House', '${HEAD}'), ('${OTHER}', 'Other House', '${OTHER_HEAD}');
    insert into students (name, phone, hostel_id, room) values ('Asha', '${PHONE.asha}', '${HOSTEL}', 'R-1'), ('Ravi 100%', '${PHONE.ravi}', '${HOSTEL}', 'R-2'), ('Other Kid', '${PHONE.other}', '${OTHER}', 'R-1');`);
  for (const u of [HEAD, STAFF, ASHA, RAVI, OTHER_HEAD]) {
    await as(u);
    await call("whoami");
  }
}, 60_000);

describe("admins", () => {
  it("the head admin adds staff; staff then run the mess but can't touch other admins", async () => {
    await as(HEAD);
    expect(await call("save_person", "admin", null, { name: "Staff One", phone: "98000 00002", job_title: "Counter" })).toMatchObject({ ok: true });
    await as(STAFF);
    expect(await call("whoami")).toMatchObject({ manager: true, head: false, hostel: { id: HOSTEL } });
    expect(await call("list_people", "student", "")).toHaveLength(2);
    await expect(call("list_people", "admin", "")).rejects.toThrow(/not allowed/);
    await expect(call("save_person", "admin", null, { name: "X", phone: "9800000099" })).rejects.toThrow(/not allowed/);
    const seen = (await db.query<{ name: string }>("select name from hostels")).rows;
    expect(seen.map((h) => h.name)).toEqual(["Test House"]);
  });

  it("students and strangers can do none of it, and nobody reaches the tables directly", async () => {
    for (const u of [ASHA, STRANGER]) {
      await as(u);
      for (const [fn, ...args] of [["list_people", "student", ""], ["save_person", "student", null, { name: "X", phone: "9800000098" }], ["set_meal_times", []]] as const) {
        await expect(call(fn, ...args)).rejects.toThrow(/not allowed/);
      }
      expect((await db.query("select * from admins")).rows).toEqual([]);
      await expect(db.query("select * from login_codes")).rejects.toThrow(/permission denied/);
      await expect(db.query("update students set name = 'x'")).rejects.toThrow(/permission denied/);
    }
    for (const u of [HEAD, STAFF, ASHA]) {
      await as(u);
      await expect(call("save_login_code", u, "student", ASHA, PHONE.asha, "h")).rejects.toThrow(/permission denied/);
      await expect(call("use_login_code", PHONE.asha, "h")).rejects.toThrow(/permission denied/);
    }
  });

  it("a paused admin loses access at once; the head admin can't pause themself", async () => {
    const staff = await idOf("admins", PHONE.staff);
    const head = await idOf("admins", PHONE.head);
    await as(HEAD);
    await call("save_person", "admin", staff, { name: "Staff One", phone: PHONE.staff, active: false });
    expect(await call("save_person", "admin", head, { name: "Me", phone: PHONE.head, active: false })).toMatchObject({ ok: false, reason: "thats_you" });
    await as(STAFF);
    expect(await call("whoami")).toMatchObject({ manager: false });
    await expect(call("list_people", "student", "")).rejects.toThrow(/not allowed/);
    await as(HEAD);
    await call("save_person", "admin", staff, { name: "Staff One", phone: PHONE.staff, active: true });
  });
});

describe("people", () => {
  it("adds a real number in any usual form, and explains bad or taken ones", async () => {
    await as(STAFF);
    expect(await call("save_person", "student", null, { name: "  New   Kid ", phone: "+91 98000-00020", room: "R-9" })).toMatchObject({ ok: true });
    expect(await call("list_people", "student", "98000 00020")).toMatchObject([{ name: "New Kid", phone: "919800000020", joined: false }]);
    expect(await call("save_person", "student", null, { name: "Twin", phone: "9800000020" })).toMatchObject({ reason: "phone_taken" });
    expect(await call("save_person", "student", null, { name: "Bad", phone: "12345" })).toMatchObject({ reason: "bad_phone" });
    expect(await call("save_person", "student", null, { name: " ", phone: "9800000021" })).toMatchObject({ reason: "bad_name" });
  });

  it("searches names, rooms and numbers; % is just a letter; other hostels stay hidden", async () => {
    await as(STAFF);
    const names = async (q: string) => (await call<{ name: string }[]>("list_people", "student", q)).map((p) => p.name);
    expect(await names("%")).toEqual(["Ravi 100%"]);
    expect(await names("r-1")).toEqual(["Asha"]);
    expect(await names("Other")).toEqual([]);
    const outsider = await idOf("students", PHONE.other);
    await as(STAFF);
    expect(await call("save_person", "student", outsider, { name: "Hacked", phone: PHONE.other })).toMatchObject({ reason: "not_found" });
  });

  it("changing someone's number ends the old phone's access", async () => {
    const ravi = await idOf("students", PHONE.ravi);
    await as(STAFF);
    await call("save_person", "student", ravi, { name: "Ravi", phone: "9800000030", room: "R-2" });
    await as(RAVI);
    expect(await call("whoami")).toMatchObject({ student_id: null });
    await as(STAFF);
    await call("save_person", "student", ravi, { name: "Ravi", phone: PHONE.ravi, room: "R-2" });
    await as(RAVI);
    expect(await call("whoami")).toMatchObject({ student_id: ravi });
  });
});

describe("old screens and old logins", () => {
  const sessions = async (user: string) => {
    await as(null, "admin");
    return (await row<{ n: number }>("select count(*)::int as n from auth.sessions where user_id = $1", [user])).n;
  };
  const logIn = async (user: string) => {
    await as(null, "admin");
    await db.query("insert into auth.sessions (user_id) values ($1)", [user]);
  };

  it("details that aren't sent stay as they are now", async () => {
    const ravi = await idOf("students", PHONE.ravi);
    await as(HEAD);
    await call("save_person", "student", ravi, { active: false }); // another admin pauses him...
    await as(STAFF);
    expect(await call("save_person", "student", ravi, { room: "R-22" })).toMatchObject({ ok: true }); // ...while staff change his room
    await as(null, "admin");
    expect(await row("select name, room, active, phone from students where id = $1", [ravi])).toEqual({ name: "Ravi", room: "R-22", active: false, phone: PHONE.ravi });
    await as(STAFF);
    await call("save_person", "student", ravi, { active: true, room: "R-2" });
    await as(RAVI);
    expect(await call("whoami")).toMatchObject({ student_id: ravi, active: true });
  });

  it("becoming an admin or changing number logs that phone out; other edits don't", async () => {
    const [ravi, staff] = [await idOf("students", PHONE.ravi), await idOf("admins", PHONE.staff)];
    await logIn(RAVI);
    await logIn(STAFF);
    await as(HEAD);
    await call("save_person", "admin", staff, { job_title: "Cook" });
    await call("save_person", "student", ravi, { room: "R-3" });
    expect([await sessions(RAVI), await sessions(STAFF)]).toEqual([1, 1]);
    await as(HEAD);
    const added = await call("save_person", "admin", null, { name: "Ravi", phone: PHONE.ravi });
    expect(await sessions(RAVI)).toBe(0);
    await as(null, "admin");
    await db.query("delete from admins where id = $1", [added.id]);
    await logIn(RAVI);
    await as(STAFF);
    await call("save_person", "student", ravi, { phone: "9800000031" });
    expect(await sessions(RAVI)).toBe(0);
    await as(STAFF);
    await call("save_person", "student", ravi, { phone: PHONE.ravi });
    await as(RAVI);
    await call("whoami");
  });

  it("whoever was in the account can't come back once its owner becomes an admin", async () => {
    const ravi = PHONE.ravi;
    await as(null, "admin");
    await db.query("update auth.users set encrypted_password = 'set by a dishonest admin', recovery_sent_at = now() where phone = $1", [ravi]);
    await logIn(RAVI);
    await as(HEAD);
    const added = await call("save_person", "admin", null, { name: "Ravi", phone: ravi });
    await as(null, "admin");
    expect(await row("select encrypted_password as p, recovery_sent_at = 'epoch' as expired from auth.users where phone = $1", [ravi])).toEqual({ p: null, expired: true });
    expect(await sessions(RAVI)).toBe(0);
    await as(null, "admin");
    await db.query("delete from admins where id = $1", [added.id]);
  });

  it("a stranger who used a number before it was listed is out when it is", async () => {
    const id = "20000000-0000-4000-8000-000000000008";
    await as(null, "admin");
    await db.query("insert into auth.users (id, phone, encrypted_password) values ($1, '919800000091', 'stranger')", [id]);
    await logIn(id);
    await as(STAFF);
    await call("save_person", "student", null, { name: "Late", phone: "9800000091" });
    expect(await sessions(id)).toBe(0);
    await as(null, "admin");
    expect((await row<{ p: string | null }>("select encrypted_password as p from auth.users where id = $1", [id])).p).toBeNull();
  });

  it("staff can't log the head admin out by listing their number as a student", async () => {
    await logIn(HEAD);
    await as(STAFF);
    const trick = (await call("save_person", "student", null, { name: "Trick", phone: PHONE.head })).id;
    await as(STAFF);
    await call("save_person", "student", trick, { phone: "9800000092" });
    expect(await sessions(HEAD)).toBe(1);
    await as(null, "admin");
    await db.query("delete from students where id = $1", [trick]);
  });

  it("a password someone else set on this number is wiped at the first login", async () => {
    await as(null, "admin");
    const id = "20000000-0000-4000-8000-000000000009";
    await db.query("insert into auth.users (id, phone, encrypted_password) values ($1, '919800000090', 'a stranger chose this')", [id]);
    await as(STAFF);
    const kid = (await call("save_person", "student", null, { name: "Victim", phone: "9800000090" })).id;
    await as(id);
    expect(await call("whoami")).toMatchObject({ student_id: kid });
    await as(null, "admin");
    expect(await row("select encrypted_password from auth.users where id = $1", [id])).toEqual({ encrypted_password: null });
  });
});

describe("my own details", () => {
  it("a student edits name, room and food; never the phone, and only their own", async () => {
    await as(ASHA);
    expect(await call("update_my_profile", "student", { name: "Asha K", room: "R-7", food_pref: "veg", phone: "9800000077", active: false })).toEqual({ ok: true });
    expect(await call("my_profile")).toMatchObject({ student: { name: "Asha K", room: "R-7", food_pref: "veg", phone: PHONE.asha, active: true, hostel: "Test House" }, admin: null });
    expect(await call("update_my_profile", "student", { name: "Asha", food_pref: "stones" })).toMatchObject({ reason: "bad_details" });
    expect(await call("update_my_profile", "admin", { name: "Boss", job_title: "Boss" })).toMatchObject({ reason: "not_linked" });
    await as(RAVI);
    expect(await call("my_profile")).toMatchObject({ student: { name: "Ravi", room: "R-3" } });
  });

  it("an admin edits name and job title", async () => {
    await as(HEAD);
    expect(await call("update_my_profile", "admin", { name: "Meera", job_title: "Warden" })).toEqual({ ok: true });
    expect(await call("my_profile")).toMatchObject({ student: null, admin: { name: "Meera", job_title: "Warden", head: true } });
  });
});

describe("my meal history", () => {
  it("shows my meals with scans, not the ones before I joined, and nobody else's", async () => {
    await as(null, "admin");
    await db.query("update students set active_since = now() - interval '50 hours' where phone = $1", [PHONE.asha]);
    const ids: string[] = [];
    for (const [days, hours] of [[5, 120], [2, 48], [1, 24]]) {
      ids.push((await row<{ id: string }>("insert into meals (hostel_id, date, type, cutoff_at, price_paise) values ($1, (now() at time zone 'Asia/Kolkata')::date - $2::int, 'dinner', now() - make_interval(hours => $3::int), 7000) returning id", [HOSTEL, days, hours])).id);
    }
    const asha = await idOf("students", PHONE.asha);
    await db.query("insert into bookings (student_id, meal_id, status) values ($1, $2, 'skipped'), ($1, $3, 'consumed')", [asha, ids[1], ids[2]]);
    await db.query("insert into meal_passes (student_id, meal_id, used_at) values ($1, $2, now())", [asha, ids[2]]);
    const span = async () => {
      const d = await row<{ a: string; b: string }>("select (current_date - 20)::text as a, current_date::text as b");
      return call<{ id: string; status: string; scanned_at: string | null }[]>("my_history", d.a, d.b);
    };
    await as(ASHA);
    const mine = (await span()).filter((h) => ids.includes(h.id));
    expect(mine.map((h) => [h.id, h.status, !!h.scanned_at])).toEqual([[ids[2], "consumed", true], [ids[1], "skipped", false]]);
    await as(RAVI);
    expect((await span()).filter((h) => h.scanned_at)).toEqual([]);
    await as(STRANGER);
    expect(await span()).toEqual([]);
    await as(null, "admin");
    await db.query("delete from meals where id = any($1)", [ids]);
  });
});

it("history keeps what I paid for across a pause, and invents nothing during it", async () => {
  await as(null, "admin");
  const asha = await idOf("students", PHONE.asha);
  await db.query("update students set active_since = now() - interval '30 days' where id = $1", [asha]);
  const add = async (hours: number) =>
    (await row<{ id: string }>("insert into meals (hostel_id, date, type, cutoff_at, price_paise) values ($1, (now() at time zone 'Asia/Kolkata')::date - 12 - $2::int, 'snacks', now() - make_interval(hours => $2::int), 2500) returning id", [HOSTEL, hours])).id;
  const paid = await add(5);
  await db.query("insert into wallet_transactions (student_id, amount_paise, kind, status, meal_id) values ($1, 2500, 'meal', 'paid', $2)", [asha, paid]);
  const listed = async () => {
    await as(ASHA);
    const d = await row<{ a: string; b: string }>("select (current_date - 40)::text as a, current_date::text as b");
    return (await call<{ id: string }[]>("my_history", d.a, d.b)).map((h) => h.id);
  };
  await as(STAFF);
  await call("save_person", "student", asha, { active: false });
  await as(null, "admin");
  const during = await add(2);
  expect(await listed()).toContain(paid);
  expect(await listed()).not.toContain(during);
  await as(STAFF);
  await call("save_person", "student", asha, { active: true });
  expect(await listed()).toContain(paid);
  expect(await listed()).not.toContain(during);
  await as(null, "admin");
  await db.query("delete from wallet_transactions where meal_id = $1", [paid]);
  await db.query("delete from meals where id = any($1)", [[paid, during]]);
});

describe("login codes from the mess office", () => {
  const make = async (admin: string, kind: "student" | "admin", person: string, phone: string, hash = "good") => {
    await as(null, "service_role");
    return call("save_login_code", admin, kind, person, phone, hash);
  };
  const use = async (phone: string, hash = "good") => {
    await as(null, "service_role");
    return call("use_login_code", phone, hash);
  };

  it("keeps working, until a new code replaces it", async () => {
    const asha = await idOf("students", PHONE.asha);
    expect(await make(STAFF, "student", asha, PHONE.asha, "first")).toMatchObject({ ok: true });
    expect(await make(STAFF, "student", asha, PHONE.asha, "second")).toMatchObject({ ok: true });
    expect(await use(PHONE.asha, "first")).toEqual({ ok: false });
    for (let i = 0; i < 3; i++) expect(await use(PHONE.asha, "second")).toMatchObject({ ok: true, user_id: ASHA });
    await as(null, "admin");
    await db.query("update login_codes set created_at = now() - interval '2 years', used_at = now() - interval '1 year'");
    await as(null, "service_role");
    await call("run_nightly_cleanup");
    expect(await use(PHONE.asha, "second")).toMatchObject({ ok: true });
  });

  it("a replaced code also ends the logins made with it; the first code of a person doesn't", async () => {
    const asha = await idOf("students", PHONE.asha);
    const open = async () => {
      await as(null, "admin");
      return (await row<{ n: number }>("select count(*)::int as n from auth.sessions where user_id = $1", [ASHA])).n;
    };
    await as(null, "admin");
    await db.query("delete from login_codes where phone = $1", [PHONE.asha]);
    await db.query("insert into auth.sessions (user_id) values ($1)", [ASHA]);
    await make(STAFF, "student", asha, PHONE.asha);
    expect(await open()).toBeGreaterThan(0);
    await make(STAFF, "student", asha, PHONE.asha);
    expect(await open()).toBe(0);
  });

  it("the list says who has a code; editing or pausing someone keeps it", async () => {
    const staff = await idOf("admins", PHONE.staff);
    const asha = await idOf("students", PHONE.asha);
    await make(HEAD, "admin", staff, PHONE.staff);
    await make(STAFF, "student", asha, PHONE.asha);
    await as(HEAD);
    for (const [kind, id] of [["admin", staff], ["student", asha]] as const) {
      await call("save_person", kind, id, kind === "admin" ? { job_title: "Cook" } : { room: "R-8" });
      await call("save_person", kind, id, { active: false });
      await call("save_person", kind, id, { active: true });
      const mine = (await call<{ id: string; has_code: boolean }[]>("list_people", kind, "")).find((p) => p.id === id);
      expect(mine).toMatchObject({ has_code: true });
      expect(JSON.stringify(mine)).not.toContain("good"); // nothing of the code itself
    }
    expect(await use(PHONE.staff)).toMatchObject({ ok: true });
    expect(await use(PHONE.asha)).toMatchObject({ ok: true });
  });

  it("codes made by an admin who has left are listed first, and replacing one clears that", async () => {
    const [staff, asha] = [await idOf("admins", PHONE.staff), await idOf("students", PHONE.asha)];
    await make(STAFF, "student", asha, PHONE.asha);
    const first = async () => {
      await as(HEAD);
      return (await call<{ id: string; old_admin_code: boolean }[]>("list_people", "student", ""))[0];
    };
    expect((await first()).old_admin_code).toBe(false);
    await call("save_person", "admin", staff, { active: false });
    expect(await first()).toMatchObject({ id: asha, old_admin_code: true });
    await make(HEAD, "student", asha, PHONE.asha);
    expect((await first()).old_admin_code).toBe(false);
    await call("save_person", "admin", staff, { active: true });
  });

  it("staff can't take the head admin's code away by listing their number as a student", async () => {
    await as(null, "admin");
    await db.query("insert into login_codes (phone, code_hash, created_by, expires_at) values ($1, 'head', $2, null) on conflict (phone) do update set code_hash = 'head', expires_at = null", [PHONE.head, HEAD]);
    await as(STAFF);
    const trick = (await call("save_person", "student", null, { name: "Trick", phone: PHONE.head })).id;
    await call("save_person", "student", trick, { phone: "9800000093" });
    await call("save_person", "student", trick, { phone: PHONE.head });
    expect(await use(PHONE.head, "head")).toMatchObject({ ok: true });
    await as(null, "admin");
    await db.query("delete from students where id = $1", [trick]);
  });

  it("a stranger's wrong tries can't kill it; codes from before still run out", async () => {
    const asha = await idOf("students", PHONE.asha);
    await make(STAFF, "student", asha, PHONE.asha);
    for (let i = 0; i < 20; i++) expect(await use(PHONE.asha, "wrong")).toEqual({ ok: false });
    expect(await use(PHONE.asha)).toMatchObject({ ok: true });
    await make(STAFF, "student", asha, PHONE.asha);
    await as(null, "admin");
    await db.query("update login_codes set expires_at = now() - interval '1 second'");
    expect(await use(PHONE.asha)).toEqual({ ok: false });
    expect(await use("919811112222")).toEqual({ ok: false }); // no such number: same answer
  });

  it("can't be used to climb: not for the head admin, other admins, students' makers, or other hostels", async () => {
    const [asha, staff, head] = [await idOf("students", PHONE.asha), await idOf("admins", PHONE.staff), await idOf("admins", PHONE.head)];
    const outsider = await idOf("students", PHONE.other);
    expect(await make(ASHA, "student", asha, PHONE.asha)).toMatchObject({ reason: "not_allowed" });
    expect(await make(STAFF, "student", outsider, PHONE.other)).toMatchObject({ reason: "not_allowed" });
    expect(await make(STAFF, "admin", head, PHONE.head)).toMatchObject({ reason: "head_admin" });
    expect(await make(HEAD, "admin", staff, PHONE.staff)).toMatchObject({ ok: true });

    // Staff list the head admin's, a fellow admin's, and another hostel's phone as "students".
    await as(HEAD);
    await call("save_person", "admin", null, { name: "Second", phone: "9800000040" });
    await as(STAFF);
    for (const phone of [PHONE.head, "919800000040", PHONE.otherHead]) await call("save_person", "student", null, { name: "Trick", phone });
    expect(await make(STAFF, "student", await idOf("students", PHONE.head), PHONE.head)).toMatchObject({ reason: "head_admin" });
    expect(await make(STAFF, "student", await idOf("students", "919800000040"), "919800000040")).toMatchObject({ reason: "is_admin" });
    for (const admin of [STAFF, HEAD]) {
      expect(await make(admin, "student", await idOf("students", PHONE.otherHead), PHONE.otherHead)).toMatchObject({ reason: "other_hostel" });
    }
    // A code for one phone can't be saved under another.
    expect(await make(STAFF, "student", asha, PHONE.head)).toMatchObject({ reason: "not_allowed" });
  });

  it("a waiting code dies when its phone becomes an admin or changes hands", async () => {
    await as(STAFF);
    const kid = (await call("save_person", "student", null, { name: "Kid", phone: "9800000050" })).id as string;
    await make(STAFF, "student", kid, "919800000050");
    await as(HEAD);
    await call("save_person", "admin", null, { name: "Kid", phone: "9800000050" });
    expect(await use("919800000050")).toEqual({ ok: false });
    const asha = await idOf("students", PHONE.asha);
    await make(STAFF, "student", asha, PHONE.asha);
    await as(STAFF);
    await call("save_person", "student", asha, { name: "Asha", phone: "9800000060" });
    expect(await use(PHONE.asha)).toEqual({ ok: false });
    await as(STAFF);
    await call("save_person", "student", asha, { name: "Asha", phone: PHONE.asha });
  });
});

describe("menu and serving times", () => {
  const meal = async (hostel: string, offset: number) => {
    await as(null, "admin");
    return (await row<{ id: string }>("select id from meals where hostel_id = $1 and type = 'lunch' and date = (now() at time zone 'Asia/Kolkata')::date + $2::int", [hostel, offset])).id;
  };
  const dishes = async (id: string) => {
    await as(null, "admin");
    return (await db.query<{ name: string }>("select name from menu_items where meal_id = $1 order by position", [id])).rows.map((r) => r.name);
  };

  it("any admin changes a menu, in order; next week starts with the same dishes", async () => {
    await as(null, "service_role");
    await call("ensure_meals", HOSTEL, 6);
    await call("ensure_meals", OTHER, 6);
    const id = await meal(HOSTEL, 1);
    await as(STAFF);
    expect(await call("set_menu", id, [{ name: " Rajma chawal ", diet_tag: "veg" }, { name: "Boiled egg", diet_tag: "egg" }])).toEqual({ ok: true });
    expect(await dishes(id)).toEqual(["Rajma chawal", "Boiled egg"]);
    await as(null, "service_role");
    await call("ensure_meals", HOSTEL, 10);
    expect(await dishes(await meal(HOSTEL, 8))).toEqual(["Rajma chawal", "Boiled egg"]);
    expect(await dishes(await meal(HOSTEL, 6))).toHaveLength(1); // nothing a week earlier: a sample dish
  });

  it("an emptied menu stays empty next week, and a gap of weeks doesn't lose the menu", async () => {
    await as(null, "admin");
    const old = async (days: number, items: string[]) => {
      const m = (await row<{ id: string }>("insert into meals (hostel_id, date, type, cutoff_at, price_paise) values ($1, (now() at time zone 'Asia/Kolkata')::date - $2::int, 'dinner', now() - make_interval(days => $2::int), 0) returning id", [OTHER, days])).id;
      for (const [i, n] of items.entries()) await db.query("insert into menu_items (meal_id, name, diet_tag, position) values ($1, $2, 'veg', $3)", [m, n, i]);
    };
    await db.query("delete from meals where hostel_id = $1", [OTHER]);
    await old(5, []); // same weekday as in 2 days
    await old(18, ["Typed long ago"]); // same weekday as in 3 days, 3 weeks back
    await as(null, "service_role");
    await call("ensure_meals", OTHER, 6);
    await as(null, "admin");
    const at = async (n: number) => dishes((await row<{ id: string }>("select id from meals where hostel_id = $1 and type = 'dinner' and date = (now() at time zone 'Asia/Kolkata')::date + $2::int", [OTHER, n])).id);
    expect(await at(2)).toEqual([]);
    expect(await at(3)).toEqual(["Typed long ago"]);
  });

  it("doesn't let one admin wipe another's menu from an old screen", async () => {
    const id = await meal(HOSTEL, 1);
    await as(STAFF);
    const seen = [{ name: "Rajma chawal", diet_tag: "veg" }, { name: "Boiled egg", diet_tag: "egg" }];
    await call("set_menu", id, seen);
    await as(HEAD);
    expect(await call("set_menu", id, [{ name: "Biryani", diet_tag: "nonveg" }], seen)).toEqual({ ok: true });
    await as(STAFF);
    expect(await call("set_menu", id, [...seen, { name: "Curd", diet_tag: "veg" }], seen)).toEqual({ ok: false, reason: "changed", now: [{ name: "Biryani", diet_tag: "nonveg" }] });
    expect(await dishes(id)).toEqual(["Biryani"]);
    await as(STAFF);
    await call("set_menu", id, seen);
  });

  it("refuses bad dishes, past meals, and everyone else", async () => {
    const id = await meal(HOSTEL, 1);
    const theirs = await meal(OTHER, 1);
    await as(STAFF);
    for (const bad of [[{ name: "", diet_tag: "veg" }], [{ name: "Soup", diet_tag: "?" }], [{ name: "Soup" }], ["Soup"], { name: "Soup" }]) {
      expect(await call("set_menu", id, bad)).toMatchObject({ reason: "bad_items" });
    }
    await expect(call("set_menu", theirs, [])).rejects.toThrow(/not allowed/);
    await as(ASHA);
    await expect(call("set_menu", id, [])).rejects.toThrow(/not allowed/);
    await as(null, "admin");
    const past = (await row<{ id: string }>("insert into meals (hostel_id, date, type, cutoff_at, price_paise) values ($1, current_date - 3, 'lunch', now() - interval '3 days', 0) returning id", [HOSTEL])).id;
    await as(STAFF);
    expect(await call("set_menu", past, [])).toMatchObject({ reason: "past_meal" });
  });

  it("every hostel has serving times; admins change them, but never to overlap", async () => {
    const times = (over: Record<string, [string, string]> = {}) =>
      Object.entries({ breakfast: ["07:30", "09:30"], lunch: ["12:30", "14:30"], snacks: ["17:00", "18:00"], dinner: ["20:00", "22:00"], ...over }).map(([type, [serve_from, serve_to]]) => ({ type, serve_from, serve_to }));
    await as(ASHA);
    await call("whoami"); // her number was changed above, so this logs her in again
    expect((await db.query("select * from meal_times")).rows).toHaveLength(4); // students may read them
    await as(STAFF);
    expect(await call("set_meal_times", times())).toEqual({ ok: true });
    expect(await call("set_meal_times", times({ lunch: ["09:00", "14:00"] }))).toMatchObject({ reason: "overlap" });
    expect(await call("set_meal_times", times({ lunch: ["14:00", "12:00"] }))).toMatchObject({ reason: "bad_times" });
    expect(await call("set_meal_times", times({ lunch: ["noon", "14:00"] }))).toMatchObject({ reason: "bad_times" });
    expect(await call("set_meal_times", times().slice(1))).toMatchObject({ reason: "bad_times" });
    const r = await row<{ f: string }>("select serve_from::text as f from meal_times where type = 'breakfast'");
    expect(r.f).toBe("07:30:00");
  });

  it("staff can run the counter: headcount, served count and saving passes", async () => {
    const id = await meal(HOSTEL, 0).catch(async () => meal(HOSTEL, 1));
    const asha = await idOf("students", PHONE.asha);
    await as(STAFF);
    expect(await row("select * from meal_headcount($1)", [id])).toBeTruthy();
    expect(await call("meal_served_count", id)).toBe(0);
    await as(OTHER_HEAD);
    await expect(call("meal_served_count", id)).rejects.toThrow(/not allowed/);
    await as(null, "service_role");
    const today = await call<{ result: string }[]>("record_meal_passes", [{ meal_id: id, student_id: asha }], "counter-1", STAFF);
    expect(["recorded", "rejected"]).toContain(today[0].result); // "rejected" only if no lunch today (after 10:30)
    await expect(call("record_meal_passes", [], "counter-1", ASHA)).rejects.toThrow(/not allowed/);
  });
});

it("day_counts gives the same numbers as asking meal by meal, only to an admin of the hostel", async () => {
  await as(HEAD);
  const range = await row<{ a: string; b: string }>("select current_date::text as a, (current_date + 1)::text as b");
  const all = await call<{ id: string; date: string; booked: number; skipped: number; served: number }[]>("day_counts", range.a, range.b);
  await as(null, "admin");
  const some = (await row<{ id: string }>("select id from meals where hostel_id = $1 and date = $2 limit 1", [HOSTEL, range.b])).id;
  await db.query("insert into bookings (student_id, meal_id, status) select id, $1, 'skipped' from students where hostel_id = $2 order by phone limit 7 on conflict (student_id, meal_id) do update set status = 'skipped'", [some, HOSTEL]);
  await db.query("update students set active = false where id = (select id from students where hostel_id = $1 order by phone limit 1)", [HOSTEL]);
  const expected = (await db.query<{ id: string }>("select id from meals where hostel_id = $1 and date between $2 and $3 order by cutoff_at, id", [HOSTEL, range.a, range.b])).rows.map((m) => m.id);
  await as(STAFF);
  const now = await call<typeof all>("day_counts", range.a, range.b);
  expect(now.map((m) => m.id)).toEqual(expected);
  expect(now.length).toBeGreaterThan(0);
  for (const m of now) {
    expect(await row("select booked, skipped from meal_headcount($1)", [m.id])).toEqual({ booked: m.booked, skipped: m.skipped });
    expect(await call("meal_served_count", m.id)).toBe(m.served);
  }
  expect(now.find((m) => m.id === some)!.skipped).toBeGreaterThan(0);
  await expect(call("day_counts", range.a, "2099-01-01")).rejects.toThrow(/a month/);
  await as(ASHA);
  await expect(call("day_counts", range.a, range.b)).rejects.toThrow(/not allowed/);
  await as(OTHER_HEAD);
  expect((await call<typeof all>("day_counts", range.a, range.b)).some((m) => expected.includes(m.id))).toBe(false);
  await as(null, "admin");
  await db.query("update students set active = true where hostel_id = $1 and not active", [HOSTEL]);
  await db.query("delete from bookings where meal_id = $1", [some]);
});

it("test money: new students start with it, it shows in the wallet, and off means nothing", async () => {
  await as(null, "admin");
  await db.query("update hostels set starting_paise = 100000 where id = $1", [HOSTEL]);
  const add = async (phone: string) => {
    await as(STAFF);
    const id = (await call("save_person", "student", null, { name: "Tester", phone })).id;
    await as(null, "admin");
    const w = await row<{ b: number }>("select balance_paise::int as b from wallets where student_id = $1", [id]);
    const t = (await db.query<{ kind: string; a: number }>("select kind::text, amount_paise::int as a from wallet_transactions where student_id = $1", [id])).rows;
    return [w.b, t];
  };
  expect(await add("9800000071")).toEqual([100000, [{ kind: "starting", a: 100000 }]]);
  await db.query("update hostels set starting_paise = 0");
  expect(await add("9800000072")).toEqual([0, []]);
});
