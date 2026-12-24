// The parts that make the app quick must not make it wrong: the small Supabase client, the
// remembered "who am I?", opening pages from the phone's own copy, and the database's ID card.
import { X509Certificate } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { createContext, runInContext } from "node:vm";
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/sw.js/route";
import { loadMeals } from "../components/meals";
import { clearPersonalData, loadIdentity, sameIdentity, whoAmI, type Identity } from "../components/session";
import { makeClient } from "../lib/supabase/browser";
import { clientOptions } from "../scripts/db-url.mjs";

function storage() {
  const store: Record<string, string> = {};
  Object.defineProperties(store, {
    getItem: { value: (k: string) => store[k] ?? null },
    setItem: { value: (k: string, v: string) => void (store[k] = v) },
    removeItem: { value: (k: string) => void delete store[k] },
  });
  vi.stubGlobal("localStorage", store);
  return store;
}
afterEach(() => {
  clearPersonalData();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the small Supabase client asks exactly what the full one asks", () => {
  let server: Server, url: string, seen: object[];
  beforeEach(async () => {
    seen = [];
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const h = req.headers;
        seen.push({ method: req.method, url: req.url, body, apikey: h.apikey, authorization: h.authorization, accept: h.accept, prefer: h.prefer, type: h["content-type"], profile: h["accept-profile"] ?? h["content-profile"] });
        res.writeHead(200, { "Content-Type": "application/json" }).end("[]");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise((r) => server.close(r)));

  for (const login of [null, { access_token: "a.b.c", refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 9e9, user: { id: "u" } }])
    it(login ? "logged in" : "logged out", async () => {
      const store = storage();
      const listen = { addEventListener() {}, removeEventListener() {} };
      vi.stubGlobal("window", { ...listen, location: { href: "https://app.test/" } });
      vi.stubGlobal("document", { ...listen, visibilityState: "visible" });
      const key = `sb-${new URL(url).hostname.split(".")[0]}-auth-token`; // where phones already have their login
      if (login) store[key] = JSON.stringify(login);
      const run = async (c: ReturnType<typeof makeClient>) => {
        seen = [];
        await c.rpc("whoami");
        await c.rpc("set_booking", { p_meal_id: "m", p_status: "skipped" });
        await c.from("wallets").select("balance_paise").maybeSingle();
        await c.from("meals").select("id, bookings(status)").gte("date", "2026-01-01").lte("date", "2026-01-02").order("cutoff_at").limit(3);
        await c.auth.signInWithOtp({ phone: "+919800000001" });
        return seen;
      };
      const small = await run(makeClient(url, "public-key", fetch));
      const full = await run(createClient(url, "public-key", { auth: { autoRefreshToken: false } }));
      expect(small).toEqual(full);
      expect(small).toHaveLength(5);
      expect(small[0]).toMatchObject({ authorization: `Bearer ${login ? "a.b.c" : "public-key"}` });
    });
});

describe("who am I?", () => {
  const asha = { student_id: "s1", active: true, manager: false };
  const server = (...answers: unknown[]) => {
    const rpc = vi.fn(async () => {
      const a = answers.length > 1 ? answers.shift() : answers[0];
      return a ? { data: a, error: null } : { data: null, error: { message: "down" } };
    });
    return { rpc, client: { rpc } as never };
  };

  it("one answer serves every tab for a minute, then it asks again", async () => {
    storage();
    vi.useFakeTimers();
    const { rpc, client } = server(asha);
    expect(await whoAmI(client, "u1")).toMatchObject({ studentId: "s1", manager: false });
    vi.advanceTimersByTime(59_000);
    await whoAmI(client, "u1");
    expect(rpc).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    await whoAmI(client, "u1");
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("never gives one person's answer to another, and asks again after logout or 'Try again'", async () => {
    storage();
    const { rpc, client } = server(asha, { student_id: "s2", manager: false }, asha, asha);
    await whoAmI(client, "u1");
    expect((await whoAmI(client, "u2"))!.studentId).toBe("s2");
    clearPersonalData();
    expect((await whoAmI(client, "u2"))!.studentId).toBe("s1");
    await whoAmI(client, "u2", true);
    expect(rpc).toHaveBeenCalledTimes(4);
  });

  it("no answer changes nothing on the phone", async () => {
    storage();
    const { client } = server(asha, null);
    await whoAmI(client, "u1");
    expect(await whoAmI(client, "u1", true)).toBeNull();
    expect(loadIdentity()?.studentId).toBe("s1");
  });

  it("notices every change that matters on screen", () => {
    const me: Identity = { userId: "u", studentId: "s", manager: true, active: true, head: false, hostel: { id: "h", name: "A" } };
    expect(sameIdentity(me, { ...me, active: undefined })).toBe(true); // older copies have no answer here
    for (const change of [{ active: false }, { manager: false }, { studentId: null }, { head: true }, { hostel: { id: "h", name: "B" } }, { hostel: null }])
      expect(sameIdentity(me, { ...me, ...change })).toBe(false);
  });
});

it("meals: no booking row means booked, and the bookings list itself isn't kept", async () => {
  storage();
  const meal = (id: string, bookings: object[]) => ({ id, date: "2026-01-01", cutoff_at: id, menu_items: [{ name: "b", position: 2 }, { name: "a", position: 1 }], bookings });
  const answer = { data: [meal("1", []), meal("2", [{ status: "skipped" }])], error: null };
  const chain = { select: () => chain, gte: () => chain, lte: () => chain, order: async () => answer };
  const { meals, offline } = await loadMeals({ from: () => chain } as never, "s", "2026-01-01", "2026-01-01");
  expect(offline).toBe(false);
  expect(meals.map((m) => m.status)).toEqual(["booked", "skipped"]);
  expect(meals[0].menu_items.map((i) => i.name)).toEqual(["a", "b"]);
  expect(meals[0]).not.toHaveProperty("bookings");
});

describe("the offline helper", () => {
  async function helper(fetcher: (req: Request) => Promise<Response>) {
    const saved = new Map<string, Response>();
    const path = (r: string | Request) => new URL(typeof r === "string" ? r : r.url, "https://app.test").pathname;
    const cache = { match: async (r: string | Request) => saved.get(path(r))?.clone(), put: async (r: string | Request, res: Response) => void saved.set(path(r), res) };
    const on: Record<string, (e: object) => void> = {};
    const self = { location: { origin: "https://app.test" }, addEventListener: (n: string, f: (e: object) => void) => (on[n] = f), skipWaiting() {}, clients: {} };
    const code = await GET().text();
    runInContext(code, createContext({ self, caches: { open: async () => cache }, fetch: fetcher, URL, Response, AbortSignal, Promise, Set, setTimeout, String }));
    const open = async (url: string) => {
      let answer: Promise<Response> | undefined;
      const waits: Promise<unknown>[] = [];
      on.fetch({ request: { method: "GET", mode: "navigate", url: `https://app.test${url}` }, respondWith: (p: Promise<Response>) => (answer = p), waitUntil: (p: Promise<unknown>) => waits.push(p) });
      const text = answer ? await (await answer).text() : null;
      await Promise.all(waits); // must always end, or the phone keeps the helper awake
      return text;
    };
    const install = async () => {
      let done: Promise<unknown> = Promise.resolve();
      on.install({ waitUntil: (p: Promise<unknown>) => (done = p) });
      await done;
    };
    const worksOffline = (at: string) =>
      new Promise<boolean>((resolve) => on.message({ data: { type: "cache-urls", urls: [], path: at, build: "dev" }, ports: [{ postMessage: (m: { ok: boolean }) => resolve(m.ok) }], waitUntil() {} }));
    return { saved, open, install, worksOffline };
  }
  const page = (text: string, build = "dev") => {
    const r = new Response(`<meta name="pashmina-build" content="${build}"${text}`, { headers: { "Content-Type": "text/html" } });
    Object.defineProperty(r, "type", { value: "basic" });
    r.clone = () => page(text, build);
    return r;
  };

  it("opens a saved page without touching the network", async () => {
    const net = vi.fn(async () => page("new"));
    const h = await helper(net);
    h.saved.set("/wallet", page("saved"));
    expect(await h.open("/wallet?x=1")).toContain("saved");
    expect(net).not.toHaveBeenCalled();
  });

  it("a page that isn't saved comes from the network, and is kept only if it is this version", async () => {
    const h = await helper(async (r) => page("fresh", r.url.includes("menu") ? "other" : "dev"));
    expect(await h.open("/loom")).toContain("fresh");
    expect(await h.open("/menu")).toContain("fresh");
    expect([...h.saved.keys()]).toEqual(["/loom"]);
  });

  it("not saved and no network: says so", async () => {
    const h = await helper(async () => Promise.reject(new Error("offline")));
    expect(await h.open("/loom")).toContain("You're offline");
  });

  it("an update that was cut off carries on where it stopped", async () => {
    const asked: string[] = [];
    const h = await helper(async (r) => (asked.push(String(r)), page("new")));
    for (const p of ["/", "/meals", "/loom"]) h.saved.set(p, page("already here"));
    await h.install();
    expect(asked).not.toContain("/");
    expect(asked).not.toContain("/meals");
    expect(asked).toContain("/pass");
    expect(h.saved.has("/account")).toBe(true);
  });

  // On Vercel the code files are in /_next/static/immutable/chunks/, on a PC in /_next/static/chunks/.
  it.each(["", "immutable/"])("saves the code files of every page, also the ones never opened (static/%s)", async (folder) => {
    const files = (p: string) => [`/_next/static/${folder}chunks/app${p.replace("/", "-")}.js`, `/_next/static/${folder}chunks/x.css`, `/_next/static/${folder}media/a-s.p.b.woff2`];
    const h = await helper(async (r) => {
      const p = String(r);
      const [js, css, font] = files(p);
      return page(p.includes("_next") ? "code" : `<link href="${css}"><link href="${font}"><script>push("[\\"${js.replace("/_next/", "")}\\"]")</script>`);
    });
    await h.install();
    for (const p of ["/", "/counter", "/pass"]) {
      for (const f of files(p)) expect([...h.saved.keys()]).toContain(f);
      expect(await h.worksOffline(p)).toBe(true);
    }
    h.saved.delete(files("/pass")[0]);
    expect(await h.worksOffline("/pass")).toBe(false);
  });

  it("never says a page works offline when it can't find that page's code files", async () => {
    const h = await helper(async () => page("no code files in here"));
    h.saved.set("/counter", page("no code files in here"));
    expect(await h.worksOffline("/counter")).toBe(false);
  });

  it("never touches our API", async () => {
    const h = await helper(async () => page("x"));
    expect(await h.open("/api/pass")).toBeNull();
  });
});

describe("the database scripts check that the server really is Supabase", () => {
  it("with Supabase's own root certificate, whatever the address says", () => {
    const o = clientOptions("postgresql://u:p%40ss@x.pooler.supabase.com:5432/postgres?sslmode=no-verify&application_name=a") as { connectionString: string; ssl: { ca: string; rejectUnauthorized: boolean } };
    expect(o.ssl.rejectUnauthorized).toBe(true);
    expect(o.connectionString).toBe("postgresql://u:p%40ss@x.pooler.supabase.com:5432/postgres?application_name=a");
    const ca = new X509Certificate(o.ssl.ca);
    expect(ca.subject).toContain("Supabase Root 2021 CA");
    expect(ca.fingerprint256).toBe("80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA");
  });
  it("never shows the password when the address can't be read", () => {
    for (const address of ["postgresql://u:Fake#Pw1@x.supabase.com:5432/postgres?sslmode=require", "postgresql://u:Fa/ke?Pw1@x.supabase.com:5432/postgres?sslmode=require"]) {
      let shown = "";
      try {
        clientOptions(address);
      } catch (e) {
        shown = inspect(e);
      }
      expect(shown).toContain("SUPABASE_DB_PASSWORD");
      expect(shown).not.toMatch(/Pw1/);
    }
    // without an ssl setting the address goes on exactly as typed
    const typed = "postgresql://u:50%zz^=;@x.supabase.com:5432/postgres";
    expect(clientOptions(typed)).toMatchObject({ connectionString: typed, ssl: { rejectUnauthorized: true } });
  });
  it("a local test database needs none", () => {
    expect(clientOptions("postgresql://postgres@127.0.0.1:5555/x")).toMatchObject({ ssl: false });
  });
});
