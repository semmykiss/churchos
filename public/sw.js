/**
 * Grace ChMS service worker — Web Push delivery + PWA shell.
 *
 * Push payloads: JSON { title?, body?, url?, tag? } — all optional; the
 * notification falls back to the app name and opens the app root.
 * notificationclick focuses an existing window when there is one.
 */

const APP_NAME = "Grace ChMS";

self.addEventListener("install", () => {
  // take over as soon as possible — there is no offline shell to precache yet
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : "" };
  }
  const title = payload.title || APP_NAME;
  const body = payload.body || "You have a new update in Grace ChMS.";
  const tag = payload.tag || "gracechms";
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
