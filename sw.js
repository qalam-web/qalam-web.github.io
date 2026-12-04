// qalam-web PWA service worker - build pwa-20261205-2
// Strategy: network-first for every same-origin GET (never a stale build while online),
// cache-first only for the three install icons, which are immutable.
// Cross-origin requests (Supabase, CDNs, GitHub release downloads, Google Drive) are
// never intercepted; non-GET requests are never intercepted.
const CACHE = "qalam-web-pwa-20261205-2";
const PRECACHE = ["/icon-192.png", "/icon-512.png", "/icon-maskable-512.png"];
const TIMEOUT_MS = 3500;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting())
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

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (event.request.headers.has("range")) return;
  if (url.pathname === "/admin.html" || url.pathname.startsWith("/admin")) return;
  if (/(^|\/)icon-(192|512|maskable-512)\.png$/.test(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then((cached) => cached || fetch(event.request))
    );
    return;
  }
  event.respondWith(networkFirst(event.request));
});
