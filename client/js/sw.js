const CACHE_VERSION = "ues-mensajeria-pwa-v2";
const PRECACHE_URLS = [
  "/offline.html",
  "/tailwind.css",
  "/resource/logo-ues.png?v=1",
  "/resource/favicon.ico?v=1",
  "/resource/pwa-192.png?v=1",
  "/resource/pwa-512.png?v=1",
  "/manifest.webmanifest?v=1",
  "/js/pwa.js",
];

const IMMUTABLE_IMAGE_PATHS = new Set([
  "/resource/logo-ues.png",
  "/resource/favicon.ico",
  "/resource/pwa-192.png",
  "/resource/pwa-512.png",
  "/resource/pwa-maskable-512.png",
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
