<<<<<<< HEAD
const CACHE_VERSION = "ues-mensajeria-pwa-v4";
const PRECACHE_URLS = [
  "/offline.html",
  "/tailwind.css",
  "/layout.css?v=1",
=======
const CACHE_VERSION = "ues-mensajeria-pwa-v1";
const PRECACHE_URLS = [
  "/offline.html",
  "/tailwind.css",
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
  "/logo-ues.png?v=1",
  "/favicon.ico?v=1",
  "/pwa-192.png?v=1",
  "/pwa-512.png?v=1",
  "/manifest.webmanifest?v=1",
  "/pwa.js",
];

const IMMUTABLE_IMAGE_PATHS = new Set([
  "/logo-ues.png",
  "/favicon.ico",
  "/pwa-192.png",
  "/pwa-512.png",
  "/pwa-maskable-512.png",
]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirstStatic(request) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === "basic") {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    return cached || Response.error();
  }
}

async function cacheFirstAsset(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === "basic") {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/socket.io/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_VERSION);
        return cache.match("/offline.html") || Response.error();
      }),
    );
    return;
  }

  if (IMMUTABLE_IMAGE_PATHS.has(url.pathname)) {
    event.respondWith(cacheFirstAsset(request));
    return;
  }

  if (/\.(css|js|webmanifest)$/i.test(url.pathname)) {
    event.respondWith(networkFirstStatic(request));
  }
});
