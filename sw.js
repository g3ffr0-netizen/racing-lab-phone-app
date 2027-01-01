const CACHE_NAME = "racing-lab-v5";
const DATA_CACHE_NAME = "racing-lab-data-v5";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./src/engine.js",
  "./src/demo-card.js",
  "./src/sync.js",
  "./src/app.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  const keep = new Set([CACHE_NAME, DATA_CACHE_NAME]);
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Network-first, cache-fallback for ./data/*.json feeds (fresh pushes show up immediately when online)
  if (/\/data\/[^/]+\.json$/i.test(url.pathname)) {
    const cacheKey = new Request(url.origin + url.pathname);
    event.respondWith(
      fetch(event.request)
        .then((resp) => {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(DATA_CACHE_NAME).then((cache) => cache.put(cacheKey, clone));
          }
          return resp;
        })
        .catch(async () => {
          const cached = await caches.match(cacheKey);
          return cached || Response.error();
        })
    );
    return;
  }

  // Cache-first for static app shell & scripts (instant offline boot) with background refresh
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const netFetch = fetch(event.request)
        .then((resp) => {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return resp;
        })
        .catch(() => null);

      if (cached) return cached;
      return netFetch.then((resp) => {
        if (resp) return resp;
        if (event.request.mode === "navigate") {
          return caches.match("./index.html").then((idx) => idx || caches.match("./") || Response.error());
        }
        return Response.error();
      });
    })
  );
});
