// The real /api/cron/close-meals route against a pretend Supabase server.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST } from "../app/api/cron/close-meals/route";

let supabase: Server;
let job: { status: number; body: unknown };
let asked: string[] = [];
const savedEnv = { ...process.env };

const call = (secret?: string) =>
  POST(new Request("http://localhost/api/cron/close-meals", { method: "POST", headers: secret ? { Authorization: `Bearer ${secret}` } : {} }));

beforeAll(async () => {
  supabase = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    asked.push(path);
    const a = path === "/rest/v1/rpc/run_meal_jobs" ? job : { status: 200, body: [] }; // no stuck top-ups
    res.writeHead(a.status, { "Content-Type": "application/json" }).end(JSON.stringify(a.body));
  });
  await new Promise<void>((r) => supabase.listen(0, "127.0.0.1", r));
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${(supabase.address() as AddressInfo).port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-secret";
  process.env.CRON_SECRET = "the-cron-secret";
});
beforeEach(() => {
  asked = [];
});
afterAll(async () => {
  process.env = savedEnv;
  await new Promise((r) => supabase.close(r));
});

describe("the web version of the background job", () => {
  it("does nothing at all without the right secret", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("wrong-secret-xx")).status).toBe(401);
    expect(asked).toEqual([]);
  });

  it("runs the database job and reports what it did", async () => {
    job = { status: 200, body: { ok: true, mealsAdded: 4, mealsClosed: 1, charged: 1959, errors: [] } };
    const res = await call("the-cron-secret");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, mealsClosed: 1, charged: 1959, topups: { paid: 0, failed: 0 } });
  });

  it("tells the scheduler when some meals failed", async () => {
    job = { status: 200, body: { ok: false, mealsAdded: 0, mealsClosed: 1, charged: 10, errors: [{ step: "close_meal", id: "x", error: "boom" }] } };
    const res = await call("the-cron-secret");
    expect(res.status).toBe(500);
    expect((await res.json()).errors[0].error).toBe("boom");
  });

  it("still re-checks stuck payments when the meal job can't run", async () => {
    job = { status: 404, body: { code: "PGRST202", message: "Could not find the function public.run_meal_jobs" } };
    const res = await call("the-cron-secret");
    expect(res.status).toBe(500);
    expect((await res.json()).message).toContain("run_meal_jobs failed");
    expect(asked).toContain("/rest/v1/wallet_transactions");
  });
});
