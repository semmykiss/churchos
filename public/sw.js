/**
 * ChurchOS service worker — push delivery + offline app shell.
 *
 * Safely offline: only PUBLIC static assets are cached. API responses are
 * never stored here (they carry tenant/session data); previously viewed records
 * are restored per-user by the React Query cache in offline-cache.tsx instead.
 */

const VERSION = "chms-shell-v4";
const SHELL = [
  "/",
  "/manifest.webmanifest",
  "/pwa-192.png",
  "/pwa-512.png",
  "/pwa-maskable-192.png",
  "/pwa-maskable-512.png",
  "/logo.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).catch(() => undefined).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept API traffic — auth cookies and tenant data must stay live.
  if (url.pathname.startsWith("/api/")) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put("/", copy)).catch(() => undefined);
          return res;
        })
        .catch(() => caches.match("/").then((hit) => hit || Response.error()))
    );
    return;
  }

  // JS/CSS chunks are intentionally NOT cached: dev chunk URLs can be reused
  // with new content, and a cache-first policy would serve a stale UI forever.
  // Production bundlers use hashed filenames and the browser cache handles them.
  event.respondWith(fetch(req));
});

const APP_NAME = "ChurchOS";

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : "" };
  }
  const title = payload.title || APP_NAME;
  const body = payload.body || "You have a new update in ChurchOS.";
  const tag = payload.tag || "churchos";
  const url = payload.url || "/";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: body.slice(0, 300),
      tag,
      renotify: true,
      icon: "/pwa-192.png",
      badge: "/pwa-192.png",
      data: { url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clientList) {
        if ("focus" in client) {
          client.postMessage({ type: "chms:push-navigate", url });
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })()
  );
});
