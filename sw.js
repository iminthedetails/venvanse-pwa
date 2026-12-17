var CACHE_PREFIX = "venvanse-pwa-";
var CACHE = CACHE_PREFIX + "v10";
var FILES = ["./", "index.html", "doses.js?v=10", "manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png"];
self.addEventListener("install", function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) { return cache.addAll(FILES); }));
  self.skipWaiting();
});
self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) {
          return k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE;
        }).map(function (k) { return caches.delete(k); })
      );
    }).then(function () { return self.clients.claim(); })
  );
});
self.addEventListener("fetch", function (event) {
  if (event.request.method !== "GET") return;
  event.respondWith(fetch(event.request).then(function (response) {
    if (response && response.status >= 500) {
      return caches.match(event.request, { cacheName: CACHE }).then(function (cached) {
        return cached || response;
      });
    }
    if (response && response.ok && new URL(event.request.url).origin === self.location.origin) {
      var copy = response.clone();
      event.waitUntil(caches.open(CACHE).then(function (cache) { return cache.put(event.request, copy); }));
    }
    return response;
  }).catch(function () {
    return caches.match(event.request, { cacheName: CACHE }).then(function (cached) {
      if (cached) return cached;
      if (event.request.mode === "navigate") return caches.match("./", { cacheName: CACHE });
      return cached;
    });
  }));
});
