// Logging out must forget everything on the phone BEFORE any network, and a login
// service that can't be reached must not look like a logout.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch, logout, NeedsLogin } from "../components/session";
import { READ_TIMEOUT_MS, SAVE_TIMEOUT_MS, timeoutFor } from "../lib/supabase/timeouts";

/** A pretend browser: just the storage and the few window bits logout uses. */
function pretendBrowser() {
  const store: Record<string, string> = {};
  Object.defineProperties(store, {
    getItem: { value: (k: string) => store[k] ?? null },
    setItem: { value: (k: string, v: string) => void (store[k] = v) },
    removeItem: { value: (k: string) => void delete store[k] },
  });
  const replace = vi.fn();
  vi.stubGlobal("localStorage", store);
  vi.stubGlobal("window", { addEventListener: vi.fn(), location: { replace } });
  return { store, replace };
}

let server: Server;
let url: string;
let onRequest: (path: string, authorization: string | undefined) => { status: number; body?: unknown } | "never answer";

beforeEach(async () => {
  server = createServer((req, res) => {
    const a = onRequest(req.url ?? "", req.headers.authorization);
    if (a !== "never answer") res.writeHead(a.status, { "Content-Type": "application/json" }).end(JSON.stringify(a.body ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  vi.unstubAllGlobals();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const client = () => createClient(url, "test-key", { auth: { autoRefreshToken: false, storageKey: "sb-test-auth-token" } });
const login = JSON.stringify({ access_token: "a.b.c", refresh_token: "r", expires_at: 1, user: { id: "u" } });

describe("logout", () => {
  function phone() {
    const p = pretendBrowser();
    p.store["pashmina-identity"] = "{}";
    p.store["pashmina-pass:s:m"] = "{}";
    p.store["pashmina-counter-state:v1"] = "keep me";
    return p;
  }

  it("forgets the login and personal data at once, even if the server never answers", async () => {
    const p = phone();
    const supabase = client();
    p.store["sb-test-auth-token"] = login;
    onRequest = () => "never answer";
    const done = logout(supabase);
    // Straight after the tap, before anything async: closing the app now is safe.
    expect(Object.keys(p.store)).toEqual(["pashmina-counter-state:v1"]);
    const started = Date.now();
    await done;
    expect(Date.now() - started).toBeLessThan(4000);
    expect(p.replace).toHaveBeenCalledWith("/login");
  });

  it("still tells the server to end the login, with the right token", async () => {
    const p = phone();
    const supabase = client();
    p.store["sb-test-auth-token"] = login;
    const calls: string[] = [];
    onRequest = (path, auth) => (calls.push(`${path} ${auth}`), { status: 204 });
    await logout(supabase);
    expect(calls).toEqual(["/auth/v1/logout?scope=global Bearer a.b.c"]);
  });

  it("forgets again at the end, in case a login refresh saved it in between", async () => {
    const p = phone();
    const supabase = client();
    p.store["sb-test-auth-token"] = login;
    onRequest = () => ((p.store["sb-test-auth-token"] = login), { status: 204 });
    await logout(supabase);
    expect(p.store["sb-test-auth-token"]).toBeUndefined();
  });
});

describe("apiFetch", () => {
  const withSession = (result: unknown) => ({ auth: { getSession: async () => result } }) as never;

  it("a login service that can't be reached is a connection problem, not a logout", async () => {
    const { AuthRetryableFetchError } = await import("@supabase/supabase-js");
    const error = new AuthRetryableFetchError("no network", 0);
    const failure = await apiFetch(withSession({ data: { session: null }, error }), url).catch((e) => e);
    expect(failure).toBe(error);
    expect(failure).not.toBeInstanceOf(NeedsLogin);
  });

  it("no login at all does ask to log in", async () => {
    await expect(apiFetch(withSession({ data: { session: null }, error: null }), url)).rejects.toBeInstanceOf(NeedsLogin);
  });
});

describe("how long to wait", () => {
  const at = (path: string) => timeoutFor(`https://x.supabase.co${path}`);
  it("saves and login codes get more time than reads", () => {
    expect(at("/rest/v1/rpc/set_booking")).toBe(SAVE_TIMEOUT_MS);
    expect(at("/rest/v1/rpc/set_bookings_bulk")).toBe(SAVE_TIMEOUT_MS);
    expect(at("/rest/v1/rpc/refund_meal")).toBe(SAVE_TIMEOUT_MS);
    expect(at("/rest/v1/rpc/correct_wallet")).toBe(SAVE_TIMEOUT_MS);
    expect(at("/auth/v1/verify")).toBe(SAVE_TIMEOUT_MS);
    expect(at("/auth/v1/otp?redirect_to=x")).toBe(SAVE_TIMEOUT_MS);
    expect(at("/rest/v1/meals?select=id")).toBe(READ_TIMEOUT_MS);
    expect(at("/rest/v1/rpc/whoami")).toBe(READ_TIMEOUT_MS);
    expect(at("/auth/v1/token?grant_type=refresh_token")).toBe(READ_TIMEOUT_MS);
  });
});
