// The real /api/counter/sync route against a pretend Supabase login service.
// A login service that is down must NOT look like "you are logged out".
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST } from "../app/api/counter/sync/route";

let supabase: Server;
let answer: { status: number; body: unknown } | "hang up";
const savedEnv = { ...process.env };

function sync() {
  return POST(
    new Request("http://localhost/api/counter/sync", {
      method: "POST",
      headers: { Authorization: "Bearer some-login-token" },
      body: JSON.stringify({ counterId: "counter-test", passes: [] }),
    }),
  );
}

beforeAll(async () => {
  supabase = createServer((req, res) => {
    if (answer === "hang up") return void req.socket.destroy();
    res.writeHead(answer.status, { "Content-Type": "application/json" }).end(JSON.stringify(answer.body));
  });
  await new Promise<void>((r) => supabase.listen(0, "127.0.0.1", r));
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${(supabase.address() as AddressInfo).port}`;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-publishable";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-secret";
});

afterAll(async () => {
  process.env = savedEnv;
  await new Promise((r) => supabase.close(r));
});

describe("counter sync when the login service has trouble", () => {
  for (const status of [500, 502, 503, 429]) {
    it(`a ${status} means "try again", not "log in again"`, async () => {
      answer = { status, body: { message: "busy" } };
      const res = await sync();
      expect(res.status).toBe(503);
      expect((await res.json()).message).toContain("Passes are kept on this counter");
    });
  }

  it("a dropped connection means \"try again\" too", async () => {
    answer = "hang up";
    expect((await sync()).status).toBe(503);
  });

  it("a login that is really turned down still asks to log in again", async () => {
    answer = { status: 403, body: { code: 403, error_code: "bad_jwt", msg: "invalid JWT" } };
    expect((await sync()).status).toBe(401);
  });
});
