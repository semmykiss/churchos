import webpush from "web-push";
import { db } from "@/server/db";
import { badRequest } from "@/server/http";
import type { SessionUser } from "@/server/permissions";

/**
 * Web Push service (backend only) — real OS-level notifications for the PWA.
 *
 * VAPID keys are generated lazily on first use and persisted in ServerSetting
 * (server-global, not per-org — one origin, one keypair). Every in-app
 * notification raised through notifications.pushNotifications() also fires a
 * web push to each of the target user's subscribed devices; dead endpoints
 * (404/410) are pruned automatically.
 */

const VAPID_KEY = "webpush.vapid";

let cached: { publicKey: string; privateKey: string } | null = null;

async function loadVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  if (cached) return cached;
  const row = await db.serverSetting.findUnique({ where: { key: VAPID_KEY } });
  if (row) {
    try {
      const parsed = JSON.parse(row.value) as { publicKey: string; privateKey: string };
      if (parsed.publicKey && parsed.privateKey) {
        cached = parsed;
        return cached;
      }
    } catch {
      /* fall through and regenerate */
    }
  }
  // web-push accepts a generated pair directly; subject is a mailto per spec
  const keys = webpush.generateVAPIDKeys();
  const value = JSON.stringify({ publicKey: keys.publicKey, privateKey: keys.privateKey });
  await db.serverSetting.upsert({
    where: { key: VAPID_KEY },
    update: { value },
    create: { key: VAPID_KEY, value },
  });
  cached = keys;
  return cached;
}

async function vapidOptions(): Promise<webpush.RequestOptions> {
  const keys = await loadVapidKeys();
  return {
    vapidDetails: {
      subject: "mailto:notifications@gracechms.local",
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
    },
    // FCM/Mozilla endpoints respond in a few seconds; don't hold requests hostage
    timeout: 10_000,
  };
}

/** The public VAPID key the browser needs to subscribe (base64url). */
export async function getPushPublicKey(): Promise<{ publicKey: string }> {
  const keys = await loadVapidKeys();
  return { publicKey: keys.publicKey };
}

/* ───────────────────────────── subscriptions ───────────────────────────── */

interface SubscribeInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
}

export async function saveSubscription(user: SessionUser, input: SubscribeInput): Promise<{ ok: true }> {
  if (!input?.endpoint?.startsWith("https://") && !input?.endpoint?.startsWith("http://localhost")) {
    throw badRequest("A push subscription endpoint URL is required.");
  }
  if (!input.p256dh || !input.auth) throw badRequest("Subscription keys (p256dh, auth) are required.");
  await db.pushSubscription.upsert({
    where: { endpoint: input.endpoint },
    update: {
      orgId: user.orgId,
      userId: user.userId,
      p256dh: input.p256dh,
      auth: input.auth,
      userAgent: input.userAgent ?? null,
      lastErrorAt: null,
    },
    create: {
      orgId: user.orgId,
      userId: user.userId,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      userAgent: input.userAgent ?? null,
    },
  });
  return { ok: true };
}

export async function deleteSubscription(user: SessionUser, endpoint: string): Promise<{ ok: true }> {
  if (!endpoint) throw badRequest("endpoint is required.");
  // scoped to the caller — you can only unsubscribe your own devices
  await db.pushSubscription.deleteMany({ where: { endpoint, userId: user.userId } });
  return { ok: true };
}

/* ───────────────────────────── sending ───────────────────────────── */

export interface PushPayload {
  title: string;
  body?: string;
  url?: string;
  tag?: string;
}

const SEND_CAP = 100; // per call — notification fan-out is bounded like everything else

/**
 * Fire-and-forget web push to every device subscribed by the given users.
 * Never throws — push is best-effort by design (the in-app bell is the
 * source of truth). Returns the delivery tally for diagnostics/tests.
 */
export async function pushToUsers(orgId: string, userIds: string[], payload: PushPayload): Promise<{ sent: number; pruned: number }> {
  const ids = [...new Set(userIds.filter(Boolean))].slice(0, SEND_CAP);
  if (!ids.length) return { sent: 0, pruned: 0 };
  const subs = await db.pushSubscription.findMany({
    where: { orgId, userId: { in: ids } },
    select: { id: true, endpoint: true, p256dh: true, auth: true },
  });
  if (!subs.length) return { sent: 0, pruned: 0 };

  const options = await vapidOptions();
  let sent = 0;
  const pruned: string[] = [];
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          JSON.stringify(payload),
          options,
        );
        sent++;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        // 404/410 = subscription gone (uninstalled, expired, key rotated) — prune
        if (status === 404 || status === 410) pruned.push(sub.id);
      }
    }),
  );
  if (pruned.length) {
    await db.pushSubscription.deleteMany({ where: { id: { in: pruned } } });
  }
  return { sent, pruned: pruned.length };
}

/** Self-test: push to every device the current user has subscribed. */
export async function sendTestPush(user: SessionUser): Promise<{ sent: number; pruned: number }> {
  return pushToUsers(user.orgId, [user.userId], {
    title: "Grace ChMS push is live 🎉",
    body: "This is what a church notification looks like on your device.",
    url: "/",
    tag: "gracechms-test",
  });
}
