// Pashmina service worker: keeps the app shell on the phone so it opens on bad wifi.
// Pages: try the network first, fall back to the saved copy.
// Static files (/_next/static, icons): saved copy first, they never change.
// API calls and Supabase are never cached here (money and bookings must be live).
const CACHE = "pashmina-v3";
const SHELL = ["/", "/loom", "/pass", "/wallet", "/login", "/counter", "/manager", "/manifest.webmanifest", "/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

// A page (the counter) can ask us to keep the code files it just loaded, because
// files loaded before this helper started were never seen by it. Only this site's
// /_next/static files and its own pages are accepted.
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
  // Code files never change (their names include a hash), so a saved copy is fine.
  // Pages are always fetched again, so the offline copy is the newest one.
  const save = (c, u) =>
    new URL(u).pathname.startsWith("/_next/static/")
      ? c.match(u).then((hit) => !!hit || c.add(u).then(() => true, () => false))
      : c.add(u).then(() => true, () => false);
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => Promise.all(urls.map((u) => save(c, u))))
      .then((done) => {
        const saved = done.filter(Boolean).length;
        if (event.ports[0]) event.ports[0].postMessage({ ok: saved === urls.length, saved, total: urls.length });
      }),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname === "/icon.svg" || url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
            return res;
          }),
      ),
    );
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match("/"))),
    );
  }
});
