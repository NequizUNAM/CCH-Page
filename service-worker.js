const CACHE_NAME = "cch-pwa-shell-v5";
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./estilo.css",
  "./script.js",
  "./examenes/examenes_cibernetica.html",
  "./examenes/examenes_estadistica.html",
  "./examenes/banco_cibernetica.json",
  "./examenes/banco_estadistica.json",
  "./examenes/panel_examen_cibernetica.js",
  "./examenes/panel_examen_estadistica.js",
  "./apk/www/favicon.png",
  "./apk/www/icon-192.png",
  "./apk/www/icon-512.png"
];
// Bootstrap e iconos: versión fija que nunca cambia, así que se sirven desde el equipo sin volver a la red
const CDN_FILE = /^https:\/\/cdn\.jsdelivr\.net\/npm\/bootstrap(?:-icons)?@\d+\.\d+\.\d+\//;
const CACHEABLE_FILE = /\.(?:html|css|js|json|webmanifest|png|svg|ico|woff2?)$/i;

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL.map(path => new URL(path, self.registration.scope).href)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith("cch-pwa-shell-") && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  if (request.method === "GET" && CDN_FILE.test(request.url) && request.mode === "cors") {
    event.respondWith(caches.open(CACHE_NAME).then(async cache => {
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) event.waitUntil(cache.put(request, response.clone()));
      return response;
    }));
    return;
  }
  if (request.method !== "GET" || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (request.mode !== "navigate" && !CACHEABLE_FILE.test(url.pathname)) return;
  if (url.search) return;

  // La respuesta de la red se entrega en cuanto llega (sin esperar a copiarla
  // en caché): antes cada página y cada script esperaban a descargarse completos
  // y guardarse antes de mostrarse. La copia de respaldo se guarda en paralelo.
  let saving = Promise.resolve();
  const network = fetch(request).then(response => {
    const cacheControl = response.headers.get("Cache-Control") || "";
    if (response.ok
      && response.type === "basic"
      && new URL(response.url).origin === scope.origin
      && !/\b(?:private|no-store)\b/i.test(cacheControl)) {
      const copy = response.clone();
      saving = caches.open(CACHE_NAME).then(cache => cache.put(request, copy)).catch(() => {});
    }
    return response;
  });
  event.waitUntil(network.then(() => saving, () => {}));

  event.respondWith(network.catch(async error => {
    const cached = await caches.open(CACHE_NAME).then(cache => cache.match(request, { ignoreSearch: true }));
    if (cached) return cached;
    throw error;
  }));
});
