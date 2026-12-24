// A paid top-up reaches the wallet even if the student closed the app: the database's timer
// (0009_topup_timer.sql) wakes /api/cron/topups, which asks Razorpay.
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/cron/topups/route";

describe("the timer's look (check_topups)", () => {
  let db: PGlite;
  const look = async () => (await db.query<{ r: string }>("select check_topups() as r")).rows[0].r;
  const calls = async () => (await db.query<{ url: string; auth: string }>("select url, headers ->> 'Authorization' as auth from net.calls")).rows;
  const topup = (ref: string, age: string, status = "pending") =>
    db.query("insert into wallet_transactions (student_id, amount_paise, kind, status, gateway_ref, created_at) select id, 5000, 'topup', $2::tx_status, $1, now() - $3::interval from students", [ref, status, age]);

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
      create schema auth; create table auth.users (id uuid primary key, phone text unique, email text);
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);
    const dir = join(__dirname, "../supabase/migrations");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec(`insert into hostels (id, name) values ('00000000-0000-4000-8000-0000000000a1', 'Test House');
      insert into students (name, phone, hostel_id) values ('Asha', '9800000003', '00000000-0000-4000-8000-0000000000a1');`);
  }, 60_000);

  it("does nothing, quietly, until it is set up", async () => {
    await topup("order_set", "3 minutes");
    expect(await look()).toBe("not set up");
    await db.exec(`
      create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text);
      create schema net; create table net.calls (id bigserial, url text, headers jsonb, ms int);
      create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 2000) returns bigint
        language sql as $$ insert into net.calls (url, headers, ms) values ($1, $4, $5) returning id $$;`);
    expect(await look()).toBe("not set up");
    await db.exec("insert into vault.decrypted_secrets values ('pashmina_site', 'https://app.test'), ('pashmina_cron_secret', 's3cret'), ('someone_elses', 'zzz')");
    expect(await look()).toBe("asked");
    expect(await calls()).toEqual([{ url: "https://app.test/api/cron/topups", auth: "Bearer s3cret" }]);
    expect((await db.query("select name, last_result from job_status")).rows).toEqual([{ name: "topups", last_result: { request: 1 } }]);
  });

  it("wakes the website only when a top-up is really waiting", async () => {
    const only = async (...t: Parameters<typeof topup>) => {
      await db.exec("delete from wallet_transactions where kind = 'topup'; delete from net.calls");
      await topup(...t);
      await look();
      return (await calls()).length;
    };
    expect(await only("order_new", "1 minute")).toBe(0);
    expect(await only("order_paid", "3 minutes", "paid")).toBe(0);
    expect(await only("order_failed", "3 minutes", "failed")).toBe(0);
    expect(await only("order_wait", "34 minutes")).toBe(1);
    // an old one: only every tenth minute (in one transaction, where the clock stands still)
    await db.exec("begin");
    const tenth = (await db.query<{ t: boolean }>("select extract(minute from now())::int % 10 = 0 as t")).rows[0].t;
    expect(await only("order_old", "5 hours")).toBe(tenth ? 1 : 0);
    await db.exec("commit");
  });

  it("nobody can call it but the timer", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      await db.query(`set role ${role}`);
      await expect(look()).rejects.toThrow(/permission denied/);
      await db.query("reset role");
    }
  });
});

describe("the website's part (/api/cron/topups)", () => {
  let supabase: Server;
  let settled: { p_gateway_ref: string; p_status: string }[] = [];
  let orders: Record<string, string>;
  let stuck: { gateway_ref: string; created_at: string }[];
  const savedEnv = { ...process.env };
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const call = (secret?: string) => POST(new Request("http://localhost/api/cron/topups", { method: "POST", headers: secret ? { Authorization: `Bearer ${secret}` } : {} }));

  beforeAll(async () => {
    supabase = createServer((req, res) => {
      let text = "";
      req.on("data", (d) => (text += d));
      req.on("end", () => {
        const answer = (status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
        if (!req.url?.startsWith("/rest/v1/rpc/settle_topup")) return answer(200, stuck);
        const body = JSON.parse(text);
        if (body.p_gateway_ref === "order_broken") return answer(500, { message: "boom" });
        settled.push(body);
        answer(200, "credited");
      });
    });
    await new Promise<void>((r) => supabase.listen(0, "127.0.0.1", r));
    Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${(supabase.address() as AddressInfo).port}`, SUPABASE_SERVICE_ROLE_KEY: "k", CRON_SECRET: "the-cron-secret", RAZORPAY_KEY_ID: "id", RAZORPAY_KEY_SECRET: "secret" });
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.razorpay.com/")) return real(input, init);
      const status = orders[url.split("/").pop()!];
      return status ? Response.json({ status }) : new Response("down", { status: 503 });
    });
  });
  beforeEach(() => {
    settled = [];
    orders = {};
    stuck = [];
  });
  afterAll(async () => {
    process.env = savedEnv;
    vi.unstubAllGlobals();
    await new Promise((r) => supabase.close(r));
  });

  it("does nothing without the secret", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("the-cron-secreT")).status).toBe(401);
  });

  it("credits what Razorpay calls paid, and leaves alone what isn't sure", async () => {
    stuck = [
      { gateway_ref: "order_paid", created_at: ago(3) },
      { gateway_ref: "order_trying", created_at: ago(50) },
      { gateway_ref: "order_unknown", created_at: ago(5000) },
      { gateway_ref: "order_left", created_at: ago(31) },
    ];
    orders = { order_paid: "paid", order_trying: "attempted", order_left: "created" };
    const res = await call("the-cron-secret");
    expect([res.status, await res.json()]).toEqual([200, { ok: true, paid: 1, failed: 1, waiting: 2 }]);
    expect(settled.sort((a, b) => a.p_gateway_ref.localeCompare(b.p_gateway_ref))).toEqual([
      { p_gateway_ref: "order_left", p_status: "failed" },
      { p_gateway_ref: "order_paid", p_status: "paid" },
    ]);
  });

  it("one that can't be saved doesn't keep the others waiting, and is reported", async () => {
    stuck = ["order_broken", ...Array.from({ length: 12 }, (_, i) => `order_${i}`)].map((gateway_ref) => ({ gateway_ref, created_at: ago(3) }));
    orders = Object.fromEntries(stuck.map((s) => [s.gateway_ref, "paid"]));
    expect((await call("the-cron-secret")).status).toBe(500);
    expect(settled).toHaveLength(12);
  });
});
