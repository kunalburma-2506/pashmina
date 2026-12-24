// The service worker ("offline helper"), served at /sw.js. It is generated per build
// so its cache name changes on every deploy and phones refresh their saved copies.
//   Pages: the saved copy straight away, no waiting for the network. A page holds no personal
//   data and never changes within one app version (the meals and money are loaded by the page
//   itself). A new version is fetched in the background and opens the next time.
//   Code files (/_next/static): saved copy first (their names change every build).
//   API calls and Supabase are never cached (money and bookings must be live).
//   Error pages are never saved as the offline copy, and neither are pages of another
//   app version: a page only works together with the code files of its own version.
export const dynamic = "force-static";

const SCRIPT = String.raw`
const CACHE = "pashmina-__BUILD__";
const SHELL = ["/", "/meals", "/loom", "/pass", "/history", "/wallet", "/me", "/login", "/counter", "/manager", "/menu", "/people", "/account", "/changes", "/privacy", "/manifest.webmanifest", "/logo.svg"];
const FETCH_TIMEOUT_MS = 30000;
const BUILD_TAG = '<meta name="pashmina-build" content="__BUILD__"';

const OFFLINE_PAGE =
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Pashmina: offline</title><body style="font-family:system-ui;background:#0D0F18;color:#F4F5FC;padding:24px">' +
  "<h1>You're offline</h1><p>This page isn't saved on this phone yet. Open it once while online, and it will work offline after that.</p>" +
  '<p><a style="color:#A3AEFF" href="/pass">Open Meal Pass</a></p></body>';

function okToSave(res) {
  return res && res.ok && res.type === "basic";
}

// One missed request on bad wifi shouldn't lose the whole install: three tries each.
async function fetchToSave(url, options) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!okToSave(res)) throw new Error("status " + res.status);
      // Download all of it here, so a connection that drops halfway is tried again too,
      // and the time limit can't cut it off later.
      const body = await res.blob();
      return new Response(body, { status: res.status, headers: res.headers });
    } catch (e) {
      if (attempt === 3) throw new Error("could not save " + url + ": " + e);
      await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }
}

function isPage(res) {
  return (res.headers.get("content-type") || "").includes("text/html");
}

// The code files a page's HTML asks for: in static/chunks/ on a PC, in static/immutable/chunks/
// on Vercel, so there may be a folder in between.
const ASSET_RE = /(?:\/_next\/)?static\/(?:[\w-]+\/)*(?:chunks|css|media)\/[^"'\\\s)<>]+/g;
function assetsIn(html) {
  return [...new Set([...html.matchAll(ASSET_RE)].map((m) => "/_next/" + m[0].replace(/^\/_next\//, "")))];
}

// Keep a page's newest copy, if it is from this app version.
async function savePage(c, path, res) {
  const html = await res.clone().text();
  if (!html.includes(BUILD_TAG)) return false;
  await c.put(path, res);
  return true;
}

// Will this page open with no internet? True only if the saved page and every code
// file it asks for are really here.
async function worksOffline(c, path) {
  const saved = await c.match(path);
  if (!saved) return false;
  const found = await Promise.all(assetsIn(await saved.text()).map((a) => c.match(a)));
  // Every page has code files. None found means we looked wrong, so promise nothing.
  return found.length > 0 && found.every(Boolean);
}

// Save every page AND all the code files it needs. If anything fails, the install
// fails and the previous version (with its complete saved copies) stays in charge,
// so an update can never leave a half-saved counter behind.
async function precacheEverything() {
  const c = await caches.open(CACHE);
  for (const page of SHELL) {
    // Saved by an earlier try that was cut off (app closed, wifi gone): carry on from there,
    // or a phone with slow wifi and short visits would never finish an update.
    if (await c.match(page)) continue;
    const res = await fetchToSave(page, { cache: "no-store" });
    if (!isPage(res)) {
      await c.put(page, res);
      continue;
    }
    await Promise.all(
      assetsIn(await res.clone().text()).map(async (a) => {
        if (!(await c.match(a))) await c.put(a, await fetchToSave(a));
      }),
    );
    if (!(await savePage(c, page, res))) throw new Error(page + " is from another app version");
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
// helper started were never seen by it), and whether it will open with no internet.
// Only this site's /_next/static files are accepted.
self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type !== "cache-urls" || !Array.isArray(data.urls)) return;
  const urls = data.urls
    .filter((u) => {
      try {
        const x = new URL(u);
        return x.origin === self.location.origin && x.pathname.startsWith("/_next/static/");
      } catch {
        return false;
      }
    })
    .slice(0, 300);
  const answer = async () => {
    const c = await caches.open(CACHE);
    // Files of a page from another version may be gone from the server; that's fine.
    const kept = await Promise.all(
      urls.map(async (u) => {
        try {
          if (!(await c.match(u))) await c.put(u, await fetchToSave(u));
          return true;
        } catch {
          return false;
        }
      }),
    );
    const sameVersion = data.build === "__BUILD__";
    const ok = (await worksOffline(c, String(data.path))) && (!sameVersion || kept.every(Boolean));
    if (event.ports[0]) event.ports[0].postMessage({ ok });
  };
  event.waitUntil(answer());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname === "/logo.svg" || url.pathname === "/manifest.webmanifest") {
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
    // Keeps this helper awake until a page that arrives late is saved too.
    let finished;
    event.waitUntil(new Promise((resolve) => (finished = resolve)));
    event.respondWith(
      caches.open(CACHE).then(async (c) => {
        const saved = await c.match(url.pathname, { ignoreSearch: true });
        if (saved) {
          finished();
          return saved;
        }
        return fetch(req)
          .then((res) => {
            if (okToSave(res)) savePage(c, url.pathname, res.clone()).catch(() => {}).then(finished);
            else finished();
            return res;
          })
          .catch(() => {
            finished();
            return new Response(OFFLINE_PAGE, { headers: { "Content-Type": "text/html; charset=utf-8" } });
          });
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
