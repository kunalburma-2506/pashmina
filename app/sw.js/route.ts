// The service worker ("offline helper"), served at /sw.js. It is generated per build
// so its cache name changes on every deploy and phones refresh their saved copies.
//   Pages: network first, but after 3 s on bad wifi the saved copy is shown.
//   Code files (/_next/static): saved copy first (their names change every build).
//   API calls and Supabase are never cached (money and bookings must be live).
//   Error pages are never saved as the offline copy.
export const dynamic = "force-static";

const SCRIPT = String.raw`
const CACHE = "pashmina-__BUILD__";
const SHELL = ["/", "/loom", "/pass", "/wallet", "/login", "/counter", "/manager", "/manifest.webmanifest", "/icon.svg"];
const NAV_TIMEOUT_MS = 3000;

const OFFLINE_PAGE =
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Pashmina: offline</title><body style="font-family:system-ui;background:#F6EFE4;color:#4A2C2A;padding:24px">' +
  "<h1>You're offline</h1><p>This page isn't saved on this phone yet. Open it once while online, and it will work offline after that.</p>" +
  '<p><a href="/pass">Open Meal Pass</a></p></body>';

function okToSave(res) {
  return res && res.ok && res.type === "basic";
}

// Save every page AND all the code files it needs. If anything fails, the install
// fails and the previous version (with its complete saved copies) stays in charge,
// so an update can never leave a half-saved counter behind.
const ASSET_RE = /(?:\/_next\/)?static\/(?:chunks|css|media)\/[^"'\\\s)<>]+/g;
async function precacheEverything() {
  const c = await caches.open(CACHE);
  for (const page of SHELL) {
    const res = await fetch(page, { cache: "no-store" });
    if (!okToSave(res)) throw new Error("could not save " + page);
    if ((res.headers.get("content-type") || "").includes("text/html")) {
      const html = await res.clone().text();
      const assets = new Set();
      for (const m of html.matchAll(ASSET_RE)) assets.add("/_next/" + m[0].replace(/^\/_next\//, ""));
      await Promise.all(
        [...assets].map(async (a) => {
          if (await c.match(a)) return;
          const r = await fetch(a);
          if (!okToSave(r)) throw new Error("could not save " + a);
          await c.put(a, r);
        }),
      );
    }
    await c.put(page, res);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheEverything().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("pashmina-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// A page can ask us to keep the code files it just loaded (files loaded before this
// helper started were never seen by it). Only this site's /_next/static files and
// its own pages are accepted.
self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type !== "cache-urls" || !Array.isArray(data.urls)) return;
  const urls = data.urls
    .filter((u) => {
      try {
        const x = new URL(u);
        return x.origin === self.location.origin && (x.pathname.startsWith("/_next/static/") || SHELL.includes(x.pathname));
      } catch {
        return false;
      }
    })
    .slice(0, 300);
  const save = (c, u) => {
    const isStatic = new URL(u).pathname.startsWith("/_next/static/");
    const get = () =>
      fetch(u).then((res) => {
        if (!okToSave(res)) return false;
        return c.put(isStatic ? u : new URL(u).pathname, res).then(() => true);
      });
    return (isStatic ? c.match(u).then((hit) => !!hit || get()) : get()).catch(() => false);
  };
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => Promise.all(urls.map((u) => save(c, u))))
      .then((done) => {
        const saved = done.filter(Boolean).length;
        if (event.ports[0]) event.ports[0].postMessage({ ok: saved === urls.length, saved, total: urls.length, build: "__BUILD__" });
      }),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname === "/icon.svg" || url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      caches.open(CACHE).then((c) =>
        c.match(req).then(
          (hit) =>
            hit ||
            fetch(req).then((res) => {
              if (okToSave(res)) c.put(req, res.clone());
              return res;
            }),
        ),
      ),
    );
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(
      caches.open(CACHE).then(async (c) => {
        const saved = await c.match(url.pathname, { ignoreSearch: true });
        const network = fetch(req).then((res) => {
          if (okToSave(res)) {
            c.put(url.pathname, res.clone());
            return res;
          }
          return saved || res; // a server error: prefer the good saved copy
        });
        if (!saved) {
          return network.catch(() => new Response(OFFLINE_PAGE, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
        }
        // Bad wifi ("lie-fi"): don't wait forever, show the saved copy after 3 s.
        const timeout = new Promise((resolve) => setTimeout(() => resolve(saved), NAV_TIMEOUT_MS));
        return Promise.race([network.catch(() => saved), timeout]);
      }),
    );
  }
});
`;

export function GET() {
  const body = SCRIPT.replaceAll("__BUILD__", process.env.PASHMINA_BUILD_ID ?? "dev");
  return new Response(body, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      // Never cached by the browser, or updates would not reach phones.
      "Cache-Control": "no-cache, no-store, must-revalidate",
      "Service-Worker-Allowed": "/",
    },
  });
}
