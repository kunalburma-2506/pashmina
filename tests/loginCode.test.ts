// Login codes end to end: the two web routes and the owner's command, against the real
// database rules (PGlite) and a pretend Supabase that makes logins and login tickets.
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as makeCode } from "../app/api/admin/login-code/route";
import { POST as useCode } from "../app/api/login/code/route";
import { hashLoginCode, newLoginCode, normalCode, normalPhone, showCode } from "../lib/server/loginCode.mjs";

const root = join(__dirname, "..");
const HOSTEL = "00000000-0000-4000-8000-0000000000a1";
const HEAD = "20000000-0000-4000-8000-000000000001";
let db: PGlite, sql: PGLiteSocketServer, api: Server;
let ticketFor: string | null = null;
let linksWork = true;
let whileLinking: (() => Promise<unknown>) | null = null;
const savedEnv = { ...process.env };

const post = (body: unknown, user?: string) =>
  new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body), headers: user ? { Authorization: `Bearer ${user}` } : {} });
const student = async (phone: string) => (await db.query<{ id: string }>("select id from students where phone = $1", [phone])).rows[0].id;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create table auth.users (id uuid primary key default gen_random_uuid(), phone text unique, email text unique, encrypted_password text);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);
  const dir = join(root, "supabase/migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
  await db.exec(`insert into auth.users (id, phone) values ('${HEAD}', '919800000001');
    insert into hostels (id, name, mess_manager_id) values ('${HOSTEL}', 'Test House', '${HEAD}');
    insert into admins (name, phone, hostel_id, auth_user_id) values ('Old Head', '919800000001', '${HOSTEL}', '${HEAD}');
    insert into students (name, phone, hostel_id) values ('Asha', '919800000003', '${HOSTEL}');`);

  api = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", async () => {
      const send = (status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      const path = (req.url ?? "").split("?")[0];
      const body = raw ? JSON.parse(raw) : {};
      if (path === "/rest/v1/login_codes") {
        const phone = new URL(req.url ?? "", "http://x").searchParams.get("phone")?.slice(3);
        return send(200, (await db.query("select phone from login_codes where phone = $1 and expires_at is null", [phone])).rows);
      }
      if (path === "/auth/v1/user") return send(200, { id: req.headers.authorization?.slice(7), aud: "authenticated" });
      if (path.startsWith("/rest/v1/rpc/")) {
        const names = Object.keys(body);
        const r = await db.query<{ r: unknown }>(`select public.${path.slice(13)}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")}) as r`, names.map((n) => body[n]));
        return send(200, r.rows[0].r);
      }
      if (path === "/auth/v1/admin/users") {
        const r = await db.query<{ id: string }>("insert into auth.users (phone, email, encrypted_password) values ($1, $2, $3) returning id, email", [body.phone, body.email ?? null, body.password ?? null]);
        return send(200, { id: r.rows[0].id });
      }
      if (path.startsWith("/auth/v1/admin/users/")) {
        await db.query("update auth.users set email = $1, encrypted_password = coalesce($3, encrypted_password) where id = $2", [body.email, path.split("/").pop(), body.password ?? null]);
        return send(200, { id: path.split("/").pop() });
      }
      if (path === "/auth/v1/admin/generate_link" && linksWork) {
        await whileLinking?.();
        ticketFor = body.email;
        return send(200, { id: "x", email: body.email, action_link: "x", email_otp: "x", hashed_token: "the-ticket", redirect_to: "", verification_type: "magiclink" });
      }
      send(500, { message: "no" });
    });
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  sql = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1" });
  await sql.start();
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-publishable";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-secret";
  process.env.SUPABASE_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${Number(sql.getServerConn().split(":").pop())}/postgres`;
  process.env.SUPABASE_DB_PASSWORD = "";
}, 60_000);

afterAll(async () => {
  process.env = savedEnv;
  await sql?.stop();
  await new Promise((r) => api?.close(r));
  await db?.close();
});

describe("small parts", () => {
  it("codes are easy to read out, phone numbers are understood, and the hash depends on everything", () => {
    for (let i = 0; i < 50; i++) {
      const c = newLoginCode();
      expect(c).toMatch(/^[2-9A-HJ-NP-Z]{8}$/);
      expect(normalCode(` ${showCode(c).toLowerCase()} `)).toBe(c);
    }
    for (const t of ["123456", "", null, "K7QM-4XPDD"]) expect(normalCode(t)).toBeNull();
    for (const t of ["98000 00003", "+91 98000-00003", "919800000003", "09800000003"]) expect(normalPhone(t)).toBe("919800000003");
    for (const t of ["", "12345", "5800000003", "98000000031", null]) expect(normalPhone(t)).toBeNull();
    expect(new Set([hashLoginCode("91a", "1", "k"), hashLoginCode("91b", "1", "k"), hashLoginCode("91a", "2", "k"), hashLoginCode("91a", "1", "j")]).size).toBe(4);
  });
});

describe("a code from the mess office", () => {
  it("logs a real new number in, again and again, and is never stored readable", async () => {
    const made = await makeCode(post({ kind: "student", personId: await student("919800000003") }, HEAD));
    expect(made.status).toBe(200);
    const { code } = await made.json();
    expect(code).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    const stored = JSON.stringify((await db.query("select * from login_codes")).rows);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(normalCode(code));

    for (let i = 0; i < 8; i++) expect((await useCode(post({ phone: "9800000003", code: "WRNG-2222" }))).status).toBe(403);
    const ok = await useCode(post({ phone: "98000 00003", code: code.toLowerCase().replace("-", " ") }));
    expect(await ok.json()).toEqual({ ok: true, ticket: "the-ticket" });
    expect(ticketFor).toMatch(/^[0-9a-f-]{36}@phone\.pashmina\.invalid$/);
    expect((await useCode(post({ phone: "9800000003", code }))).status).toBe(200);
    const next = await (await makeCode(post({ kind: "student", personId: await student("919800000003"), replace: true }, HEAD))).json();
    expect((await useCode(post({ phone: "9800000003", code }))).status).toBe(403); // replaced
    expect((await useCode(post({ phone: "9800000003", code: next.code }))).status).toBe(200);
  });

  it("never replaces a working code by surprise", async () => {
    const asha = await student("919800000003");
    const { code } = await (await makeCode(post({ kind: "student", personId: asha, replace: true }, HEAD))).json();
    const again = await makeCode(post({ kind: "student", personId: asha }, HEAD));
    expect(again.status).toBe(409);
    expect((await again.json()).reason).toBe("has_code");
    expect((await useCode(post({ phone: "9800000003", code }))).status).toBe(200); // still the same code
  });

  it("a login under way with the old code fails when the code is replaced meanwhile", async () => {
    const asha = await student("919800000003");
    const { code } = await (await makeCode(post({ kind: "student", personId: asha, replace: true }, HEAD))).json();
    whileLinking = () => makeCode(post({ kind: "student", personId: asha, replace: true }, HEAD));
    const r = await useCode(post({ phone: "9800000003", code }));
    whileLinking = null;
    expect(r.status).toBe(403);
    expect(await r.json()).not.toHaveProperty("ticket");
  });

  it("takes over an account a stranger signed up with this number: their password stops working", async () => {
    await db.exec(`insert into students (name, phone, hostel_id) values ('Victim', '919800000080', '${HOSTEL}');
      insert into auth.users (phone, encrypted_password) values ('919800000080', 'strangers'), ('919800000081', 'strangers');`);
    const { code } = await (await makeCode(post({ kind: "student", personId: await student("919800000080") }, HEAD))).json();
    expect((await useCode(post({ phone: "9800000080", code }))).status).toBe(200);
    const now = (await db.query<{ email: string; encrypted_password: string }>("select * from auth.users where phone = '919800000080'")).rows[0];
    expect(now.encrypted_password).not.toBe("strangers");
    expect(now.encrypted_password.length).toBeGreaterThan(40);
  });

  it("gives the same answer for a wrong code and an unknown number", async () => {
    const a = await useCode(post({ phone: "9800000003", code: "ABCD-2345" }));
    const b = await useCode(post({ phone: "9811111111", code: "ABCD-2345" }));
    expect([a.status, await a.json()]).toEqual([b.status, await b.json()]);
    expect((await useCode(post({ phone: "9800000003", code: "12" }))).status).toBe(400);
  });

  it("needs an admin's login, and a hiccup doesn't use the code up", async () => {
    const asha = await student("919800000003");
    expect((await makeCode(post({ kind: "student", personId: asha }))).status).toBe(401);
    expect((await makeCode(post({ kind: "student", personId: asha }, "20000000-0000-4000-8000-000000000009"))).status).toBe(403);
    expect((await makeCode(post({ kind: "student", personId: "' or 1=1" }, HEAD))).status).toBe(400);
    const { code } = await (await makeCode(post({ kind: "student", personId: asha, replace: true }, HEAD))).json();
    linksWork = false;
    const r = await useCode(post({ phone: "9800000003", code }));
    linksWork = true;
    expect(r.status).toBe(503);
    expect((await r.json()).message).toContain("try again in a moment");
    expect((await useCode(post({ phone: "9800000003", code }))).status).toBe(200);
  });
});

describe("npm run head-admin", () => {
  const command = async (...args: string[]) => {
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [join(root, "scripts/head-admin.mjs"), ...args], { cwd: root, env: process.env, timeout: 60_000 });
      return { ok: true, out: stdout + stderr };
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string };
      return { ok: false, out: (err.stdout ?? "") + (err.stderr ?? "") };
    }
  };

  it("hands the mess to a new number, pauses the old head, and prints a working code", async () => {
    await db.exec(`insert into admins (name, phone, hostel_id) values ('Counter Person', '919800000060', '${HOSTEL}')`);
    const counter = (await db.query<{ id: string }>("select id from admins where phone = '919800000060'")).rows[0].id;
    const theirs = await (await makeCode(post({ kind: "admin", personId: counter }, HEAD))).json();
    expect((await useCode(post({ phone: "9800000060", code: theirs.code }))).status).toBe(200);
    const r = await command("98000", "00070");
    expect(r.out).toContain("need a new login code (People > Admins): Counter Person");
    expect((await useCode(post({ phone: "9800000060", code: theirs.code }))).status).toBe(403); // the old head knew it
    expect(r.ok, r.out).toBe(true);
    const code = /Login code: (\S{9})/.exec(r.out)![1];
    const now = (await db.query<{ phone: string }>("select u.phone from hostels h join auth.users u on u.id = h.mess_manager_id")).rows[0];
    expect(now.phone).toBe("919800000070");
    expect((await db.query<{ active: boolean }>("select active from admins where name = 'Old Head'")).rows[0].active).toBe(false);
    expect((await useCode(post({ phone: "9800000070", code }))).status).toBe(200);
    // The number a stranger signed up with becomes head admin: the same cleaning happens.
    expect((await command("9800000081")).ok).toBe(true);
    expect((await db.query<{ p: string }>("select encrypted_password as p from auth.users where phone = '919800000081'")).rows[0].p).not.toBe("strangers");
    expect((await command("9800000070")).ok).toBe(true);
    const again = await command("9800000070");
    expect(again.out).toContain("Login code:");
    expect(again.out).not.toContain("is now the head admin");
  }, 60_000);

  it("explains a missing or wrong number", async () => {
    expect((await command()).out).toContain("npm run head-admin 98XXXXXXXX");
    expect((await command("123")).ok).toBe(false);
  }, 60_000);
});

it("npm run test-money sets, shows and switches off the starting money", async () => {
  const money = async (...args: string[]) => {
    try {
      return (await promisify(execFile)(process.execPath, [join(root, "scripts/test-money.mjs"), ...args], { cwd: root, env: process.env, timeout: 60_000 })).stdout;
    } catch (e) {
      return "failed " + (e as { stderr?: string }).stderr;
    }
  };
  expect(await money("1000")).toContain("start with 1000 rupees");
  expect(await money()).toContain("start with 1000 rupees");
  expect(await money("off")).toContain("start with nothing");
  for (const bad of ["-5", "lots", "99999"]) expect(await money(bad)).toContain("failed Use a number");
  expect(await money()).toContain("start with nothing");
}, 60_000);
