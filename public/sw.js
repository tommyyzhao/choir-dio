const SHELL_CACHE = "choir-dio-shell-v1";
const SAMPLES_CACHE = "choir-dio-samples-v1";
const SONGS_CACHE = "choir-dio-songs-v1";

const SHELL_URLS = ["/", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  const validCaches = new Set([SHELL_CACHE, SAMPLES_CACHE, SONGS_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => (validCaches.has(key) ? Promise.resolve(true) : caches.delete(key))),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache authenticated user state or auth flows.
  if (
    url.pathname.startsWith("/api/auth/") ||
    url.pathname === "/api/me" ||
    url.pathname.startsWith("/api/me/")
  ) {
    return;
  }

  // Immutable audio samples: cache-first forever.
  if (url.pathname.startsWith("/samples/")) {
    event.respondWith(cacheFirst(request, SAMPLES_CACHE));
    return;
  }

  // Song JSON payloads: stale-while-revalidate.
  if (url.pathname.startsWith("/api/songs/")) {
    event.respondWith(staleWhileRevalidate(request, SONGS_CACHE));
    return;
  }

  // Home / archive API: network-first with cached fallback when offline.
  if (url.pathname === "/api/home" || url.pathname === "/api/songs") {
    event.respondWith(networkFirst(request, SONGS_CACHE));
    return;
  }

  // Never intercept other /api/* endpoints.
  if (url.pathname.startsWith("/api/")) {
    return;
  }

  // Navigation requests: network-first with "/" shell fallback for SPA offline launch.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches
              .open(SHELL_CACHE)
              .then((cache) => cache.put(request, copy))
              .catch(() => undefined);
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          const rootShell = await caches.match("/");
          return rootShell ?? Response.error();
        }),
    );
    return;
  }

  // Static JS/CSS/assets: stale-while-revalidate.
  if (
    url.pathname.startsWith("/assets/") ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".webmanifest")
  ) {
    event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
  }
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    cache.put(request, response.clone()).catch(() => undefined);
  }
  return response;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    return new Response(JSON.stringify({ error: "offline" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const networkPromise = fetch(request)
    .then((response) => {
      if (response.ok) {
        cache.put(request, response.clone()).catch(() => undefined);
      }
      return response;
    })
    .catch(() => cached ?? Response.error());
  return cached ?? networkPromise;
}
