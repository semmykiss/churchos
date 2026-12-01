"use client";

/**
 * PWA client lib — service-worker registration + Web Push subscribe/unsubscribe.
 * All browser-API guarded: the app must keep working in browsers without
 * service workers (or on http:// non-localhost) — features just stay hidden.
 */

export function pwaSupported(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator;
}

export function pushSupported(): boolean {
  return pwaSupported() && "PushManager" in window && "Notification" in window;
}

/** Register /sw.js once per session (idempotent). Returns null when unsupported. */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!pwaSupported()) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch {
    return null;
  }
}

/** Prepare the worker early (called from AppRoot on mount). */
let registered: Promise<ServiceWorkerRegistration | null> | null = null;
export function ensureServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!registered) registered = registerServiceWorker();
  return registered;
}

export function notificationPermission(): NotificationPermission | "unsupported" {
  if (!("Notification" in window)) return "unsupported";
  return Notification.permission;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await res.json()) as T & { message?: string };
  if (!res.ok) throw new Error(data?.message || "Request failed.");
  return data;
}

export interface PushState {
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  subscribed: boolean;
}

/** Current push state for this browser (subscribed = an active subscription exists). */
export async function getPushState(): Promise<PushState> {
  if (!pushSupported()) return { supported: false, permission: "unsupported", subscribed: false };
  const reg = await ensureServiceWorker();
  if (!reg) return { supported: false, permission: "unsupported", subscribed: false };
  const existing = await reg.pushManager.getSubscription();
  return {
    supported: true,
    permission: Notification.permission,
    subscribed: !!existing,
  };
}

/** Ask permission (if needed) and subscribe this browser, storing it server-side. */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) throw new Error("This browser does not support push notifications.");
  const reg = await ensureServiceWorker();
  if (!reg) throw new Error("Service worker could not be registered.");
  let permission = Notification.permission;
  if (permission === "default") permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notification permission was not granted.");

  const { publicKey } = await apiJson<{ publicKey: string }>("/push/public-key");
  const existing = await reg.pushManager.getSubscription();
  const sub =
    existing ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
    }));

  const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  await apiJson("/push/subscriptions", {
    method: "POST",
    body: JSON.stringify({
      endpoint: json.endpoint,
      keys: json.keys,
    }),
  });
  return { supported: true, permission, subscribed: true };
}

/** Unsubscribe this browser and remove the stored subscription server-side. */
export async function disablePush(): Promise<PushState> {
  const reg = await ensureServiceWorker();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) {
    const endpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => undefined);
    await apiJson(`/push/subscriptions?endpoint=${encodeURIComponent(endpoint)}`, { method: "DELETE" }).catch(
      () => undefined,
    );
  }
  return { supported: pushSupported(), permission: notificationPermission(), subscribed: false };
}
