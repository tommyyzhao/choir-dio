// The app starts from here without waiting for the network. The build fills in both lines.
const VERSION = "dev";
const FILES = ["/"];
const SHELL = "choir-dio-shell-";
const SAMPLES = "choir-dio-samples-v2";
const ANSWERS = "choir-dio-songs-v1"; // kept by the page itself

self.addEventListener("install", (event) => {
  // One missing file fails the install, and the version before it, still complete, stays.
  const files = FILES.map(
    (url) => new Request(url, { cache: url.startsWith("/assets/") ? "default" : "no-cache" }),
  );
  event.waitUntil(
    caches
      .open(SHELL + VERSION)
      .then((cache) => cache.addAll(files))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => {
        // The version before may still be open, and fetches its sound parts late.
        const shells = names.filter((name) => name.startsWith(SHELL)).slice(-2);
        const keep = [...shells, SHELL + VERSION, SAMPLES, ANSWERS];
        return Promise.all(names.filter((n) => !keep.includes(n)).map((n) => caches.delete(n)));
      })
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== location.origin) return;
  if (request.mode === "navigate" && !pathname.includes(".")) event.respondWith(page(request));
  else if (pathname.startsWith("/samples/")) event.respondWith(file(request, SAMPLES));
  else if (pathname.startsWith("/assets/") || FILES.includes(pathname)) {
    event.respondWith(file(request, SHELL + VERSION));
  }
});

async function page(request) {
  const cache = await caches.open(SHELL + VERSION);
  return (await cache.match("/")) ?? fetch(request);
}

async function file(request, name) {
  const current = await caches.open(name);
  const kept = await current.match(request);
  if (kept) return kept;
  // Only content-hashed files are interchangeable between releases.
  if (name !== SAMPLES && !FILES.includes(new URL(request.url).pathname)) {
    const previous = await caches.match(request);
    if (previous) return previous;
  }
  const response = await fetch(request);
  if (response.status === 200) {
    current.put(request, response.clone()).catch(() => {});
  }
  return response;
}
