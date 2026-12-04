/* PackLink service worker – network-first shell so deploys apply quickly */
const CACHE = "packlink-v44";
const SHELL = [
  "/",
  "/index.html",
  "/css/app.css?v=4.1-join-review",
  "/js/app.js?v=4.1-join-review",
  "/js/job-application.js",
  "/js/interview-practice.js",
  "/js/practice-recordings.js",
  "/js/practice-content.js",
  "/js/practice-demo.js",
  "/practice-demo.html",
  "/practice/metallizer-operator.json",
  "/practice/packaging-operator.json",
  "/js/resume.js",
  "/js/resume-templates.js",
  "/js/config.js",
  "/js/utils.js",
  "/manifest.json",
  "/Assets/icon-192.png",
  "/Assets/icon-96.png"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL.map(path => new Request(path, { cache: "reload" })))).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => /^packlink-v\d+$/.test(k) && k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

function isShell(url) {
  const p = url.pathname;
  return (
    p === "/" ||
    p === "/index.html" || p === "/practice-demo.html" || p.startsWith("/practice/") ||
    p.startsWith("/js/") ||
    p.startsWith("/css/") ||
    p === "/manifest.json"
  );
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  if (e.request.method !== "GET") return;

  // Network-first for HTML/JS/CSS so updates are not stuck on old cache
  if (isShell(url)) {
    e.respondWith(
      fetch(e.request, { cache: "no-cache" })
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, clone));
          }
          return res;
        })
        .catch(() => caches.match(e.request))
    );
    return;
  }

  // Cache-first for static assets (icons, images)
  e.respondWith(
    caches.match(e.request).then((cached) => {
      if (cached) return cached;
      return fetch(e.request).then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, clone));
        }
        return res;
      });
    })
  );
});
