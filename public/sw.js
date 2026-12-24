const BUILD_VERSION = "__CHOIR_DIO_SW_VERSION__";
const SHELL_CACHE_PREFIX = "choir-dio-shell-";
const SHELL_CACHE = `${SHELL_CACHE_PREFIX}${BUILD_VERSION}`;
const SAMPLES_CACHE = "choir-dio-samples-v2";
const SONGS_CACHE = "choir-dio-songs-v1";

const SHELL_URLS = ["/", "/manifest.webmanifest"];

const OFFLINE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Choirdio · Offline</title>
  <style>
    body { margin: 0; font-family: Georgia, serif; background: #F7F8FA; color: #1B2330; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
    main { max-width: 28rem; border: 1px solid #DCE2EA; border-radius: 12px; padding: 24px; background: #FFFFFF; }
    h1 { margin: 0 0 8px; font-size: 1.25rem; color: #003F88; }
    p { margin: 0; line-height: 1.5; color: #556070; }
  </style>
</head>
<body>
  <main>
    <h1>Offline</h1>
    <p>Cached hymns and samples remain available.</p>
  </main>
</body>
</html>`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => Promise.all(SHELL_URLS.map((url) => keep(cache, url))))
      .then(() => self.skipWaiting()),
  );
});

/** One missing file fails the install, and the version before it, still complete, stays. */
async function keep(cache, url) {
  const response = await fetch(url);
  // The server answers a file it does not have with the page.
  if (url === "/" ? !response.ok : !isCacheableAssetResponse(response)) throw new Error(url);
  await cache.put(url, response);
}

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

  // Always let the browser check network for service worker script updates and private/mutating routes.
  if (
    url.pathname === "/sw.js" ||
    url.pathname.startsWith("/api/auth/") ||
    url.pathname.startsWith("/api/admin/") ||
    url.pathname === "/api/runs" ||
    url.pathname === "/api/me" ||
    url.pathname.startsWith("/api/me/")
  ) {
    return;
  }

  // Immutable audio samples: cache-first forever (never cache HTML fallbacks).
  if (url.pathname.startsWith("/samples/")) {
    event.respondWith(cacheFirst(request, SAMPLES_CACHE));
    return;
  }

  // Content-hashed bundles: cache-first, evicted automatically on SHELL_CACHE version bump.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(request, SHELL_CACHE));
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

  // Navigation requests: network-first with "/" shell cache + offline fallback page.
  if (request.mode === "navigate") {
    event.respondWith(navigateWithFallback(request));
    return;
  }

  // Unhashed static assets (manifest, icons, etc.): stale-while-revalidate.
  if (
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".webmanifest") ||
    url.pathname.endsWith(".svg") ||
    url.pathname.endsWith(".png") ||
    url.pathname.endsWith(".ico")
  ) {
    event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
  }
});

function isCacheableAssetResponse(response) {
  if (response?.status !== 200 || response.type === "error") return false;
  const contentType = response.headers.get("content-type") || "";
  return !contentType.includes("text/html");
}

async function navigateWithFallback(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response.status === 200) {
      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("text/html")) {
        cache.put("/", response.clone()).catch(() => undefined);
      }
    }
    return response;
  } catch {
    const cachedRoute = await cache.match(request);
    if (cachedRoute) return cachedRoute;
    const rootShell = await cache.match("/");
    if (rootShell) return rootShell;
    return new Response(OFFLINE_HTML, {
      status: 503,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (isCacheableAssetResponse(response)) {
      cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    return new Response("Offline", { status: 503, headers: { "content-type": "text/plain" } });
  }
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (isCacheableAssetResponse(response)) {
      cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    return new Response(JSON.stringify({ error: "You are offline." }), {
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
      if (isCacheableAssetResponse(response)) {
        cache.put(request, response.clone()).catch(() => undefined);
      }
      return response;
    })
    .catch(
      () =>
        cached ??
        new Response("Offline", { status: 503, headers: { "content-type": "text/plain" } }),
    );
  return cached ?? networkPromise;
}
