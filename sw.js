// qalam-web PWA service worker - build pwa-20261205-3
// Forms app (everything except the admin shell): network-first with a short timeout, icons cache-first.
// Admin app: the shell (admin.html, style.css, config.js, qtypes.js, admin.js, admin.webmanifest) is
// precached at install and served from cache at once, then refreshed in the background, so a new
// build shows on the next launch.
// Third-party libraries the admin page already loads (Tailwind CDN, jsDelivr, SheetJS, Google Fonts)
// are served stale-while-revalidate. Supabase and every other cross-origin request, and every
// non-GET request, is never intercepted, so no API response or form submission is ever cached.
const CACHE = "qalam-web-pwa-20261205-3";
const ICONS = ["/icon-192.png", "/icon-512.png", "/icon-maskable-512.png"];
const ICONS_V = ["/icon-192.png?v=2", "/icon-512.png?v=2", "/icon-maskable-512.png?v=2"];
const SHELL = ["/admin.html", "/style.css", "/config.js", "/qtypes.js", "/admin.js", "/admin.webmanifest"];
const LIBS = [
  "https://cdn.tailwindcss.com/",
  "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js",
  "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js",
  "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js",
];
const LIB_HOSTS = ["cdn.tailwindcss.com", "cdn.jsdelivr.net", "cdn.sheetjs.com", "fonts.googleapis.com", "fonts.gstatic.com"];
const SHARED = ["/style.css", "/config.js", "/qtypes.js"];
const TIMEOUT_MS = 3500;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      await Promise.all(
        ICONS.concat(ICONS_V, SHELL).map((u) => cache.add(new Request(u, { cache: "reload" })))
      );
      // libraries: best effort, a failure must not block install
      await Promise.all(
        LIBS.map((u) => fetch(new Request(u, { mode: "no-cors" })).then((r) => cache.put(u, r)).catch(() => {}))
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => (k === CACHE ? undefined : caches.delete(k)))))
      .then(() => self.clients.claim())
  );
});

function networkFirst(request) {
  const attempt = fetch(request).then((response) => {
    if (response && response.ok) {
      const copy = response.clone();
      caches.open(CACHE).then((cache) => cache.put(request, copy));
    }
    return response;
  });
  const slow = new Promise((_, reject) =>
    setTimeout(() => reject(new Error("network timeout")), TIMEOUT_MS)
  );
  return Promise.race([attempt, slow]).catch(() =>
    caches.match(request).then((cached) => cached || attempt)
  );
}

// Serve from cache at once, refresh in the background. Falls back to the network on a miss.
function staleWhileRevalidate(event, key, fetchReq) {
  return caches.open(CACHE).then((cache) =>
    cache.match(key).then((cached) => {
      const refresh = fetch(fetchReq).then((response) => {
        if (response && (response.ok || response.type === "opaque")) cache.put(key, response.clone());
        return response;
      });
      if (cached) {
        event.waitUntil(refresh.catch(() => {}));
        return cached;
      }
      return refresh;
    })
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.origin !== self.location.origin) {
    if (LIB_HOSTS.includes(url.hostname) && url.protocol === "https:") {
      event.respondWith(staleWhileRevalidate(event, url.href.replace(/\?.*$/, "") === "https://cdn.tailwindcss.com/" ? "https://cdn.tailwindcss.com/" : url.href, req));
    }
    return;
  }

  if (req.headers.has("range")) return;
  const p = url.pathname;
  const fromAdmin = req.referrer && new URL(req.referrer).pathname === "/admin.html";

  if (p === "/admin.html" || p === "/admin.js" || p === "/admin.webmanifest" ||
      (SHARED.includes(p) && fromAdmin)) {
    event.respondWith(staleWhileRevalidate(event, p, new Request(req.url, { cache: "no-cache" })));
    return;
  }
  if (p.startsWith("/admin")) return;
  if (/(^|\/)icon-(192|512|maskable-512)\.png$/.test(p)) {
    event.respondWith(caches.match(req).then((cached) => cached || fetch(req)));
    return;
  }
  event.respondWith(networkFirst(req));
});
