// End-to-end test of `npm run db:setup` (scripts/db-setup.mjs), the owner's first
// step. PGlite pretends to be a Postgres server over TCP, and a tiny HTTP server
// pretends to be Supabase's admin API (it only needs to create the manager login).
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const root = join(__dirname, "..");

const shim = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), phone text unique);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
`;

let db: PGlite;
let sql: PGLiteSocketServer;
let api: Server;
let env: NodeJS.ProcessEnv;

async function setup(...args: string[]): Promise<{ ok: boolean; out: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [join(root, "scripts/db-setup.mjs"), ...args], { cwd: root, env, timeout: 120_000 });
    return { ok: true, out: stdout + stderr };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { ok: false, out: (err.stdout ?? "") + (err.stderr ?? "") };
  }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(shim);
  sql = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1" });
  await sql.start();
  const sqlPort = Number(sql.getServerConn().split(":").pop());

  // Fake Supabase admin API: POST /auth/v1/admin/users {phone} -> {id}
  api = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      if (req.method === "POST" && req.url === "/auth/v1/admin/users" && req.headers.authorization === "Bearer test-secret") {
        const { phone } = JSON.parse(body) as { phone: string };
        const r = await db.query<{ id: string }>("insert into auth.users (phone) values ($1) returning id", [phone]);
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ id: r.rows[0].id }));
      } else {
        res.writeHead(401).end("{}");
      }
    });
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  const apiPort = (api.address() as AddressInfo).port;

  env = {
    ...process.env,
    SUPABASE_DB_URL: `postgresql://postgres:postgres@127.0.0.1:${sqlPort}/postgres`,
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${apiPort}`,
    SUPABASE_SERVICE_ROLE_KEY: "test-secret",
  };
}, 60_000);

afterAll(async () => {
  await sql?.stop();
  await new Promise((r) => api?.close(r));
  await db?.close();
});

describe("npm run db:setup", () => {
  it("sets up a fresh database: tables, fake hostel, manager login, next steps", async () => {
    const r = await setup();
    expect(r.ok, r.out).toBe(true);
    expect(r.out).toContain("0001_init.sql");
    expect(r.out).toContain("0002_counter.sql");
    expect(r.out).toContain("2000 students");
    expect(r.out).toContain("919999000001=123456,919000000000=654321");
    const m = await db.query<{ ok: boolean }>(
      "select h.mess_manager_id = u.id as ok from public.hostels h, auth.users u where u.phone = '919000000000'",
    );
    expect(m.rows[0].ok).toBe(true);
  }, 120_000);

  it("is safe to run again (nothing repeated, nothing broken)", async () => {
    const r = await setup();
    expect(r.ok, r.out).toBe(true);
    expect(r.out).toContain("already done");
    const users = await db.query<{ n: number }>("select count(*)::int as n from auth.users where phone = '919000000000'");
    expect(users.rows[0].n).toBe(1);
  }, 120_000);

  it("never replaces a manager you chose yourself", async () => {
    const mine = (await db.query<{ id: string }>("insert into auth.users (phone) values ('919811111111') returning id")).rows[0].id;
    await db.query("update public.hostels set mess_manager_id = $1", [mine]);
    const r = await setup();
    expect(r.ok, r.out).toBe(true);
    expect(r.out).toContain("left unchanged");
    const h = await db.query<{ m: string }>("select mess_manager_id as m from public.hostels");
    expect(h.rows[0].m).toBe(mine);
  }, 120_000);

  it("made-up students that were removed stay away", async () => {
    await db.query("delete from public.students where phone = '919999000007'");
    const r = await setup();
    expect(r.ok, r.out).toBe(true);
    const s = await db.query<{ n: number }>("select count(*)::int as n from public.students");
    expect(s.rows[0].n).toBe(1999);
  }, 120_000);

  it("brings the meal-cutoff fix to a database that ran an older 0001", async () => {
    const definition = async () =>
      (await db.query<{ d: string }>("select pg_get_functiondef('public.ensure_meals(uuid,integer)'::regprocedure) as d")).rows[0].d;
    // Put the database back to how it was before the fix: no cutoff filter, 0003 not run.
    await db.exec((await definition()).replace(/^ *where \(\(d::date.*> now\(\)$/m, ""));
    expect(await definition()).not.toContain("> now()");
    await db.query("delete from public._pashmina_migrations where name = '0003_round2_fixes.sql'");

    const r = await setup();
    expect(r.ok, r.out).toBe(true);
    expect(await definition()).toContain("> now()");
  }, 120_000);

  it("refuses to continue when a migration that already ran was edited", async () => {
    const name = "0002_counter.sql";
    const real = (await db.query<{ c: string }>("select checksum as c from public._pashmina_migrations where name = $1", [name])).rows[0].c;
    expect(real).toMatch(/^[0-9a-f]{64}$/);
    await db.query("update public._pashmina_migrations set checksum = 'different' where name = $1", [name]);
    const r = await setup();
    await db.query("update public._pashmina_migrations set checksum = $2 where name = $1", [name, real]);
    expect(r.ok).toBe(false);
    expect(r.out).toContain("0002_counter.sql was changed after it already ran");
    expect(r.out).toContain("NEW migration file");
  }, 120_000);

  it("says plainly what to do on a database made by an older Pashmina version", async () => {
    await db.exec("drop schema public cascade; create schema public;");
    await db.exec("create table public.hostels (id uuid primary key, name text)"); // old version's first table, no ensure_meals
    const r = await setup();
    expect(r.ok).toBe(false);
    expect(r.out).toContain("older Pashmina version");
    expect(r.out).toContain("drop schema public cascade");
  }, 120_000);

  it("accepts a database where every file was pasted into the SQL editor by hand", async () => {
    await db.exec("drop schema public cascade; create schema public;");
    const dir = join(root, "supabase/migrations");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    const r = await setup();
    expect(r.ok, r.out).toBe(true);
    expect(r.out).toContain("2000 students");
  }, 120_000);

  it("makes only the tables when asked", async () => {
    await db.exec("drop schema public cascade; create schema public;");
    const r = await setup("empty");
    expect(r.ok, r.out).toBe(true);
    expect((await db.query<{ n: number }>("select count(*)::int as n from public.hostels")).rows[0].n).toBe(0);
  }, 120_000);

  it("takes the password on its own line, special characters and all", async () => {
    const saved = env;
    const port = new URL(env.SUPABASE_DB_URL as string).port;
    env = { ...env, SUPABASE_DB_URL: `postgresql://postgres:[YOUR-PASSWORD]@127.0.0.1:${port}/postgres`, SUPABASE_DB_PASSWORD: "p@ss#/w:rd?%" };
    const r = await setup();
    env = { ...saved, SUPABASE_DB_URL: `postgresql://postgres:[YOUR-PASSWORD]@127.0.0.1:${port}/postgres`, SUPABASE_DB_PASSWORD: "" };
    const missing = await setup();
    env = saved;
    expect(r.out).toContain("Connected to the database");
    expect(missing.ok).toBe(false);
    expect(missing.out).toContain("SUPABASE_DB_PASSWORD");
  }, 120_000);

  it("explains a missing setting instead of crashing", async () => {
    const saved = env;
    env = { ...env, SUPABASE_DB_URL: "" };
    const r = await setup();
    env = saved;
    expect(r.ok).toBe(false);
    expect(r.out).toContain("Missing in .env.local: SUPABASE_DB_URL");
  }, 60_000);
});

// Keep the seed file honest: it must only call functions the migrations create.
describe("seed.sql", () => {
  it("uses ensure_meals, which the first migration defines", () => {
    const seed = readFileSync(join(root, "supabase/seed.sql"), "utf8");
    const init = readFileSync(join(root, "supabase/migrations/0001_init.sql"), "utf8");
    expect(seed).toContain("public.ensure_meals(");
    expect(init).toContain("create function public.ensure_meals(");
  });
});
